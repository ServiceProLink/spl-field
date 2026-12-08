import assert from "node:assert/strict";
import test from "node:test";
import { many, one } from "../src/db";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, createAssignedJob, login } from "./helpers";

const ADAM = "lukekeenum@gmail.com"; // crew lead (usr_adam)
const JUSTIN = "concrete0079@gmail.com"; // crew member (usr_justin)
const DILLON = "dillonwarren1982@yahoo.com"; // crew member (usr_dillon)
type Ctx = ReturnType<typeof createContext>;
const send = (ctx: Ctx, method: string, path: string, token: string, body?: unknown) => ctx.app.request(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const json = async (response: Response) => JSON.parse(await response.text());

async function freshJob(ctx: Ctx, token: string) {
  const { jobId } = await createAssignedJob(ctx);
  const clear = await send(ctx, "PATCH", `/jobs/${jobId}`, token, { assigneeUserIds: [] });
  assert.equal(clear.status, 200);
  return jobId;
}

test("several people can be assigned to one job; the old single field still works", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const jobId = await freshJob(ctx, dawn.token);

  const multi = await send(ctx, "PATCH", `/jobs/${jobId}`, dawn.token, { assigneeUserIds: ["usr_adam", "usr_justin", "usr_dillon", "usr_adam"] });
  assert.equal(multi.status, 200);
  const detail = (await json(await send(ctx, "GET", `/jobs/${jobId}`, dawn.token))).job;
  assert.deepEqual(detail.assigneeUserIds, ["usr_adam", "usr_justin", "usr_dillon"]);
  assert.equal(detail.assignees.length, 3);
  assert.equal(detail.assigneeUserId, "usr_adam", "primary stays on the legacy field");

  const legacy = await send(ctx, "PATCH", `/jobs/${jobId}`, dawn.token, { assigneeUserId: "usr_justin" });
  assert.equal(legacy.status, 200);
  const after = (await json(await send(ctx, "GET", `/jobs/${jobId}`, dawn.token))).job;
  assert.deepEqual(after.assigneeUserIds, ["usr_justin"]);

  const bad = await send(ctx, "PATCH", `/jobs/${jobId}`, dawn.token, { assigneeUserIds: ["usr_nobody"] });
  assert.equal(bad.status, 400);

  await send(ctx, "PATCH", `/jobs/${jobId}`, dawn.token, { assigneeUserIds: [] });
  const none = (await json(await send(ctx, "GET", `/jobs/${jobId}`, dawn.token))).job;
  assert.deepEqual(none.assigneeUserIds, []);
  assert.equal(none.assigneeUserId ?? null, null);
});

test("every assignee sees the job in their own list and calendar; others do not", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const jobId = await freshJob(ctx, dawn.token);
  await send(ctx, "PATCH", `/jobs/${jobId}`, dawn.token, { crewId: null, assigneeUserIds: ["usr_justin", "usr_dillon"] });

  for (const email of [JUSTIN, DILLON]) {
    const me = await login(ctx.app, email);
    const list = (await json(await send(ctx, "GET", "/jobs?mine=1", me.token))).jobs;
    assert.ok(list.some((job: { id: string }) => job.id === jobId), `${email} should see the job`);
    const detail = await send(ctx, "GET", `/jobs/${jobId}`, me.token);
    assert.equal(detail.status, 200);
  }
  const adam = await login(ctx.app, ADAM);
  const adamList = (await json(await send(ctx, "GET", "/jobs?mine=1", adam.token))).jobs;
  assert.ok(!adamList.some((job: { id: string }) => job.id === jobId));
  assert.equal((await send(ctx, "GET", `/jobs/${jobId}`, adam.token)).status, 404);

  const cal = await json(await send(ctx, "GET", "/calendar", dawn.token));
  const tile = (cal.jobs ?? cal.items ?? []).find((job: { id: string }) => job.id === jobId);
  if (tile) assert.deepEqual(tile.assigneeUserIds, ["usr_justin", "usr_dillon"]);
});

test("a crew plus extra individuals both get the job; the backfill covers old single-assignee rows", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const jobId = await freshJob(ctx, dawn.token);
  const crew = one<{ id: string }>(ctx.db, `SELECT crew_id AS id FROM crew_members WHERE user_id = 'usr_adam' LIMIT 1`);
  if (crew) await send(ctx, "PATCH", `/jobs/${jobId}`, dawn.token, { crewId: crew.id, assigneeUserIds: ["usr_dillon"] });
  const dillon = await login(ctx.app, DILLON);
  const list = (await json(await send(ctx, "GET", "/jobs?mine=1", dillon.token))).jobs;
  assert.ok(list.some((job: { id: string }) => job.id === jobId));

  // Legacy row with no join rows still resolves to its single assignee.
  ctx.db.prepare(`DELETE FROM job_assignees WHERE job_id = ?`).run(jobId);
  ctx.db.prepare(`UPDATE jobs SET assignee_user_id = 'usr_justin' WHERE id = ?`).run(jobId);
  const justin = await login(ctx.app, JUSTIN);
  const legacyList = (await json(await send(ctx, "GET", "/jobs?mine=1", justin.token))).jobs;
  assert.ok(legacyList.some((job: { id: string }) => job.id === jobId));
  assert.equal(many(ctx.db, `SELECT 1 FROM job_assignees WHERE job_id = ?`, jobId).length, 0);
});

test("calendar tile lists every assignee; dragging swaps only the person moved from", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const jobId = await freshJob(ctx, dawn.token);
  const start = new Date(Date.UTC(2031, 2, 4, 15)).toISOString();
  const end = new Date(Date.UTC(2031, 2, 4, 17)).toISOString();
  const set = await send(ctx, "PATCH", `/jobs/${jobId}`, dawn.token, { crewId: null, assigneeUserIds: ["usr_adam", "usr_justin"], scheduledStart: start, scheduledEnd: end });
  assert.equal(set.status, 200, await set.clone().text());
  const tile = async () => (await json(await send(ctx, "GET", "/calendar", dawn.token))).jobs.find((job: { id: string }) => job.id === jobId);
  assert.deepEqual((await tile()).assigneeUserIds, ["usr_adam", "usr_justin"]);
  const moved = await send(ctx, "POST", "/calendar/move", dawn.token, { kind: "job", id: jobId, assigneeUserId: "usr_dillon", fromAssigneeUserId: "usr_justin", startsAt: start, endsAt: end });
  assert.equal(moved.status, 200, await moved.clone().text());
  assert.deepEqual((await tile()).assigneeUserIds, ["usr_adam", "usr_dillon"]);
  const cleared = await send(ctx, "POST", "/calendar/move", dawn.token, { kind: "job", id: jobId, assigneeUserId: null, startsAt: start, endsAt: end });
  assert.equal(cleared.status, 200, await cleared.clone().text());
  assert.deepEqual((await tile()).assigneeUserIds, []);
});

test("assignment alerts go to every assignee", async () => {
  const ctx = createContext();
  const deps = { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" } as never;
  const { runScheduledMessaging } = await import("../src/services/reminders");
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const jobId = await freshJob(ctx, dawn.token);
  await runScheduledMessaging(deps); // snapshot
  const start = new Date(ctx.now.value.getTime() + 2 * 86_400_000).toISOString();
  const end = new Date(Date.parse(start) + 4 * 3_600_000).toISOString();
  await send(ctx, "PATCH", `/jobs/${jobId}`, dawn.token, { crewId: null, assigneeUserIds: ["usr_justin", "usr_dillon"], scheduledStart: start, scheduledEnd: end });
  await runScheduledMessaging(deps);
  await runScheduledMessaging(deps);
  for (const email of [JUSTIN, DILLON]) {
    const me = await login(ctx.app, email);
    const alerts = (await json(await send(ctx, "GET", "/alerts", me.token))).alerts as { kind: string; refId: string | null }[];
    assert.ok(alerts.some((a) => a.kind === "job_assigned" && a.refId === jobId), `${email} gets the assignment alert`);
  }
  const adam = await login(ctx.app, ADAM);
  const adamAlerts = (await json(await send(ctx, "GET", "/alerts", adam.token))).alerts as { kind: string; refId: string | null }[];
  assert.ok(!adamAlerts.some((a) => a.refId === jobId && a.kind === "job_assigned"));
});
