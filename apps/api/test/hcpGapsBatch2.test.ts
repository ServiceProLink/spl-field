import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { runScheduledMessaging } from "../src/services/reminders";
import { auth, createContext, login } from "./helpers";

// HCP gaps 6 and 9 (Dec 2026): follow-ups and invoice reminders are queued as drafts. Nothing goes out until the office approves.
const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";
const body = async <T>(r: Response) => (await r.json()) as T;
type Draft = { id: string; kind: string; refId: string; step: number; channel: string; body: string; status: string; resultStatus: string | null };

function deps(ctx: ReturnType<typeof createContext>) {
  return { db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" };
}

test("estimate follow-ups: drafts at day 1/3/5, office approves or skips, nothing auto-sent, canceled once approved", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const estimate = one<{ id: string; customer_id: string }>(ctx.db, `SELECT id, customer_id FROM estimates WHERE company_id = (SELECT company_id FROM users WHERE id = ?) ORDER BY created_at LIMIT 1`, dawn.user.id)!;
  run(ctx.db, `UPDATE customers SET phone = '8505550188', phone_type = 'mobile', sms_opted_out = 0 WHERE id = ?`, estimate.customer_id);
  run(ctx.db, `UPDATE estimates SET status = 'awaiting_approval', sent_at = ?, expiration_date = NULL WHERE id = ?`, ctx.now.value.toISOString(), estimate.id);
  const outboxBefore = many(ctx.db, `SELECT id FROM outbox_messages`).length;
  await runScheduledMessaging(deps(ctx) as never);
  let list = await body<{ drafts: Draft[]; pending: number }>(await ctx.app.request("/approval-drafts", { headers: auth(dawn.token) }));
  assert.equal(list.drafts.filter((d) => d.refId === estimate.id).length, 0, "nothing before day 1");
  ctx.now.value = new Date(ctx.now.value.getTime() + 3.2 * 86_400_000);
  await runScheduledMessaging(deps(ctx) as never);
  await runScheduledMessaging(deps(ctx) as never);
  list = await body(await ctx.app.request("/approval-drafts", { headers: auth(dawn.token) }));
  const mine = list.drafts.filter((d) => d.refId === estimate.id);
  assert.deepEqual(mine.map((d) => d.step).sort(), [1, 2], "day 1 and day 3 queued once each");
  assert.ok(mine[0].body.includes("http://web.test/e/"), "has the estimate link");
  assert.equal(many(ctx.db, `SELECT id FROM outbox_messages`).length, outboxBefore, "queueing sends nothing");
  assert.equal(ctx.ghl.messages.filter((item) => /estimate/i.test(item.message)).length, 0, "follow-up drafts do not text until approved");
  assert.equal((await ctx.app.request("/approval-drafts", { headers: auth(adam.token) })).status, 403);
  const approved = await body<{ draft: Draft; delivery: string }>(await ctx.app.request(`/approval-drafts/${mine[0].id}/approve`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ body: "Hi, just checking in on your estimate." }) }));
  assert.equal(approved.draft.status, "approved");
  assert.equal(approved.delivery, "blocked", "outbound stays off in tests");
  assert.equal(ctx.ghl.messages.filter((item) => /checking in on your estimate/i.test(item.message)).length, 0);
  assert.equal((await ctx.app.request(`/approval-drafts/${mine[0].id}/approve`, { method: "POST", headers: auth(dawn.token), body: "{}" })).status, 409);
  const skipped = await body<{ draft: Draft }>(await ctx.app.request(`/approval-drafts/${mine[1].id}/skip`, { method: "POST", headers: auth(dawn.token), body: "{}" }));
  assert.equal(skipped.draft.status, "skipped");
  // Day 5 queues, then the customer approves: the pending draft is canceled.
  ctx.now.value = new Date(ctx.now.value.getTime() + 2 * 86_400_000);
  await runScheduledMessaging(deps(ctx) as never);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM approval_drafts WHERE ref_id = ? AND status = 'pending'`, estimate.id)!.n, 1);
  run(ctx.db, `UPDATE estimates SET status = 'customer_approved' WHERE id = ?`, estimate.id);
  await runScheduledMessaging(deps(ctx) as never);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM approval_drafts WHERE ref_id = ? AND status = 'pending'`, estimate.id)!.n, 0);
  // Switch off: no new drafts.
  const off = await body<{ settings: { estimateFollowups: boolean } }>(await ctx.app.request("/approval-drafts/settings", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ estimateFollowups: false }) }));
  assert.equal(off.settings.estimateFollowups, false);
});

test("invoice reminders: off by default, payment terms set the due date, drafts after due date, canceled once paid", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const jobs = await body<{ jobs: { id: string; monetaryValue?: number }[] }>(await ctx.app.request("/jobs", { headers: auth(dawn.token) }));
  const job = jobs.jobs.find((j) => (j.monetaryValue ?? 0) > 0)!;
  const company = await body<{ company: { defaultPaymentTermsDays: number | null } }>(await ctx.app.request("/settings/company", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ defaultPaymentTermsDays: 7 }) }));
  assert.equal(company.company.defaultPaymentTermsDays, 7);
  const inv = (await body<{ invoice: { id: string; dueDate: string; paymentTermsDays: number; customer: { id: string } } }>(await ctx.app.request(`/jobs/${job.id}/invoice`, { method: "POST", headers: auth(dawn.token) }))).invoice;
  assert.equal(inv.paymentTermsDays, 7);
  assert.equal(inv.dueDate, "2026-10-29");
  const net30 = await body<{ invoice: { dueDate: string; paymentTermsDays: number } }>(await ctx.app.request(`/invoices/${inv.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ termsDays: 0 }) }));
  assert.equal(net30.invoice.dueDate, "2026-10-22", "due on receipt");
  assert.equal((await ctx.app.request(`/invoices/${inv.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ termsDays: 9 }) })).status, 400);
  run(ctx.db, `UPDATE customers SET phone = '8505550177', phone_type = 'mobile', sms_opted_out = 0 WHERE id = ?`, inv.customer.id);
  run(ctx.db, `UPDATE invoices SET sent_at = ? WHERE id = ?`, ctx.now.value.toISOString(), inv.id);
  ctx.now.value = new Date("2026-11-01T15:00:00.000Z");
  await runScheduledMessaging(deps(ctx) as never);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM approval_drafts WHERE kind = 'invoice_reminder'`)!.n, 0, "off by default");
  const on = await body<{ settings: { invoiceReminders: boolean } }>(await ctx.app.request("/approval-drafts/settings", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ invoiceReminders: true, reminderEveryDays: 3 }) }));
  assert.equal(on.settings.invoiceReminders, true);
  await runScheduledMessaging(deps(ctx) as never);
  const drafts = await body<{ drafts: Draft[] }>(await ctx.app.request("/approval-drafts", { headers: auth(dawn.token) }));
  const reminders = drafts.drafts.filter((d) => d.kind === "invoice_reminder" && d.refId === inv.id);
  // Due Oct 22: reminders on Oct 23, 26, 29 (every 3 days), today Nov 1 → 4 (Nov 1 too).
  assert.equal(reminders.length, 4);
  assert.ok(reminders[0].body.includes("http://web.test/pay/"));
  assert.equal(ctx.ghl.messages.length, 0);
  run(ctx.db, `UPDATE invoices SET total = 0, subtotal = 0, tax = 0, lines_json = '[]' WHERE id = ?`, inv.id);
  await runScheduledMessaging(deps(ctx) as never);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM approval_drafts WHERE ref_id = ? AND status = 'pending'`, inv.id)!.n, 0, "paid off: pending reminders canceled");
});
