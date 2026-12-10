import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { auth, createAssignedJob, createContext, login } from "./helpers";

// Dec 10 2026: owner switch "Techs must finish the checklist" + owner-editable checklist template.
const OWNER = "rickmauro1@hotmail.com";
const ADAM = "lukekeenum@gmail.com";

type Ctx = ReturnType<typeof createContext>;
const body = async <T>(r: Response) => (await r.json()) as T;
const send = (ctx: Ctx, method: string, path: string, token: string, payload?: unknown) =>
  ctx.app.request(path, { method, headers: auth(token), body: payload === undefined ? undefined : JSON.stringify(payload) });

type Tpl = { id: string; isDefault: boolean; items: { key: string; label: string; required: boolean; requirePhoto: boolean; type: string }[] };
async function defaultTemplate(ctx: Ctx, token: string) {
  const r = await body<{ templates: Tpl[]; checklistRequired: boolean; canEdit: boolean; canEditRequirement: boolean }>(await send(ctx, "GET", "/checklist-templates", token));
  return { ...r, template: r.templates.find((t) => t.isDefault)! };
}

test("seeded checklist has the 10 coating steps, switch defaults on, crew can read it but not edit", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  const o = await defaultTemplate(ctx, owner.token);
  assert.equal(o.template.items.length, 10);
  assert.equal(o.checklistRequired, true, "default ON keeps today's behavior");
  assert.equal(o.canEdit, true);
  assert.equal(o.canEditRequirement, true);
  const c = await defaultTemplate(ctx, adam.token);
  assert.equal(c.canEdit, false);
  assert.equal(c.canEditRequirement, false);
  assert.equal((await send(ctx, "PUT", `/checklist-templates/${o.template.id}`, adam.token, { items: o.template.items })).status, 403);
  assert.equal((await send(ctx, "PATCH", "/settings/features", adam.token, { features: { required_checklists: false } })).status, 403);
  const stillOn = await body<{ features: Record<string, boolean> }>(await send(ctx, "GET", "/settings/features", owner.token));
  assert.equal(stillOn.features.required_checklists, true);
});

test("switch ON blocks Finish with open steps; OFF lets the tech finish and the job shows it is optional", async () => {
  const ctx = createContext();
  const { jobId } = await createAssignedJob(ctx);
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  assert.equal((await send(ctx, "POST", `/jobs/${jobId}/start`, adam.token)).status, 200);
  let detail = await body<{ job: { checklistRequired: boolean } }>(await send(ctx, "GET", `/jobs/${jobId}`, adam.token));
  assert.equal(detail.job.checklistRequired, true);
  const blocked = await send(ctx, "POST", `/jobs/${jobId}/complete`, adam.token, {});
  assert.equal(blocked.status, 400);
  assert.match((await body<{ error: { message?: string } | string }>(blocked)).error.toString(), /.*/);

  assert.equal((await send(ctx, "PATCH", "/settings/features", owner.token, { features: { required_checklists: false } })).status, 200);
  detail = await body(await send(ctx, "GET", `/jobs/${jobId}`, adam.token));
  assert.equal(detail.job.checklistRequired, false);
  const done = await send(ctx, "POST", `/jobs/${jobId}/complete`, adam.token, { notifyCustomer: false });
  assert.equal(done.status, 200, await done.clone().text());
  const ev = one<{ detail: string | null }>(ctx.db, `SELECT detail FROM job_events WHERE job_id = ? AND type = 'completed' ORDER BY created_at DESC LIMIT 1`, jobId);
  assert.match(ev?.detail ?? "", /optional checklist not done/);
});

test("switch is per company: another company's setting does not change Fortress", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Gulf Test Floors", ownerName: "Gulf Owner", email: "owner@gulftest.example", password: "correct horse battery", phone: "(850) 555-0177", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true }),
  });
  const other = await body<{ token: string }>(signup);
  assert.equal(signup.status, 201);
  assert.equal((await send(ctx, "PATCH", "/settings/features", other.token, { features: { required_checklists: false } })).status, 200);
  assert.equal((await defaultTemplate(ctx, owner.token)).checklistRequired, true);
  // The other company can't edit Fortress's template either.
  const fortress = await defaultTemplate(ctx, owner.token);
  assert.equal((await send(ctx, "PUT", `/checklist-templates/${fortress.template.id}`, other.token, { items: fortress.template.items })).status, 404);
});

test("owner edits the template: rename, add, delete, reorder, optional; keys stay unique; new jobs get the edit", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const { template } = await defaultTemplate(ctx, owner.token);
  const items = template.items.map((i) => ({ ...i }));
  const [first, second, ...rest] = items;
  const edited = [
    { ...second!, label: "Moisture test (calcium chloride)", required: false },
    first!,
    ...rest.filter((i) => i.key !== "cleanup"),
    { label: "Walk the punch list", instructions: "", requirePhoto: false, requireReading: false },
    { label: "Walk the punch list", instructions: "", requirePhoto: false, requireReading: false },
  ];
  const put = await send(ctx, "PUT", `/checklist-templates/${template.id}`, owner.token, { items: edited });
  assert.equal(put.status, 200, await put.clone().text());
  const after = (await defaultTemplate(ctx, owner.token)).template;
  assert.equal(after.items.length, 11);
  assert.equal(after.items[0]!.label, "Moisture test (calcium chloride)");
  assert.equal(after.items[0]!.required, false);
  assert.equal(after.items[1]!.key, "before_photos");
  assert.ok(!after.items.some((i) => i.key === "cleanup"));
  assert.equal(new Set(after.items.map((i) => i.key)).size, 11, "step keys are unique");
  assert.equal((await send(ctx, "PUT", `/checklist-templates/${template.id}`, owner.token, { items: [] })).status, 400);
  assert.equal((await send(ctx, "PUT", `/checklist-templates/${template.id}`, owner.token, { items: [{ label: "  " }] })).status, 400);
  // A job created after the edit gets the new list.
  const { jobId } = await createAssignedJob(ctx);
  const labels = many<{ label: string }>(ctx.db, `SELECT label FROM job_checklist_items WHERE job_id = ? ORDER BY position`, jobId).map((r) => r.label);
  assert.equal(labels[0], "Moisture test (calcium chloride)");
  assert.equal(labels.length, 11);
});

test("saving without 'apply to open jobs' leaves existing jobs alone", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const { jobId } = await createAssignedJob(ctx);
  const { template } = await defaultTemplate(ctx, owner.token);
  const r = await body<{ appliedToOpenJobs: unknown }>(await send(ctx, "PUT", `/checklist-templates/${template.id}`, owner.token, { items: template.items.slice(0, 3) }));
  assert.equal(r.appliedToOpenJobs, null);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM job_checklist_items WHERE job_id = ?`, jobId)?.n, 10);
});

test("apply to open jobs keeps progress: checked, photographed and read steps survive even if removed; untouched steps follow the edit", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const { jobId } = await createAssignedJob(ctx);
  const rows = many<{ id: string; step_key: string }>(ctx.db, `SELECT id, step_key FROM job_checklist_items WHERE job_id = ? ORDER BY position`, jobId);
  const idOf = (key: string) => rows.find((r) => r.step_key === key)!.id;
  run(ctx.db, `UPDATE job_checklist_items SET completed = 1, completed_by = 'x' WHERE id = ?`, idOf("basecoat"));
  run(ctx.db, `UPDATE job_checklist_items SET reading_value = '4.1' WHERE id = ?`, idOf("moisture_test"));
  // A step with only a photo on it counts as progress too.
  run(ctx.db, `INSERT INTO photos (id, company_id, job_id, checklist_item_id, category, storage_path, content_type, taken_by, created_at) VALUES ('ph_t1', 'co_fortress', ?, ?, 'during', 'x', 'image/png', 'x', '2026-10-22T15:00:00Z')`, jobId, idOf("topcoat"));
  const { template } = await defaultTemplate(ctx, owner.token);
  const keep = template.items.filter((i) => !["basecoat", "moisture_test", "topcoat", "cleanup"].includes(i.key)).map((i) => ({ ...i, label: i.key === "diamond_grind" ? "Diamond grind (30 grit)" : i.label }));
  const r = await body<{ appliedToOpenJobs: { jobsUpdated: number; stepsRemoved: number; stepsKeptWithProgress: number; stepsAdded: number } }>(
    await send(ctx, "PUT", `/checklist-templates/${template.id}`, owner.token, { items: [...keep, { label: "Customer sign-off", instructions: "", requirePhoto: false, requireReading: false }], applyToOpenJobs: true }),
  );
  assert.ok(r.appliedToOpenJobs.jobsUpdated >= 1);
  assert.equal(r.appliedToOpenJobs.stepsKeptWithProgress, 3);
  const now = many<{ step_key: string; label: string; completed: number; reading_value: string | null }>(ctx.db, `SELECT step_key, label, completed, reading_value FROM job_checklist_items WHERE job_id = ? ORDER BY position`, jobId);
  const keys = now.map((n) => n.step_key);
  assert.ok(keys.includes("basecoat"), "checked-off step kept");
  assert.equal(now.find((n) => n.step_key === "basecoat")!.completed, 1);
  assert.equal(now.find((n) => n.step_key === "moisture_test")!.reading_value, "4.1", "reading kept");
  assert.ok(keys.includes("topcoat"), "photographed step kept");
  assert.ok(!keys.includes("cleanup"), "untouched removed steps are gone");
  assert.equal(now.find((n) => n.step_key === "diamond_grind")!.label, "Diamond grind (30 grit)");
  assert.ok(now.some((n) => n.label === "Customer sign-off"));
  assert.deepEqual(new Set(keys.slice(-3)), new Set(["basecoat", "moisture_test", "topcoat"]), "kept-with-progress steps go after the template's steps");
});

test("apply to open jobs never touches completed jobs or another company's jobs", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const { jobId } = await createAssignedJob(ctx);
  run(ctx.db, `UPDATE jobs SET status = 'complete' WHERE id = ?`, jobId);
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Gulf Test Floors", ownerName: "Gulf Owner", email: "owner@gulftest2.example", password: "correct horse battery", phone: "(850) 555-0177", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true }),
  });
  assert.equal(signup.status, 201);
  const otherBefore = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM checklist_template_items i JOIN checklist_templates t ON t.id = i.template_id WHERE t.company_id <> 'co_fortress'`)?.n;
  const { template } = await defaultTemplate(ctx, owner.token);
  await send(ctx, "PUT", `/checklist-templates/${template.id}`, owner.token, { items: template.items.slice(0, 2), applyToOpenJobs: true });
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM job_checklist_items WHERE job_id = ?`, jobId)?.n, 10, "completed job keeps its checklist");
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM checklist_template_items i JOIN checklist_templates t ON t.id = i.template_id WHERE t.company_id <> 'co_fortress'`)?.n, otherBefore, "other companies' checklists untouched");
});

test("per-step Required is owner-only: dispatcher can rename/add/remove/reorder but can't change required/optional", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const o = await defaultTemplate(ctx, owner.token);
  const id = o.template.id;
  const base = o.template.items.map((i) => ({ key: i.key, label: i.label, required: i.required, requirePhoto: i.requirePhoto }));
  // Owner makes step 2 optional.
  const ownerEdit = base.map((i, n) => (n === 1 ? { ...i, required: false } : i));
  assert.equal((await send(ctx, "PUT", `/checklist-templates/${id}`, owner.token, { items: ownerEdit })).status, 200);
  // Dispatcher renames, reorders and adds a step, keeping required flags as they are.
  const renamed = ownerEdit.map((i, n) => (n === 0 ? { ...i, label: "Before photos (dispatcher)" } : i));
  const reordered = [renamed[1]!, renamed[0]!, ...renamed.slice(2), { key: "disp_new", label: "Dispatcher new step", required: true }];
  const dOk = await send(ctx, "PUT", `/checklist-templates/${id}`, dawn.token, { items: reordered });
  assert.equal(dOk.status, 200, await dOk.clone().text());
  const after = await defaultTemplate(ctx, owner.token);
  assert.equal(after.template.items[1]!.label, "Before photos (dispatcher)");
  assert.equal(after.template.items[0]!.required, false, "owner's optional step stays optional");
  // Dispatcher tries to flip required on an existing step -> 403, nothing changes.
  const flip = after.template.items.map((i, n) => (n === 0 ? { ...i, required: true } : { key: i.key, label: i.label, required: i.required }));
  const bad = await send(ctx, "PUT", `/checklist-templates/${id}`, dawn.token, { items: flip });
  assert.equal(bad.status, 403);
  // Dispatcher tries to add an optional step -> 403.
  const addOptional = [...after.template.items.map((i) => ({ key: i.key, label: i.label, required: i.required })), { key: "disp_opt", label: "Optional add", required: false }];
  assert.equal((await send(ctx, "PUT", `/checklist-templates/${id}`, dawn.token, { items: addOptional })).status, 403);
  const final = await defaultTemplate(ctx, owner.token);
  assert.equal(final.template.items[0]!.required, false);
  assert.equal(final.template.items.length, after.template.items.length);
  // Dispatcher leaving `required` out keeps the stored value instead of resetting it to required.
  const noFlag = final.template.items.map((i) => ({ key: i.key, label: i.label }));
  assert.equal((await send(ctx, "PUT", `/checklist-templates/${id}`, dawn.token, { items: noFlag })).status, 200);
  assert.equal((await defaultTemplate(ctx, owner.token)).template.items[0]!.required, false);
});
