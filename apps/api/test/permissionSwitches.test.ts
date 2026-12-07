import assert from "node:assert/strict";
import test from "node:test";
import { defaultMobilePermissions, type Role } from "@serviceprolink/shared";
import { defaultPermissions, PERMISSIONS } from "../src/services/office";
import { auth, createContext, login } from "./helpers";

// Dec 6, 2026: Michael's role decisions (HCP model) and the per-person switches, enforced by the API.
const OWNER = "rickmauro1@hotmail.com";
const DAWN = "dmenke2222@gmail.com"; // dispatcher
const ADAM = "lukekeenum@gmail.com"; // crew lead (installer)

type Ctx = ReturnType<typeof createContext>;
async function setSwitches(ctx: Ctx, ownerToken: string, userId: string, changes: Record<string, boolean>) {
  const team = (await (await ctx.app.request("/team", { headers: auth(ownerToken) })).json()) as { members: { id: string; permissions: Record<string, boolean> }[] };
  const member = team.members.find((item) => item.id === userId);
  assert.ok(member);
  const response = await ctx.app.request(`/team/${userId}`, { method: "PATCH", headers: auth(ownerToken), body: JSON.stringify({ permissions: { ...member.permissions, ...changes } }) });
  assert.equal(response.status, 200);
}

test("defaults match Michael's answers, and the phone's copy matches the API", () => {
  const d = defaultPermissions("dispatcher");
  assert.equal(d.see_margins, false, "cost/profit only for people he turns it on for");
  assert.equal(d.update_company, true, "dispatchers can edit company settings");
  assert.equal(d.manage_price_book, true);
  assert.equal(d.see_all_estimates, true);
  const crew = defaultPermissions("crew_member");
  for (const key of ["see_prices", "see_contact", "chat_customers", "see_full_schedule"] as const) assert.equal(crew[key], true, key);
  for (const key of ["see_margins", "update_company", "edit_customers", "see_all_estimates"] as const) assert.equal(crew[key], false, key);
  for (const role of ["owner", "dispatcher", "crew_lead", "crew_member"] as Role[]) {
    const api = defaultPermissions(role);
    const phone = defaultMobilePermissions(role);
    for (const key of PERMISSIONS) assert.equal(phone[key], api[key], `${role}.${key}`);
  }
});

test("team list, GoHighLevel settings and payment settings are office only", async () => {
  const ctx = createContext();
  const adam = await login(ctx.app, ADAM);
  const dawn = await login(ctx.app, DAWN);
  for (const path of ["/team", "/settings", "/settings/payments"]) {
    assert.equal((await ctx.app.request(path, { headers: auth(adam.token) })).status, 403, path);
    assert.equal((await ctx.app.request(path, { headers: auth(dawn.token) })).status, 200, path);
  }
});

test("/auth/me returns the person's effective switches", async () => {
  const ctx = createContext();
  const adam = await login(ctx.app, ADAM);
  const me = (await (await ctx.app.request("/auth/me", { headers: auth(adam.token) })).json()) as { permissions: Record<string, boolean> };
  assert.equal(me.permissions.see_prices, true);
  assert.equal(me.permissions.see_margins, false);
});

test("prices switch: on by default for installers; off hides prices everywhere and the price book (signatures are not gated)", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  const jobs = (await (await ctx.app.request("/jobs?mine=1", { headers: auth(adam.token) })).json()) as { jobs: { id: string }[] };
  const jobId = jobs.jobs[0]!.id;
  const before = (await (await ctx.app.request(`/jobs/${jobId}`, { headers: auth(adam.token) })).json()) as { job: Record<string, unknown> };
  assert.ok("monetaryValue" in before.job);
  assert.equal((await ctx.app.request("/price-book", { headers: auth(adam.token) })).status, 200);

  await setSwitches(ctx, owner.token, adam.user.id, { see_prices: false });
  const after = (await (await ctx.app.request(`/jobs/${jobId}`, { headers: auth(adam.token) })).json()) as { job: Record<string, unknown> & { checklist?: { total: number }; lines?: Record<string, unknown>[] } };
  assert.ok(!("monetaryValue" in after.job));
  for (const line of after.job.lines ?? []) {
    assert.ok(!("unitPrice" in line));
    assert.ok(!("total" in line));
  }
  if (before.job.checklist) assert.deepEqual(after.job.checklist, before.job.checklist, "checklist counts are not prices");
  const calendar = (await (await ctx.app.request("/calendar", { headers: auth(adam.token) })).json()) as { jobs: Record<string, unknown>[] };
  for (const job of calendar.jobs) assert.ok(!("amount" in job));
  assert.equal((await ctx.app.request("/price-book", { headers: auth(adam.token) })).status, 403);
  const sign = await ctx.app.request(`/jobs/${jobId}/signature`, { method: "POST", headers: auth(adam.token), body: JSON.stringify({ signerName: "Sam Sample", strokes: [{ points: [{ x: 1, y: 1 }, { x: 20, y: 20 }] }] }) });
  // Dec 6: Fortress doesn't collect signatures; the old endpoint is no longer tied to the prices switch.
  assert.equal(sign.status, 201);
});

test("prices switch off: line items and price fields can't be rewritten blind", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const jobId = ((await (await ctx.app.request("/jobs", { headers: auth(dawn.token) })).json()) as { jobs: { id: string }[] }).jobs[0]!.id;
  const estimateId = ((await (await ctx.app.request("/estimates", { headers: auth(dawn.token) })).json()) as { estimates: { id: string }[] }).estimates[0]!.id;
  assert.notEqual((await ctx.app.request(`/jobs/${jobId}/lines`, { method: "PUT", headers: auth(dawn.token), body: JSON.stringify({ lines: [] }) })).status, 403);
  await setSwitches(ctx, owner.token, dawn.user.id, { see_prices: false });
  assert.equal((await ctx.app.request(`/jobs/${jobId}/lines`, { method: "PUT", headers: auth(dawn.token), body: JSON.stringify({ lines: [] }) })).status, 403);
  assert.equal((await ctx.app.request(`/estimates/${estimateId}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ lines: [] }) })).status, 403);
  assert.equal((await ctx.app.request(`/estimates/${estimateId}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ discountAmount: 50 }) })).status, 403);
  // Non-price edits (summary, schedule) still work.
  assert.equal((await ctx.app.request(`/estimates/${estimateId}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ summary: "Smoke test summary" }) })).status, 200);
});

test("contact switch off: customer phone and email come back empty", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  await setSwitches(ctx, owner.token, adam.user.id, { see_contact: false });
  const jobs = (await (await ctx.app.request("/jobs?mine=1", { headers: auth(adam.token) })).json()) as { jobs: { customer: { phone: string | null; email: string | null; firstName: string } }[] };
  assert.ok(jobs.jobs.length > 0);
  for (const job of jobs.jobs) {
    assert.equal(job.customer.phone, null);
    assert.equal(job.customer.email, null);
    assert.ok(job.customer.firstName);
  }
  const calendar = (await (await ctx.app.request("/calendar", { headers: auth(adam.token) })).json()) as { jobs: { phone: string | null }[] };
  for (const job of calendar.jobs) assert.equal(job.phone, null);
});

test("chat switch off blocks reading and sending job messages", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  const jobId = ((await (await ctx.app.request("/jobs?mine=1", { headers: auth(adam.token) })).json()) as { jobs: { id: string }[] }).jobs[0]!.id;
  assert.equal((await ctx.app.request(`/jobs/${jobId}/messages`, { headers: auth(adam.token) })).status, 200);
  await setSwitches(ctx, owner.token, adam.user.id, { chat_customers: false });
  assert.equal((await ctx.app.request(`/jobs/${jobId}/messages`, { headers: auth(adam.token) })).status, 403);
  assert.equal((await ctx.app.request(`/jobs/${jobId}/messages`, { method: "POST", headers: auth(adam.token), body: JSON.stringify({ body: "On the way" }) })).status, 403);
});

test("full schedule switch off: installer only gets today's jobs (company time zone) and anything in progress", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  type J = { jobs: { id: string; scheduledStart: string | null; status: string }[] };
  const full = (await (await ctx.app.request("/jobs?mine=1", { headers: auth(adam.token) })).json()) as J;
  await setSwitches(ctx, owner.token, adam.user.id, { see_full_schedule: false });
  const limited = (await (await ctx.app.request("/jobs?mine=1", { headers: auth(adam.token) })).json()) as J;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(ctx.now.value);
  for (const job of limited.jobs) {
    const day = job.scheduledStart ? new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date(job.scheduledStart)) : null;
    assert.ok(job.status === "en_route" || job.status === "in_progress" || day === today, `${job.id} ${job.scheduledStart} ${job.status}`);
  }
  assert.ok(limited.jobs.length < full.jobs.length, "seed has jobs on other days");
  // A direct link to a job outside today doesn't open either.
  const hidden = full.jobs.find((job) => !limited.jobs.some((item) => item.id === job.id));
  assert.ok(hidden);
  assert.equal((await ctx.app.request(`/jobs/${hidden.id}`, { headers: auth(adam.token) })).status, 404);
  assert.equal((await ctx.app.request(`/jobs/${limited.jobs[0]!.id}`, { headers: auth(adam.token) })).status, 200);
  // The office always sees the whole schedule.
  const dawn = await login(ctx.app, DAWN);
  await setSwitches(ctx, owner.token, dawn.user.id, { see_full_schedule: false });
  const office = (await (await ctx.app.request("/jobs", { headers: auth(dawn.token) })).json()) as J;
  assert.ok(office.jobs.length >= full.jobs.length);
});

test("customer list switch: office edits customers; installers can't unless it's turned on, then they see every customer", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const all = (await (await ctx.app.request("/customers", { headers: auth(dawn.token) })).json()) as { customers: { id: string; firstName: string }[] };
  const target = all.customers[0]!;
  assert.equal((await ctx.app.request(`/customers/${target.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ firstName: target.firstName }) })).status, 200);
  assert.equal((await ctx.app.request(`/customers/${target.id}`, { method: "PATCH", headers: auth(adam.token), body: JSON.stringify({ firstName: target.firstName }) })).status, 403);
  const own = (await (await ctx.app.request("/customers", { headers: auth(adam.token) })).json()) as { customers: unknown[] };
  assert.ok(own.customers.length < all.customers.length);
  await setSwitches(ctx, owner.token, adam.user.id, { edit_customers: true });
  const now = (await (await ctx.app.request("/customers", { headers: auth(adam.token) })).json()) as { customers: unknown[] };
  assert.equal(now.customers.length, all.customers.length);
  assert.equal((await ctx.app.request(`/customers/${target.id}`, { method: "PATCH", headers: auth(adam.token), body: JSON.stringify({ firstName: target.firstName }) })).status, 200);
});

test("add/edit switch off stops a dispatcher creating or editing estimates and jobs", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  await setSwitches(ctx, owner.token, dawn.user.id, { add_edit_jobs: false });
  assert.equal((await ctx.app.request("/estimates", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ firstName: "Nope" }) })).status, 403);
  const est = ((await (await ctx.app.request("/estimates", { headers: auth(dawn.token) })).json()) as { estimates: { id: string }[] }).estimates[0]!;
  assert.equal((await ctx.app.request(`/estimates/${est.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ summary: "x" }) })).status, 403);
  const job = ((await (await ctx.app.request("/jobs", { headers: auth(dawn.token) })).json()) as { jobs: { id: string }[] }).jobs[0]!;
  assert.equal((await ctx.app.request(`/jobs/${job.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ title: "x" }) })).status, 403);
});

test("margins: off for dispatchers by default; on only when the owner turns it on for that person", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const est = ((await (await ctx.app.request("/estimates", { headers: auth(dawn.token) })).json()) as { estimates: Record<string, unknown>[] }).estimates[0]!;
  assert.ok(!("cost" in est) && !("profit" in est));
  // A dispatcher can't hand margins to themselves.
  const self = await ctx.app.request(`/team/${dawn.user.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ permissions: { see_margins: true } }) });
  assert.equal(self.status, 403);
  await setSwitches(ctx, owner.token, dawn.user.id, { see_margins: true });
  const after = ((await (await ctx.app.request("/estimates", { headers: auth(dawn.token) })).json()) as { estimates: Record<string, unknown>[] }).estimates[0]!;
  assert.ok("cost" in after && "profit" in after);
  const ownerView = ((await (await ctx.app.request("/estimates", { headers: auth(owner.token) })).json()) as { estimates: Record<string, unknown>[] }).estimates[0]!;
  assert.ok("profit" in ownerView, "owner always sees profit");
});

test("dispatchers can edit company settings and the price book by default", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const company = await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({}) });
  assert.notEqual(company.status, 403);
  const book = (await (await ctx.app.request("/price-book", { headers: auth(dawn.token) })).json()) as { canManage: boolean };
  assert.equal(book.canManage, true);
});

test("see all estimates (sales estimators): installer sees only their own until it's turned on", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const total = ((await (await ctx.app.request("/estimates", { headers: auth(dawn.token) })).json()) as { estimates: unknown[] }).estimates.length;
  const own = ((await (await ctx.app.request("/estimates", { headers: auth(adam.token) })).json()) as { estimates: unknown[] }).estimates.length;
  assert.ok(own < total);
  await setSwitches(ctx, owner.token, adam.user.id, { see_all_estimates: true });
  const now = ((await (await ctx.app.request("/estimates", { headers: auth(adam.token) })).json()) as { estimates: unknown[] }).estimates.length;
  assert.equal(now, total);
});
