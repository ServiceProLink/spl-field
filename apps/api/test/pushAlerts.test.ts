import assert from "node:assert/strict";
import test from "node:test";
import { one, run } from "../src/db";
import { runScheduledMessaging } from "../src/services/reminders";
import { auth, createContext, login } from "./helpers";

// HCP gap 7: team alerts. Logged per person, never to customers; device delivery is off in tests and the demo.
const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";
const body = async <T>(r: Response) => (await r.json()) as T;
type Alerts = { alerts: { kind: string; title: string; refId: string | null; read: boolean }[]; unread: number; devices: number; delivery: string };

test("alerts: assigned, moved, starts within the hour, estimate approved; tokens validated; nothing to customers", async () => {
  const ctx = createContext();
  const deps = { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" } as never;
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  assert.equal((await ctx.app.request("/push/register", { method: "POST", headers: auth(adam.token), body: JSON.stringify({ token: "not-a-token" }) })).status, 400);
  assert.equal((await ctx.app.request("/push/register", { method: "POST", headers: auth(adam.token), body: JSON.stringify({ token: "ExponentPushToken[abcdefghijklmnop]", platform: "ios" }) })).status, 200);
  await runScheduledMessaging(deps); // first pass only takes a snapshot
  const company = one<{ company_id: string }>(ctx.db, `SELECT company_id FROM users WHERE id = ?`, adam.user.id)!.company_id;
  const job = one<{ id: string }>(ctx.db, `SELECT id FROM jobs WHERE company_id = ? AND status NOT IN ('complete','canceled') AND (assignee_user_id IS NULL OR assignee_user_id != ?) AND (crew_id IS NULL OR crew_id NOT IN (SELECT crew_id FROM crew_members WHERE user_id = ?)) LIMIT 1`, company, adam.user.id, adam.user.id)!;
  const start = new Date(ctx.now.value.getTime() + 2 * 86_400_000).toISOString();
  run(ctx.db, `UPDATE jobs SET assignee_user_id = ?, scheduled_start = ?, scheduled_end = ? WHERE id = ?`, adam.user.id, start, new Date(Date.parse(start) + 4 * 3_600_000).toISOString(), job.id);
  await runScheduledMessaging(deps);
  await runScheduledMessaging(deps);
  let mine = await body<Alerts>(await ctx.app.request("/alerts", { headers: auth(adam.token) }));
  assert.equal(mine.alerts.filter((a) => a.kind === "job_assigned" && a.refId === job.id).length, 1, "one assigned alert");
  assert.equal(mine.devices, 1);
  assert.equal(mine.delivery, "log");
  const soon = new Date(ctx.now.value.getTime() + 40 * 60_000).toISOString();
  run(ctx.db, `UPDATE jobs SET scheduled_start = ?, scheduled_end = ? WHERE id = ?`, soon, new Date(Date.parse(soon) + 3_600_000).toISOString(), job.id);
  await runScheduledMessaging(deps);
  mine = await body<Alerts>(await ctx.app.request("/alerts", { headers: auth(adam.token) }));
  assert.ok(mine.alerts.some((a) => a.kind === "job_rescheduled"), "moved");
  assert.ok(mine.alerts.some((a) => a.kind === "job_soon"), "starts within the hour");
  assert.ok(mine.unread >= 3);
  await ctx.app.request("/alerts/read", { method: "POST", headers: auth(adam.token) });
  assert.equal((await body<Alerts>(await ctx.app.request("/alerts", { headers: auth(adam.token) }))).unread, 0);
  // Customer approves an estimate: office hears about it.
  const estimate = one<{ id: string }>(ctx.db, `SELECT id FROM estimates WHERE company_id = ? AND status != 'customer_approved' LIMIT 1`, company)!;
  ctx.now.value = new Date(ctx.now.value.getTime() + 60_000);
  run(ctx.db, `UPDATE estimates SET status = 'customer_approved', updated_at = ? WHERE id = ?`, ctx.now.value.toISOString(), estimate.id);
  await runScheduledMessaging(deps);
  const office = await body<Alerts>(await ctx.app.request("/alerts", { headers: auth(dawn.token) }));
  assert.ok(office.alerts.some((a) => a.kind === "estimate_approved" && a.refId === estimate.id));
  // (The existing morning-of customer reminder may fire for the job moved to today; team alerts never go through GoHighLevel.)
  assert.equal(ctx.ghl.messages.filter((m) => /New job|Job moved|Estimate approved|Starts at/.test(JSON.stringify(m))).length, 0, "alerts never go to customers");
});
