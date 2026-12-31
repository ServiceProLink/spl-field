/**
 * Inbox extras (Dec 19 2026): new text, unread/archive, scheduled send, internal notes,
 * customer links, and opt-out/failed badges. Every write stays inside the caller's company.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { one, run } from "../src/db";
import { dispatchDueScheduledConversationMessages, startConversationScheduler } from "../src/services/conversationScheduler";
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
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const sb = (await signup.json()) as any;
  assert.equal(signup.status, 201, JSON.stringify(sb));
  const bea = { token: sb.token as string, companyId: sb.companyId as string };
  const job = (await ok(ctx, dawn.token, "POST", "/jobs", { firstName: "Una", lastName: "Signed", phone: "(850) 555-0171", ghlContactId: "contact_una", address1: "1 Fort St", city: "Pensacola", state: "FL", title: "Garage floor" })).job;
  const bJob = (await ok(ctx, bea.token, "POST", "/jobs", { firstName: "Yara", lastName: "Bayou", phone: "(850) 555-0171", ghlContactId: "contact_yara", address1: "8 Bayou Rd", city: "Jacksonville", state: "FL", title: "Patio floor" })).job;
  return { ctx, dawn, bea, job, bJob };
}

const customerOf = (ctx: Ctx, jobId: string) => one<{ customer_id: string }>(ctx.db, `SELECT customer_id FROM jobs WHERE id = ?`, jobId)!.customer_id;
const depsOf = (ctx: Ctx) => ({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" });

test("start a new text finds a company customer or creates one from a phone number", async () => {
  const { ctx, dawn, bea } = await setup();
  const gayle = (await ok(ctx, dawn.token, "POST", "/customers", { firstName: "Gayle", lastName: "Burton", phone: "(850) 516-0304" })).customer;
  const search = await ok(ctx, dawn.token, "GET", "/conversations?q=gayle");
  assert.ok((search.customers as any[]).some((c) => c.customerId === gayle.id));
  const started = await ok(ctx, dawn.token, "POST", "/conversations/start", { phone: "(850) 555-0198" });
  assert.equal(started.created, true);
  const again = await ok(ctx, dawn.token, "POST", "/conversations/start", { phone: "8505550198" });
  assert.equal(again.customerId, started.customerId);
  const other = await ok(ctx, bea.token, "POST", "/conversations/start", { phone: "8505550198" });
  assert.notEqual(other.customerId, started.customerId);
  assert.equal((await req(ctx, bea.token, "GET", `/customers/${started.customerId}/conversation`)).status, 404);
});

test("mark unread updates the badge; archive hides the thread until a new inbound or outbound text", async () => {
  const { ctx, dawn, bea, job, bJob } = await setup();
  const una = customerOf(ctx, job.id);
  const yara = customerOf(ctx, bJob.id);
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/simulate-reply`, { body: "Hello" });
  await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation`);
  const read = await ok(ctx, dawn.token, "GET", "/conversations");
  assert.equal(read.conversations.find((c: any) => c.customerId === una).unread, 0);

  const marked = await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/unread`, {});
  assert.ok(marked.unreadTotal >= 1);
  const unread = await ok(ctx, dawn.token, "GET", "/conversations?filter=unread");
  assert.ok(unread.conversations.some((c: any) => c.customerId === una && c.unread >= 1));

  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/archive`, {});
  const all = await ok(ctx, dawn.token, "GET", "/conversations");
  assert.ok(!all.conversations.some((c: any) => c.customerId === una));
  const archived = await ok(ctx, dawn.token, "GET", "/conversations?filter=archived");
  assert.ok(archived.conversations.some((c: any) => c.customerId === una && c.archived));
  assert.equal((await req(ctx, bea.token, "POST", `/customers/${una}/conversation/archive`, {})).status, 404);
  assert.equal((await req(ctx, dawn.token, "POST", `/customers/${yara}/conversation/unread`, {})).status, 404);

  ctx.now.value = new Date(ctx.now.value.getTime() + 60_000);
  await postWebhook(ctx.app, { type: "InboundMessage", locationId: FORTRESS_GHL.locationId, contactId: "contact_una", message: { id: "ghl_unarchive", body: "Back again" } });
  const afterInbound = await ok(ctx, dawn.token, "GET", "/conversations");
  assert.ok(afterInbound.conversations.some((c: any) => c.customerId === una));

  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/archive`, {});
  ctx.now.value = new Date(ctx.now.value.getTime() + 60_000);
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/messages`, { body: "On it." });
  const afterSend = await ok(ctx, dawn.token, "GET", "/conversations");
  assert.ok(afterSend.conversations.some((c: any) => c.customerId === una));
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/archive`, {});
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/unarchive`, {});
  const restored = await ok(ctx, dawn.token, "GET", "/conversations");
  assert.ok(restored.conversations.some((c: any) => c.customerId === una));
});

test("internal notes stay in the thread, never call GoHighLevel, and stay company-scoped", async () => {
  const { ctx, dawn, bea, job } = await setup();
  const una = customerOf(ctx, job.id);
  const before = ctx.ghl.messages.length;
  const saved = await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/notes`, { body: "Crew: gate code 4411" });
  assert.equal(saved.note.body, "Crew: gate code 4411");
  assert.equal(ctx.ghl.messages.length, before, "internal notes never send an SMS");
  const thread = await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation`);
  const note = thread.messages.find((m: any) => m.kind === "note");
  assert.ok(note);
  assert.match(String(note.label), /Internal note/);
  assert.equal(note.body, "Crew: gate code 4411");
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM messages WHERE customer_id = ? AND body LIKE '%4411%'`, una)!.n, 0);
  assert.equal((await req(ctx, bea.token, "POST", `/customers/${una}/conversation/notes`, { body: "spy" })).status, 404);
  const inbox = await ok(ctx, dawn.token, "GET", "/conversations");
  assert.ok(inbox.conversations.some((c: any) => c.customerId === una), "a note-only thread stays on the Inbox list");
  const search = await ok(ctx, dawn.token, "GET", "/conversations?q=4411");
  assert.ok(search.conversations.some((c: any) => c.customerId === una), "Inbox search finds the internal note");
});

test("scheduled texts wait, cancel cleanly, dispatch once, and record opt-out failures", async () => {
  const { ctx, dawn, bea, job } = await setup();
  const una = customerOf(ctx, job.id);
  const when = new Date(ctx.now.value.getTime() + 60 * 60_000).toISOString();
  const scheduled = await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/schedule`, { body: "See you tomorrow.", scheduledFor: when });
  assert.equal(scheduled.scheduled.status, "pending");
  const thread = await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation?peek=1`);
  assert.ok(thread.messages.some((m: any) => m.kind === "scheduled" && m.body === "See you tomorrow." && m.status === "queued"));
  assert.equal((await req(ctx, bea.token, "POST", `/customers/${una}/conversation/schedule`, { body: "nope", scheduledFor: when })).status, 404);

  const cancelTarget = await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/schedule`, { body: "Cancel me", scheduledFor: when });
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/scheduled/${cancelTarget.scheduled.id}/cancel`, {});
  assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM scheduled_conversation_messages WHERE id = ?`, cancelTarget.scheduled.id)!.status, "cancelled");

  const early = await dispatchDueScheduledConversationMessages(depsOf(ctx));
  assert.equal(early.sent, 0);
  ctx.now.value = new Date(ctx.now.value.getTime() + 2 * 60 * 60_000);
  const first = await dispatchDueScheduledConversationMessages(depsOf(ctx));
  const second = await dispatchDueScheduledConversationMessages(depsOf(ctx));
  assert.equal(first.sent, 1);
  assert.equal(second.sent, 0);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM messages WHERE customer_id = ? AND body LIKE 'See you tomorrow%'`, una)!.n, 1);
  assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM scheduled_conversation_messages WHERE id = ?`, scheduled.scheduled.id)!.status, "sent");

  const loop = startConversationScheduler(depsOf(ctx), 60_000);
  loop.stop();

  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/simulate-reply`, { body: "STOP" });
  const blocked = await req(ctx, dawn.token, "POST", `/customers/${una}/conversation/schedule`, { body: "Should fail", scheduledFor: new Date(ctx.now.value.getTime() + 60_000).toISOString() });
  assert.equal(blocked.status, 409);
  // Manually clearing the customer flag does not override the phone's STOP; the customer must reply START.
  run(ctx.db, "UPDATE customers SET sms_opted_out = 0 WHERE id = ?", una);
  const stillBlocked = await req(ctx, dawn.token, "POST", "/customers/" + una + "/conversation/schedule", { body: "Still blocked", scheduledFor: new Date(ctx.now.value.getTime() + 60_000).toISOString() });
  assert.equal(stillBlocked.status, 409);
  await ok(ctx, dawn.token, "POST", "/customers/" + una + "/conversation/simulate-reply", { body: "START" });
  const later = await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/schedule`, { body: "Will fail at send", scheduledFor: new Date(ctx.now.value.getTime() + 60_000).toISOString() });
  run(ctx.db, `UPDATE customers SET sms_opted_out = 1 WHERE id = ?`, una);
  ctx.now.value = new Date(ctx.now.value.getTime() + 2 * 60_000);
  const failed = await dispatchDueScheduledConversationMessages(depsOf(ctx));
  assert.equal(failed.failed, 1);
  const failedRow = one<{ status: string; error: string }>(ctx.db, `SELECT status, error FROM scheduled_conversation_messages WHERE id = ?`, later.scheduled.id)!;
  assert.equal(failedRow.status, "failed");
  assert.match(failedRow.error, /STOP/);
  const afterFail = await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation?peek=1`);
  assert.ok(afterFail.messages.some((m: any) => m.kind === "scheduled" && m.status === "failed" && /STOP/.test(String(m.error))));
  assert.equal(afterFail.customer.smsOptedOut, true);
  assert.equal(afterFail.badges.optedOut, true);
  assert.match(String(afterFail.blocked), /STOP/);
});

test("thread payload includes estimate, invoice, and review links for the composer", async () => {
  const { ctx, dawn, job } = await setup();
  const una = customerOf(ctx, job.id);
  run(ctx.db, `UPDATE companies SET review_url = ? WHERE id = ?`, "https://reviewfortress.example", IDS.company);
  const estimate = (await ok(ctx, dawn.token, "POST", "/estimates", { customerId: una, firstName: "Una", lastName: "Signed", jobId: job.id, title: "Garage flake" })).estimate;
  assert.ok(estimate?.id, JSON.stringify(estimate));
  run(ctx.db, `INSERT INTO invoices (id, company_id, number, job_id, estimate_id, customer_id, title, lines_json, subtotal, tax, total, due_date, public_token, created_at, updated_at) VALUES ('inv_inbox1', ?, 'INV-INBOX', ?, ?, ?, 'Garage', '[]', 100, 0, 100, '2026-11-01', 'tok_inbox_pay', ?, ?)`, IDS.company, job.id, estimate.id, una, ctx.now.value.toISOString(), ctx.now.value.toISOString());
  const thread = await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation?peek=1`);
  assert.ok(thread.links.estimate?.url);
  assert.match(thread.links.estimate.url, /\/e\/|\/public\/estimates\//);
  assert.equal(thread.links.invoice.url, "http://web.test/pay/tok_inbox_pay");
  assert.equal(thread.links.review, "https://reviewfortress.example");
  assert.ok(thread.jobs.some((j: any) => j.id === job.id && j.number));
  run(ctx.db, `INSERT INTO messages (id, company_id, job_id, customer_id, direction, body, automated, status, error, created_at) VALUES ('sms_fail1', ?, ?, ?, 'outbound', 'This did not go through', 0, 'failed', 'Carrier rejected the number', ?)`, IDS.company, job.id, una, ctx.now.value.toISOString());
  const failed = await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation?peek=1`);
  const failedMsg = failed.messages.find((m: any) => m.id === "sms_fail1");
  assert.equal(failedMsg.status, "failed");
  assert.equal(failedMsg.error, "Carrier rejected the number");
});
