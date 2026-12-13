import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_CHECKLIST, JOB_TYPES, tradePreset } from "@serviceprolink/shared";
import { migrate, many, one, run } from "../src/db";
import { IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
type TradeSettings = { trade: string; jobTypes: { key: string; label: string }[]; serviceTypes: string[]; customJobTypes: boolean; customServiceTypes: boolean; presets: { key: string }[] };
type Est = { id: string; jobTypes: string[]; jobTypeLabel: string; jobTypeOther: string | null };

const OWNER = "rickmauro1@hotmail.com";
const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function signupCompany(ctx: Ctx, name: string, email: string, extra: Record<string, unknown> = {}) {
  const response = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: name, ownerName: name + " Owner", email, password: "correct horse battery", phone: "(850) 555-0177", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true, ...extra }),
  });
  return { status: response.status, body: await json<{ token: string; companyId: string; error?: { code: string } }>(response) };
}

function checklistSnapshot(ctx: Ctx, companyId: string) {
  return many<{ name: string; is_default: number; step_key: string; label: string; position: number }>(
    ctx.db,
    "SELECT t.name, t.is_default, i.step_key, i.label, i.position FROM checklist_templates t JOIN checklist_template_items i ON i.template_id = t.id WHERE t.company_id = ? ORDER BY t.id, i.position",
    companyId,
  );
}

const trade = async (ctx: Ctx, token: string) => (await json<{ tradeSettings: TradeSettings }>(await ctx.app.request("/settings/trade", { headers: auth(token) }))).tradeSettings;
const patchTrade = (ctx: Ctx, token: string, body: unknown) => ctx.app.request("/settings/trade", { method: "PATCH", headers: auth(token), body: JSON.stringify(body) });

test("Fortress (an existing coating company) is concrete_coatings with its exact lists; migrating again changes nothing", async () => {
  const ctx = createContext();
  const before = {
    company: one(ctx.db, "SELECT * FROM companies WHERE id = ?", IDS.company),
    checklists: checklistSnapshot(ctx, IDS.company),
    estimates: many(ctx.db, "SELECT id, job_types, job_type_other FROM estimates WHERE company_id = ? ORDER BY id", IDS.company),
    jobs: many(ctx.db, "SELECT id, service_type, area_type FROM jobs WHERE company_id = ? ORDER BY id", IDS.company),
  };
  migrate(ctx.db);
  migrate(ctx.db);
  assert.deepEqual(one(ctx.db, "SELECT * FROM companies WHERE id = ?", IDS.company), before.company);
  assert.deepEqual(checklistSnapshot(ctx, IDS.company), before.checklists);
  assert.deepEqual(many(ctx.db, "SELECT id, job_types, job_type_other FROM estimates WHERE company_id = ? ORDER BY id", IDS.company), before.estimates);
  assert.deepEqual(many(ctx.db, "SELECT id, service_type, area_type FROM jobs WHERE company_id = ? ORDER BY id", IDS.company), before.jobs);
  const row = one<{ trade: string; job_types_json: string | null; service_types_json: string | null }>(ctx.db, "SELECT trade, job_types_json, service_types_json FROM companies WHERE id = ?", IDS.company)!;
  assert.deepEqual({ ...row }, { trade: "concrete_coatings", job_types_json: null, service_types_json: null });
  // Every company in the database has a trade.
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM companies WHERE trade IS NULL OR trade = ''")!.n, 0);
  const dawn = await login(ctx.app, DAWN);
  const settings = await trade(ctx, dawn.token);
  assert.equal(settings.trade, "concrete_coatings");
  assert.deepEqual(settings.jobTypes, JOB_TYPES.map((type) => ({ key: type.key, label: type.label })));
  assert.deepEqual(settings.serviceTypes, ["Garage floor", "Patio / porch", "Pool deck", "Driveway / walkway", "Commercial / shop", "Repair", "Other"]);
  assert.equal(settings.customJobTypes, false);
  assert.equal(settings.presets.length, 10);
  const sources = await json<{ serviceTypes: string[] }>(await ctx.app.request("/lead-sources", { headers: auth(dawn.token) }));
  assert.deepEqual(sources.serviceTypes, settings.serviceTypes);
  // Fortress's default checklist is still the coating checklist it was seeded with.
  const steps = many<{ step_key: string }>(ctx.db, "SELECT i.step_key FROM checklist_templates t JOIN checklist_template_items i ON i.template_id = t.id WHERE t.company_id = ? AND t.is_default = 1 ORDER BY i.position", IDS.company).map((item) => item.step_key);
  assert.ok(DEFAULT_CHECKLIST.every((step) => steps.includes(step.key)));
});

test("signup with a trade seeds that trade's starter checklist and lists; no trade = concrete_coatings; bad trade refused", async () => {
  const ctx = createContext();
  const hvac = await signupCompany(ctx, "Gulf Air HVAC", "owner@gulfair.example", { trade: "hvac" });
  assert.equal(hvac.status, 201, JSON.stringify(hvac.body));
  const hvacSteps = checklistSnapshot(ctx, hvac.body.companyId);
  assert.deepEqual(hvacSteps.map((step) => step.label), tradePreset("hvac").checklist.map((step) => step.label));
  assert.ok(hvacSteps.every((step) => step.is_default === 1 && step.name === "Standard job"));
  assert.ok(!hvacSteps.some((step) => /moisture|grind|flake|topcoat/i.test(step.label)));
  const settings = await trade(ctx, hvac.body.token);
  assert.equal(settings.trade, "hvac");
  assert.deepEqual(settings.jobTypes.map((type) => type.key), ["ac_repair", "heating_repair", "install_replace", "maintenance", "ductwork", "commercial", "misc"]);
  assert.equal(settings.serviceTypes[0], "AC repair");

  const plumbing = await signupCompany(ctx, "Bayou Plumbing", "owner@bayouplumbing.example", { trade: "plumbing" });
  assert.equal(plumbing.status, 201);
  assert.ok(checklistSnapshot(ctx, plumbing.body.companyId).some((step) => step.step_key === "pressure_test"));

  const plain = await signupCompany(ctx, "Plain Floors", "owner@plainfloors.example");
  assert.equal(plain.status, 201);
  assert.equal(one<{ trade: string }>(ctx.db, "SELECT trade FROM companies WHERE id = ?", plain.body.companyId)!.trade, "concrete_coatings");
  assert.deepEqual(checklistSnapshot(ctx, plain.body.companyId).map((step) => step.step_key), DEFAULT_CHECKLIST.map((step) => step.key));

  const bad = await signupCompany(ctx, "Bad Trade Co", "owner@badtrade.example", { trade: "space_lasers" });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error?.code, "BAD_TRADE");
});

test("company job types: office edits them, crew can't, estimates take any listed type and keep removed ones", async () => {
  const ctx = createContext();
  const company = await signupCompany(ctx, "Gulf Air HVAC", "owner@gulfair.example", { trade: "hvac" });
  const token = company.body.token;
  const saved = await patchTrade(ctx, token, { jobTypes: [{ label: "Mini split" }, { key: "ac_repair", label: "AC repair" }, { label: "mini split" }, { key: "misc", label: "Other work" }], serviceTypes: ["Mini split", "AC repair", "Other"] });
  assert.equal(saved.status, 200);
  const s1 = (await json<{ tradeSettings: TradeSettings }>(saved)).tradeSettings;
  assert.deepEqual(s1.jobTypes, [{ key: "mini_split", label: "Mini split" }, { key: "ac_repair", label: "AC repair" }, { key: "misc", label: "Other work" }]);
  assert.deepEqual(s1.serviceTypes, ["Mini split", "AC repair", "Other"]);
  assert.equal(s1.customJobTypes, true);
  assert.equal((await patchTrade(ctx, token, { jobTypes: "nope" })).status, 400);
  assert.equal((await patchTrade(ctx, token, { trade: "bogus" })).status, 400);

  const created = await ctx.app.request("/estimates", { method: "POST", headers: auth(token), body: JSON.stringify({ firstName: "ZZ", lastName: "Test (delete)", phone: "850-555-0199", address1: "1 Test St", city: "Mobile", state: "AL", postalCode: "36602", jobTypes: ["mini_split", "garage", "misc"], jobTypeOther: "Attic unit" }) });
  assert.equal(created.status, 201);
  const est = (await json<{ estimate: Est }>(created)).estimate;
  assert.deepEqual(est.jobTypes, ["mini_split", "misc"]);
  assert.equal(est.jobTypeLabel, "Mini split, Other work: Attic unit");

  // Remove "Mini split" from the list: the estimate keeps it, and an edit can still keep it.
  await patchTrade(ctx, token, { jobTypes: [{ key: "ac_repair", label: "AC repair" }, { key: "misc", label: "Other work" }] });
  const kept = (await json<{ estimate: Est }>(await ctx.app.request("/estimates/" + est.id, { headers: auth(token) }))).estimate;
  assert.deepEqual(kept.jobTypes, ["mini_split", "misc"]);
  assert.equal(kept.jobTypeLabel, "Mini split, Other work: Attic unit");
  const edited = (await json<{ estimate: Est }>(await ctx.app.request("/estimates/" + est.id, { method: "PATCH", headers: auth(token), body: JSON.stringify({ jobTypes: ["ac_repair", "mini_split", "bogus"] }) }))).estimate;
  assert.deepEqual(edited.jobTypes, ["ac_repair", "mini_split"]);
  assert.equal(edited.jobTypeLabel, "AC repair, Mini split");

  // Fortress is unaffected by another company's lists, and Fortress crew can't change Fortress's lists.
  const adam = await login(ctx.app, ADAM);
  assert.equal((await patchTrade(ctx, adam.token, { trade: "hvac" })).status, 403);
  const dawn = await login(ctx.app, DAWN);
  assert.deepEqual((await trade(ctx, dawn.token)).jobTypes.map((type) => type.key), JOB_TYPES.map((type) => type.key));
  const fortressEst = await ctx.app.request("/estimates", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ firstName: "ZZ", lastName: "Test (delete)", phone: "850-555-0199", address1: "3128 Bay St", city: "Gulf Breeze", state: "FL", postalCode: "32563", jobTypes: ["garage", "mini_split", "pool_deck"] }) });
  const fe = (await json<{ estimate: Est }>(fortressEst)).estimate;
  assert.deepEqual(fe.jobTypes, ["garage", "pool_deck"]);
  assert.equal(fe.jobTypeLabel, "Garage, Pool deck");
});

test("switching trade switches the lists but never the checklists; a trade's starter checklist can be added as a new one", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const before = checklistSnapshot(ctx, IDS.company);
  const switched = (await json<{ tradeSettings: TradeSettings }>(await patchTrade(ctx, owner.token, { trade: "painting" }))).tradeSettings;
  assert.equal(switched.trade, "painting");
  assert.deepEqual(switched.serviceTypes, tradePreset("painting").serviceTypes);
  assert.deepEqual(checklistSnapshot(ctx, IDS.company), before);
  const added = await ctx.app.request("/settings/trade/checklist", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ trade: "painting" }) });
  assert.equal(added.status, 201);
  const after = checklistSnapshot(ctx, IDS.company);
  assert.deepEqual(after.slice(0, before.length).length, before.length);
  const fresh = after.filter((step) => step.name === "Painting starter checklist");
  assert.deepEqual(fresh.map((step) => step.label), tradePreset("painting").checklist.map((step) => step.label));
  assert.ok(fresh.every((step) => step.is_default === 0));
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM checklist_templates WHERE company_id = ? AND is_default = 1", IDS.company)!.n, 1);
  // Back to coatings: the original lists come back exactly.
  const back = (await json<{ tradeSettings: TradeSettings }>(await patchTrade(ctx, owner.token, { trade: "concrete_coatings" }))).tradeSettings;
  assert.deepEqual(back.jobTypes, JOB_TYPES.map((type) => ({ key: type.key, label: type.label })));
  assert.equal(back.customJobTypes, false);
});

test("reporting groups completed jobs by the company's own service types; saved types are kept", async () => {
  const ctx = createContext();
  const company = await signupCompany(ctx, "Gulf Air HVAC", "owner@gulfair.example", { trade: "hvac" });
  const companyId = company.body.companyId;
  const now = ctx.now.value.toISOString();
  run(ctx.db, "INSERT INTO customers (id, company_id, first_name, last_name, updated_at) VALUES ('cus_hvac_t', ?, 'Test', 'Customer', ?)", companyId, now);
  const jobs: [string, string, string | null][] = [
    ["job_t1", "AC not cooling upstairs", null],
    ["job_t2", "AC repair - capacitor", null],
    ["job_t3", "Furnace won't light", null],
    ["job_t4", "Whatever this is", null],
    ["job_t5", "Old job", "Garage floor"],
  ];
  for (const [jobId, title, serviceType] of jobs) {
    run(ctx.db, "INSERT INTO jobs (id, company_id, number, customer_id, title, status, monetary_value, completed_at, source, created_at, updated_at, service_type) VALUES (?, ?, ?, 'cus_hvac_t', ?, 'complete', 500, ?, 'office', ?, ?, ?)", jobId, companyId, jobId, title, now, now, now, serviceType);
  }
  const response = await ctx.app.request("/reports?period=this_year", { headers: auth(company.body.token) });
  assert.equal(response.status, 200, await response.clone().text());
  const report = await json<{ byServiceType: { type: string; jobs: number }[] }>(response);
  const counts = Object.fromEntries(report.byServiceType.map((row) => [row.type, row.jobs]));
  assert.deepEqual(counts, { "AC repair": 2, "Heating repair": 1, Other: 1, "Garage floor": 1 });
  // Custom list: a new type picks up matching titles.
  await patchTrade(ctx, company.body.token, { serviceTypes: ["Capacitor", "AC repair", "Heating repair"] });
  const custom = await json<{ byServiceType: { type: string; jobs: number }[] }>(await ctx.app.request("/reports?period=this_year", { headers: auth(company.body.token) }));
  const c2 = Object.fromEntries(custom.byServiceType.map((row) => [row.type, row.jobs]));
  assert.deepEqual(c2, { Capacitor: 1, "AC repair": 1, "Heating repair": 1, Other: 1, "Garage floor": 1 });
  // A job's service type is checked against the company's list.
  const set = await ctx.app.request("/jobs/job_t4", { method: "PATCH", headers: auth(company.body.token), body: JSON.stringify({ serviceType: "heating repair" }) });
  assert.equal(set.status, 200);
  assert.equal(one<{ service_type: string }>(ctx.db, "SELECT service_type FROM jobs WHERE id = 'job_t4'")!.service_type, "Heating repair");
  await ctx.app.request("/jobs/job_t4", { method: "PATCH", headers: auth(company.body.token), body: JSON.stringify({ serviceType: "Pool deck" }) });
  assert.equal(one<{ service_type: string | null }>(ctx.db, "SELECT service_type FROM jobs WHERE id = 'job_t4'")!.service_type, null);
  // The lead-sources payload (job pickers) carries the company's list.
  const sources = await json<{ serviceTypes: string[] }>(await ctx.app.request("/lead-sources", { headers: auth(company.body.token) }));
  assert.deepEqual(sources.serviceTypes, ["Capacitor", "AC repair", "Heating repair", "Other"]);
});
