/**
 * Customer message center (Dec 8 2026): one thread per customer, tenant isolation, role visibility,
 * inbound webhook matching (contact id, then phone, inside the right company only), push to the team, demo simulate.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { one, run } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createContext, login, postWebhook } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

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
  const bSecret = one<{ webhook_secret: string }>(ctx.db, `SELECT webhook_secret FROM ghl_connections WHERE company_id = ?`, bea.companyId)!.webhook_secret;
  // Fortress job with nobody assigned (Adam must not see it) and one assigned to Adam.
  const unassigned = (await ok(ctx, dawn.token, "POST", "/jobs", { firstName: "Una", lastName: "Signed", phone: "(850) 555-0171", ghlContactId: "contact_una", address1: "1 Fort St", city: "Pensacola", state: "FL", title: "Garage floor" })).job;
  run(ctx.db, `UPDATE jobs SET crew_id = NULL, assignee_user_id = NULL WHERE id = ?`, unassigned.id);
  run(ctx.db, `DELETE FROM job_assignees WHERE job_id = ?`, unassigned.id);
  const adamJob = (await ok(ctx, dawn.token, "POST", "/jobs", { firstName: "Ada", lastName: "Mine", phone: "(850) 555-0172", ghlContactId: "contact_ada", address1: "2 Fort St", city: "Pensacola", state: "FL", title: "Patio", assigneeUserIds: [IDS.adam] })).job;
  run(ctx.db, `UPDATE jobs SET crew_id = NULL WHERE id IN (?, ?)`, unassigned.id, adamJob.id);
  // Same phone number in company B: a reply to A's location must never land in B (and vice versa).
  const bJob = (await ok(ctx, bea.token, "POST", "/jobs", { firstName: "Yara", lastName: "Bayou", phone: "(850) 555-0171", ghlContactId: "contact_yara", address1: "8 Bayou Rd", city: "Jacksonville", state: "FL", title: "Patio floor" })).job;
  return { ctx, dawn, adam, bea, bSecret, unassigned, adamJob, bJob };
}

const customerOf = (ctx: Ctx, jobId: string) => one<{ customer_id: string }>(ctx.db, `SELECT customer_id FROM jobs WHERE id = ?`, jobId)!.customer_id;

test("inbound webhook: matches contact id, then phone, inside the posting company only; stores in the customer's thread and alerts the team", async () => {
  const { ctx, dawn, bea, bSecret, unassigned, bJob } = await setup();
  const una = customerOf(ctx, unassigned.id);
  const yara = customerOf(ctx, bJob.id);
  const byContact = await (await postWebhook(ctx.app, { type: "InboundMessage", locationId: FORTRESS_GHL.locationId, contactId: "contact_una", message: { id: "ghl_in_1", body: "Can you come Thursday?" } })).json() as any;
  assert.equal(byContact.action, "inbound_message");
  assert.equal(byContact.customerId, una);
  ctx.now.value = new Date(ctx.now.value.getTime() + 60_000);
  // Phone-only payload (no contact id): matches by number inside Fortress, not the Bayou customer with the same phone.
  const byPhone = await (await postWebhook(ctx.app, { type: "InboundMessage", locationId: FORTRESS_GHL.locationId, phone: "+1 (850) 555-0171", message: { id: "ghl_in_2", body: "Also, gray flakes please", attachments: ["https://example.com/photo.jpg"] } })).json() as any;
  assert.equal(byPhone.customerId, una);
  // Retried delivery with the same provider id doesn't duplicate.
  const retry = await (await postWebhook(ctx.app, { type: "InboundMessage", locationId: FORTRESS_GHL.locationId, contactId: "contact_una", dateAdded: "retry", message: { id: "ghl_in_1", body: "Can you come Thursday?" } }, "test-webhook-secret")).json() as any;
  assert.ok(retry.duplicate);
  // Company B's location + secret lands in B's customer.
  const b = await ctx.app.request("/webhooks/ghl", { method: "POST", headers: { "content-type": "application/json", "x-webhook-secret": bSecret }, body: JSON.stringify({ type: "InboundMessage", locationId: "locBayouEpoxy01", phone: "(850) 555-0171", message: { id: "ghl_b_1", body: "Bayou question" } }) });
  const bBody = await b.json() as any;
  assert.equal(bBody.customerId, yara);
  // Wrong secret for B's location is refused.
  const bad = await ctx.app.request("/webhooks/ghl", { method: "POST", headers: { "content-type": "application/json", "x-webhook-secret": "test-webhook-secret" }, body: JSON.stringify({ type: "InboundMessage", locationId: "locBayouEpoxy01", phone: "(850) 555-0171", message: { body: "spoof" } }) });
  assert.equal(bad.status, 401);

  const thread = await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation`);
  const bodies = thread.messages.map((m: any) => m.body);
  assert.deepEqual(bodies.filter((t: string) => t !== "").slice(-2), ["Can you come Thursday?", "Also, gray flakes please"]);
  assert.equal(thread.messages.at(-1).media[0].url, "https://example.com/photo.jpg");
  assert.ok(!bodies.includes("Bayou question"), "B's reply never shows in A's thread");
  // Push alert row for the office (Dawn) with the customer id for tap-to-open.
  const alert = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM push_log WHERE user_id = ? AND kind = 'customer_message'`, IDS.dawn)!;
  assert.ok(alert.n >= 2);
  const bAlerts = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM push_log WHERE company_id = ? AND kind = 'customer_message'`, bea.companyId)!;
  assert.equal(bAlerts.n, 1);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM push_log p JOIN users u ON u.id = p.user_id WHERE p.kind = 'customer_message' AND p.company_id != u.company_id`)!.n, 0);

  ctx.now.value = new Date(ctx.now.value.getTime() + 60_000);
  // Outbound echo from GoHighLevel is logged as outbound, never as a customer reply.
  const echo = await (await postWebhook(ctx.app, { type: "OutboundMessage", locationId: FORTRESS_GHL.locationId, contactId: "contact_una", message: { id: "ghl_out_1", body: "Sent from GHL", direction: "outbound" } })).json() as any;
  assert.equal(echo.action, "outbound_logged");
  const after = await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation`);
  assert.equal(after.messages.at(-1).direction, "outbound");
  // Unknown number: ignored.
  const nobody = await (await postWebhook(ctx.app, { type: "InboundMessage", locationId: FORTRESS_GHL.locationId, phone: "+18505559999", message: { body: "hi" } })).json() as any;
  assert.equal(nobody.action, "inbound_ignored");
});

test("tenant isolation: inbox, thread, send and simulate never cross companies", async () => {
  const { ctx, dawn, bea, unassigned, bJob } = await setup();
  const una = customerOf(ctx, unassigned.id);
  const yara = customerOf(ctx, bJob.id);
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/simulate-reply`, { body: "Fortress reply" });
  await ok(ctx, bea.token, "POST", `/customers/${yara}/conversation/simulate-reply`, { body: "Bayou reply" });
  const aInbox = await ok(ctx, dawn.token, "GET", "/conversations");
  const bInbox = await ok(ctx, bea.token, "GET", "/conversations");
  assert.ok(aInbox.conversations.some((c: any) => c.customerId === una));
  assert.ok(!aInbox.conversations.some((c: any) => c.customerId === yara));
  assert.deepEqual(bInbox.conversations.map((c: any) => c.customerId), [yara]);
  assert.equal((await req(ctx, dawn.token, "GET", `/customers/${yara}/conversation`)).status, 404);
  assert.equal((await req(ctx, bea.token, "GET", `/customers/${una}/conversation`)).status, 404);
  assert.equal((await req(ctx, bea.token, "POST", `/customers/${una}/conversation/messages`, { body: "hi" })).status, 404);
  assert.equal((await req(ctx, bea.token, "POST", `/customers/${una}/conversation/simulate-reply`, {})).status, 404);
});

test("role visibility: owner/office see every thread; field techs only customers on their jobs", async () => {
  const { ctx, dawn, adam, unassigned, adamJob } = await setup();
  const una = customerOf(ctx, unassigned.id);
  const ada = customerOf(ctx, adamJob.id);
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/simulate-reply`, { body: "Unassigned customer text" });
  await ok(ctx, dawn.token, "POST", `/customers/${ada}/conversation/simulate-reply`, { body: "Adam's customer text" });
  const office = await ok(ctx, dawn.token, "GET", "/conversations");
  assert.ok(office.conversations.some((c: any) => c.customerId === una));
  assert.ok(office.conversations.some((c: any) => c.customerId === ada));
  const field = await ok(ctx, adam.token, "GET", "/conversations");
  assert.ok(field.conversations.some((c: any) => c.customerId === ada));
  assert.ok(!field.conversations.some((c: any) => c.customerId === una));
  assert.equal((await req(ctx, adam.token, "GET", `/customers/${una}/conversation`)).status, 404);
  assert.equal((await req(ctx, adam.token, "POST", `/customers/${una}/conversation/messages`, { body: "hi" })).status, 404);
  // Push: Adam is alerted for his customer's reply, not for the unassigned one.
  const adamAlerts = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM push_log p JOIN messages m ON m.id = p.ref_id WHERE p.user_id = ? AND p.kind = 'customer_message' AND m.customer_id = ?`, IDS.adam, una)!;
  assert.equal(adamAlerts.n, 0);
  const adamOwn = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM push_log p JOIN messages m ON m.id = p.ref_id WHERE p.user_id = ? AND p.kind = 'customer_message' AND m.customer_id = ?`, IDS.adam, ada)!;
  assert.equal(adamOwn.n, 1);
  // Adam can reply on his own customer's thread (mock texting only).
  const sent = await ok(ctx, adam.token, "POST", `/customers/${ada}/conversation/messages`, { body: "On it!", jobId: adamJob.id });
  assert.equal(sent.message.status, "sent");
  assert.equal(sent.message.demo, true);
});

test("thread: unread counts, read on open, estimate/job texts in the same thread, quick replies, photo send, opt-out", async () => {
  const { ctx, dawn, unassigned } = await setup();
  const una = customerOf(ctx, unassigned.id);
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/simulate-reply`, { body: "First" });
  ctx.now.value = new Date(ctx.now.value.getTime() + 1000);
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/simulate-reply`, { body: "Second" });
  const inbox = await ok(ctx, dawn.token, "GET", "/conversations?filter=unread");
  const row = inbox.conversations.find((c: any) => c.customerId === una);
  assert.equal(row.unread, 2);
  assert.equal(row.waitingOnUs, true);
  const search = await ok(ctx, dawn.token, "GET", "/conversations?q=una");
  assert.ok(search.conversations.some((c: any) => c.customerId === una));
  // An estimate text recorded in the Outbox shows in the same thread.
  run(ctx.db, `INSERT INTO outbox_messages (id, company_id, estimate_id, channel, to_address, subject, body, html, attachment_name, status, reason, job_id, created_at) VALUES ('out_t1', ?, NULL, 'text', '+18505550171', NULL, 'Your invoice is ready', NULL, NULL, 'sent', NULL, ?, ?)`, IDS.company, unassigned.id, new Date(ctx.now.value.getTime() - 60_000).toISOString());
  const thread = await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation`);
  assert.ok(thread.messages.some((m: any) => m.body === "Your invoice is ready" && m.automated));
  assert.ok(thread.templates.length >= 5);
  assert.ok(thread.templates[0].body.length > 0 && !thread.templates[0].body.includes("{"));
  assert.equal(thread.demo, true);
  assert.equal(thread.canSimulateReply, true);
  // QA Dec 10: a company template with the same name as a built-in quick reply replaces it (no two "On my way" chips).
  const labels: string[] = thread.templates.map((t: any) => String(t.label).toLowerCase());
  assert.equal(new Set(labels).size, labels.length, `duplicate quick text labels: ${labels.join(", ")}`);
  const omw = thread.templates.filter((t: any) => String(t.label).toLowerCase() === "on my way");
  assert.equal(omw.length, 1);
  assert.equal(omw[0].key, "tpl_on_my_way", "the company's own On my way text wins over the built-in");
  const reread = await ok(ctx, dawn.token, "GET", "/conversations");
  assert.equal(reread.conversations.find((c: any) => c.customerId === una).unread, 0);
  // Photo (MMS) send: saved with a public, unguessable link; first text gets the opt-out line, later ones don't.
  const first = await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/messages`, { body: "Here are the chips", media: [{ contentType: "image/png", dataBase64: PNG }] });
  assert.match(first.message.body, /Reply STOP to opt out/);
  assert.equal(first.message.media.length, 1);
  const token = String(first.message.media[0].url).split("/public/message-media/")[1]!;
  const img = await ctx.app.request(`/public/message-media/${token}`);
  assert.equal(img.status, 200);
  assert.equal((await ctx.app.request(`/public/message-media/not-a-real-token-123456`)).status, 404);
  ctx.now.value = new Date(ctx.now.value.getTime() + 1000);
  const second = await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/messages`, { body: "Any questions?" });
  assert.equal(second.message.body, "Any questions?");
  assert.equal(ctx.ghl.messages.at(-2)?.attachments?.length, 1);
  // STOP opts the customer out; sending is then refused.
  await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/simulate-reply`, { body: "STOP" });
  const blocked = await req(ctx, dawn.token, "POST", `/customers/${una}/conversation/messages`, { body: "hello?" });
  assert.equal(blocked.status, 409);
});

test("migration: an older database (messages.job_id NOT NULL) is rebuilt with optional job id and keeps its rows", async () => {
  const { openDatabase, migrate } = await import("../src/db");
  const db = openDatabase(":memory:");
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec(`CREATE TABLE messages (id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id), job_id TEXT NOT NULL REFERENCES jobs(id), customer_id TEXT NOT NULL REFERENCES customers(id), ghl_conversation_id TEXT, ghl_message_id TEXT, direction TEXT NOT NULL, body TEXT NOT NULL, template_key TEXT, automated INTEGER NOT NULL DEFAULT 0, sender_user_id TEXT, status TEXT NOT NULL, quiet_hours_warning INTEGER NOT NULL DEFAULT 0, scheduled_for TEXT, dedupe_key TEXT, attempts INTEGER NOT NULL DEFAULT 0, error TEXT, created_at TEXT NOT NULL, sent_at TEXT)`);
  db.exec(`INSERT INTO messages (id, company_id, job_id, customer_id, direction, body, status, created_at) VALUES ('sms_old', 'co', 'job', 'cus', 'inbound', 'old text', 'sent', '2026-01-01T00:00:00.000Z')`);
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  const col = (db.prepare(`PRAGMA table_info(messages)`).all() as { name: string; notnull: number }[]).find((c) => c.name === "job_id")!;
  assert.equal(col.notnull, 0);
  assert.equal((db.prepare(`SELECT body FROM messages WHERE id = 'sms_old'`).get() as { body: string }).body, "old text");
  migrate(db);
});
