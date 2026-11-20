import assert from "node:assert/strict";
import test from "node:test";
import { run } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createAssignedJob, createContext, login } from "./helpers";

const OWNER = "rickmauro1@hotmail.com";
const CREW_LEAD = "lukekeenum@gmail.com";
const CREW_MEMBER = "concrete0079@gmail.com";
const PAY_KEYS = /^(hourlyRate|laborCost|rate|amount|revenue|avgJobSize|wonValue|revenuePerLead|profit|margin|unitCost)$/;

async function json<T = any>(response: Response): Promise<T> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`not json (${response.status}): ${text.slice(0, 200)}`);
  }
}

function noKeys(value: unknown, pattern: RegExp, path = "root"): void {
  if (Array.isArray(value)) return value.forEach((item, index) => noKeys(item, pattern, `${path}[${index}]`));
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      assert.equal(pattern.test(key), false, `leaked ${key} at ${path}`);
      noKeys(child, pattern, `${path}.${key}`);
    }
  }
}

const minutes = (n: number) => n * 60_000;

test("time clock: clock in on a job with GPS, break, switch job, clock out; hours subtract unpaid breaks", async () => {
  const ctx = createContext();
  const { jobId } = await createAssignedJob(ctx);
  const lead = await login(ctx.app, CREW_LEAD);
  const start = ctx.now.value;

  const status = await json(await ctx.app.request("/time/clock", { headers: auth(lead.token) }));
  assert.equal(status.current, null);
  assert.ok(status.jobs.some((job: { id: string }) => job.id === jobId), "crew sees their crew's job");

  const inRes = await ctx.app.request("/time/clock-in", { method: "POST", headers: auth(lead.token), body: JSON.stringify({ jobId, lat: 30.3571, lng: -87.1639, accuracy: 12 }) });
  assert.equal(inRes.status, 200);
  const clocked = await json(inRes);
  assert.equal(clocked.current.job.id, jobId);
  assert.deepEqual(clocked.current.location.in, { lat: 30.3571, lng: -87.1639, accuracy: 12 });
  assert.equal(clocked.current.hourlyRate, undefined, "no pay on the clock payload");

  ctx.now.value = new Date(start.getTime() + minutes(120));
  await ctx.app.request("/time/break/start", { method: "POST", headers: auth(lead.token) });
  ctx.now.value = new Date(start.getTime() + minutes(150));
  const afterBreak = await json(await ctx.app.request("/time/break/end", { method: "POST", headers: auth(lead.token) }));
  assert.equal(afterBreak.current.breakMinutes, 30);

  // Switch to "no job": closes the job entry and opens a shop entry.
  ctx.now.value = new Date(start.getTime() + minutes(240));
  const switched = await json(await ctx.app.request("/time/clock-in", { method: "POST", headers: auth(lead.token), body: JSON.stringify({ jobId: null }) }));
  assert.equal(switched.current.job, null);
  ctx.now.value = new Date(start.getTime() + minutes(300));
  const out = await json(await ctx.app.request("/time/clock-out", { method: "POST", headers: auth(lead.token), body: "{}" }));
  assert.equal(out.current, null);
  assert.equal(out.todayHours, 4.5, "4h job entry minus a 30m unpaid break, plus 1h shop");

  const again = await ctx.app.request("/time/clock-out", { method: "POST", headers: auth(lead.token), body: "{}" });
  assert.equal(again.status, 409);
});

test("timesheets: crew only see themselves; managers approve; nobody but the owner approves their own time; rates are owner-only", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_MEMBER);
  const start = ctx.now.value;

  for (const token of [crew.token, dawn.token]) {
    await ctx.app.request("/time/clock-in", { method: "POST", headers: auth(token), body: "{}" });
  }
  ctx.now.value = new Date(start.getTime() + minutes(8 * 60));
  for (const token of [crew.token, dawn.token]) {
    await ctx.app.request("/time/clock-out", { method: "POST", headers: auth(token), body: "{}" });
  }

  const crewSheet = await json(await ctx.app.request(`/time/timesheet?userId=${IDS.dawn}`, { headers: auth(crew.token) }));
  assert.ok(crewSheet.entries.every((entry: { userId: string }) => entry.userId === IDS.justin), "crew can't look at other people");
  assert.equal(crewSheet.canManage, false);
  assert.equal((await ctx.app.request("/time/approve", { method: "POST", headers: auth(crew.token), body: "{}" })).status, 403);

  // Dispatcher: sees everyone, no pay keys anywhere.
  const sheet = await json(await ctx.app.request("/time/timesheet", { headers: auth(dawn.token) }));
  assert.equal(sheet.canSeePay, false);
  noKeys(sheet, /^(hourlyRate|laborCost)$/);
  assert.equal(sheet.totals.pending, 2);

  const approved = await json(await ctx.app.request("/time/approve", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({}) }));
  assert.equal(approved.approved, 1, "Dana approves Justin, not herself");
  assert.match(approved.skipped[0], /your own time/);

  // Pay: dispatcher can't set rates; owner can, and sees labor cost.
  assert.equal((await ctx.app.request(`/time/pay/${IDS.justin}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ hourlyRate: 25 }) })).status, 403);
  assert.equal((await ctx.app.request(`/time/pay/${IDS.justin}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ hourlyRate: 9999 }) })).status, 400);
  assert.equal((await ctx.app.request(`/time/pay/${IDS.justin}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ hourlyRate: 25, payType: "hourly" }) })).status, 200);
  const ownerApproves = await json(await ctx.app.request("/time/approve", { method: "POST", headers: auth(owner.token), body: JSON.stringify({}) }));
  assert.equal(ownerApproves.approved, 1, "the owner approves Dana's entry");

  // Justin's entry was approved before the rate existed: no snapshot. Re-approve after unapprove to snapshot $25.
  const justinEntry = sheet.entries.find((entry: { userId: string }) => entry.userId === IDS.justin);
  await ctx.app.request(`/time/shifts/${justinEntry.id}/unapprove`, { method: "POST", headers: auth(dawn.token) });
  await ctx.app.request("/time/approve", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ shiftIds: [justinEntry.id] }) });
  const ownerSheet = await json(await ctx.app.request("/time/timesheet", { headers: auth(owner.token) }));
  const justin = ownerSheet.summary.find((row: { userId: string }) => row.userId === IDS.justin);
  assert.equal(justin.hourlyRate, 25);
  assert.equal(justin.laborCost, 200);

  // Office staff can't approve their own time through edit or add either.
  const dawnEntry = (await json(await ctx.app.request("/time/timesheet", { headers: auth(dawn.token) }))).entries.find((entry: { userId: string }) => entry.userId === IDS.dawn);
  assert.equal(dawnEntry.status, "approved");
  await ctx.app.request(`/time/shifts/${dawnEntry.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ breakMinutes: 15, reason: "Short lunch" }) });
  await ctx.app.request("/time/shifts", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ userId: IDS.dawn, clockIn: "2026-10-20T13:00:00.000Z", clockOut: "2026-10-20T15:00:00.000Z", reason: "Forgot" }) });
  const dawnRows = (await json(await ctx.app.request(`/time/timesheet?userId=${IDS.dawn}`, { headers: auth(dawn.token) }))).entries;
  assert.ok(dawnRows.every((entry: { status: string }) => entry.status === "closed"), "both wait for an owner");

  // History is kept.
  const history = await json(await ctx.app.request(`/time/shifts/${justinEntry.id}/history`, { headers: auth(owner.token) }));
  assert.deepEqual(history.history.map((item: { action: string }) => item.action).slice(0, 4), ["clock_in", "clock_out", "approved", "unapproved"]);
});

test("edit requests: crew ask, the office approves or rejects, changes apply and the audit says why", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_MEMBER);
  const start = ctx.now.value;
  await ctx.app.request("/time/clock-in", { method: "POST", headers: auth(crew.token), body: "{}" });
  ctx.now.value = new Date(start.getTime() + minutes(12 * 60));
  await ctx.app.request("/time/clock-out", { method: "POST", headers: auth(crew.token), body: "{}" });
  const sheet = await json(await ctx.app.request("/time/timesheet", { headers: auth(crew.token) }));
  const shift = sheet.entries[0];

  const noReason = await ctx.app.request("/time/requests", { method: "POST", headers: auth(crew.token), body: JSON.stringify({ shiftId: shift.id, clockOut: new Date(start.getTime() + minutes(480)).toISOString() }) });
  assert.equal(noReason.status, 400);
  const asked = await ctx.app.request("/time/requests", { method: "POST", headers: auth(crew.token), body: JSON.stringify({ shiftId: shift.id, clockOut: new Date(start.getTime() + minutes(480)).toISOString(), reason: "Forgot to clock out" }) });
  assert.equal(asked.status, 201);
  const request = (await json(asked)).request;
  const dup = await ctx.app.request("/time/requests", { method: "POST", headers: auth(crew.token), body: JSON.stringify({ shiftId: shift.id, clockOut: new Date(start.getTime() + minutes(470)).toISOString(), reason: "again" }) });
  assert.equal(dup.status, 409);
  assert.equal((await ctx.app.request(`/time/requests/${request.id}/review`, { method: "POST", headers: auth(crew.token), body: JSON.stringify({ decision: "approve" }) })).status, 403);

  const review = await json(await ctx.app.request(`/time/requests/${request.id}/review`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ decision: "approve" }) }));
  assert.equal(review.status, "approved");
  const after = await json(await ctx.app.request("/time/timesheet", { headers: auth(crew.token) }));
  assert.equal(after.entries[0].hours, 8);

  // Add missed time, then reject it.
  const add = await json(await ctx.app.request("/time/requests", { method: "POST", headers: auth(crew.token), body: JSON.stringify({ kind: "add", clockIn: "2026-10-20T13:00:00.000Z", clockOut: "2026-10-20T17:00:00.000Z", reason: "Phone died" }) }));
  const rejected = await json(await ctx.app.request(`/time/requests/${add.request.id}/review`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ decision: "reject", note: "Not on the schedule" }) }));
  assert.equal(rejected.status, "rejected");
  const mine = await json(await ctx.app.request("/time/requests", { headers: auth(crew.token) }));
  assert.equal(mine.requests.find((item: { id: string }) => item.id === add.request.id).reviewNote, "Not on the schedule");

  // Managers edit with a reason; it's audited.
  assert.equal((await ctx.app.request(`/time/shifts/${shift.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ breakMinutes: 30 }) })).status, 400);
  assert.equal((await ctx.app.request(`/time/shifts/${shift.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ breakMinutes: 30, reason: "Took lunch" }) })).status, 200);
  const edited = await json(await ctx.app.request("/time/timesheet", { headers: auth(crew.token) }));
  assert.equal(edited.entries[0].hours, 7.5);
  assert.equal((await ctx.app.request(`/time/shifts/${shift.id}`, { method: "PATCH", headers: auth(crew.token), body: JSON.stringify({ breakMinutes: 0, reason: "x" }) })).status, 403);
});

test("approved time feeds job profit and the Profit page; unapproved time does not", async () => {
  const ctx = createContext();
  const { jobId } = await createAssignedJob(ctx);
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const lead = await login(ctx.app, CREW_LEAD);
  await ctx.app.request(`/time/pay/${IDS.adam}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ hourlyRate: 30 }) });
  await ctx.app.request(`/time/pay/${IDS.justin}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ hourlyRate: 20 }) });

  const start = ctx.now.value;
  await ctx.app.request("/time/clock-in", { method: "POST", headers: auth(lead.token), body: JSON.stringify({ jobId }) });
  ctx.now.value = new Date(start.getTime() + minutes(300));
  await ctx.app.request("/time/clock-out", { method: "POST", headers: auth(lead.token), body: "{}" });

  let profit = await json(await ctx.app.request(`/jobs/${jobId}/profit`, { headers: auth(owner.token) }));
  assert.equal(profit.timeClock.amount, 0);
  assert.equal(profit.timeClock.unapprovedEntries, 1);

  await ctx.app.request("/time/approve", { method: "POST", headers: auth(dawn.token), body: "{}" });
  profit = await json(await ctx.app.request(`/jobs/${jobId}/profit`, { headers: auth(owner.token) }));
  assert.equal(profit.timeClock.hours, 5);
  assert.equal(profit.timeClock.amount, 150);
  assert.equal(profit.financials.labor, 150);
  assert.equal((await ctx.app.request(`/jobs/${jobId}/profit`, { headers: auth(dawn.token) })).status, 403);

  // Shop time (no job) is overhead labor on the Profit page.
  await ctx.app.request("/time/shifts", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ userId: IDS.justin, clockIn: new Date(start.getTime() - minutes(24 * 60)).toISOString(), clockOut: new Date(start.getTime() - minutes(20 * 60)).toISOString(), reason: "Shop prep" }) });
  const summary = await json(await ctx.app.request("/profit?period=this_month", { headers: auth(owner.token) }));
  assert.equal(summary.shopLabor, 80);
  assert.ok(summary.overhead >= 80);

  // The time crew see never carries money.
  noKeys(await json(await ctx.app.request("/time/clock", { headers: auth(lead.token) })), PAY_KEYS);
  noKeys(await json(await ctx.app.request("/time/timesheet", { headers: auth(lead.token) })), PAY_KEYS);
  noKeys(await json(await ctx.app.request(`/jobs/${jobId}`, { headers: auth(lead.token) })), /^(hourlyRate|laborCost)$/);
});

test("lead sources: CRUD, rename carries over to records, unknown names rejected on pickers; leads PATCH source", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const crew = await login(ctx.app, CREW_LEAD);
  const dawn = await login(ctx.app, DAWN_EMAIL);

  const created = await ctx.app.request("/lead-sources", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ name: "Nextdoor" }) });
  assert.equal(created.status, 201);
  const source = (await json(created)).source;
  assert.equal((await ctx.app.request("/lead-sources", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ name: "nextdoor" }) })).status, 409);
  assert.equal((await ctx.app.request("/lead-sources", { method: "POST", headers: auth(crew.token), body: JSON.stringify({ name: "Crew list" }) })).status, 403);

  const estimate = await json(await ctx.app.request("/estimates", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ firstName: "Pat", lastName: "Test", summary: "Garage floor", leadSource: "Nextdoor", assigneeUserId: IDS.adam }) }));
  assert.equal(estimate.estimate.leadSource, "Nextdoor");
  assert.equal((await ctx.app.request(`/estimates/${estimate.estimate.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ leadSource: "Made up" }) })).status, 400);

  await ctx.app.request(`/lead-sources/${source.id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ name: "Nextdoor app" }) });
  const reread = await json(await ctx.app.request(`/estimates/${estimate.estimate.id}`, { headers: auth(dawn.token) }));
  assert.equal(reread.estimate.leadSource, "Nextdoor app");

  await ctx.app.request(`/lead-sources/${source.id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ archived: true }) });
  const active = await json(await ctx.app.request("/lead-sources", { headers: auth(dawn.token) }));
  assert.equal(active.sources.some((item: { name: string }) => item.name === "Nextdoor app"), false);
  assert.ok(active.serviceTypes.includes("Garage floor"));
  const all = await json(await ctx.app.request("/lead-sources?all=1", { headers: auth(dawn.token) }));
  assert.equal(all.sources.find((item: { name: string }) => item.name === "Nextdoor app").archived, true);

  // Jobs take a source and service type.
  const { jobId } = await createAssignedJob(ctx);
  const patched = await ctx.app.request(`/jobs/${jobId}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ leadSource: "Referral", serviceType: "Pool deck" }) });
  assert.equal(patched.status, 200, await patched.clone().text());
  const job = await json(await ctx.app.request(`/jobs/${jobId}`, { headers: auth(dawn.token) }));
  assert.equal(job.job.leadSource, "Referral");
  assert.equal(job.job.serviceType, "Pool deck");

  // Leads: the office can set the source.
  const leadId = `lead_test_${Date.now()}`;
  run(ctx.db, `INSERT INTO leads (id, company_id, number, first_name, last_name, status, source, created_at, updated_at, last_activity_at) VALUES (?, 'co_fortress', 'LD-9001', 'Lee', 'Test', 'New', NULL, ?, ?, ?)`, leadId, ctx.now.value.toISOString(), ctx.now.value.toISOString(), ctx.now.value.toISOString());
  const leadPatch = await ctx.app.request(`/leads/${leadId}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ source: "Referral" }) });
  assert.equal(leadPatch.status, 200, await leadPatch.clone().text());
  assert.equal((await ctx.app.request(`/leads/${leadId}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ source: "Nope" }) })).status, 400);
  assert.equal((await ctx.app.request(`/leads/${leadId}`, { method: "PATCH", headers: auth(dawn.token), body: "{}" })).status, 400);
});

test("reports: office only; dispatchers get counts and rates but no dollars; estimator win rate and source funnel add up", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);

  assert.equal((await ctx.app.request("/reports", { headers: auth(crew.token) })).status, 403);
  const before = await json(await ctx.app.request("/reports?period=this_year", { headers: auth(dawn.token) }));
  const pick = (report: any, userId: string) => report.estimators.find((row: { userId: string }) => row.userId === userId) ?? { assigned: 0, won: 0, lost: 0, open: 0 };
  const pickSource = (report: any, name: string) => report.sources.find((row: { source: string }) => row.source === name) ?? { estimates: 0, won: 0 };

  const make = async (source: string, assignee: string) =>
    (await json(await ctx.app.request("/estimates", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ firstName: "R", lastName: source, summary: "Garage floor", leadSource: source, assigneeUserId: assignee }) }))).estimate.id as string;
  const won = await make("Angi", IDS.adam);
  await make("Angi", IDS.adam);
  const lost = await make("Angi", IDS.adam);
  await make("Referral", IDS.dawn);
  await ctx.app.request(`/estimates/${won}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ status: "customer_approved" }) });
  run(ctx.db, `UPDATE estimates SET pipeline_stage = 'Lost' WHERE id = ?`, lost);

  const office = await json(await ctx.app.request("/reports?period=this_year", { headers: auth(dawn.token) }));
  assert.equal(office.canSeeMoney, false);
  noKeys(office, /^(revenue|avgJobSize|wonValue|revenuePerLead|laborCost)$/);
  const a0 = pick(before, IDS.adam);
  const adam = pick(office, IDS.adam);
  assert.deepEqual(
    { assigned: adam.assigned - a0.assigned, won: adam.won - a0.won, lost: adam.lost - a0.lost, open: adam.open - a0.open },
    { assigned: 3, won: 1, lost: 1, open: 1 },
  );
  assert.equal(adam.winRate, Math.round((adam.won / adam.assigned) * 1000) / 10);
  assert.equal(adam.closeRate, Math.round((adam.won / (adam.won + adam.lost)) * 1000) / 10);
  const angi = pickSource(office, "Angi");
  assert.equal(angi.estimates - pickSource(before, "Angi").estimates, 3);
  assert.equal(angi.won - pickSource(before, "Angi").won, 1);
  assert.equal(office.months.length, 12);
  assert.ok(office.kpis.every((kpi: { money: boolean }) => !kpi.money));

  const full = await json(await ctx.app.request("/reports?period=this_year", { headers: auth(owner.token) }));
  assert.equal(full.canSeeMoney, true);
  assert.ok(full.kpis.some((kpi: { key: string }) => kpi.key === "revenue"));
  assert.ok("revenue" in full.months[0]);
});

test("phase 2 gate: time clock, reports and profit are 404 when phase 2 is off", async () => {
  const saved = { NODE_ENV: process.env.NODE_ENV, DEMO_MODE: process.env.DEMO_MODE, FEATURE_PHASE2: process.env.FEATURE_PHASE2 };
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  try {
    process.env.NODE_ENV = "production";
    delete process.env.DEMO_MODE;
    delete process.env.FEATURE_PHASE2;
    for (const path of ["/time/clock", "/time/timesheet", "/reports", "/profit", "/expenses"]) {
      assert.equal((await ctx.app.request(path, { headers: auth(owner.token) })).status, 404, path);
    }
    const me = await json(await ctx.app.request("/auth/me", { headers: auth(owner.token) }));
    assert.equal(me.features.phase2, false);
    assert.equal((await ctx.app.request("/lead-sources", { headers: auth(owner.token) })).status, 200, "lead source picker is a core feature");
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
