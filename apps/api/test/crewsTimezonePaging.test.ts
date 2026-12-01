/**
 * Crew management, company time zone, list paging and two small multi-company fixes (Dec 1, 2026).
 * Fortress (seed) + a second contractor signed up in Eastern time. Mock GoHighLevel only: nothing is texted.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { FORTRESS_GHL, US_TIME_ZONES, isValidTimeZone, zoneShortLabel } from "@serviceprolink/shared";
import { many, one, run } from "../src/db";
import { runAllAppointmentReminders } from "../src/services/appointmentReminders";
import { resolveCompanyGhl } from "../src/services/ghlResolve";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;

async function call<T = any>(ctx: Ctx, token: string | null, method: string, p: string, body?: unknown): Promise<{ status: number; body: T; text: string }> {
  const response = await ctx.app.request(p, { method, headers: token ? auth(token) : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: response.status, body: parsed as T, text };
}
async function ok<T = any>(ctx: Ctx, token: string | null, method: string, p: string, body?: unknown): Promise<T> {
  const r = await call<T>(ctx, token, method, p, body);
  assert.ok(r.status < 400, `${method} ${p} -> ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
}

async function invite(ctx: Ctx, ownerToken: string, name: string, email: string, role: string) {
  const sent = await ok<{ userId: string; inviteUrl: string }>(ctx, ownerToken, "POST", "/team/invite", { name, email, role });
  await ok(ctx, null, "POST", `/public/invites/${sent.inviteUrl.split("/invite/")[1]}`, { password: "another long password" });
  const signedIn = await ok<{ token: string }>(ctx, null, "POST", "/auth/login", { email, password: "another long password" });
  return { id: sent.userId, token: signedIn.token };
}

async function setup() {
  const ctx = createContext();
  const fortress = (await login(ctx.app, DAWN_EMAIL)).token;
  const signup = await ok<{ token: string; companyId: string; user: { id: string } }>(ctx, null, "POST", "/public/signup", {
    companyName: "Bayou Crew Coatings", ownerName: "Bea Bayou", email: "owner@bayoucrew.example", password: "correct horse battery", phone: "(251) 555-0199", city: "Mobile", state: "AL", postalCode: "36602", timezone: "America/New_York", acceptTerms: true,
  });
  const owner = signup.token;
  const cody = await invite(ctx, owner, "Cody Lead", "cody@bayoucrew.example", "crew_lead");
  const mo = await invite(ctx, owner, "Mo Member", "mo@bayoucrew.example", "crew_member");
  const office = await invite(ctx, owner, "Olive Office", "olive@bayoucrew.example", "dispatcher");
  return { ctx, fortress, owner, bId: signup.companyId, ownerId: signup.user.id, cody, mo, office };
}

test("crews: office creates, renames, staffs, picks a lead and deletes crews, scoped to its own company", async () => {
  const { ctx, fortress, owner, bId, cody, mo, office } = await setup();

  // New company starts with no crews; Fortress's seed crew is not visible to it.
  assert.deepEqual((await ok(ctx, owner, "GET", "/crews")).crews, []);
  const fortressCrewsBefore = JSON.stringify((await ok(ctx, fortress, "GET", "/crews")).crews);
  assert.match(fortressCrewsBefore, /crew_gulf_breeze/);

  // Validation.
  assert.equal((await call(ctx, owner, "POST", "/crews", { name: "  " })).status, 400);
  assert.equal((await call(ctx, owner, "POST", "/crews", { name: "Mobile", memberIds: [IDS.adam] })).status, 400, "another company's person can't join");
  assert.equal((await call(ctx, owner, "POST", "/crews", { name: "Mobile", leadUserId: IDS.rick })).status, 400, "another company's person can't lead");

  // Create with a lead (lead becomes a member).
  const created = await ok(ctx, owner, "POST", "/crews", { name: "Mobile Crew", leadUserId: cody.id });
  const crew = created.crew;
  assert.equal(crew.name, "Mobile Crew");
  assert.equal(crew.leadUserId, cody.id);
  assert.deepEqual(crew.members.map((m: any) => m.id), [cody.id]);
  assert.equal(one<{ company_id: string }>(ctx.db, `SELECT company_id FROM crews WHERE id = ?`, crew.id)!.company_id, bId);
  assert.equal((await call(ctx, owner, "POST", "/crews", { name: "mobile crew" })).status, 409, "duplicate name (any case)");

  // Office staff (dispatcher) can manage crews too; crew roles cannot.
  const second = (await ok(ctx, office.token, "POST", "/crews", { name: "Daphne Crew" })).crew;
  for (const token of [cody.token, mo.token]) {
    assert.equal((await call(ctx, token, "POST", "/crews", { name: "Sneaky" })).status, 403);
    assert.equal((await call(ctx, token, "PATCH", `/crews/${crew.id}`, { name: "Renamed by crew" })).status, 403);
    assert.equal((await call(ctx, token, "POST", `/crews/${crew.id}/members`, { userId: mo.id })).status, 403);
    assert.equal((await call(ctx, token, "DELETE", `/crews/${second.id}`)).status, 403);
  }

  // Rename, add member, change lead, remove member.
  assert.equal((await ok(ctx, owner, "PATCH", `/crews/${crew.id}`, { name: "Mobile Bay Crew" })).crew.name, "Mobile Bay Crew");
  let after = (await ok(ctx, owner, "POST", `/crews/${crew.id}/members`, { userId: mo.id })).crew;
  assert.deepEqual(after.members.map((m: any) => m.name).sort(), ["Cody Lead", "Mo Member"]);
  assert.equal((await call(ctx, owner, "POST", `/crews/${crew.id}/members`, { userId: IDS.justin })).status, 400, "Fortress person can't be added");
  after = (await ok(ctx, owner, "PATCH", `/crews/${crew.id}`, { leadUserId: mo.id })).crew;
  assert.equal(after.leadName, "Mo Member");
  assert.equal(after.members.find((m: any) => m.id === mo.id).lead, true);
  after = (await ok(ctx, owner, "DELETE", `/crews/${crew.id}/members/${mo.id}`)).crew;
  assert.equal(after.leadUserId, null, "removing the lead clears the lead");
  assert.deepEqual(after.members.map((m: any) => m.id), [cody.id]);
  assert.equal((await call(ctx, owner, "DELETE", `/crews/${crew.id}/members/${mo.id}`)).status, 404);
  after = (await ok(ctx, owner, "POST", `/crews/${crew.id}/members`, { userId: mo.id, lead: true })).crew;
  assert.equal(after.leadUserId, mo.id);

  // Cross-company: neither side can see or touch the other's crews.
  const fortressCrewIds = many<{ id: string }>(ctx.db, `SELECT id FROM crews WHERE company_id = ?`, IDS.company).map((r) => r.id);
  const bList = (await call(ctx, owner, "GET", "/crews")).text;
  for (const fid of fortressCrewIds) {
    assert.equal(bList.includes(fid), false);
    assert.equal((await call(ctx, owner, "PATCH", `/crews/${fid}`, { name: "Hijacked" })).status, 404);
    assert.equal((await call(ctx, owner, "POST", `/crews/${fid}/members`, { userId: cody.id })).status, 404);
    assert.equal((await call(ctx, owner, "DELETE", `/crews/${fid}/members/${IDS.adam}`)).status, 404);
    assert.equal((await call(ctx, owner, "DELETE", `/crews/${fid}`)).status, 404);
  }
  assert.equal((await call(ctx, fortress, "PATCH", `/crews/${crew.id}`, { name: "Hijacked" })).status, 404);
  assert.equal((await call(ctx, fortress, "DELETE", `/crews/${crew.id}`)).status, 404);
  assert.equal((await call(ctx, fortress, "GET", "/crews")).text.includes(crew.id), false);
  assert.equal(JSON.stringify((await ok(ctx, fortress, "GET", "/crews")).crews), fortressCrewsBefore, "Fortress crews unchanged");
  assert.equal(one<{ name: string }>(ctx.db, `SELECT name FROM crews WHERE id = ?`, crew.id)!.name, "Mobile Bay Crew");

  // Delete: refused while it has open jobs; allowed once finished (the finished job loses only the crew link).
  const job = (await ok(ctx, owner, "POST", "/jobs", { firstName: "Pat", lastName: "Gulf", title: "Garage", crewId: crew.id, scheduledStart: "2026-10-24T13:00:00.000Z", scheduledEnd: "2026-10-24T17:00:00.000Z" })).job;
  const blocked = await call(ctx, owner, "DELETE", `/crews/${crew.id}`);
  assert.equal(blocked.status, 409);
  assert.match(blocked.text, /1 open job/);
  run(ctx.db, `UPDATE jobs SET status = 'complete', completed_at = ? WHERE id = ?`, "2026-10-24T18:00:00.000Z", job.id);
  assert.equal((await ok(ctx, owner, "DELETE", `/crews/${crew.id}`)).deleted, true);
  assert.equal(one(ctx.db, `SELECT id FROM crews WHERE id = ?`, crew.id), undefined);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM crew_members WHERE crew_id = ?`, crew.id)!.n, 0);
  assert.equal(one<{ crew_id: string | null }>(ctx.db, `SELECT crew_id FROM jobs WHERE id = ?`, job.id)!.crew_id, null);
  assert.equal((await ok(ctx, owner, "DELETE", `/crews/${second.id}`)).deleted, true);
});

test("crew app job list: jobs for my crew OR assigned to me; membership changes apply right away", async () => {
  const { ctx, fortress, owner, cody, mo } = await setup();
  const crew = (await ok(ctx, owner, "POST", "/crews", { name: "Mobile Crew", leadUserId: cody.id })).crew;
  const crewJob = (await ok(ctx, owner, "POST", "/jobs", { firstName: "Crew", lastName: "Job", title: "Crew job", crewId: crew.id })).job;
  const moJob = (await ok(ctx, owner, "POST", "/jobs", { firstName: "Solo", lastName: "Job", title: "Mo's own job", assigneeUserId: mo.id })).job;
  const otherJob = (await ok(ctx, owner, "POST", "/jobs", { firstName: "Nobody", lastName: "Job", title: "Unassigned" })).job;

  const ids = async (token: string, q = "/jobs?mine=1") => (await ok<{ jobs: { id: string }[] }>(ctx, token, "GET", q)).jobs.map((j) => j.id).sort();
  assert.deepEqual(await ids(cody.token), [crewJob.id]);
  assert.deepEqual(await ids(mo.token), [moJob.id], "not on a crew yet: only the job assigned to Mo");
  assert.deepEqual(await ids(mo.token, "/jobs"), [moJob.id], "crew roles always get the mine list");
  assert.equal((await call(ctx, mo.token, "GET", `/jobs/${moJob.id}`)).status, 200);
  assert.equal((await call(ctx, mo.token, "GET", `/jobs/${crewJob.id}`)).status, 404);
  assert.equal((await call(ctx, mo.token, "GET", `/jobs/${otherJob.id}`)).status, 404);
  // Customers list for the crew follows the same rule.
  const moCustomers = (await ok(ctx, mo.token, "GET", "/customers")).customers.map((c: any) => c.firstName);
  assert.deepEqual(moCustomers, ["Solo"]);

  await ok(ctx, owner, "POST", `/crews/${crew.id}/members`, { userId: mo.id });
  assert.deepEqual(await ids(mo.token), [crewJob.id, moJob.id].sort(), "crew job + own job");
  assert.equal((await call(ctx, mo.token, "GET", `/jobs/${crewJob.id}`)).status, 200);

  await ok(ctx, owner, "DELETE", `/crews/${crew.id}/members/${mo.id}`);
  assert.deepEqual(await ids(mo.token), [moJob.id]);
  assert.equal((await call(ctx, mo.token, "GET", `/jobs/${crewJob.id}`)).status, 404);

  // Office still sees every job; Fortress sees none of B's.
  assert.equal((await ok(ctx, owner, "GET", "/jobs")).jobs.length, 3);
  const fortressJobs = (await call(ctx, fortress, "GET", "/jobs")).text;
  for (const j of [crewJob, moJob, otherJob]) assert.equal(fortressJobs.includes(j.id), false);
});

test("company time zone: changed in Settings > Company, validated, office only, kept in step with GoHighLevel", async () => {
  const { ctx, fortress, owner, bId, cody } = await setup();
  await ok(ctx, owner, "PUT", "/settings/ghl-connection", { locationId: "loc_bayou_tz", fromNumber: "(251) 555-0100", token: "pit-bayou-tz-token-123", outboundEnabled: false });
  assert.equal((await ok(ctx, owner, "GET", "/auth/me")).company.timezone, "America/New_York");
  assert.equal((await call(ctx, owner, "PATCH", "/settings/company", { timezone: "Mars/Olympus" })).status, 400);
  assert.equal((await call(ctx, cody.token, "PATCH", "/settings/company", { timezone: "America/Denver" })).status, 403);
  const saved = await ok(ctx, owner, "PATCH", "/settings/company", { timezone: "America/Denver" });
  assert.equal(saved.company.timezone, "America/Denver");
  assert.equal((await ok(ctx, owner, "GET", "/auth/me")).company.timezone, "America/Denver");
  assert.equal(one<{ timezone: string }>(ctx.db, `SELECT timezone FROM ghl_connections WHERE company_id = ?`, bId)!.timezone, "America/Denver");
  assert.equal(one<{ timezone: string }>(ctx.db, `SELECT timezone FROM companies WHERE id = ?`, IDS.company)!.timezone, "America/Chicago", "Fortress unchanged");
  assert.equal((await ok(ctx, fortress, "GET", "/auth/me")).company.timezone, "America/Chicago");
  // Saving other company fields without a time zone leaves it alone.
  await ok(ctx, owner, "PATCH", "/settings/company", { name: "Bayou Crew Coatings LLC" });
  assert.equal((await ok(ctx, owner, "GET", "/settings/company")).company.timezone, "America/Denver");
  // Reminder screen reports the company zone.
  assert.match((await call(ctx, owner, "GET", "/settings/reminders")).text, /America\/Denver/);

  // Shared helpers used by the web and crew apps.
  assert.equal(isValidTimeZone("America/New_York"), true);
  assert.equal(isValidTimeZone("Nope/Nope"), false);
  assert.equal(zoneShortLabel("America/Chicago"), "CT");
  assert.equal(zoneShortLabel("America/New_York"), "ET");
  assert.ok(US_TIME_ZONES.length >= 5);
});

test("company:create CLI requires a valid --timezone", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "spl-cli-"));
  const env = { ...process.env, DATABASE_PATH: path.join(dir, "cli.sqlite"), COMPANY_OWNER_PASSWORD: "a long cli password" };
  const script = path.join(import.meta.dirname, "..", "src", "companyCreateCli.ts");
  const runCli = (extra: string[]) => spawnSync(process.execPath, ["--experimental-sqlite", "--import", "tsx", script, "--company", "Cli Test Co", "--owner", "Cli Owner", "--email", "cli@clitest.example", ...extra], { env, encoding: "utf8" });
  const missing = runCli([]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Pass --timezone/);
  const bad = runCli(["--timezone", "Mars/Olympus"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Unknown time zone/);
  const good = runCli(["--timezone", "America/Denver"]);
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /"created":true/);
});

test("paging: ?limit/offset on /jobs, /estimates and /pipeline; no limit = same shape as before", async () => {
  const { ctx, owner } = await setup();
  for (let n = 0; n < 5; n++) {
    await ok(ctx, owner, "POST", "/jobs", { firstName: `Page${n}`, lastName: "Job", title: `Job ${n}` });
    await ok(ctx, owner, "POST", "/estimates", { firstName: `Est${n}`, lastName: "Customer", summary: `Estimate ${n}` });
  }
  const all = await ok(ctx, owner, "GET", "/jobs");
  assert.equal(all.jobs.length, 5);
  assert.equal("page" in all, false);
  const p1 = await ok(ctx, owner, "GET", "/jobs?limit=2");
  assert.deepEqual(p1.page, { total: 5, limit: 2, offset: 0, nextOffset: 2 });
  const p3 = await ok(ctx, owner, "GET", "/jobs?limit=2&offset=4");
  assert.equal(p3.jobs.length, 1);
  assert.equal(p3.page.nextOffset, null);
  const pagedIds = [...p1.jobs, ...(await ok(ctx, owner, "GET", "/jobs?limit=2&offset=2")).jobs, ...p3.jobs].map((j: any) => j.id);
  assert.deepEqual(pagedIds, all.jobs.map((j: any) => j.id), "pages join back into the full list in order");

  const est = await ok(ctx, owner, "GET", "/estimates?limit=3&offset=1");
  assert.equal(est.estimates.length, 3);
  assert.equal(est.page.total, 5);
  assert.equal("page" in (await ok(ctx, owner, "GET", "/estimates")), false);

  const pipe = await ok(ctx, owner, "GET", "/pipeline?limit=2");
  assert.equal(pipe.jobs.length, 2);
  assert.equal(pipe.estimates.length, 2);
  assert.equal(pipe.page.jobs.total, 5);
  assert.equal(pipe.page.estimates.total, 5);
  assert.equal("page" in (await ok(ctx, owner, "GET", "/pipeline")), false);

  for (const bad of ["/jobs?limit=0", "/jobs?limit=5000", "/jobs?limit=2&offset=-1", "/estimates?limit=abc"]) {
    assert.equal((await call(ctx, owner, "GET", bad)).status, 400, bad);
  }
});

test("demo reminder timer skips read-only companies; GHL pipeline id falls back to Fortress only for Fortress", async () => {
  const { ctx, owner, bId } = await setup();
  // A B estimate tomorrow, past its 5 PM ET day-before send time, so a sweep would remind.
  await ok(ctx, owner, "PUT", "/settings/ghl-connection", { locationId: "loc_bayou_ro", fromNumber: "(251) 555-0100", token: "pit-bayou-ro-token-123", outboundEnabled: true });
  ctx.now.value = new Date("2026-10-22T22:30:00.000Z"); // 6:30 PM ET
  const est = (await ok(ctx, owner, "POST", "/estimates", { firstName: "Rita", lastName: "Readonly", phone: "(251) 555-0111", summary: "Patio", scheduledStart: "2026-10-23T14:00:00.000Z", scheduledEnd: "2026-10-23T15:00:00.000Z" })).estimate;
  run(ctx.db, `UPDATE customers SET ghl_contact_id = 'contact_rita' WHERE id = (SELECT customer_id FROM estimates WHERE id = ?)`, est.id);
  run(ctx.db, `UPDATE companies SET status = 'suspended', suspended_reason = 'test' WHERE id = ?`, bId);
  await runAllAppointmentReminders({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" } as any);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM appointment_reminders WHERE company_id = ?`, bId)!.n, 0, "suspended company: nothing planned or sent");
  // Once full again, the same sweep handles it.
  run(ctx.db, `UPDATE companies SET status = 'active', suspended_reason = NULL WHERE id = ?`, bId);
  await runAllAppointmentReminders({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" } as any);
  assert.ok(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM appointment_reminders WHERE company_id = ?`, bId)!.n >= 1, "active company is swept");

  // GHL: B has a blank pipeline id and its account only lists Fortress's pipeline id -> no Fortress stage is borrowed.
  run(ctx.db, `UPDATE ghl_connections SET pipeline_id = '', in_progress_stage_id = '' WHERE company_id = ?`, bId);
  (ctx.ghl as any).pipelines = [{ id: FORTRESS_GHL.pipelineId, name: "Fortress Jobs", stages: [{ id: "stage_fortress_in_progress", name: "In Progress" }] }];
  const depsB = { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" } as any;
  const bResult = await resolveCompanyGhl(depsB, bId);
  assert.equal(bResult.stageResolved, false);
  assert.notEqual(one<{ in_progress_stage_id: string }>(ctx.db, `SELECT in_progress_stage_id FROM ghl_connections WHERE company_id = ?`, bId)!.in_progress_stage_id, "stage_fortress_in_progress");
  // Fortress with a blank id still finds its own pipeline.
  run(ctx.db, `UPDATE ghl_connections SET pipeline_id = '', in_progress_stage_id = '' WHERE company_id = ?`, IDS.company);
  const fResult = await resolveCompanyGhl(depsB, IDS.company);
  assert.equal(fResult.stageResolved, true);
});
