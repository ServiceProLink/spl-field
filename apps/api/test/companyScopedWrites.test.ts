import assert from "node:assert/strict";
import test from "node:test";
import type { SQLInputValue } from "node:sqlite";
import { run } from "../src/db";
import { loadUser } from "../src/services/access";
import { deleteAttachment } from "../src/services/files";
import { deleteEstimateTemplate, setPhotoCustomerVisible } from "../src/services/p2extras";
import type { AppDeps } from "../src/services/types";
import { markEstimateWon, undoEstimateWon } from "../src/services/won";
import { deleteTask, updateTask } from "../src/services/work";
import { IDS } from "../src/seed";
import { auth, createAssignedJob, createContext } from "./helpers";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function setup() {
  const ctx = createContext();
  const { jobId, dawnToken } = await createAssignedJob(ctx);
  const now = ctx.now.value.toISOString();
  run(ctx.db, "INSERT INTO companies (id, name, slug, timezone, status, created_at) VALUES ('co_scope_other', 'Other', 'scope-other', 'America/Chicago', 'active', ?)", now);
  const user = loadUser(ctx.db, IDS.dawn)!;
  const deps: AppDeps = { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" };
  for (const suffix of ["own", "foreign"]) {
    run(ctx.db, "INSERT INTO tasks (id, company_id, title, created_by, created_at, updated_at) VALUES (?, ?, 'Original', ?, ?, ?)", "task_" + suffix, IDS.company, user.id, now, now);
    run(ctx.db, "INSERT INTO tasks (id, company_id, title, created_by, created_at, updated_at) VALUES (?, ?, 'Delete me', ?, ?, ?)", "task_delete_" + suffix, IDS.company, user.id, now, now);
    run(ctx.db, "INSERT INTO attachments (id, company_id, owner_kind, owner_id, filename, content_type, size, storage_path, uploaded_by, created_at) VALUES (?, ?, 'job', ?, 'a.pdf', 'application/pdf', 1, 'a.pdf', ?, ?)", "att_" + suffix, IDS.company, jobId, user.id, now);
    run(ctx.db, "INSERT INTO estimate_templates (id, company_id, name, options_json, created_at) VALUES (?, ?, 'Template', '[]', ?)", "tpl_" + suffix, IDS.company, now);
  }
  const upload = await ctx.app.request("/jobs/" + jobId + "/photos", {
    method: "POST", headers: auth(dawnToken),
    body: JSON.stringify({ contentType: "image/png", dataBase64: PNG, category: "before" }),
  });
  assert.equal(upload.status, 201);
  const photoId = ((await upload.json()) as { photo: { id: string } }).photo.id;
  const created = await ctx.app.request("/estimates", {
    method: "POST", headers: auth(dawnToken),
    body: JSON.stringify({ firstName: "Scope", lastName: "Customer", title: "Scope estimate", options: [{ name: "Standard", lines: [] }] }),
  });
  assert.ok(created.status === 200 || created.status === 201, await created.clone().text());
  const body = (await created.json()) as { estimate?: { id: string }; id?: string };
  const estimateId = (body.estimate?.id ?? body.id)!;
  const row = (table: string, id: string) => {
    const value = ctx.db.prepare("SELECT * FROM " + table + " WHERE id = ?").get(id);
    return value ? { ...value } : undefined;
  };

  /** Simulate a record changing companies after the ownership check and before the write. */
  async function mismatch(table: string, id: string, prefix: string, action: () => unknown) {
    const original = ctx.db.prepare.bind(ctx.db);
    let before: Record<string, unknown> | undefined;
    let intercepted = 0;
    ctx.db.prepare = ((sql: string) => {
      const statement = original(sql);
      if (!sql.trim().startsWith(prefix)) return statement;
      return new Proxy(statement, {
        get(target, key) {
          if (key === "run") return (...params: SQLInputValue[]) => {
            if (!intercepted++) {
              original("UPDATE " + table + " SET company_id = 'co_scope_other' WHERE id = ?").run(id);
              before = row(table, id);
            }
            const result = target.run(...params);
            if (intercepted === 1) {
              intercepted++;
              assert.deepEqual(row(table, id), before, table + " belonging to another company must not change");
              original("UPDATE " + table + " SET company_id = ? WHERE id = ?").run(IDS.company, id);
            }
            return result;
          };
          const value = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }) as typeof ctx.db.prepare;
    try {
      await action();
    } finally {
      ctx.db.prepare = original;
    }
    assert.ok(before, "expected to intercept " + prefix);
  }
  return { ctx, deps, user, row, mismatch, photoId, estimateId };
}

test("updates and deletes change nothing when the record belongs to a different company", async () => {
  const s = await setup();
  await s.mismatch("tasks", "task_foreign", "UPDATE tasks SET title", () => updateTask(s.deps, s.user, "task_foreign", { title: "Changed" }));
  assert.equal(s.row("tasks", "task_foreign")!.title, "Original");

  await s.mismatch("tasks", "task_delete_foreign", "UPDATE tasks SET deleted_at", () => deleteTask(s.deps, s.user, "task_delete_foreign"));
  assert.equal(s.row("tasks", "task_delete_foreign")!.deleted_at, null);

  await s.mismatch("attachments", "att_foreign", "UPDATE attachments SET deleted_at", () => deleteAttachment(s.deps, s.user, "att_foreign"));
  assert.equal(s.row("attachments", "att_foreign")!.deleted_at, null);

  await s.mismatch("estimate_templates", "tpl_foreign", "DELETE FROM estimate_templates", () => deleteEstimateTemplate(s.ctx.db, s.user, "tpl_foreign"));
  assert.ok(s.row("estimate_templates", "tpl_foreign"));

  const visible = s.row("photos", s.photoId)!.show_customer;
  await s.mismatch("photos", s.photoId, "UPDATE photos SET show_customer", () => setPhotoCustomerVisible(s.ctx.db, s.user, s.photoId, !visible));
  assert.equal(s.row("photos", s.photoId)!.show_customer, visible);

  await s.mismatch("estimates", s.estimateId, "UPDATE estimates SET status = ?, pipeline_stage = ?, won_at", () => markEstimateWon(s.deps, s.user, s.estimateId));
  assert.equal(s.row("estimates", s.estimateId)!.won_at, null);
});

test("the same updates and deletes succeed for the owning company", async () => {
  const s = await setup();
  await updateTask(s.deps, s.user, "task_own", { title: "Changed" });
  assert.equal(s.row("tasks", "task_own")!.title, "Changed");
  deleteTask(s.deps, s.user, "task_delete_own");
  assert.ok(s.row("tasks", "task_delete_own")!.deleted_at);
  deleteAttachment(s.deps, s.user, "att_own");
  assert.ok(s.row("attachments", "att_own")!.deleted_at);
  deleteEstimateTemplate(s.ctx.db, s.user, "tpl_own");
  assert.equal(s.row("estimate_templates", "tpl_own"), undefined);
  setPhotoCustomerVisible(s.ctx.db, s.user, s.photoId, true);
  assert.equal(s.row("photos", s.photoId)!.show_customer, 1);
  markEstimateWon(s.deps, s.user, s.estimateId);
  assert.equal(s.row("estimates", s.estimateId)!.pipeline_stage, "Won Job");
  await s.mismatch("estimates", s.estimateId, "UPDATE estimates SET status = ?, pipeline_stage = ?, job_id", () => undoEstimateWon(s.deps, s.user, s.estimateId));
  assert.equal(s.row("estimates", s.estimateId)!.pipeline_stage, "Won Job");
});
