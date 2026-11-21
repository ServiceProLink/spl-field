import assert from "node:assert/strict";
import test from "node:test";
import { one, run } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createAssignedJob, createContext, login } from "./helpers";

// GB-18 full-app diagnostic: regressions for the weaknesses found and fixed.
const OWNER = "rickmauro1@hotmail.com";
const CREW_LEAD = "lukekeenum@gmail.com";
type Ctx = ReturnType<typeof createContext>;

async function json<T = any>(response: Response): Promise<T> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`not json (${response.status}): ${text.slice(0, 200)}`);
  }
}
const send = (ctx: Ctx, method: string, path: string, token: string | null, body?: unknown) =>
  ctx.app.request(path, { method, headers: token ? auth(token) : { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

function keysIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keysIn(item, found));
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) (found.add(key), keysIn(item, found));
  return found;
}

async function estimateWithCost(ctx: Ctx, dawn: string) {
  const created = await json(await send(ctx, "POST", "/estimates", dawn, { firstName: "Casey", lastName: "Sample", address1: "1 Test St", city: "Mobile" }));
  const estimate = created.estimate;
  const optionId = estimate.options[0].id;
  // A custom (non price book) line with an internal cost, set by the owner.
  const owner = await login(ctx.app, OWNER);
  const saved = await send(ctx, "PATCH", `/estimates/${estimate.id}`, owner.token, { optionId, lines: [{ kind: "material", name: "Custom stain", qty: 10, unitPrice: 5, unitCost: 2 }] });
  assert.equal(saved.status, 200, await saved.clone().text());
  return { id: estimate.id as string, optionId: optionId as string, owner: owner.token };
}

test("owner-only costs: dispatcher never receives unit cost / estimate cost / profit, and their edits keep the cost", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const { id, optionId, owner } = await estimateWithCost(ctx, dawn.token);
  const mine = await json(await send(ctx, "GET", `/estimates/${id}`, owner));
  assert.equal(mine.estimate.cost, 20);
  for (const path of ["/estimates", `/estimates/${id}`, "/pipeline"]) {
    const keys = keysIn(await json(await send(ctx, "GET", path, dawn.token)));
    for (const key of ["unitCost", "profit"]) assert.equal(keys.has(key), false, `${path} leaked ${key} to the dispatcher`);
    assert.equal(keys.has("cost"), false, `${path} leaked cost`);
  }
  const lines = (await json(await send(ctx, "GET", `/estimates/${id}`, dawn.token))).estimate.options[0].lines.map((line: any) => ({ id: line.id, kind: line.kind, name: line.name, qty: 12, unitPrice: line.unitPrice, unitCost: 0 }));
  assert.equal((await send(ctx, "PATCH", `/estimates/${id}`, dawn.token, { optionId, lines })).status, 200);
  assert.equal((await json(await send(ctx, "GET", `/estimates/${id}`, owner))).estimate.cost, 24, "dispatcher edit kept the $2 unit cost and couldn't zero it");
});

test("estimate, job and lead input is validated (status, tax, discount, dates, office/crew from another company)", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const { id, optionId } = await estimateWithCost(ctx, dawn.token);
  const bad = [
    { status: "hacked" },
    { taxRate: 99 },
    { discountAmount: -10 },
    { scheduledStart: "2026-12-01T15:00:00Z", scheduledEnd: "2026-12-01T14:00:00Z" },
    { scheduledStart: "not a date" },
    { optionId, lines: [{ name: "x", qty: -1, unitPrice: 1 }] },
    { optionId, lines: [{ name: "x", qty: 1, unitPrice: 1e308 }] },
  ];
  for (const body of bad) assert.equal((await send(ctx, "PATCH", `/estimates/${id}`, dawn.token, body)).status, 400, JSON.stringify(body));
  assert.equal((await send(ctx, "PATCH", `/estimates/${id}`, dawn.token, { status: "scheduled", taxRate: 7.5 })).status, 200);

  const { jobId } = await createAssignedJob(ctx);
  const other = await json(await send(ctx, "POST", "/public/signup", null, { companyName: "Other Co", ownerName: "Olive Other", email: "olive@other.example", password: "correct horse battery", phone: "(850) 555-0177", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true }));
  const otherOffice = one<{ id: string }>(ctx.db, `SELECT id FROM offices WHERE company_id = ?`, other.companyId)!.id;
  assert.equal((await send(ctx, "PATCH", `/jobs/${jobId}`, dawn.token, { officeId: otherOffice })).status, 400, "office from another company");
  assert.equal((await send(ctx, "PATCH", `/jobs/${jobId}`, dawn.token, { officeId: IDS.pensacola })).status, 200);
  assert.equal((await send(ctx, "POST", "/jobs", dawn.token, { firstName: "A", title: "x", officeId: otherOffice })).status, 400);

  const leads = (await json(await send(ctx, "GET", "/leads", dawn.token))).leads;
  if (leads.length) {
    assert.equal((await send(ctx, "PATCH", `/leads/${leads[0].id}`, dawn.token, { status: { x: 1 } })).status, 400);
    assert.equal((await send(ctx, "PATCH", `/leads/${leads[0].id}`, dawn.token, { status: "Won" })).status, 200);
  }
  const book = await json(await send(ctx, "GET", "/price-book", (await login(ctx.app, OWNER)).token));
  assert.equal((await send(ctx, "PATCH", `/price-book/items/${book.services[0].id}`, (await login(ctx.app, OWNER)).token, { unitPrice: 1e308 })).status, 400);
});

test("crew see only estimates/leads assigned to them and no integration settings", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  const { id } = await estimateWithCost(ctx, dawn.token);
  const all = (await json(await send(ctx, "GET", "/estimates", dawn.token))).estimates;
  const mine = (await json(await send(ctx, "GET", "/estimates", crew.token))).estimates;
  assert.ok(mine.length < all.length, "crew list is narrower than the office list");
  assert.ok(mine.every((item: any) => item.assignee?.id === crew.user.id), "only their own");
  assert.equal((await send(ctx, "GET", `/estimates/${id}`, crew.token)).status, 404);
  await send(ctx, "PATCH", `/estimates/${id}`, dawn.token, { assigneeUserId: crew.user.id });
  assert.equal((await json(await send(ctx, "GET", "/estimates", crew.token))).estimates.length, mine.length + 1);
  const leads = (await json(await send(ctx, "GET", "/leads", crew.token))).leads;
  assert.ok(leads.every((lead: any) => lead.assigneeUserId === crew.user.id));
  assert.equal(keysIn(await json(await send(ctx, "GET", `/estimates/${id}`, crew.token))).has("unitCost"), false);
  assert.equal((await send(ctx, "GET", "/integrations", crew.token)).status, 403);
  assert.equal((await send(ctx, "GET", "/settings/ghl-connection", crew.token)).status, 403);
});

test("time entries: no future time, no overlaps, break must fit", async () => {
  const ctx = createContext();
  const crew = await login(ctx.app, CREW_LEAD);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const now = ctx.now.value.getTime();
  const at = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
  const ask = (body: Record<string, unknown>) => send(ctx, "POST", "/time/requests", crew.token, { kind: "add", reason: "Forgot", ...body });
  assert.equal((await ask({ clockIn: at(24), clockOut: at(26) })).status, 400, "future");
  assert.equal((await ask({ clockIn: at(-5), clockOut: at(-4), breakMinutes: 60 })).status, 400, "break as long as the entry");
  assert.equal((await ask({ clockIn: at(-5), clockOut: at(-3) })).status, 201);
  await send(ctx, "POST", "/time/clock-in", crew.token, {});
  ctx.now.value = new Date(now + 3_600_000);
  assert.equal((await ask({ clockIn: at(0.25), clockOut: at(0.75) })).status, 409, "overlaps the open entry");
  await send(ctx, "POST", "/time/clock-out", crew.token, {});
  assert.equal((await send(ctx, "POST", "/time/shifts", dawn.token, { userId: crew.user.id, clockIn: at(-30), clockOut: at(-26), reason: "Missed" })).status, 201);
  assert.equal((await send(ctx, "POST", "/time/shifts", dawn.token, { userId: crew.user.id, clockIn: at(-29), clockOut: at(-27), reason: "Twice" })).status, 409, "manager can't stack the same hours twice");
});

test("hardening: odd login bodies, overlong text, double-submitted signup", async () => {
  const ctx = createContext();
  assert.equal((await send(ctx, "POST", "/auth/login", null, { email: 5, password: ["x"] })).status, 401);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const { jobId } = await createAssignedJob(ctx);
  const long = await send(ctx, "POST", `/jobs/${jobId}/notes`, dawn.token, { body: "A".repeat(25_000) });
  assert.equal(long.status, 400);
  assert.equal((await json(long)).error.code, "TOO_LONG");
  const signup = (password: string) =>
    send(ctx, "POST", "/public/signup", null, { companyName: "Twin Coatings", ownerName: "Pat Example", email: "twin@example.com", password, phone: "(850) 555-0177", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true });
  assert.equal((await signup("correct horse battery")).status, 201);
  assert.equal((await signup("correct horse battery")).status, 409, "double click doesn't create a twin company");
  assert.equal((await signup("a different long password")).status, 201, "a second company with its own password is still allowed");
});

test("demo: the seeded sample companies can't be deleted or closed by visitors", async () => {
  const ctx = createContext();
  const crew = await login(ctx.app, CREW_LEAD);
  const owner = await login(ctx.app, OWNER);
  const before = process.env.DEMO_MODE;
  process.env.DEMO_MODE = "1";
  try {
    const deleted = await send(ctx, "POST", "/account/delete", crew.token, { confirm: "DELETE" });
    assert.equal(deleted.status, 403);
    assert.equal((await json(deleted)).error.code, "DEMO_PROTECTED");
    assert.equal((await send(ctx, "POST", "/company/close", owner.token, { confirmName: "x" })).status, 403);
  } finally {
    if (before === undefined) delete process.env.DEMO_MODE;
    else process.env.DEMO_MODE = before;
  }
  assert.equal(one<{ active: number }>(ctx.db, `SELECT active FROM users WHERE id = ?`, crew.user.id)!.active, 1);
});

test("owner access stays with owners: office can't turn off an owner, promote itself, or hand out margins", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  assert.equal((await send(ctx, "PATCH", `/users/${owner.user.id}`, dawn.token, { active: false })).status, 403, "dispatcher can't lock the owner out");
  assert.equal((await send(ctx, "GET", "/auth/me", owner.token)).status, 200);
  // Even with the company-settings permission, a dispatcher can't make owners or grant margins.
  assert.equal((await send(ctx, "PATCH", `/team/${dawn.user.id}`, owner.token, { permissions: { update_company: true } })).status, 200);
  assert.equal((await send(ctx, "PATCH", `/team/${dawn.user.id}`, dawn.token, { role: "owner" })).status, 403);
  assert.equal((await send(ctx, "PATCH", `/team/${IDS.justin}`, dawn.token, { permissions: { see_margins: true } })).status, 403);
  assert.equal((await send(ctx, "PATCH", `/team/${owner.user.id}`, dawn.token, { role: "crew_member" })).status, 403);
  assert.equal((await send(ctx, "PATCH", `/team/${IDS.justin}`, dawn.token, { permissions: { see_prices: true, bogus: true } })).status, 200);
  // The last owner can't be demoted or switched off.
  const owners = Number(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM users WHERE company_id = ? AND role = 'owner' AND active = 1`, IDS.company)!.n);
  if (owners === 1) {
    assert.equal((await send(ctx, "PATCH", `/team/${owner.user.id}`, owner.token, { role: "dispatcher" })).status, 409);
  }
});
