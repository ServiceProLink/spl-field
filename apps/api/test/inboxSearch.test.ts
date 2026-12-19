/**
 * Inbox search (Dec 19 2026): find a customer by name or phone even when they have never been texted,
 * start the first SMS on that thread, and never leak another company's customers.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;

async function req(ctx: Ctx, token: string, method: string, path: string, body?: unknown) {
  const res = await ctx.app.request(path, { method, headers: auth(token), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}
async function ok(ctx: Ctx, token: string, method: string, path: string, body?: unknown) {
  const r = await req(ctx, token, method, path, body);
  assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${r.text.slice(0, 300)}`);
  return r.data;
}

async function setup() {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const sb = (await signup.json()) as any;
  assert.equal(signup.status, 201, JSON.stringify(sb));
  const bea = { token: sb.token as string, companyId: sb.companyId as string };
  const gayle = (await ok(ctx, dawn.token, "POST", "/customers", { firstName: "Gayle", lastName: "Burton", phone: "(850) 516-0304" })).customer;
  const nophone = (await ok(ctx, dawn.token, "POST", "/customers", { firstName: "Nora", lastName: "Nophone" })).customer;
  const bayouGayle = (await ok(ctx, bea.token, "POST", "/customers", { firstName: "Gayle", lastName: "Bayou", phone: "(850) 516-0304" })).customer;
  return { ctx, dawn, adam, bea, gayle, nophone, bayouGayle };
}

test("inbox search finds a customer with no prior texts by name", async () => {
  const { ctx, dawn, gayle } = await setup();
  const blank = await ok(ctx, dawn.token, "GET", "/conversations");
  assert.ok(!blank.conversations.some((c: any) => c.customerId === gayle.id), "untexted customers stay off the default Inbox list");
  assert.deepEqual(blank.customers ?? [], []);

  const search = await ok(ctx, dawn.token, "GET", "/conversations?q=gayle");
  assert.ok(!search.conversations.some((c: any) => c.customerId === gayle.id));
  const hit = (search.customers as any[]).find((c) => c.customerId === gayle.id);
  assert.ok(hit, "Gayle should show up as a customer match");
  assert.equal(hit.customer.firstName, "Gayle");
  assert.equal(hit.customer.phone, "+18505160304");

  const thread = await ok(ctx, dawn.token, "GET", `/customers/${gayle.id}/conversation`);
  assert.equal(thread.customer.firstName, "Gayle");
  assert.equal(thread.customer.phone, "+18505160304");
  assert.equal(thread.messages.length, 0);
  assert.equal(thread.canSend, true);
});

test("inbox search matches formatted and unformatted phone numbers", async () => {
  const { ctx, dawn, gayle } = await setup();
  for (const q of ["8505160304", "(850) 516-0304", "850-516-0304", "+1 850 516 0304", "516-0304"]) {
    const search = await ok(ctx, dawn.token, "GET", `/conversations?q=${encodeURIComponent(q)}`);
    const ids = [...search.conversations.map((c: any) => c.customerId), ...(search.customers as any[]).map((c) => c.customerId)];
    assert.ok(ids.includes(gayle.id), `phone query ${q} should find Gayle`);
    assert.equal(search.startNumber, null, `known number ${q} should not offer a brand-new thread`);
  }
});

test("first text to a searched customer creates one normal thread without duplicates", async () => {
  const { ctx, dawn, gayle } = await setup();
  const first = await ok(ctx, dawn.token, "POST", `/customers/${gayle.id}/conversation/messages`, { body: "Hi Gayle, this is Fortress." });
  assert.equal(first.message.status, "sent");
  ctx.now.value = new Date(ctx.now.value.getTime() + 1000);
  const second = await ok(ctx, dawn.token, "POST", `/customers/${gayle.id}/conversation/messages`, { body: "Following up." });
  assert.equal(second.message.status, "sent");

  const inbox = await ok(ctx, dawn.token, "GET", "/conversations");
  const rows = inbox.conversations.filter((c: any) => c.customerId === gayle.id);
  assert.equal(rows.length, 1);
  assert.match(rows[0].lastMessage.body, /Following up/);

  const search = await ok(ctx, dawn.token, "GET", "/conversations?q=gayle");
  assert.equal(search.conversations.filter((c: any) => c.customerId === gayle.id).length, 1);
  assert.ok(!(search.customers as any[]).some((c) => c.customerId === gayle.id), "once texted, Gayle is a thread, not a start-new-text customer");

  const thread = await ok(ctx, dawn.token, "GET", `/customers/${gayle.id}/conversation`);
  assert.equal(thread.messages.filter((m: any) => m.direction === "outbound").length, 2);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM messages WHERE customer_id = ?`, gayle.id)!.n, 2);
});

test("inbox search never returns another company's customers", async () => {
  const { ctx, dawn, bea, gayle, bayouGayle } = await setup();
  const aSearch = await ok(ctx, dawn.token, "GET", "/conversations?q=gayle");
  const aIds = [...aSearch.conversations.map((c: any) => c.customerId), ...(aSearch.customers as any[]).map((c) => c.customerId)];
  assert.ok(aIds.includes(gayle.id));
  assert.ok(!aIds.includes(bayouGayle.id));

  const bSearch = await ok(ctx, bea.token, "GET", "/conversations?q=gayle");
  const bIds = [...bSearch.conversations.map((c: any) => c.customerId), ...(bSearch.customers as any[]).map((c) => c.customerId)];
  assert.ok(bIds.includes(bayouGayle.id));
  assert.ok(!bIds.includes(gayle.id));

  const phoneA = await ok(ctx, dawn.token, "GET", `/conversations?q=${encodeURIComponent("(850) 516-0304")}`);
  const phoneAIds = [...phoneA.conversations.map((c: any) => c.customerId), ...(phoneA.customers as any[]).map((c) => c.customerId)];
  assert.ok(phoneAIds.includes(gayle.id));
  assert.ok(!phoneAIds.includes(bayouGayle.id));

  assert.equal((await req(ctx, bea.token, "GET", `/customers/${gayle.id}/conversation`)).status, 404);
  assert.equal((await req(ctx, dawn.token, "GET", `/customers/${bayouGayle.id}/conversation`)).status, 404);
  assert.equal((await req(ctx, bea.token, "POST", `/customers/${gayle.id}/conversation/messages`, { body: "hi" })).status, 404);
});

test("a full unknown number can start a text, reuses the customer, and stays in-company", async () => {
  const { ctx, dawn, bea } = await setup();
  const unknown = await ok(ctx, dawn.token, "GET", `/conversations?q=${encodeURIComponent("850-555-0198")}`);
  assert.equal(unknown.conversations.length, 0);
  assert.equal((unknown.customers as any[]).length, 0);
  assert.equal(unknown.startNumber.phone, "+18505550198");

  const started = await ok(ctx, dawn.token, "POST", "/conversations/start", { phone: "(850) 555-0198" });
  assert.equal(started.created, true);
  const again = await ok(ctx, dawn.token, "POST", "/conversations/start", { phone: "+1 850 555 0198" });
  assert.equal(again.created, false);
  assert.equal(again.customerId, started.customerId);

  const sent = await ok(ctx, dawn.token, "POST", `/customers/${started.customerId}/conversation/messages`, { body: "Hello from the shop." });
  assert.equal(sent.message.status, "sent");
  const inbox = await ok(ctx, dawn.token, "GET", "/conversations");
  assert.equal(inbox.conversations.filter((c: any) => c.customerId === started.customerId).length, 1);

  const bStart = await ok(ctx, bea.token, "POST", "/conversations/start", { phone: "8505550198" });
  assert.notEqual(bStart.customerId, started.customerId);
  assert.equal((await req(ctx, bea.token, "GET", `/customers/${started.customerId}/conversation`)).status, 404);

  const partial = await ok(ctx, dawn.token, "GET", "/conversations?q=555-01");
  assert.equal(partial.startNumber, null);
});

test("customer with no phone is searchable and the thread says so", async () => {
  const { ctx, dawn, nophone } = await setup();
  const search = await ok(ctx, dawn.token, "GET", "/conversations?q=nophone");
  const hit = (search.customers as any[]).find((c) => c.customerId === nophone.id);
  assert.ok(hit);
  assert.equal(hit.customer.phone, null);
  const thread = await ok(ctx, dawn.token, "GET", `/customers/${nophone.id}/conversation`);
  assert.equal(thread.canSend, false);
  assert.match(String(thread.blocked), /No phone number on file/);
  const send = await req(ctx, dawn.token, "POST", `/customers/${nophone.id}/conversation/messages`, { body: "Hi" });
  assert.equal(send.status, 409);
});

test("field techs only find untexted customers on their own jobs", async () => {
  const { ctx, dawn, adam, gayle } = await setup();
  const office = await ok(ctx, dawn.token, "GET", "/conversations?q=gayle");
  assert.ok((office.customers as any[]).some((c) => c.customerId === gayle.id));
  const field = await ok(ctx, adam.token, "GET", "/conversations?q=gayle");
  assert.ok(!(field.customers as any[]).some((c) => c.customerId === gayle.id));
  assert.equal(field.startNumber, null);
  assert.equal((await req(ctx, adam.token, "POST", "/conversations/start", { phone: "8505550197" })).status, 403);
});
