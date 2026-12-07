import assert from "node:assert/strict";
import test from "node:test";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;

async function setSwitches(ctx: Ctx, ownerToken: string, userId: string, changes: Record<string, boolean>) {
  const team = (await (await ctx.app.request("/team", { headers: auth(ownerToken) })).json()) as { members: { id: string; permissions: Record<string, boolean> }[] };
  const member = team.members.find((item) => item.id === userId);
  assert.ok(member);
  const response = await ctx.app.request(`/team/${userId}`, { method: "PATCH", headers: auth(ownerToken), body: JSON.stringify({ permissions: { ...member.permissions, ...changes } }) });
  assert.equal(response.status, 200);
}

test("Home: office only; dollars only with prices; revenue only with cost access", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, "rickmauro1@hotmail.com");
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const crew = await ctx.app.request("/home", { headers: auth(adam.token) });
  assert.equal(crew.status, 403);
  const own = (await (await ctx.app.request("/home", { headers: auth(owner.token) })).json()) as { cards: { estimates: { count: number; amount?: number }; jobs: { count: number; amount?: number }; invoices: { count: number } | null }; activity: unknown[]; canSeeRevenue: boolean };
  assert.equal(typeof own.cards.estimates.count, "number");
  assert.equal(typeof own.cards.estimates.amount, "number");
  assert.ok(own.cards.invoices);
  assert.equal(own.canSeeRevenue, true);
  assert.ok(Array.isArray(own.activity));
  await setSwitches(ctx, owner.token, dawn.user.id, { see_prices: false });
  const office = (await (await ctx.app.request("/home", { headers: auth(dawn.token) })).json()) as { cards: { estimates: { amount?: number }; jobs: { amount?: number }; invoices: unknown }; monthToDate: { money: boolean }[] | null; canSeeRevenue: boolean };
  assert.equal(office.cards.estimates.amount, undefined);
  assert.equal(office.cards.jobs.amount, undefined);
  assert.equal(office.cards.invoices, null);
  assert.equal(office.canSeeRevenue, false);
  if (office.monthToDate) assert.equal(office.monthToDate.some((kpi) => kpi.money), false);
});

test("Global search: office gets customers/jobs/estimates/invoices; field techs only their own jobs, no customers or invoices", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const office = (await (await ctx.app.request("/search?q=sample", { headers: auth(dawn.token) })).json()) as { customers: unknown[]; jobs: unknown[]; invoices: unknown[] };
  assert.ok(office.customers.length > 0);
  const short = (await (await ctx.app.request("/search?q=a", { headers: auth(dawn.token) })).json()) as { customers: unknown[] };
  assert.equal(short.customers.length, 0);
  const field = (await (await ctx.app.request("/search?q=jordan", { headers: auth(adam.token) })).json()) as { customers: unknown[]; jobs: { id: string }[]; invoices: unknown[] };
  assert.equal(field.customers.length, 0);
  assert.equal(field.invoices.length, 0);
  const mine = (await (await ctx.app.request("/jobs?mine=1", { headers: auth(adam.token) })).json()) as { jobs: { id: string }[] };
  const mineIds = new Set(mine.jobs.map((job) => job.id));
  for (const job of field.jobs) assert.equal(mineIds.has(job.id), true);
  assert.equal(ctx.ghl.messages.length, 0);
});

test("Create customer: full HCP-style form, validation, permission, and the detail tabs", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const denied = await ctx.app.request("/customers", { method: "POST", headers: auth(adam.token), body: JSON.stringify({ firstName: "No" }) });
  assert.equal(denied.status, 403);
  const missing = await ctx.app.request("/customers", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ lastName: "Nobody" }) });
  assert.equal(missing.status, 400);
  const badType = await ctx.app.request("/customers", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ firstName: "A", customerType: "alien" }) });
  assert.equal(badType.status, 400);
  const made = await ctx.app.request("/customers", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Casey", lastName: "Builder", companyName: "Builder Co", customerType: "business", phone: "850-555-0101", altPhone: "(850) 555-0102", email: "casey@example.com", address1: "1 Test St", city: "Pensacola", state: "FL", postalCode: "32503", tags: "vip, garage, vip", leadSource: "Referral", referredBy: "Pat", notes: "Gate code at office", doNotService: false, smsOptedOut: true, emailOptedOut: false }),
  });
  assert.equal(made.status, 201);
  const { customer } = (await made.json()) as { customer: { id: string } };
  const detail = (await (await ctx.app.request(`/customers/${customer.id}`, { headers: auth(dawn.token) })).json()) as {
    customer: { companyName: string; customerType: string; altPhone: string; tags: string[]; leadSource: string; referredBy: string; notes: string; doNotService: boolean; smsOptedOut: boolean };
    invoices: unknown[]; jobNotes: unknown[]; attachments: unknown[]; summary: { lifetimeValue: number } | null;
  };
  assert.equal(detail.customer.companyName, "Builder Co");
  assert.equal(detail.customer.customerType, "business");
  assert.deepEqual(detail.customer.tags, ["vip", "garage"]);
  assert.equal(detail.customer.referredBy, "Pat");
  assert.equal(detail.customer.smsOptedOut, true);
  assert.ok(detail.customer.altPhone);
  assert.deepEqual(detail.invoices, []);
  assert.ok(detail.summary);
  const edit = await ctx.app.request(`/customers/${customer.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ doNotService: true, notes: "Updated", tags: [] }) });
  assert.equal(edit.status, 200);
  const after = (await (await ctx.app.request(`/customers/${customer.id}`, { headers: auth(dawn.token) })).json()) as { customer: { doNotService: boolean; notes: string; tags: string[] } };
  assert.equal(after.customer.doNotService, true);
  assert.equal(after.customer.notes, "Updated");
  assert.deepEqual(after.customer.tags, []);
  assert.equal(ctx.ghl.messages.length, 0);
});
