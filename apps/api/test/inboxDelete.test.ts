/**
 * Inbox delete thread (Dec 19 2026): remove one customer's texts from SPL Field only.
 * Customer, jobs, and estimates stay. Another company cannot delete the thread. A later SMS starts a fresh thread.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { one, run } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createContext, login, postWebhook } from "./helpers";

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
  await ok(ctx, bea.token, "PUT", "/settings/ghl-connection", { locationId: "locBayouEpoxy01", token: "fake-test-value-not-a-real-provider-token", fromNumber: "(904) 555-0100", outboundEnabled: true });
  const unassigned = (await ok(ctx, dawn.token, "POST", "/jobs", { firstName: "Una", lastName: "Signed", phone: "(850) 555-0171", ghlContactId: "contact_una", address1: "1 Fort St", city: "Pensacola", state: "FL", title: "Garage floor" })).job;
  run(ctx.db, `UPDATE jobs SET crew_id = NULL, assignee_user_id = NULL WHERE id = ?`, unassigned.id);
  run(ctx.db, `DELETE FROM job_assignees WHERE job_id = ?`, unassigned.id);
  const adamJob = (await ok(ctx, dawn.token, "POST", "/jobs", { firstName: "Ada", lastName: "Mine", phone: "(850) 555-0172", ghlContactId: "contact_ada", address1: "2 Fort St", city: "Pensacola", state: "FL", title: "Patio", assigneeUserIds: [IDS.adam] })).job;
  run(ctx.db, `UPDATE jobs SET crew_id = NULL WHERE id IN (?, ?)`, unassigned.id, adamJob.id);
  const bJob = (await ok(ctx, bea.token, "POST", "/jobs", { firstName: "Yara", lastName: "Bayou", phone: "(850) 555-0171", ghlContactId: "contact_yara", address1: "8 Bayou Rd", city: "Jacksonville", state: "FL", title: "Patio floor" })).job;
  return { ctx, dawn, adam, bea, unassigned, adamJob, bJob };
}

const customerOf = (ctx: Ctx, jobId: string) => one<{ customer_id: string }>(ctx.db, `SELECT customer_id FROM jobs WHERE id = ?`, jobId)!.customer_id;

test("deleting a thread removes its messages, updates unread counts, and keeps the customer and job", async () => {
  const { ctx, dawn, unassigned } = await setup();
  const una = customerOf(ctx, unassigned.id);
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/simulate-reply`, { body: "First" });
  ctx.now.value = new Date(ctx.now.value.getTime() + 1000);
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/simulate-reply`, { body: "Second" });
  run(ctx.db, `INSERT INTO outbox_messages (id, company_id, estimate_id, channel, to_address, subject, body, html, attachment_name, status, reason, job_id, created_at) VALUES ('out_del1', ?, NULL, 'text', '+18505550171', NULL, 'Your invoice is ready', NULL, NULL, 'sent', NULL, ?, ?)`, IDS.company, unassigned.id, new Date(ctx.now.value.getTime() - 60_000).toISOString());

  const before = await ok(ctx, dawn.token, "GET", "/conversations?filter=unread");
  const unreadRow = before.conversations.find((c: any) => c.customerId === una);
  assert.equal(unreadRow.unread, 2);
  assert.ok(before.unreadTotal >= 2);

  const deleted = await ok(ctx, dawn.token, "DELETE", `/customers/${una}/conversation`);
  assert.equal(deleted.ok, true);
  assert.equal(deleted.customerId, una);

  const inbox = await ok(ctx, dawn.token, "GET", "/conversations");
  assert.ok(!inbox.conversations.some((c: any) => c.customerId === una), "deleted thread leaves the Inbox list");
  assert.equal(inbox.unreadTotal, before.unreadTotal - 2);
  assert.equal(deleted.unreadTotal, inbox.unreadTotal);

  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM messages WHERE customer_id = ?`, una)!.n, 0);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM customer_reads WHERE customer_id = ?`, una)!.n, 0);
  const thread = await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation`);
  assert.equal(thread.customer.id, una);
  assert.equal(thread.messages.length, 0, "old texts and Outbox copies stay off the cleared thread");
  assert.ok(one(ctx.db, `SELECT id FROM customers WHERE id = ?`, una), "customer record stays");
  assert.ok(one(ctx.db, `SELECT id FROM jobs WHERE id = ?`, unassigned.id), "job stays");
  assert.equal(one<{ body: string }>(ctx.db, `SELECT body FROM outbox_messages WHERE id = 'out_del1'`)!.body, "Your invoice is ready");
  const customer = await ok(ctx, dawn.token, "GET", `/customers/${una}`);
  assert.equal(customer.customer.firstName, "Una");
});

test("another company cannot delete a thread, and a field tech cannot delete a customer they cannot see", async () => {
  const { ctx, dawn, adam, bea, unassigned, adamJob, bJob } = await setup();
  const una = customerOf(ctx, unassigned.id);
  const ada = customerOf(ctx, adamJob.id);
  const yara = customerOf(ctx, bJob.id);
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/simulate-reply`, { body: "Fortress reply" });
  await ok(ctx, dawn.token, "POST", `/customers/${ada}/conversation/simulate-reply`, { body: "Adam customer" });
  await ok(ctx, bea.token, "POST", `/customers/${yara}/conversation/simulate-reply`, { body: "Bayou reply" });

  assert.equal((await req(ctx, bea.token, "DELETE", `/customers/${una}/conversation`)).status, 404);
  assert.equal((await req(ctx, dawn.token, "DELETE", `/customers/${yara}/conversation`)).status, 404);
  assert.equal((await req(ctx, adam.token, "DELETE", `/customers/${una}/conversation`)).status, 404);
  assert.equal((await ctx.app.request(`/customers/${una}/conversation`, { method: "DELETE" })).status, 401);

  const stillThere = await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation`);
  assert.ok(stillThere.messages.some((m: any) => m.body === "Fortress reply"));
  const bInbox = await ok(ctx, bea.token, "GET", "/conversations");
  assert.ok(bInbox.conversations.some((c: any) => c.customerId === yara));

  run(ctx.db, `UPDATE users SET permissions_json = ? WHERE id = ?`, JSON.stringify({ chat_customers: false }), IDS.adam);
  const adamAgain = await login(ctx.app, "lukekeenum@gmail.com");
  assert.equal((await req(ctx, adamAgain.token, "DELETE", `/customers/${ada}/conversation`)).status, 403);
});

test("after delete, a retried old webhook stays gone and a new inbound or outbound starts a clean thread", async () => {
  const { ctx, dawn, unassigned } = await setup();
  const una = customerOf(ctx, unassigned.id);
  const first = await (await postWebhook(ctx.app, { type: "InboundMessage", locationId: FORTRESS_GHL.locationId, contactId: "contact_una", message: { id: "ghl_del_old", body: "Old question" } })).json() as any;
  assert.equal(first.customerId, una);
  await ok(ctx, dawn.token, "DELETE", `/customers/${una}/conversation`);

  const retry = await (await postWebhook(ctx.app, { type: "InboundMessage", locationId: FORTRESS_GHL.locationId, contactId: "contact_una", message: { id: "ghl_del_old", body: "Old question" } })).json() as any;
  assert.equal(retry.duplicate, true);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM messages WHERE customer_id = ?`, una)!.n, 0);

  ctx.now.value = new Date(ctx.now.value.getTime() + 60_000);
  const inbound = await (await postWebhook(ctx.app, { type: "InboundMessage", locationId: FORTRESS_GHL.locationId, contactId: "contact_una", message: { id: "ghl_del_new", body: "New question" } })).json() as any;
  assert.equal(inbound.action, "inbound_message");
  assert.equal(inbound.duplicate, false);
  const inbox = await ok(ctx, dawn.token, "GET", "/conversations");
  const row = inbox.conversations.find((c: any) => c.customerId === una);
  assert.ok(row);
  assert.equal(row.lastMessage.body, "New question");
  assert.equal(row.unread, 1);
  const afterInbound = await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation`);
  assert.deepEqual(afterInbound.messages.map((m: any) => m.body), ["New question"]);

  await ok(ctx, dawn.token, "DELETE", `/customers/${una}/conversation`);
  ctx.now.value = new Date(ctx.now.value.getTime() + 60_000);
  const sent = await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/messages`, { body: "Starting over." });
  assert.equal(sent.message.status, "sent");
  const afterSend = await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation`);
  assert.equal(afterSend.messages.length, 1);
  assert.match(afterSend.messages[0].body, /Starting over/);
  assert.ok(!afterSend.messages.some((m: any) => m.body === "Old question" || m.body === "New question"));
});

test("clearing Inbox search is a client action: GET /conversations without q returns every thread", async () => {
  const { ctx, dawn, unassigned, adamJob } = await setup();
  const una = customerOf(ctx, unassigned.id);
  const ada = customerOf(ctx, adamJob.id);
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/simulate-reply`, { body: "Una text" });
  await ok(ctx, dawn.token, "POST", `/customers/${ada}/conversation/simulate-reply`, { body: "Ada text" });
  const search = await ok(ctx, dawn.token, "GET", "/conversations?q=una");
  assert.ok(search.conversations.some((c: any) => c.customerId === una));
  assert.ok(!search.conversations.some((c: any) => c.customerId === ada));
  const all = await ok(ctx, dawn.token, "GET", "/conversations");
  assert.ok(all.conversations.some((c: any) => c.customerId === una));
  assert.ok(all.conversations.some((c: any) => c.customerId === ada));
  assert.deepEqual(all.customers ?? [], []);
});
