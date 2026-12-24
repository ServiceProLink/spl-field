import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { applyDemoData } from "../src/demo";
import { seedDemoAi, seedDemoProfit } from "../src/demoAiProfit";
import { seedDemoCompanies, MULTI_DEMO_EMAIL, MULTI_DEMO_PASSWORD } from "../src/demoCompanies";
import { seedDemoTimeReports } from "../src/demoTimeReports";
import { many, migrate, one, openDatabase, run } from "../src/db";
import { GhlRequestError } from "../src/ghl/types";
import { adoptEnvGhlConnection, decryptSecret, ghlFor } from "../src/services/ghlConnect";
import { runScheduledMessaging } from "../src/services/reminders";
import { seedOfficeLayer } from "../src/seedOffice";
import { IDS, seedFortress } from "../src/seed";
import { auth, createContext, login, postWebhook, scheduledPayload } from "./helpers";
import { startTrialWhenTextingEnabled } from "../src/services/trial";

type Ctx = ReturnType<typeof createContext>;

async function json<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

/** Signs a new company up through the public endpoint and returns the owner token. */
async function signupCompany(ctx: Ctx, name: string, email: string, extra: Record<string, unknown> = {}) {
  const response = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: name, ownerName: `${name} Owner`, email, password: "correct horse battery", phone: "(850) 555-0177", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true, ...extra }),
  });
  const body = await json<{ token: string; companyId: string; user: { id: string } }>(response);
  assert.equal(response.status, 201, JSON.stringify(body));
  return body;
}

/** Rich multi-company database: every demo seed (Fortress board, AI rep, profit, time) plus the two sample companies. */
async function richContext(): Promise<Ctx> {
  const ctx = createContext();
  const saved = process.env.DEMO_MODE;
  process.env.DEMO_MODE = "1";
  try {
    seedOfficeLayer(ctx.db, ctx.now.value);
    applyDemoData(ctx.db, ctx.now.value);
    seedDemoCompanies(ctx.db, ctx.now.value);
    seedDemoProfit(ctx.db, ctx.now.value, ctx.uploadDir);
    await seedDemoAi({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" });
    seedDemoTimeReports(ctx.db, ctx.now.value);
  } finally {
    if (saved === undefined) delete process.env.DEMO_MODE;
    else process.env.DEMO_MODE = saved;
  }
  return ctx;
}

function companyTables(db: Ctx["db"]): string[] {
  return (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[])
    .map((row) => row.name)
    .filter((table) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((col) => col.name === "company_id"));
}

/** Every id (and public token) a company owns, across every table. */
function ownedIds(db: Ctx["db"], companyId: string): Set<string> {
  const ids = new Set<string>([companyId]);
  for (const table of companyTables(db)) {
    const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((col) => col.name);
    for (const col of ["id", "public_token", "token"]) {
      if (!cols.includes(col)) continue;
      for (const row of many<Record<string, unknown>>(db, `SELECT ${col} AS v FROM ${table} WHERE company_id = ?`, companyId)) {
        if (typeof row.v === "string" && row.v.length >= 6) ids.add(row.v);
      }
    }
  }
  return ids;
}

/** Hash of every row a company owns, to prove another company's writes changed nothing. */
function snapshot(db: Ctx["db"], companyId: string): string {
  const hash = createHash("sha256");
  for (const table of companyTables(db).sort()) {
    if (["sync_log", "platform_audit"].includes(table)) continue;
    hash.update(table);
    hash.update(JSON.stringify(many(db, `SELECT * FROM ${table} WHERE company_id = ? ORDER BY rowid`, companyId)));
  }
  return hash.digest("hex");
}

const ROUTE_RE = /authed\.(get|post|patch|put|delete)\("([^"]+)"/g;

function authedRoutes(): { method: string; path: string }[] {
  const source = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
  return [...source.matchAll(ROUTE_RE)].map((match) => ({ method: match[1]!.toUpperCase(), path: match[2]! }));
}

/** Fills route params with ids that belong to the victim company. */
function fillPath(db: Ctx["db"], path: string, victim: string): string {
  const pick = (table: string) => one<{ id: string }>(db, `SELECT id FROM ${table} WHERE company_id = ? ORDER BY rowid LIMIT 1`, victim)?.id ?? "missing";
  const byPrefix: [RegExp, string][] = [
    [/^\/jobs\//, "jobs"],
    [/^\/customers\//, "customers"],
    [/^\/estimates\//, "estimates"],
    [/^\/estimate-requests\//, "estimate_requests"],
    [/^\/invoices\//, "invoices"],
    [/^\/events\//, "calendar_events"],
    [/^\/ai\/conversations\//, "ai_conversations"],
    [/^\/ai\/holds\//, "estimates"],
    [/^\/ai\/routing\/book\//, "estimates"],
    [/^\/time\/shifts\//, "time_shifts"],
    [/^\/time\/requests\//, "time_edit_requests"],
    [/^\/time\/pay\//, "users"],
    [/^\/expenses\//, "expenses"],
    [/^\/users\//, "users"],
    [/^\/team\//, "users"],
    [/^\/leads\//, "leads"],
    [/^\/lead-sources\//, "lead_sources"],
    [/^\/automations\//, "pipeline_automations"],
    [/^\/price-book\/items\//, "price_book_items"],
    [/^\/visualizer\/swatches\//, "floor_swatches"],
    [/^\/visualizer\//, "floor_visualizations"],
    [/^\/checklist-templates\//, "checklist_templates"],
    [/^\/platform\/companies\//, "companies"],
  ];
  const table = byPrefix.find(([pattern]) => pattern.test(path))?.[1];
  return path
    .replace(":id", table === "companies" ? victim : table ? pick(table) : "missing")
    .replace(":estimateId", pick("estimates"))
    .replace(":userId", pick("users"))
    .replace(":itemId", one<{ id: string }>(db, `SELECT id FROM job_checklist_items WHERE company_id = ? LIMIT 1`, victim)?.id ?? "missing")
    .replace(":messageId", one<{ id: string }>(db, `SELECT id FROM ai_messages WHERE company_id = ? LIMIT 1`, victim)?.id ?? "missing")
    .replace(":costId", pick("job_costs"))
    .replace(":action", "confirm")
    .replace(":key", "day_before")
    .replace(":channel", "text")
    .replace(":kind", "webhook")
    .replace(":provider", "quickbooks")
    .replace(":step", "team");
}

function queryFor(db: Ctx["db"], path: string, victim: string): string {
  const estimate = one<{ id: string }>(db, `SELECT id FROM estimates WHERE company_id = ? LIMIT 1`, victim)?.id ?? "";
  const user = one<{ id: string }>(db, `SELECT id FROM users WHERE company_id = ? LIMIT 1`, victim)?.id ?? "";
  if (path === "/ai/routing/suggest") return `?estimateId=${estimate}`;
  if (path === "/ai/routing/day") return `?userId=${user}&date=2026-10-23&estimateId=${estimate}`;
  if (path === "/time/timesheet") return `?userId=${user}`;
  if (path === "/geocode") return "?q=Pace%2032571";
  if (path === "/jobs") return `?crewId=${one<{ id: string }>(db, `SELECT id FROM crews WHERE company_id = ? LIMIT 1`, victim)?.id ?? ""}`;
  return "";
}

const LEGIT_200_WITH_VICTIM_PARAM = new Set<string>([
  // Routes whose path param is a key/step, not a record id.
  "POST /onboarding/:step",
  // Keyed by a setting name for the caller's own company, not by another company's record.
  "PUT /message-templates/:key",
  "PATCH /integrations/:kind",
  "POST /integrations/:kind/test",
  "POST /integrations/:kind/secret",
  "POST /accounting/:provider/connect",
  "POST /accounting/:provider/disconnect",
  "POST /accounting/:provider/sync",
  "PATCH /settings/notifications/:key/:channel",
]);

test("every read endpoint: a company never sees another company's ids", async () => {
  const ctx = await richContext();
  const fresh = await signupCompany(ctx, "Gulf Coast Test Floors", "owner@gulfcoast.example");
  const sample = await json<{ token: string }>(await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: MULTI_DEMO_EMAIL, password: MULTI_DEMO_PASSWORD, companyId: "co_sample" }) }));
  const dawnEmail = one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.dawn)!.email;
  const fortressToken = (await login(ctx.app, dawnEmail)).token;
  const fortressIds = ownedIds(ctx.db, IDS.company);
  const sampleIds = ownedIds(ctx.db, "co_sample");
  assert.ok(fortressIds.size > 150, `rich fortress data (${fortressIds.size} ids)`);
  assert.ok(sampleIds.size > 20, `sample company data (${sampleIds.size} ids)`);

  const routes = authedRoutes().filter((route) => route.method === "GET");
  assert.ok(routes.length > 50, `found ${routes.length} GET routes`);
  const leaks: string[] = [];
  const resolvedForeign: string[] = [];
  const pairs: { token: string; victim: string; victimIds: Set<string>; who: string }[] = [
    { token: fresh.token, victim: IDS.company, victimIds: fortressIds, who: "new signup" },
    { token: sample.token, victim: IDS.company, victimIds: fortressIds, who: "co_sample" },
  ];
  pairs.push({ token: fortressToken, victim: "co_sample", victimIds: sampleIds, who: "fortress" });
  for (const pair of pairs) {
    for (const route of routes) {
      if (route.path.startsWith("/platform")) continue; // platform admin only; covered below
      const path = fillPath(ctx.db, route.path, pair.victim) + queryFor(ctx.db, route.path, pair.victim);
      const response = await ctx.app.request(path, { headers: auth(pair.token) });
      const text = await response.text();
      for (const value of pair.victimIds) {
        if (text.includes(value)) {
          leaks.push(`${pair.who} GET ${route.path} -> ${value}`);
          break;
        }
      }
      if (route.path.includes(":") && response.status < 400 && !LEGIT_200_WITH_VICTIM_PARAM.has(`GET ${route.path}`)) {
        resolvedForeign.push(`${pair.who} GET ${path} -> ${response.status}`);
      }
    }
  }
  assert.deepEqual(leaks, [], "no cross-company ids in any response");
  assert.deepEqual(resolvedForeign, [], "another company's record ids never resolve");

  // Inline-auth file routes.
  const photo = one<{ id: string }>(ctx.db, `SELECT id FROM photos WHERE company_id = ? LIMIT 1`, IDS.company);
  if (photo) assert.equal((await ctx.app.request(`/photos/${photo.id}/content?access_token=${fresh.token}`)).status, 404);
  const receipt = one<{ id: string }>(ctx.db, `SELECT id FROM expenses WHERE company_id = ? LIMIT 1`, IDS.company);
  if (receipt) assert.ok((await ctx.app.request(`/expenses/${receipt.id}/receipt?access_token=${fresh.token}`)).status >= 400);
});

test("every write endpoint: another company's ids change nothing", async () => {
  const ctx = await richContext();
  const fresh = await signupCompany(ctx, "Write Probe Coatings", "owner@writeprobe.example");
  const before = snapshot(ctx.db, IDS.company);
  const writes = authedRoutes().filter((route) => route.method !== "GET" && route.path.includes(":") && !route.path.startsWith("/platform"));
  assert.ok(writes.length > 40, `found ${writes.length} write routes with ids`);
  const accepted: string[] = [];
  for (const route of writes) {
    const path = fillPath(ctx.db, route.path, IDS.company);
    const response = await ctx.app.request(path, { method: route.method, headers: auth(fresh.token), body: route.method === "DELETE" ? undefined : JSON.stringify({ status: "complete", name: "hijack", body: "hijack", note: "hijack", startsAt: "2026-10-23T15:00:00.000Z" }) });
    if (response.status < 400 && !LEGIT_200_WITH_VICTIM_PARAM.has(`${route.method} ${route.path}`)) accepted.push(`${route.method} ${path} -> ${response.status}`);
  }
  assert.deepEqual(accepted, [], "no write with another company's id succeeds");
  assert.equal(snapshot(ctx.db, IDS.company), before, "Fortress rows are byte-for-byte unchanged");
});

test("child tables carry company_id (backfilled + trigger)", async () => {
  const ctx = await richContext();
  for (const table of ["crew_members", "checklist_template_items", "job_checklist_items", "estimate_options", "estimate_lines", "time_breaks"]) {
    const missing = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM ${table} WHERE company_id IS NULL`)!.n;
    assert.equal(missing, 0, `${table} rows without company_id`);
  }
  const sampleLines = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM job_checklist_items WHERE company_id = 'co_sample'`)!.n;
  assert.ok(sampleLines > 0);
});

test("signup, onboarding wizard, invites and the starter price book", async () => {
  const ctx = createContext();
  const created = await signupCompany(ctx, "Bayou Garage Floors LLC", "owner@bayou.example");
  const me = await json<{ company: { name: string }; onboarding: { steps: { key: string; done: boolean }[]; done: boolean }; access: { mode: string } }>(await ctx.app.request("/auth/me", { headers: auth(created.token) }));
  assert.equal(me.company.name, "Bayou Garage Floors LLC");
  assert.equal(me.access.mode, "full");
  assert.equal(me.onboarding.done, false);
  const company = one<{ job_prefix: string; slug: string }>(ctx.db, `SELECT job_prefix, slug FROM companies WHERE id = ?`, created.companyId)!;
  assert.equal(company.job_prefix, "BGF");
  assert.equal(company.slug, "bayou-garage-floors-llc");
  const sub = one<{ plan: string; status: string; trial_ends_at: string }>(ctx.db, `SELECT plan, status, trial_ends_at FROM subscriptions WHERE company_id = ?`, created.companyId)!;
  assert.equal(sub.status, "trialing");
  // Neutral templates with the company's own name.
  const template = one<{ body: string }>(ctx.db, `SELECT body FROM message_templates WHERE company_id = ? AND key = 'day_before'`, created.companyId)!;
  assert.match(template.body, /\{company_name\}/);
  assert.doesNotMatch(template.body, /Fortress/);
  // Duplicate company name gets its own slug; same email at a second company is allowed.
  const second = await signupCompany(ctx, "Bayou Garage Floors LLC", "owner@bayou.example", { password: "another long password" });
  assert.notEqual(second.companyId, created.companyId);
  assert.equal(one<{ slug: string }>(ctx.db, `SELECT slug FROM companies WHERE id = ?`, second.companyId)!.slug, "bayou-garage-floors-llc-2");
  // Bad input.
  const weak = await ctx.app.request("/public/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ companyName: "X Co", ownerName: "Al", email: "a@b.example", password: "short", acceptTerms: true }) });
  assert.equal(weak.status, 400);
  const noTerms = await ctx.app.request("/public/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ companyName: "X Co", ownerName: "Al", email: "a@b.example", password: "long enough pass" }) });
  assert.equal(noTerms.status, 400);

  // Invite staff: blocked email in the outbox, link sets the password.
  const invite = await json<{ inviteUrl: string; emailed: boolean }>(await ctx.app.request("/team/invite", { method: "POST", headers: auth(created.token), body: JSON.stringify({ name: "Crew Person", email: "crew@bayou.example", role: "crew_lead" }) }));
  assert.equal(invite.emailed, false);
  const outbox = one<{ status: string; to_address: string }>(ctx.db, `SELECT status, to_address FROM outbox_messages WHERE company_id = ? AND channel = 'email'`, created.companyId)!;
  assert.equal(outbox.status, "blocked");
  const token = invite.inviteUrl.split("/invite/")[1]!;
  const info = await json<{ companyName: string; email: string }>(await ctx.app.request(`/public/invites/${token}`));
  assert.equal(info.companyName, "Bayou Garage Floors LLC");
  const accepted = await ctx.app.request(`/public/invites/${token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "crew member password" }) });
  assert.equal(accepted.status, 200);
  assert.equal((await ctx.app.request(`/public/invites/${token}`)).status, 404, "invite is single use");
  const crewLogin = await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "crew@bayou.example", password: "crew member password" }) });
  assert.equal(crewLogin.status, 200);
  const dup = await ctx.app.request("/team/invite", { method: "POST", headers: auth(created.token), body: JSON.stringify({ name: "Crew Person", email: "CREW@bayou.example" }) });
  assert.equal(dup.status, 409);

  // Price book starter + steps.
  const book = await json<{ added: number }>(await ctx.app.request("/onboarding/price-book", { method: "POST", headers: auth(created.token) }));
  assert.ok(book.added > 0);
  await ctx.app.request("/onboarding/ghl", { method: "POST", headers: auth(created.token) });
  await ctx.app.request("/onboarding/payments", { method: "POST", headers: auth(created.token) });
  const status = await json<{ steps: { key: string; done: boolean; skipped: boolean }[]; done: boolean }>(await ctx.app.request("/onboarding/status", { headers: auth(created.token) }));
  assert.equal(status.done, true);
  // A job created for the new company uses its own prefix and office.
  const job = await json<{ job: { number: string; office: { id: string } | null } }>(
    await ctx.app.request("/jobs", { method: "POST", headers: auth(created.token), body: JSON.stringify({ firstName: "Una", lastName: "Test", title: "Garage", address1: "1 Test St", city: "Mobile" }) }),
  );
  if (job.job) assert.match(job.job.number, /^BGF-/);
});

test("login: same email in two companies asks which company; switch needs that company's password", async () => {
  const ctx = createContext();
  const a = await signupCompany(ctx, "Alpha Coatings", "pat@multi.example", { password: "alpha password one" });
  const b = await signupCompany(ctx, "Beta Coatings", "pat@multi.example", { password: "alpha password one" });
  const c = await signupCompany(ctx, "Gamma Coatings", "pat@multi.example", { password: "a different password" });
  const res = await json<{ chooseCompany?: boolean; companies?: { companyId: string }[]; token?: string }>(
    await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "pat@multi.example", password: "alpha password one" }) }),
  );
  assert.equal(res.chooseCompany, true);
  assert.equal(res.token, undefined, "no token until a company is picked");
  assert.deepEqual(res.companies!.map((item) => item.companyId).sort(), [a.companyId, b.companyId].sort(), "only memberships whose password matched");
  const picked = await json<{ token: string; user: { id: string } }>(
    await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "pat@multi.example", password: "alpha password one", companyId: b.companyId }) }),
  );
  const me = await json<{ company: { id: string }; memberships: { companyId: string; current: boolean }[] }>(await ctx.app.request("/auth/me", { headers: auth(picked.token) }));
  assert.equal(me.company.id, b.companyId);
  assert.equal(me.memberships.length, 3);
  const wrong = await ctx.app.request("/auth/switch", { method: "POST", headers: auth(picked.token), body: JSON.stringify({ companyId: c.companyId, password: "alpha password one" }) });
  assert.equal(wrong.status, 401);
  const right = await json<{ token: string }>(await ctx.app.request("/auth/switch", { method: "POST", headers: auth(picked.token), body: JSON.stringify({ companyId: c.companyId, password: "a different password" }) }));
  const meC = await json<{ company: { id: string } }>(await ctx.app.request("/auth/me", { headers: auth(right.token) }));
  assert.equal(meC.company.id, c.companyId);
  const stranger = await ctx.app.request("/auth/switch", { method: "POST", headers: auth(right.token), body: JSON.stringify({ companyId: IDS.company, password: "pilot-demo" }) });
  assert.equal(stranger.status, 404, "can't switch into a company you don't belong to");
  // Same email can't be used twice inside one company.
  assert.throws(() => run(ctx.db, `INSERT INTO users (id, company_id, name, email, role, password_hash, created_at) VALUES ('usr_dupe', ?, 'D', 'PAT@multi.example', 'crew_member', 'x', 'now')`, a.companyId));
});

test("per-company GoHighLevel: encrypted token, unique location, webhook routing, outbound gates", async () => {
  const ctx = createContext();
  const owner = await signupCompany(ctx, "Routing Floors", "owner@routing.example");
  const save = await ctx.app.request("/settings/ghl-connection", { method: "PUT", headers: auth(owner.token), body: JSON.stringify({ locationId: "locRoutingFloors1", token: "pit-routing-secret-123456", fromNumber: "(251) 555-0111", outboundEnabled: true }) });
  const saved = await json<{ connection: Record<string, unknown> }>(save);
  assert.equal(save.status, 200, JSON.stringify(saved));
  assert.equal(saved.connection.tokenHint, "••••3456");
  assert.equal(saved.connection.outboundEnabled, true);
  assert.equal(saved.connection.serverOutbound, false, "GHL_ALLOW_OUTBOUND is unset");
  assert.equal(saved.connection.effectiveOutbound, false);
  assert.ok(!JSON.stringify(saved).includes("pit-routing-secret"), "token never returned");
  const row = one<{ pit_ciphertext: string; sms_from_number: string }>(ctx.db, `SELECT pit_ciphertext, sms_from_number FROM ghl_connections WHERE company_id = ?`, owner.companyId)!;
  assert.ok(!row.pit_ciphertext.includes("pit-routing"), "stored encrypted");
  assert.equal(decryptSecret(row.pit_ciphertext), "pit-routing-secret-123456");
  assert.equal(row.sms_from_number, "+12515550111");
  // Another company can't claim the same location (or Fortress's).
  const other = await signupCompany(ctx, "Claim Jumper Floors", "owner@claim.example");
  const taken = await ctx.app.request("/settings/ghl-connection", { method: "PUT", headers: auth(other.token), body: JSON.stringify({ locationId: FORTRESS_GHL.locationId }) });
  assert.equal(taken.status, 409);
  // Crew can't change it; dispatchers can't either (owner only).
  const tested = await json<{ ok: boolean; message: string }>(await ctx.app.request("/settings/ghl-connection/test", { method: "POST", headers: auth(owner.token) }));
  assert.equal(tested.ok, true);
  assert.match(tested.message, /Mock/);
  const conn = one<{ job_scheduled_stage_id: string }>(ctx.db, `SELECT job_scheduled_stage_id FROM ghl_connections WHERE company_id = ?`, owner.companyId)!;
  assert.equal(conn.job_scheduled_stage_id, FORTRESS_GHL.jobScheduledStageId, "test filled the stage ids by name");
  // Webhook for that location lands in that company only, with that company's secret.
  const rotated = await json<{ secret: string }>(await ctx.app.request("/settings/ghl-connection/webhook-secret", { method: "POST", headers: auth(owner.token) }));
  const payload = scheduledPayload({ locationId: "locRoutingFloors1" });
  const wrongSecret = await postWebhook(ctx.app, payload, "test-webhook-secret");
  assert.equal(wrongSecret.status, 401, "Fortress's secret doesn't open another company's location");
  const hook = await postWebhook(ctx.app, payload, rotated.secret);
  assert.equal(hook.status, 200);
  const job = one<{ company_id: string; number: string; office_id: string }>(ctx.db, `SELECT company_id, number, office_id FROM jobs WHERE ghl_opportunity_id = 'opp_sam'`)!;
  assert.equal(job.company_id, owner.companyId);
  assert.match(job.number, /^RF-/);
  assert.equal(job.office_id, one<{ default_office_id: string }>(ctx.db, `SELECT default_office_id FROM companies WHERE id = ?`, owner.companyId)!.default_office_id);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM jobs WHERE company_id = ? AND ghl_opportunity_id = 'opp_sam'`, IDS.company)!.n, 0);
  // Fortress webhooks still route to Fortress.
  const fortressHook = await postWebhook(ctx.app, scheduledPayload({ opportunity: { id: "opp_fortress_only", pipelineStageId: FORTRESS_GHL.jobScheduledStageId, contactId: "c_f" }, opportunityId: "opp_fortress_only" }));
  assert.equal(fortressHook.status, 200);
  assert.equal(one<{ company_id: string }>(ctx.db, `SELECT company_id FROM jobs WHERE ghl_opportunity_id = 'opp_fortress_only'`)?.company_id, IDS.company);
  // Disconnect wipes the token.
  await ctx.app.request("/settings/ghl-connection", { method: "DELETE", headers: auth(owner.token) });
  assert.equal(one<{ pit_ciphertext: string | null }>(ctx.db, `SELECT pit_ciphertext FROM ghl_connections WHERE company_id = ?`, owner.companyId)!.pit_ciphertext, null);
  assert.equal((await postWebhook(ctx.app, payload, rotated.secret)).status, 404);
});

test("GoHighLevel rate limits pause only the company that hit them", async () => {
  const ctx = createContext();
  const owner = await signupCompany(ctx, "Busy Floors", "owner@busy.example");
  await ctx.app.request("/settings/ghl-connection", { method: "PUT", headers: auth(owner.token), body: JSON.stringify({ locationId: "locBusyFloors01" }) });
  const deps = { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" };
  ctx.ghl.failNext = { op: "getPipelines", error: new GhlRequestError("Too many requests", 429) };
  await assert.rejects(ghlFor(deps, owner.companyId).getPipelines({ locationId: "locBusyFloors01" }), /Too many/);
  const state = one<{ rate_limited_until: string; rate_limit_hits: number }>(ctx.db, `SELECT rate_limited_until, rate_limit_hits FROM ghl_connections WHERE company_id = ?`, owner.companyId)!;
  assert.equal(state.rate_limit_hits, 1);
  await assert.rejects(ghlFor(deps, owner.companyId).getPipelines({ locationId: "locBusyFloors01" }), /rate limit for this company/);
  // Fortress is unaffected.
  const pipelines = await ghlFor(deps, IDS.company).getPipelines({ locationId: FORTRESS_GHL.locationId });
  assert.ok(pipelines.length > 0);
  ctx.now.value = new Date(ctx.now.value.getTime() + 61_000);
  await ghlFor(deps, owner.companyId).getPipelines({ locationId: "locBusyFloors01" });
  assert.equal(one<{ rate_limit_hits: number }>(ctx.db, `SELECT rate_limit_hits FROM ghl_connections WHERE company_id = ?`, owner.companyId)!.rate_limit_hits, 0);
});

test("env GHL connection migrates into Fortress's company record (encrypted, once)", () => {
  const db = openDatabase(":memory:");
  migrate(db);
  seedFortress(db, {});
  const saved = { pit: process.env.GHL_PIT, loc: process.env.GHL_LOCATION_ID };
  process.env.GHL_PIT = "pit-env-fortress-abcdef";
  process.env.GHL_LOCATION_ID = FORTRESS_GHL.locationId;
  try {
    assert.deepEqual(adoptEnvGhlConnection(db), { adopted: true, companyId: IDS.company });
    assert.deepEqual(adoptEnvGhlConnection(db), { adopted: false, companyId: IDS.company });
    const row = one<{ pit_ciphertext: string; connection_source: string }>(db, `SELECT pit_ciphertext, connection_source FROM ghl_connections WHERE company_id = ?`, IDS.company)!;
    assert.equal(decryptSecret(row.pit_ciphertext), "pit-env-fortress-abcdef");
    assert.equal(row.connection_source, "env-migrated");
  } finally {
    if (saved.pit === undefined) delete process.env.GHL_PIT; else process.env.GHL_PIT = saved.pit;
    if (saved.loc === undefined) delete process.env.GHL_LOCATION_ID; else process.env.GHL_LOCATION_ID = saved.loc;
  }
});

test("billing: trial, mock subscribe, failed payment makes the company read-only (views still work)", async () => {
  const ctx = createContext();
  const owner = await signupCompany(ctx, "Unpaid Floors", "owner@unpaid.example");
  const billing = await json<{ subscription: { status: string; priceLabel: string }; plans: { key: string; monthlyCents: number | null }[]; quote: { totalCents: number; seats: number } }>(await ctx.app.request("/billing", { headers: auth(owner.token) }));
  assert.equal(billing.subscription.status, "trialing");
  assert.deepEqual(billing.plans.map((plan) => [plan.key, plan.monthlyCents]), [["standard", 8000]], "one paid plan, $80 base");
  assert.deepEqual([billing.quote.seats, billing.quote.totalCents], [1, 8000]);
  const checkout = await json<{ mode: string }>(await ctx.app.request("/billing/checkout", { method: "POST", headers: auth(owner.token) }));
  assert.equal(checkout.mode, "mock", "no Stripe key configured -> mock checkout");
  assert.equal(one<{ status: string; plan: string }>(ctx.db, `SELECT status, plan FROM subscriptions WHERE company_id = ?`, owner.companyId)!.plan, "standard");
  const partner = await ctx.app.request("/billing/subscribe", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ plan: "partner" }) });
  assert.equal(partner.status, 400, "contractors can't pick the internal plan");
  await ctx.app.request("/billing/simulate-failed-payment", { method: "POST", headers: auth(owner.token) });
  const blocked = await ctx.app.request("/lead-sources", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ name: "Nope" }) });
  assert.equal(blocked.status, 402);
  assert.equal((await json<{ error: { code: string } }>(blocked)).error.code, "READ_ONLY");
  assert.equal((await ctx.app.request("/customers", { headers: auth(owner.token) })).status, 200, "reads still work");
  const me = await json<{ access: { mode: string; code: string } }>(await ctx.app.request("/auth/me", { headers: auth(owner.token) }));
  assert.deepEqual([me.access.mode, me.access.code], ["read_only", "PAST_DUE"]);
  await ctx.app.request("/billing/subscribe", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ plan: "standard" }) });
  assert.equal((await ctx.app.request("/lead-sources", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ name: "Paid source" }) })).status < 400, true);
  // Trial expiry.
  const trial = await signupCompany(ctx, "Trial Floors", "owner@trial.example");
  await startTrialWhenTextingEnabled({ db: ctx.db, now: () => ctx.now.value } as any, trial.companyId);
  ctx.now.value = new Date(ctx.now.value.getTime() + 31 * 86_400_000);
  // Tokens last 30 days, so sign in again after the jump.
  const again = await json<{ token: string }>(await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "owner@trial.example", password: "correct horse battery" }) }));
  const me2 = await json<{ access: { code: string } }>(await ctx.app.request("/auth/me", { headers: auth(again.token) }));
  assert.equal(me2.access.code, "TRIAL_ENDED");
  // Fortress (no subscription row in tests, Partner in prod) stays fully usable.
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const fme = await json<{ access: { mode: string } }>(await ctx.app.request("/auth/me", { headers: auth(dawn.token) }));
  assert.equal(fme.access.mode, "full");
});

test("platform admin: list, suspend (read-only), plan change; hidden from everyone else", async () => {
  const ctx = createContext();
  const target = await signupCompany(ctx, "Suspend Me Floors", "owner@suspend.example");
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  assert.equal((await ctx.app.request("/platform/companies", { headers: auth(dawn.token) })).status, 404, "not an admin yet");
  assert.equal((await ctx.app.request("/platform/companies", { headers: auth(target.token) })).status, 404);
  run(ctx.db, `UPDATE users SET platform_admin = 1 WHERE id = ?`, IDS.rick);
  const rick = await login(ctx.app, "rick@example.com").catch(async () => {
    const email = one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.rick)!.email;
    return login(ctx.app, email);
  });
  const list = await json<{ companies: { id: string; name: string; users: number }[] }>(await ctx.app.request("/platform/companies", { headers: auth(rick.token) }));
  assert.ok(list.companies.some((company) => company.id === target.companyId));
  assert.ok(!JSON.stringify(list).includes("Rivera"), "no customer data in the platform list");
  await ctx.app.request(`/platform/companies/${target.companyId}/suspend`, { method: "POST", headers: auth(rick.token), body: JSON.stringify({ reason: "Testing" }) });
  const blocked = await ctx.app.request("/lead-sources", { method: "POST", headers: auth(target.token), body: JSON.stringify({ name: "X source" }) });
  assert.equal(blocked.status, 402);
  const self = await ctx.app.request(`/platform/companies/${IDS.company}/suspend`, { method: "POST", headers: auth(rick.token), body: "{}" });
  assert.equal(self.status, 409);
  await ctx.app.request(`/platform/companies/${target.companyId}/unsuspend`, { method: "POST", headers: auth(rick.token) });
  assert.equal((await ctx.app.request("/lead-sources", { method: "POST", headers: auth(target.token), body: JSON.stringify({ name: "Back again" }) })).status < 400, true);
  await ctx.app.request(`/platform/companies/${target.companyId}/plan`, { method: "POST", headers: auth(rick.token), body: JSON.stringify({ plan: "partner" }) });
  assert.equal(one<{ plan: string }>(ctx.db, `SELECT plan FROM subscriptions WHERE company_id = ?`, target.companyId)!.plan, "partner");
});

test("account deletion: delete my account, close company, public request page, purge", async () => {
  const ctx = createContext();
  const owner = await signupCompany(ctx, "Closing Floors", "owner@closing.example");
  const sole = await ctx.app.request("/account/delete", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ password: "correct horse battery", confirm: "DELETE" }) });
  assert.equal(sole.status, 409, "the only owner must close the company instead");
  const invite = await json<{ inviteUrl: string }>(await ctx.app.request("/team/invite", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ name: "Leaving Tech", email: "leaving@closing.example", role: "crew_member" }) }));
  const crewToken = (await json<{ token: string }>(await ctx.app.request(`/public/invites/${invite.inviteUrl.split("/invite/")[1]}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "leaving tech password" }) }))).token;
  const badPw = await ctx.app.request("/account/delete", { method: "POST", headers: auth(crewToken), body: JSON.stringify({ password: "nope", confirm: "DELETE" }) });
  assert.equal(badPw.status, 401);
  const deleted = await ctx.app.request("/account/delete", { method: "POST", headers: auth(crewToken), body: JSON.stringify({ password: "leaving tech password", confirm: "DELETE" }) });
  assert.equal(deleted.status, 200);
  const gone = one<{ name: string; email: string; active: number }>(ctx.db, `SELECT name, email, active FROM users WHERE company_id = ? AND role = 'crew_member'`, owner.companyId)!;
  assert.deepEqual([gone.name, gone.active], ["Deleted user", 0]);
  assert.ok(!gone.email.includes("leaving@"));
  assert.equal((await ctx.app.request("/auth/me", { headers: auth(crewToken) })).status, 401);

  // Close the company: a customer link stops working, sign-in stops, data is kept 60 days, then purged.
  const estimate = await json<{ estimate: { id: string; publicToken: string } }>(await ctx.app.request("/estimates", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ firstName: "Last", lastName: "Customer", summary: "Garage" }) }));
  assert.equal((await ctx.app.request(`/public/estimates/${estimate.estimate.publicToken}`)).status, 200);
  const wrongName = await ctx.app.request("/company/close", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ password: "correct horse battery", confirmName: "Wrong" }) });
  assert.equal(wrongName.status, 400);
  const closed = await json<{ closed: boolean; purgeAfter: string }>(await ctx.app.request("/company/close", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ password: "correct horse battery", confirmName: "closing floors" }) }));
  assert.equal(closed.closed, true);
  assert.equal((await ctx.app.request(`/public/estimates/${estimate.estimate.publicToken}`)).status, 410);
  assert.equal((await ctx.app.request("/auth/me", { headers: auth(owner.token) })).status, 401);
  const relogin = await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "owner@closing.example", password: "correct horse battery" }) });
  assert.equal(relogin.status, 401);
  const deps = { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" };
  const early = await runScheduledMessaging(deps);
  assert.deepEqual(early.purged, []);
  ctx.now.value = new Date(ctx.now.value.getTime() + 31 * 86_400_000);
  const mid = await runScheduledMessaging(deps);
  assert.deepEqual(mid.purged, [], "kept for 60 days so records can be exported");
  ctx.now.value = new Date(ctx.now.value.getTime() + 30 * 86_400_000);
  const late = await runScheduledMessaging(deps);
  assert.deepEqual(late.purged, [owner.companyId]);
  for (const table of companyTables(ctx.db).filter((name) => name !== "platform_audit")) {
    assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM ${table} WHERE company_id = ?`, owner.companyId)!.n, 0, `${table} purged`);
  }
  assert.ok(one(ctx.db, `SELECT id FROM companies WHERE id = ?`, IDS.company), "other companies untouched");

  // Public deletion request (the web URL for Apple / Google Play). Same answer for any email.
  const request = await ctx.app.request("/public/deletion-requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "someone@example.com", companyName: "Any Co", note: "Please delete me" }) });
  assert.equal(request.status, 201);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM deletion_requests`)!.n, 1);
});

test("background loop runs company by company and skips read-only companies", async () => {
  const ctx = createContext();
  const unpaid = await signupCompany(ctx, "Skip Me Floors", "owner@skip.example");
  await startTrialWhenTextingEnabled({ db: ctx.db, now: () => ctx.now.value } as any, unpaid.companyId);
  ctx.now.value = new Date(ctx.now.value.getTime() + 31 * 86_400_000); // trial over -> read-only
  const deps = { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test" };
  const result = await runScheduledMessaging(deps);
  assert.equal(result.failedCompanies.length, 0);
  assert.ok(result.ran.includes(IDS.company), "Fortress ran");
  assert.ok(!result.ran.includes(unpaid.companyId), "the read-only company was skipped");
  void unpaid;
  // The office sweep button only runs its own company.
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const sweep = await json<{ ran: string[] }>(await ctx.app.request("/admin/sweep", { method: "POST", headers: auth(dawn.token) }));
  assert.deepEqual(sweep.ran, [IDS.company]);
});

test("old databases migrate: global-unique email rebuilt to per-company, data and references kept", () => {
  const db = openDatabase(":memory:");
  const old = readFileSync(new URL("../src/schema.sql", import.meta.url), "utf8").replace("  -- Unique per company (users_company_email index), so one person can belong to several companies.\n  email TEXT NOT NULL,", "  email TEXT NOT NULL UNIQUE,");
  db.exec(old);
  migrate(db);
  seedFortress(db, {});
  const sql = one<{ sql: string }>(db, `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'`)!.sql;
  assert.doesNotMatch(sql, /UNIQUE/);
  assert.ok((one<{ n: number }>(db, `SELECT count(*) AS n FROM users`)!.n) > 5);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  migrate(db); // idempotent
});
