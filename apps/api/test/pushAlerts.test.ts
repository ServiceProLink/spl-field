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

import { many, migrate } from "../src/db";
import { initializeLeadWatches, runPushWatch, setPushTestTransport } from "../src/services/push";
import { pushNewLeadAlert } from "../src/services/webFormLeads";

function leadFixture() {
  const ctx = createContext();
  const companies = ["co_watch_a", "co_watch_b"];
  const start = ctx.now.value.toISOString();
  for (const c of companies) {
    run(ctx.db, "INSERT INTO companies (id, name, slug, timezone, created_at) VALUES (?, ?, ?, 'America/Chicago', ?)", c, c, c, start);
    for (const role of ["owner", "dispatcher", "crew_lead", "crew_member", "inactive"]) {
      run(ctx.db, "INSERT INTO users (id, company_id, name, email, role, password_hash, active, created_at) VALUES (?, ?, ?, ?, ?, 'x', ?, ?)",
        c + "_" + role, c, role, role + "@" + c + ".test", role === "inactive" ? "owner" : role, role === "inactive" ? 0 : 1, start);
    }
    // Simulate a company whose old watcher has been active for a long time.
    run(ctx.db, "INSERT INTO push_watch (company_id, since) VALUES (?, ?)", c, new Date(ctx.now.value.getTime() - 10 * 86_400_000).toISOString());
  }
  run(ctx.db, "DELETE FROM push_lead_watch");
  const deps = { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" } as Parameters<typeof runPushWatch>[0];
  const add = (c: string, id: string, at = ctx.now.value.toISOString()) => {
    run(ctx.db, "INSERT INTO leads (id, company_id, number, first_name, source, status, created_at, updated_at, last_activity_at) VALUES (?, ?, ?, 'Test', 'ServiceProLink', 'New Lead', ?, ?, ?)", id, c, id, at, at, at);
  };
  const alerts = (c: string) => many<{ user_id: string; ref_id: string }>(ctx.db,
    "SELECT user_id, ref_id FROM push_log WHERE company_id = ? AND kind = 'new_lead' ORDER BY ref_id, user_id", c).map((r) => ({ ...r }));
  const advance = (ms = 1000) => { ctx.now.value = new Date(ctx.now.value.getTime() + ms); };
  return { ctx, deps, companies, add, alerts, advance };
}

test("new-lead watcher: every company advances past 50 leads, including identical timestamps, without backfilling old leads", async () => {
  const f = leadFixture();
  const [a, b] = f.companies as [string, string];
  for (let i = 0; i < 75; i++) f.add(a, "old_" + String(i).padStart(3, "0"), new Date(f.ctx.now.value.getTime() - 60_000).toISOString());
  f.add(b, "old_b", new Date(f.ctx.now.value.getTime() - 60_000).toISOString());
  const oldSince = one<{ since: string }>(f.ctx.db, "SELECT since FROM push_watch WHERE company_id = ?", a)!.since;

  assert.ok(initializeLeadWatches(f.ctx.db, f.ctx.now.value) >= 2);
  await runPushWatch(f.deps, a);
  await runPushWatch(f.deps, b);
  assert.equal(f.alerts(a).length, 0);
  assert.equal(f.alerts(b).length, 0);

  f.advance();
  for (let i = 124; i >= 0; i--) f.add(a, "new_a_" + String(i).padStart(3, "0"));
  f.add(b, "new_b");
  await runPushWatch(f.deps, a);
  await runPushWatch(f.deps, b);
  const aAlerts = f.alerts(a);
  assert.equal(aAlerts.length, 250);
  assert.deepEqual([...new Set(aAlerts.map((r) => r.user_id))].sort(), [a + "_dispatcher", a + "_owner"]);
  assert.equal(new Set(aAlerts.map((r) => r.ref_id)).size, 125);
  assert.ok(aAlerts.every((r) => r.ref_id.startsWith("new_a_")));
  assert.deepEqual(f.alerts(b).map((r) => r.user_id).sort(), [b + "_dispatcher", b + "_owner"]);
  assert.deepEqual({ ...one<{ created_at: string; lead_id: string }>(f.ctx.db, "SELECT created_at, lead_id FROM push_lead_watch WHERE company_id = ?", a) },
    { created_at: f.ctx.now.value.toISOString(), lead_id: "new_a_124" });

  // Restarting or migrating must not reset the cursor and lose a lead created before the next sweep.
  f.advance();
  f.add(a, "after_restart");
  migrate(f.ctx.db);
  assert.equal(initializeLeadWatches(f.ctx.db, f.ctx.now.value), 0);
  await Promise.all([runPushWatch(f.deps, a), runPushWatch(f.deps, a)]);
  assert.equal(f.alerts(a).length, 252);
  await runPushWatch(f.deps, a);
  assert.equal(f.alerts(a).length, 252);
  assert.equal(one<{ since: string }>(f.ctx.db, "SELECT since FROM push_watch WHERE company_id = ?", a)!.since, oldSince);
});

test("new-lead watcher: direct intake alerts and watcher alerts never duplicate, on iOS or Android", async () => {
  const f = leadFixture();
  const a = f.companies[0]!;
  const savedMode = process.env.PUSH_MODE;
  const savedDemo = process.env.DEMO_MODE;
  const sent: { to: string; data: Record<string, string> }[] = [];
  setPushTestTransport(async (_url, init) => {
    const messages = JSON.parse(init.body) as { to: string; data: Record<string, string> }[];
    sent.push(...messages);
    return Response.json({ data: messages.map(() => ({ status: "ok", id: "fake" })) });
  });
  try {
    process.env.PUSH_MODE = "expo";
    delete process.env.DEMO_MODE;
    const now = f.ctx.now.value.toISOString();
    const devices = [
      [a + "_owner", "ios", "ownerIos"],
      [a + "_owner", "android", "ownerAndroid"],
      [a + "_dispatcher", "ios", "dispatchIos"],
      [a + "_dispatcher", "android", "dispatchAndroid"],
      [a + "_crew_member", "android", "crewAndroid"],
      [a + "_inactive", "ios", "inactiveIos"],
      [f.companies[1] + "_owner", "ios", "otherCompany"],
    ];
    for (const [user, platform, token] of devices) {
      const company = user!.startsWith(a) ? a : f.companies[1]!;
      run(f.ctx.db, "INSERT INTO push_tokens (token, company_id, user_id, platform, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        "ExponentPushToken[" + token + "]", company, user!, platform!, now, now);
    }
    initializeLeadWatches(f.ctx.db, f.ctx.now.value);
    f.advance();
    f.add(a, "direct_first");
    f.add(a, "watcher_first");
    f.add(a, "partial");
    await pushNewLeadAlert(f.deps, a, "direct_first");
    await runPushWatch(f.deps, a);
    await pushNewLeadAlert(f.deps, a, "watcher_first");
    await pushNewLeadAlert(f.deps, a, "partial");

    f.advance();
    f.add(a, "one_person_notified");
    run(f.ctx.db, "INSERT INTO push_log (id, company_id, user_id, kind, ref_id, title, body, status, created_at) VALUES ('existing_partial', ?, ?, 'new_lead', 'one_person_notified', 'New lead', '', 'sent', ?)",
      a, a + "_owner", f.ctx.now.value.toISOString());
    await runPushWatch(f.deps, a);
    await runPushWatch(f.deps, a);

    const leadPushes = sent.filter((m) => m.data.kind === "new_lead");
    for (const lead of ["direct_first", "watcher_first", "partial"]) {
      assert.deepEqual(leadPushes.filter((m) => m.data.refId === lead).map((m) => m.to).sort(),
        ["ownerIos", "ownerAndroid", "dispatchIos", "dispatchAndroid"].map((t) => "ExponentPushToken[" + t + "]").sort());
    }
    assert.deepEqual(leadPushes.filter((m) => m.data.refId === "one_person_notified").map((m) => m.to).sort(),
      ["dispatchIos", "dispatchAndroid"].map((t) => "ExponentPushToken[" + t + "]").sort());
    assert.equal(f.alerts(a).length, 8);
  } finally {
    setPushTestTransport(null);
    if (savedMode === undefined) delete process.env.PUSH_MODE; else process.env.PUSH_MODE = savedMode;
    if (savedDemo === undefined) delete process.env.DEMO_MODE; else process.env.DEMO_MODE = savedDemo;
  }
});

test("new-lead watcher: resumes after an interrupted lead without repeating alerts; a new company starts at its first run", async () => {
  const f = leadFixture();
  const a = f.companies[0]!;
  initializeLeadWatches(f.ctx.db, f.ctx.now.value);
  f.advance();
  f.add(a, "retry_1");
  f.add(a, "retry_2");
  run(f.ctx.db, "CREATE TRIGGER fail_watch BEFORE INSERT ON push_log WHEN NEW.ref_id = 'retry_1' AND NEW.user_id = 'co_watch_a_owner' BEGIN SELECT RAISE(ABORT, 'test interruption'); END");
  await assert.rejects(runPushWatch(f.deps, a), /test interruption/);
  const before = f.alerts(a).length;
  run(f.ctx.db, "DROP TRIGGER fail_watch");
  await runPushWatch(f.deps, a);
  assert.equal(f.alerts(a).length, 4);
  assert.ok(before < 4);

  const b = f.companies[1]!;
  run(f.ctx.db, "DELETE FROM push_lead_watch WHERE company_id = ?", b);
  run(f.ctx.db, "DELETE FROM push_watch WHERE company_id = ?", b);
  f.add(b, "before_first_run", new Date(f.ctx.now.value.getTime() - 1000).toISOString());
  await runPushWatch(f.deps, b);
  assert.equal(f.alerts(b).length, 0);
  f.advance();
  f.add(b, "after_first_run");
  await runPushWatch(f.deps, b);
  assert.deepEqual([...new Set(f.alerts(b).map((r) => r.ref_id))], ["after_first_run"]);
});
