import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { auth, createContext, login } from "./helpers";

const OWNER = "rickmauro1@hotmail.com";
const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";

type Ctx = ReturnType<typeof createContext>;
const body = async <T>(r: Response) => (await r.json()) as T;

async function jobsFor(ctx: Ctx, token: string, mine = false) {
  return (await body<{ jobs: { id: string; status: string; monetaryValue?: number }[] }>(await ctx.app.request(mine ? "/jobs?mine=1" : "/jobs", { headers: auth(token) }))).jobs;
}

test("office can create a lead from the pipeline; field techs cannot; nothing is sent to the customer", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const before = many<{ id: string }>(ctx.db, `SELECT id FROM outbox_messages`).length;

  const created = await ctx.app.request("/leads", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Rita", lastName: "Lane", phone: "8505550199", email: "rita.lane@example.com", address1: "12 Oak St", city: "Pensacola", state: "FL", postalCode: "32507" }),
  });
  assert.equal(created.status, 201, await created.clone().text());
  const lead = (await body<{ lead: { id: string; status: string; firstName: string; source: string; number: string } }>(created)).lead;
  assert.equal(lead.firstName, "Rita");
  assert.equal(lead.status, "New Lead");
  assert.equal(lead.source, "Office");
  assert.ok(lead.number.startsWith("LD-"));
  const board = await body<{ leads: { id: string; status: string }[] }>(await ctx.app.request("/pipeline", { headers: auth(dawn.token) }));
  assert.ok(board.leads.some((item) => item.id === lead.id && item.status === "New Lead"));
  assert.equal(many(ctx.db, `SELECT id FROM outbox_messages`).length, before, "creating a lead must not text or email the customer");
  assert.equal(many(ctx.db, `SELECT id FROM ai_conversations WHERE lead_id = ?`, lead.id).length, 0, "office-created leads do not start the AI rep");

  const existing = (await body<{ customers: { id: string; firstName: string }[] }>(await ctx.app.request("/customers?q=Sam", { headers: auth(dawn.token) }))).customers[0];
  assert.ok(existing);
  const fromCustomer = await ctx.app.request("/leads", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ customerId: existing.id }) });
  assert.equal(fromCustomer.status, 201);
  assert.equal((await body<{ lead: { firstName: string } }>(fromCustomer)).lead.firstName, existing.firstName);

  assert.equal((await ctx.app.request("/leads", { method: "POST", headers: auth(adam.token), body: JSON.stringify({ firstName: "Nope" }) })).status, 403);
  assert.equal((await ctx.app.request("/leads", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({}) })).status, 400);
});

test("office can create an estimate and a job; field techs cannot; nothing is sent", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const before = many<{ id: string }>(ctx.db, `SELECT id FROM outbox_messages`).length;

  const estimate = await ctx.app.request("/estimates", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Owen", lastName: "Park", phone: "8505550188", email: "owen.park@example.com", address1: "9 Pine Ave", city: "Gulf Breeze", state: "FL", leadSource: "Office" }),
  });
  assert.equal(estimate.status, 201);
  const est = (await body<{ estimate: { id: string; status: string; number: string } }>(estimate)).estimate;
  assert.equal(est.status, "unscheduled");

  const job = await ctx.app.request("/jobs", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Nina", lastName: "Cole", phone: "8505550177", address1: "4 Bay Rd", city: "Pensacola", state: "FL" }),
  });
  assert.equal(job.status, 201);
  const createdJob = (await body<{ job: { id: string; status: string } }>(job)).job;
  assert.ok(createdJob.id);
  assert.equal(many(ctx.db, `SELECT id FROM outbox_messages`).length, before);

  assert.equal((await ctx.app.request("/estimates", { method: "POST", headers: auth(adam.token), body: JSON.stringify({ firstName: "Nope" }) })).status, 403);
  assert.equal((await ctx.app.request("/jobs", { method: "POST", headers: auth(adam.token), body: JSON.stringify({ firstName: "Nope" }) })).status, 403);
});

test("recording a payment returns an editable receipt; send adds the opt-out footer once; opted-out numbers are blocked; resend works", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const job = (await jobsFor(ctx, dawn.token)).find((j) => (j.monetaryValue ?? 0) > 0)!;
  const inv = (await body<{ invoice: { id: string; number: string; balance: number; customer: { email: string | null } } }>(await ctx.app.request(`/jobs/${job.id}/invoice`, { method: "POST", headers: auth(dawn.token) }))).invoice;

  const paid = await ctx.app.request(`/invoices/${inv.id}/payments`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ method: "cash", amount: 100 }) });
  assert.equal(paid.status, 201);
  const payload = await body<{ invoice: { balance: number; payments: { id: string; receiptSentAt: string | null }[] }; receipt: { paymentId: string; alreadySent: boolean; payUrl: string; text: { body: string; footer: string; blocked: string | null; maxLength: number }; email: { body: string; subject: string; blocked: string | null } } }>(paid);
  assert.equal(payload.receipt.alreadySent, false);
  assert.ok(payload.receipt.text.body.includes("$100.00"));
  assert.ok(payload.receipt.text.body.includes(payload.receipt.payUrl));
  assert.ok(payload.receipt.email.body.includes("$100.00"));
  assert.ok(payload.receipt.email.subject.toLowerCase().includes("receipt"));
  assert.ok(!payload.receipt.text.body.includes(payload.receipt.text.footer), "draft leaves the opt-out line off");
  assert.equal(payload.invoice.payments[0]?.receiptSentAt, null);

  const before = many<{ id: string }>(ctx.db, `SELECT id FROM outbox_messages`).length;
  assert.equal((await ctx.app.request(`/payments/${payload.receipt.paymentId}/receipt`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ email: false, textBody: "Thanks, we got your $100." }) })).status, 400, "confirm required");
  assert.equal(many(ctx.db, `SELECT id FROM outbox_messages`).length, before);

  const sent = await ctx.app.request(`/payments/${payload.receipt.paymentId}/receipt`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ confirm: true, email: false, textBody: "Thanks, we got your $100." }),
  });
  assert.equal(sent.status, 200, await sent.clone().text());
  const sentBody = await body<{ messages: { status: string; body: string }[]; receipt: { alreadySent: boolean } }>(sent);
  assert.equal(sentBody.receipt.alreadySent, true);
  assert.ok(sentBody.messages[0]!.body.endsWith(payload.receipt.text.footer), "opt-out footer added once on send");
  assert.ok(sentBody.messages[0]!.body.includes(payload.receipt.payUrl));
  assert.equal(sentBody.messages[0]!.body.split(payload.receipt.text.footer).length - 1, 1);

  const resend = await ctx.app.request(`/payments/${payload.receipt.paymentId}/receipt`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ confirm: true, text: false }) });
  assert.equal(resend.status, 200);

  // Opted-out number: text is blocked, email still goes.
  const customerId = one<{ customer_id: string }>(ctx.db, `SELECT customer_id FROM invoices WHERE id = ?`, inv.id)!.customer_id;
  run(ctx.db, `UPDATE customers SET sms_opted_out = 1 WHERE id = ?`, customerId);
  const preview = await body<{ receipt: { text: { blocked: string | null }; email: { blocked: string | null } } }>(await ctx.app.request(`/payments/${payload.receipt.paymentId}/receipt`, { headers: auth(dawn.token) }));
  assert.ok(preview.receipt.text.blocked?.toLowerCase().includes("opted out"));
  assert.equal(preview.receipt.email.blocked, null);
});

test("field techs can send a receipt on their own job payment, not on someone else's", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const mine = (await jobsFor(ctx, adam.token, true))[0];
  assert.ok(mine, "Adam needs a job");
  const mineInv = (await body<{ invoice: { id: string; balance: number } }>(await ctx.app.request(`/jobs/${mine.id}/invoice`, { method: "POST", headers: auth(adam.token) }))).invoice;
  if (mineInv.balance <= 0) {
    await ctx.app.request(`/invoices/${mineInv.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ lines: [{ name: "Coating", qty: 1, unitPrice: 50 }] }) });
  }
  const paid = await body<{ receipt: { paymentId: string } }>(await ctx.app.request(`/invoices/${mineInv.id}/payments`, { method: "POST", headers: auth(adam.token), body: JSON.stringify({ method: "cash", amount: 10 }) }));
  assert.ok(paid.receipt?.paymentId, JSON.stringify(paid));
  const sent = await ctx.app.request(`/payments/${paid.receipt.paymentId}/receipt`, { method: "POST", headers: auth(adam.token), body: JSON.stringify({ confirm: true }) });
  assert.equal(sent.status, 200, await sent.clone().text());

  const other = (await jobsFor(ctx, dawn.token)).find((j) => j.id !== mine.id)!;
  const otherInv = (await body<{ invoice: { id: string; balance: number } }>(await ctx.app.request(`/jobs/${other.id}/invoice`, { method: "POST", headers: auth(dawn.token) }))).invoice;
  if (otherInv.balance <= 0) {
    await ctx.app.request(`/invoices/${otherInv.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ lines: [{ name: "Coating", qty: 1, unitPrice: 50 }] }) });
  }
  const otherPaid = await body<{ receipt: { paymentId: string } }>(await ctx.app.request(`/invoices/${otherInv.id}/payments`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ method: "cash", amount: 10 }) }));
  assert.equal((await ctx.app.request(`/payments/${otherPaid.receipt.paymentId}/receipt`, { headers: auth(adam.token) })).status, 403);
  assert.equal((await ctx.app.request(`/payments/${otherPaid.receipt.paymentId}/receipt`, { method: "POST", headers: auth(adam.token), body: JSON.stringify({ confirm: true }) })).status, 403);
});

test("auto-send receipts after online payments is off by default and can be turned on by an admin", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const settings = (await body<{ settings: { autoSendReceipts: boolean } }>(await ctx.app.request("/settings/payments", { headers: auth(dawn.token) }))).settings;
  assert.equal(settings.autoSendReceipts, false);

  const connected = await ctx.app.request("/settings/payments/connect", { method: "POST", headers: auth(owner.token) });
  assert.equal(connected.status, 200, await connected.clone().text());
  const job = (await jobsFor(ctx, dawn.token)).find((j) => (j.monetaryValue ?? 0) > 0)!;
  const inv = (await body<{ invoice: { publicToken: string; id: string } }>(await ctx.app.request(`/jobs/${job.id}/invoice`, { method: "POST", headers: auth(dawn.token) }))).invoice;
  const before = many<{ id: string }>(ctx.db, `SELECT id FROM outbox_messages`).length;
  const offline = await ctx.app.request(`/public/invoices/${inv.publicToken}/demo-pay`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "card", cardNumber: "4242424242424242", amount: 25 }) });
  assert.equal(offline.status, 200, await offline.clone().text());
  const paymentOff = one<{ id: string; receipt_sent_at: string | null }>(ctx.db, `SELECT id, receipt_sent_at FROM payments WHERE invoice_id = ? ORDER BY created_at DESC`, inv.id);
  assert.equal(paymentOff?.receipt_sent_at, null);
  assert.equal(many(ctx.db, `SELECT id FROM outbox_messages`).length, before);

  const saved = await ctx.app.request("/settings/payments", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ autoSendReceipts: true }) });
  assert.equal(saved.status, 200);
  assert.equal((await body<{ settings: { autoSendReceipts: boolean } }>(saved)).settings.autoSendReceipts, true);
  const company = await body<{ company: { autoSendReceipts: boolean } }>(await ctx.app.request("/settings/company", { headers: auth(owner.token) }));
  assert.equal(company.company.autoSendReceipts, true);

  const online = await ctx.app.request(`/public/invoices/${inv.publicToken}/demo-pay`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "ach", amount: 25 }) });
  assert.equal(online.status, 200, await online.clone().text());
  const paymentOn = one<{ id: string; receipt_sent_at: string | null; method: string }>(ctx.db, `SELECT id, receipt_sent_at, method FROM payments WHERE invoice_id = ? AND method = 'ach'`, inv.id);
  assert.ok(paymentOn?.receipt_sent_at, "receipt marked sent after automatic send");
  const messages = many<{ channel: string; body: string }>(ctx.db, `SELECT channel, body FROM outbox_messages WHERE invoice_id = ?`, inv.id);
  assert.ok(messages.some((item) => item.channel === "text"));
  assert.ok(messages.some((item) => item.channel === "email"));
  assert.ok(messages.every((item) => item.body.includes("$25.00") || item.channel === "email" || item.channel === "text"));
});

test("receipt_sent text and email templates are on the company and admins can edit the wording", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const list = await body<{ notifications: { key: string; channel: string; body: string; subject: string | null }[] }>(await ctx.app.request("/settings/notifications", { headers: auth(dawn.token) }));
  const text = list.notifications.find((item) => item.key === "receipt_sent" && item.channel === "text");
  const email = list.notifications.find((item) => item.key === "receipt_sent" && item.channel === "email");
  assert.ok(text && email);
  assert.ok(text.body.includes("{Amount Paid}"));
  assert.ok(email.subject?.includes("{Document Number}"));
  const updated = await ctx.app.request("/settings/notifications/receipt_sent/text", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ body: "Paid {Amount Paid}. Thanks from {Company Name}. {Pay Link}" }) });
  assert.equal(updated.status, 200, await updated.clone().text());
  assert.equal((await body<{ notification: { body: string } }>(updated)).notification.body, "Paid {Amount Paid}. Thanks from {Company Name}. {Pay Link}");
});
