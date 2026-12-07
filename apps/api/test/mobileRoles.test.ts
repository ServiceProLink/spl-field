import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import { auth, createContext, login } from "./helpers";

// Dec 2026: the phone app gains office tools by role (HCP-style). These pin the server-side rules the app relies on.

const DAWN = "dmenke2222@gmail.com"; // dispatcher
const RICK = "lukekeenum@gmail.com"; // Adam, crew lead (installer)

test("installers can't run lead automations or create test leads (office only)", async () => {
  const ctx = createContext();
  const rick = await login(ctx.app, RICK);
  const run = await ctx.app.request("/automations/run", { method: "POST", headers: auth(rick.token) });
  assert.equal(run.status, 403);
  const sample = await ctx.app.request("/integrations/webhook/test", { method: "POST", headers: auth(rick.token) });
  assert.equal(sample.status, 403);
  const dawn = await login(ctx.app, DAWN);
  const officeRun = await ctx.app.request("/automations/run", { method: "POST", headers: auth(dawn.token) });
  assert.equal(officeRun.status, 200);
});

test("calendar: installers see only their own crew's / assigned work; the office sees everything", async () => {
  const ctx = createContext();
  const rick = await login(ctx.app, RICK);
  const dawn = await login(ctx.app, DAWN);
  type Cal = { jobs: { id: string; assigneeUserId: string | null }[]; estimates: { assigneeUserId: string | null }[]; events: { assigneeUserId: string | null }[] };
  const office = (await (await ctx.app.request("/calendar", { headers: auth(dawn.token) })).json()) as Cal;
  const crew = (await (await ctx.app.request("/calendar", { headers: auth(rick.token) })).json()) as Cal;
  assert.ok(office.jobs.length > 0);
  // Put one job on another crew-less, unassigned slot and confirm it disappears for the installer.
  const other = office.jobs.find((job) => {
    const row = one<{ crew_id: string | null; assignee_user_id: string | null }>(ctx.db, `SELECT crew_id, assignee_user_id FROM jobs WHERE id = ?`, job.id);
    return row && row.assignee_user_id !== rick.user.id && (!row.crew_id || !rick.user.crewIds.includes(row.crew_id));
  });
  for (const job of crew.jobs) {
    const row = one<{ crew_id: string | null; assignee_user_id: string | null }>(ctx.db, `SELECT crew_id, assignee_user_id FROM jobs WHERE id = ?`, job.id);
    assert.ok(row && (row.assignee_user_id === rick.user.id || (row.crew_id !== null && rick.user.crewIds.includes(row.crew_id))), "installer saw a job that isn't theirs");
  }
  for (const estimate of crew.estimates) assert.equal(estimate.assigneeUserId, rick.user.id);
  for (const event of crew.events) assert.equal(event.assigneeUserId, rick.user.id);
  assert.ok(other, "seed has at least one job that is not the installer's");
  assert.ok(!crew.jobs.some((job) => job.id === other!.id));
  assert.ok(crew.jobs.length <= office.jobs.length);
});

test("phone office flow: dispatcher creates, prices, previews, sends and marks an estimate won; installer is blocked at every step", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const rick = await login(ctx.app, RICK);

  const blockedCreate = await ctx.app.request("/estimates", { method: "POST", headers: auth(rick.token), body: JSON.stringify({ firstName: "Zebulon", lastName: "Quintrell" }) });
  assert.equal(blockedCreate.status, 403);

  const created = await ctx.app.request("/estimates", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Zebulon", lastName: "Quintrell", phone: "+18505550199", email: "zq@example.com", address1: "1 Sample St", city: "Gulf Breeze", state: "FL", postalCode: "32563", summary: "Garage floor" }),
  });
  assert.equal(created.status, 201);
  const estimate = ((await created.json()) as { estimate: { id: string; options: { id: string }[] } }).estimate;

  const book = (await (await ctx.app.request("/price-book", { headers: auth(dawn.token) })).json()) as { services: { id: string; name: string; unitPrice: number; unitCost?: number }[] };
  assert.ok(book.services.length > 0);
  assert.equal(book.services[0]?.unitCost, undefined, "dispatcher without see_margins must not get unit cost");
  const item = book.services[0]!;

  const saved = await ctx.app.request(`/estimates/${estimate.id}`, {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ optionId: estimate.options[0]!.id, lines: [{ itemId: item.id, name: item.name, qty: 400, unitPrice: item.unitPrice }] }),
  });
  assert.equal(saved.status, 200);
  const savedBody = (await saved.json()) as { estimate: { total: number; cost?: number; profit?: number } };
  assert.ok(savedBody.estimate.total > 0);
  assert.equal(savedBody.estimate.cost, undefined, "cost is scrubbed for a dispatcher");
  assert.equal(savedBody.estimate.profit, undefined, "profit is scrubbed for a dispatcher");

  assert.equal((await ctx.app.request(`/estimates/${estimate.id}/send-preview`, { headers: auth(rick.token) })).status, 403);
  const preview = await ctx.app.request(`/estimates/${estimate.id}/send-preview`, { headers: auth(dawn.token) });
  assert.equal(preview.status, 200);

  assert.equal((await ctx.app.request(`/estimates/${estimate.id}/send`, { method: "POST", headers: auth(rick.token), body: "{}" })).status, 403);
  const sent = await ctx.app.request(`/estimates/${estimate.id}/send`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ email: true, text: true }) });
  assert.equal(sent.status, 200);
  const sentBody = (await sent.json()) as { estimate: { status: string }; outbound: string };
  assert.equal(sentBody.estimate.status, "awaiting_approval");
  assert.equal(sentBody.outbound, "blocked", "tests never send real customer messages");

  assert.equal((await ctx.app.request(`/estimates/${estimate.id}/won`, { method: "POST", headers: auth(rick.token) })).status, 403);
  const won = await ctx.app.request(`/estimates/${estimate.id}/won`, { method: "POST", headers: auth(dawn.token) });
  assert.equal(won.status, 200);

  // Customers: office sees the new customer; the installer has no job with them, so they don't.
  const officeCustomers = (await (await ctx.app.request("/customers?q=Zebulon%20Quintrell", { headers: auth(dawn.token) })).json()) as { customers: { id: string }[] };
  assert.equal(officeCustomers.customers.length, 1);
  const crewCustomers = (await (await ctx.app.request("/customers?q=Zebulon%20Quintrell", { headers: auth(rick.token) })).json()) as { customers: { id: string }[] };
  assert.equal(crewCustomers.customers.length, 0);
});

test("/auth/me tells the phone which view to show (office flag is server-computed)", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const rick = await login(ctx.app, RICK);
  const me = async (token: string) => (await (await ctx.app.request("/auth/me", { headers: auth(token) })).json()) as { user: { role: string }; features: { office: boolean; finance: boolean } };
  const d = await me(dawn.token);
  assert.equal(d.user.role, "dispatcher");
  assert.equal(d.features.office, true);
  assert.equal(d.features.finance, false);
  const r = await me(rick.token);
  assert.equal(r.features.office, false);
});
