import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { auth, createContext, login } from "./helpers";

// HCP parity rollout (Dec 9 2026): company Features switches and the features they control.
const OWNER = "rickmauro1@hotmail.com";
const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";

type Ctx = ReturnType<typeof createContext>;
const body = async <T>(r: Response) => (await r.json()) as T;
async function send(ctx: Ctx, method: string, path: string, token: string, payload?: unknown) {
  return ctx.app.request(path, { method, headers: auth(token), body: payload === undefined ? undefined : JSON.stringify(payload) });
}
async function setFeatures(ctx: Ctx, ownerToken: string, features: Record<string, boolean>) {
  const r = await send(ctx, "PATCH", "/settings/features", ownerToken, { features });
  assert.equal(r.status, 200, await r.clone().text());
}
function anyJob(ctx: Ctx, where = "1=1") {
  return one<{ id: string; customer_id: string; scheduled_start: string | null }>(ctx.db, `SELECT id, customer_id, scheduled_start FROM jobs WHERE company_id = 'co_fortress' AND ${where} ORDER BY created_at LIMIT 1`)!;
}
async function invoiceFor(ctx: Ctx, token: string, jobId: string) {
  run(ctx.db, `UPDATE jobs SET monetary_value = COALESCE(NULLIF(monetary_value, 0), 1200) WHERE id = ?`, jobId);
  const r = await send(ctx, "POST", `/jobs/${jobId}/invoice`, token);
  assert.ok(r.status === 201 || r.status === 200, await r.clone().text());
  const inv = (await body<{ invoice: { id: string; total: number; balance: number } }>(r)).invoice;
  if (inv.total <= 0) {
    await send(ctx, "PATCH", `/invoices/${inv.id}`, token, { lines: [{ name: "Garage floor", qty: 1, unitPrice: 1000 }] });
  }
  return inv.id;
}

test("features: defaults, owner-only edits, /auth/me carries them, unknown keys refused", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const page = await body<{ canEdit: boolean; features: Record<string, boolean>; groups: { items: { key: string; description: string }[] }[] }>(await send(ctx, "GET", "/settings/features", owner.token));
  assert.equal(page.canEdit, true);
  assert.equal(page.features.tasks, true, "core features default on");
  assert.equal(page.features.card_on_file, false, "payment features default off");
  assert.equal(page.features.auto_invoice, false, "automation defaults off");
  assert.ok(page.groups.every((g) => g.items.every((i) => i.description.length > 5)));
  const dawnPage = await body<{ canEdit: boolean }>(await send(ctx, "GET", "/settings/features", dawn.token));
  assert.equal(dawnPage.canEdit, false);
  assert.equal((await send(ctx, "PATCH", "/settings/features", dawn.token, { features: { tips: true } })).status, 403);
  assert.equal((await send(ctx, "PATCH", "/settings/features", owner.token, { features: { nope: true } })).status, 400);
  assert.equal((await send(ctx, "PATCH", "/settings/features", owner.token, { features: { tips: "yes" } })).status, 400);
  await setFeatures(ctx, owner.token, { tips: true, require_estimate_signature: true, estimate_signature: false });
  const me = await body<{ companyFeatures: Record<string, boolean> }>(await send(ctx, "GET", "/auth/me", dawn.token));
  assert.equal(me.companyFeatures.tips, true);
  assert.equal(me.companyFeatures.require_estimate_signature, false, "require signature can't be on without finger signature");
});

test("features gate older routes: AI helper and photo issues return FEATURE_OFF when switched off", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  assert.notEqual((await send(ctx, "GET", "/photo-issues", owner.token)).status, 403);
  await setFeatures(ctx, owner.token, { photo_issues: false, ai_helper: false, online_booking: false });
  const off = await send(ctx, "GET", "/photo-issues", owner.token);
  assert.equal(off.status, 403);
  assert.equal((await body<{ error: { code: string } }>(off)).error.code, "FEATURE_OFF");
  assert.equal((await send(ctx, "GET", "/estimate-requests", owner.token)).status, 403);
  const ask = await send(ctx, "GET", "/ask", owner.token);
  assert.ok(ask.status === 403 || ask.status === 404);
});

test("per-person permission switches follow the feature: off means role defaults", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  const team = await body<{ members: { id: string; permissions: Record<string, boolean> }[] }>(await send(ctx, "GET", "/team", owner.token));
  const a = team.members.find((m) => m.id === adam.user.id)!;
  await send(ctx, "PATCH", `/team/${adam.user.id}`, owner.token, { permissions: { ...a.permissions, see_prices: !a.permissions.see_prices } });
  const custom = await body<{ permissions: Record<string, boolean> }>(await send(ctx, "GET", "/auth/me", adam.token));
  assert.equal(custom.permissions.see_prices, !a.permissions.see_prices);
  await setFeatures(ctx, owner.token, { permission_switches: false });
  const reset = await body<{ permissions: Record<string, boolean> }>(await send(ctx, "GET", "/auth/me", adam.token));
  assert.equal(reset.permissions.see_prices, a.permissions.see_prices, "back to role defaults");
});

test("field checkout (demo): saved card with consent, typed card, tap, tip + signature, decline, refund", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const job = anyJob(ctx);
  const invoiceId = await invoiceFor(ctx, dawn.token, job.id);
  // Off by default.
  assert.equal((await send(ctx, "POST", `/invoices/${invoiceId}/field-charge`, dawn.token, { method: "tap", amount: 10 })).status, 403);
  assert.equal((await send(ctx, "GET", `/customers/${job.customer_id}/cards`, dawn.token)).status, 403);
  await setFeatures(ctx, owner.token, { card_on_file: true, in_app_card: true, tap_to_pay: true, tips: true, payment_signature: true });
  assert.equal((await send(ctx, "POST", `/customers/${job.customer_id}/cards`, dawn.token, { cardNumber: "4242424242424242", expMonth: 12, expYear: 2030 })).status, 400, "consent required");
  assert.equal((await send(ctx, "POST", `/customers/${job.customer_id}/cards`, dawn.token, { cardNumber: "5555555555554444", consent: true })).status, 400, "demo cards only");
  const saved = await body<{ card: { id: string; last4: string } }>(await send(ctx, "POST", `/customers/${job.customer_id}/cards`, dawn.token, { cardNumber: "4242424242424242", expMonth: 12, expYear: 2030, consent: true }));
  assert.equal(saved.card.last4, "4242");
  const signature = [{ points: [{ x: 1, y: 1 }, { x: 20, y: 30 }, { x: 40, y: 10 }] }];
  assert.equal((await send(ctx, "POST", `/invoices/${invoiceId}/field-charge`, dawn.token, { method: "card_on_file", cardId: saved.card.id, amount: 100 })).status, 400, "signature required when switched on");
  // QA R20: the quote the phone shows before Charge matches what is charged (amount + tip + card fee when passed on).
  const quote = await body<{ amount: number; tip: number; fee: number; total: number }>(await send(ctx, "GET", `/invoices/${invoiceId}/field-charge/quote?amount=100&tip=15`, dawn.token));
  assert.equal(quote.amount, 100);
  assert.equal(quote.tip, 15);
  assert.ok(Math.abs(quote.total - (100 + 15 + quote.fee)) < 0.001);
  const paid = await body<{ ok: boolean; paymentId: string; invoice: { balance: number } }>(await send(ctx, "POST", `/invoices/${invoiceId}/field-charge`, dawn.token, { method: "card_on_file", cardId: saved.card.id, amount: 100, tip: 15, signature }));
  assert.equal(paid.ok, true);
  const pay = one<{ amount: number; tip_amount: number; signature_data: string | null; provider: string }>(ctx.db, `SELECT amount, tip_amount, signature_data, provider FROM payments WHERE id = ?`, paid.paymentId)!;
  assert.equal(pay.amount, 100);
  assert.equal(pay.tip_amount, 15);
  assert.equal(pay.provider, "demo");
  assert.ok(pay.signature_data);
  const charged = one<{ processing_fee: number }>(ctx.db, `SELECT processing_fee FROM payments WHERE id = ?`, paid.paymentId)!;
  assert.equal(charged.processing_fee, quote.fee, "quoted card fee = charged card fee");
  const declined = await body<{ ok: boolean }>(await send(ctx, "POST", `/invoices/${invoiceId}/field-charge`, dawn.token, { method: "card", cardNumber: "4000000000000002", amount: 50, signature }));
  assert.equal(declined.ok, false);
  const tapped = await body<{ ok: boolean }>(await send(ctx, "POST", `/invoices/${invoiceId}/field-charge`, dawn.token, { method: "tap", amount: 50, signature }));
  assert.equal(tapped.ok, true);
  const token = await body<{ mode: string }>(await send(ctx, "POST", "/payments/terminal/connection-token", dawn.token));
  assert.equal(token.mode, "demo");
  // Refund half of the saved-card payment; then the rest; then it's not refundable.
  const adam = await login(ctx.app, ADAM);
  assert.equal((await send(ctx, "POST", `/payments/${paid.paymentId}/refund`, adam.token, { amount: 10 })).status, 403, "field crew can't refund");
  const half = await send(ctx, "POST", `/payments/${paid.paymentId}/refund`, dawn.token, { amount: 40, reason: "Customer asked" });
  assert.equal(half.status, 200, await half.clone().text());
  assert.equal((await send(ctx, "POST", `/payments/${paid.paymentId}/refund`, dawn.token, { amount: 70 })).status, 400, "more than what's left");
  assert.equal((await send(ctx, "POST", `/payments/${paid.paymentId}/refund`, dawn.token, {})).status, 200);
  assert.equal((await send(ctx, "POST", `/payments/${paid.paymentId}/refund`, dawn.token, {})).status, 409);
  const refunds = many<{ amount: number }>(ctx.db, `SELECT amount FROM payments WHERE purpose = 'refund' AND invoice_id = ?`, invoiceId);
  assert.deepEqual(refunds.map((r) => r.amount).sort(), [-60, -40].sort());
  // Removing a saved card.
  assert.equal((await send(ctx, "DELETE", `/cards/${saved.card.id}`, dawn.token)).status, 200);
});

test("tasks: create, assign with push, complete, field techs only make their own; due reminders", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const created = await body<{ task: { id: string; title: string } }>(await send(ctx, "POST", "/tasks", dawn.token, { title: "Call supplier about flake", assigneeUserId: adam.user.id, dueDate: "2026-10-22" }));
  assert.ok(created.task.id);
  const mine = await body<{ tasks: { id: string }[] }>(await send(ctx, "GET", "/tasks", adam.token));
  assert.ok(mine.tasks.some((t) => t.id === created.task.id));
  const own = await body<{ task: { id: string } }>(await send(ctx, "POST", "/tasks", adam.token, { title: "Buy rollers", assigneeUserId: dawn.user.id }));
  assert.equal(one<{ assignee_user_id: string }>(ctx.db, `SELECT assignee_user_id FROM tasks WHERE id = ?`, own.task.id)!.assignee_user_id, adam.user.id);
  assert.equal((await send(ctx, "PATCH", `/tasks/${created.task.id}`, adam.token, { completed: true })).status, 200);
  assert.ok(one<{ completed_at: string | null }>(ctx.db, `SELECT completed_at FROM tasks WHERE id = ?`, created.task.id)!.completed_at);
  assert.equal((await send(ctx, "POST", "/tasks", dawn.token, { title: "" })).status, 400);
});

test("recurring jobs: weekly series creates visits, edit from here on, end series", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const job = anyJob(ctx, "scheduled_start IS NOT NULL AND status = 'scheduled'");
  const made = await send(ctx, "POST", `/jobs/${job.id}/series`, dawn.token, { rule: { frequency: "weekly", interval: 2, occurrences: 4 } });
  assert.equal(made.status, 201, await made.clone().text());
  const series = await body<{ label: string; created: number; jobs: { id: string; scheduledStart: string }[] }>(made);
  assert.equal(series.created, 3);
  assert.equal(series.jobs.length, 4);
  const gap = Date.parse(series.jobs[1]!.scheduledStart) - Date.parse(series.jobs[0]!.scheduledStart);
  assert.ok(Math.abs(gap - 14 * 86_400_000) <= 3_600_000, "two weeks apart (DST-safe)");
  assert.equal((await send(ctx, "POST", `/jobs/${job.id}/series`, dawn.token, { rule: { frequency: "weekly" } })).status, 409);
  const second = series.jobs[1]!.id;
  const edited = await body<{ changed: number }>(await send(ctx, "PATCH", `/jobs/${second}/series`, dawn.token, { startTime: "08:30" }));
  assert.equal(edited.changed, 3);
  const ended = await body<{ removed: number }>(await send(ctx, "PATCH", `/jobs/${series.jobs[2]!.id}/series`, dawn.token, { action: "end" }));
  assert.equal(ended.removed, 1);
  const dup = await send(ctx, "POST", `/jobs/${job.id}/duplicate`, dawn.token, {});
  assert.equal(dup.status, 201);
});

test("arrival windows and job templates (off/on), template applies lines and checklist", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const job = anyJob(ctx, "status = 'scheduled'");
  const win = { start: "2026-10-23T13:00:00.000Z", end: "2026-10-23T15:00:00.000Z" };
  assert.equal((await send(ctx, "PUT", `/jobs/${job.id}/arrival`, dawn.token, win)).status, 403, "arrival windows default off");
  await setFeatures(ctx, owner.token, { arrival_windows: true });
  const set = await body<{ job: { arrivalStart: string; arrivalEnd: string } }>(await send(ctx, "PUT", `/jobs/${job.id}/arrival`, dawn.token, win));
  assert.equal(set.job.arrivalStart, win.start);
  assert.equal((await send(ctx, "PUT", `/jobs/${job.id}/arrival`, dawn.token, { start: win.start, end: "2026-10-24T13:00:00.000Z" })).status, 400, "max 12h");
  const tpl = await body<{ template: { id: string } }>(await send(ctx, "POST", "/job-templates", dawn.token, { name: "2-car garage", title: "2-car garage flake", lines: [{ name: "Flake system", qty: 450, unitPrice: 6, unit: "sq ft" }], durationMinutes: 480 }));
  const applied = await send(ctx, "POST", `/jobs/${job.id}/apply-template`, dawn.token, { templateId: tpl.template.id });
  assert.equal(applied.status, 200, await applied.clone().text());
  const lines = many<{ name: string }>(ctx.db, `SELECT name FROM job_lines WHERE job_id = ?`, job.id);
  assert.ok(lines.some((l) => l.name === "Flake system"));
  const fromJob = await send(ctx, "POST", `/jobs/${job.id}/save-template`, dawn.token, { name: "Copy of job" });
  assert.equal(fromJob.status, 201);
  assert.equal((await body<{ templates: unknown[] }>(await send(ctx, "GET", "/job-templates", dawn.token))).templates.length, 2);
  await setFeatures(ctx, owner.token, { job_templates: false });
  assert.equal((await send(ctx, "GET", "/job-templates", dawn.token)).status, 403);
});

test("checklist item types and optional items; required checklists can be switched off", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const job = anyJob(ctx, "EXISTS (SELECT 1 FROM job_checklist_items c WHERE c.job_id = jobs.id)");
  const items = many<{ id: string }>(ctx.db, `SELECT id FROM job_checklist_items WHERE job_id = ? ORDER BY position`, job.id);
  run(ctx.db, `UPDATE job_checklist_items SET item_type = 'pass_fail' WHERE id = ?`, items[0]!.id);
  run(ctx.db, `UPDATE job_checklist_items SET item_type = 'single', options_json = ? WHERE id = ?`, JSON.stringify(["Gray", "Tan"]), items[1]!.id);
  const bad = await send(ctx, "POST", `/jobs/${job.id}/checklist/${items[0]!.id}`, owner.token, { completed: true, value: "maybe" });
  assert.equal(bad.status, 400);
  const ok = await send(ctx, "POST", `/jobs/${job.id}/checklist/${items[0]!.id}`, owner.token, { completed: true, value: "pass" });
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal((await send(ctx, "POST", `/jobs/${job.id}/checklist/${items[1]!.id}`, owner.token, { completed: true, value: "Purple" })).status, 400);
  assert.equal((await send(ctx, "POST", `/jobs/${job.id}/checklist/${items[1]!.id}`, owner.token, { completed: true, value: "Tan" })).status, 200);
  const detail = (await body<{ job: { checklistItems: { id: string; type: string; value: unknown; done: boolean }[] } }>(await send(ctx, "GET", `/jobs/${job.id}`, owner.token))).job;
  const first = detail.checklistItems.find((i) => i.id === items[0]!.id)!;
  assert.equal(first.type, "pass_fail");
  assert.equal(first.value, "pass");
  assert.equal(first.done, true);
  // Optional items don't block Finish; switching required checklists off lets an unfinished list finish.
  run(ctx.db, `UPDATE jobs SET status = 'in_progress' WHERE id = ?`, job.id);
  run(ctx.db, `UPDATE job_checklist_items SET required = 0 WHERE job_id = ? AND completed = 0 AND id <> ?`, job.id, items[2]?.id ?? "");
  await setFeatures(ctx, owner.token, { required_checklists: false });
  const fin = await send(ctx, "POST", `/jobs/${job.id}/complete`, owner.token, { notifyCustomer: false });
  assert.equal(fin.status, 200, await fin.clone().text());
});

test("estimate approved in person: signer name, finger signature when required", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const est = one<{ id: string; status: string }>(ctx.db, `SELECT e.id, e.status FROM estimates e WHERE e.company_id = 'co_fortress' AND e.status NOT IN ('customer_approved','pro_approved') AND EXISTS (SELECT 1 FROM estimate_options o WHERE o.estimate_id = e.id) LIMIT 1`)!;
  const option = one<{ id: string }>(ctx.db, `SELECT id FROM estimate_options WHERE estimate_id = ? ORDER BY position LIMIT 1`, est.id)!;
  await setFeatures(ctx, owner.token, { require_estimate_signature: true });
  assert.equal((await send(ctx, "POST", `/estimates/${est.id}/approve-in-person`, owner.token, { optionId: option.id, signerName: "Casey" })).status, 400, "signature required");
  assert.equal((await send(ctx, "POST", `/estimates/${est.id}/approve-in-person`, owner.token, { optionId: option.id, signature: [{ points: [{ x: 1, y: 2 }, { x: 5, y: 9 }] }] })).status, 400, "name required");
  const ok = await send(ctx, "POST", `/estimates/${est.id}/approve-in-person`, owner.token, { optionId: option.id, signerName: "Casey Customer", signature: [{ points: [{ x: 1, y: 2 }, { x: 5, y: 9 }, { x: 9, y: 3 }] }] });
  assert.equal(ok.status, 200, await ok.clone().text());
  const approval = one<{ signer_name: string; ip_address: string; signature_data: string | null }>(ctx.db, `SELECT signer_name, ip_address, signature_data FROM estimate_approvals WHERE estimate_id = ?`, est.id)!;
  assert.equal(approval.signer_name, "Casey Customer");
  assert.equal(approval.ip_address, "in person");
  assert.ok(approval.signature_data);
});

test("attachments: PDF upload, signed link, crew limits, feature off", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const job = anyJob(ctx);
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF").toString("base64");
  assert.equal((await send(ctx, "POST", `/attachments/job/${job.id}`, owner.token, { filename: "x.pdf", contentType: "application/pdf", dataBase64: Buffer.from("nope").toString("base64") })).status, 400);
  const up = await send(ctx, "POST", `/attachments/job/${job.id}`, owner.token, { filename: "Warranty.pdf", contentType: "application/pdf", dataBase64: pdf });
  assert.equal(up.status, 201, await up.clone().text());
  const att = (await body<{ attachment: { id: string; filename: string } }>(up)).attachment;
  const list = await body<{ attachments: { id: string }[] }>(await send(ctx, "GET", `/attachments/job/${job.id}`, owner.token));
  assert.equal(list.attachments.length, 1);
  const link = await body<{ url: string }>(await send(ctx, "POST", `/attachment-links/${att.id}`, owner.token));
  const path = new URL(link.url).pathname;
  const file = await ctx.app.request(path);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("content-type"), "application/pdf");
  assert.equal((await ctx.app.request(path.slice(0, -3) + "AAA")).status, 404, "tampered link");
  ctx.now.value = new Date(ctx.now.value.getTime() + 16 * 60_000);
  assert.equal((await ctx.app.request(path)).status, 410, "expired");
  await setFeatures(ctx, owner.token, { attachments: false });
  assert.equal((await send(ctx, "GET", `/attachments/job/${job.id}`, owner.token)).status, 403);
});

test("GPS stamps (off by default) and the office's last-known list", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  assert.equal((await send(ctx, "POST", "/location/stamp", adam.token, { kind: "clock_in", lat: 30.4, lng: -87.2 })).status, 403);
  await setFeatures(ctx, owner.token, { gps_stamps: true });
  assert.equal((await send(ctx, "POST", "/location/stamp", adam.token, { kind: "clock_in", lat: 300, lng: -87.2 })).status, 400);
  assert.equal((await send(ctx, "POST", "/location/stamp", adam.token, { kind: "clock_in", lat: 30.4, lng: -87.2, accuracy: 12 })).status, 201);
  assert.equal((await send(ctx, "GET", "/location/team", adam.token)).status, 403);
  const team = await body<{ people: { userId: string; last: { label: string; mapsUrl: string } | null }[] }>(await send(ctx, "GET", "/location/team", owner.token));
  const a = team.people.find((p) => p.userId === adam.user.id)!;
  assert.equal(a.last?.label, "Clocked in");
});

test("service plans: template, sell with visits as tasks, demo auto-bill, cancel", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  assert.equal((await send(ctx, "GET", "/service-plan-templates", dawn.token)).status, 403);
  await setFeatures(ctx, owner.token, { service_plans: true, card_on_file: true });
  const tpl = await body<{ template: { id: string } }>(await send(ctx, "POST", "/service-plan-templates", dawn.token, { name: "Floor care plan", visitsPerYear: 2, billingFrequency: "month", price: 19, durationMonths: 12 }));
  const customer = anyJob(ctx).customer_id;
  const card = await body<{ card: { id: string } }>(await send(ctx, "POST", `/customers/${customer}/cards`, dawn.token, { cardNumber: "4242424242424242", consent: true }));
  const sold = await send(ctx, "POST", `/customers/${customer}/plans`, dawn.token, { templateId: tpl.template.id, cardId: card.card.id, autoBill: true });
  assert.equal(sold.status, 201, await sold.clone().text());
  const plan = (await body<{ plan: { id: string; visits: unknown[]; charges: { status: string; amount: number }[]; nextBillDate: string } }>(sold)).plan;
  assert.equal(plan.visits.length, 2);
  assert.equal(plan.charges[0]?.status, "paid", "demo auto-bill on the start date");
  assert.equal(plan.nextBillDate, "2026-11-22");
  assert.equal(many(ctx.db, `SELECT id FROM tasks WHERE plan_id = ?`, plan.id).length, 2);
  const canceled = await body<{ plan: { status: string } }>(await send(ctx, "POST", `/service-plans/${plan.id}/cancel`, dawn.token));
  assert.equal(canceled.plan.status, "canceled");
  assert.equal(many(ctx.db, `SELECT id FROM tasks WHERE plan_id = ? AND deleted_at IS NULL`, plan.id).length, 0);
});

test("customer portal, calendar feed and team chat (all switchable)", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  const customer = anyJob(ctx).customer_id;
  assert.equal((await send(ctx, "POST", `/customers/${customer}/portal-link`, owner.token, {})).status, 403, "portal off by default");
  await setFeatures(ctx, owner.token, { customer_portal: true, calendar_sync: true });
  const link = await body<{ url: string }>(await send(ctx, "POST", `/customers/${customer}/portal-link`, owner.token, {}));
  const tokenValue = link.url.split("/portal/")[1]!;
  const portal = await ctx.app.request(`/public/portal/${tokenValue}`);
  assert.equal(portal.status, 200);
  const data = await body<{ customer: { firstName: string }; invoices: unknown[]; estimates: unknown[] }>(portal);
  assert.ok(data.customer.firstName);
  const req = await ctx.app.request(`/public/portal/${tokenValue}/request`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "Can you look at a crack near the door?" }) });
  assert.equal(req.status, 201);
  assert.equal((await body<{ requests: unknown[] }>(await send(ctx, "GET", "/portal-requests", owner.token))).requests.length, 1);
  assert.equal((await ctx.app.request(`/public/portal/notarealtokenvalue123`)).status, 404);
  // Calendar.
  const cal = await body<{ url: string }>(await send(ctx, "POST", "/me/calendar-link", adam.token, {}));
  const ics = await ctx.app.request(new URL(cal.url).pathname);
  assert.equal(ics.status, 200);
  const text = await ics.text();
  assert.ok(text.startsWith("BEGIN:VCALENDAR") && text.includes("END:VCALENDAR"));
  assert.ok(!/\$\d/.test(text), "no prices in the calendar");
  // Team chat.
  const posted = await send(ctx, "POST", "/team-chat", adam.token, { body: "Running 10 min late" });
  assert.equal(posted.status, 201);
  assert.equal((await body<{ unread: number }>(await send(ctx, "GET", "/team-chat/unread", owner.token))).unread, 1);
  await send(ctx, "POST", "/team-chat/read", owner.token);
  assert.equal((await body<{ unread: number }>(await send(ctx, "GET", "/team-chat/unread", owner.token))).unread, 0);
  await setFeatures(ctx, owner.token, { team_chat: false, customer_portal: false });
  assert.equal((await send(ctx, "GET", "/team-chat", adam.token)).status, 403);
  assert.equal((await ctx.app.request(`/public/portal/${tokenValue}`)).status, 404, "portal link stops working when switched off");
});

test("auto-invoice on Finish (off by default) and labor burden, markup rules, payroll CSV", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const job = anyJob(ctx, "status = 'scheduled'");
  run(ctx.db, `UPDATE jobs SET status = 'in_progress', monetary_value = 900 WHERE id = ?`, job.id);
  await setFeatures(ctx, owner.token, { auto_invoice: true, required_checklists: false });
  const done = await send(ctx, "POST", `/jobs/${job.id}/complete`, owner.token, { override: true, notifyCustomer: false });
  assert.equal(done.status, 200, await done.clone().text());
  const result = await body<{ autoInvoice: { invoiceId: string | null } | null }>(done);
  assert.ok(result.autoInvoice?.invoiceId, JSON.stringify(result.autoInvoice));
  // Markup rules.
  const rules = await send(ctx, "PUT", "/price-book/markup", owner.token, { rules: [{ upTo: 50, percent: 100 }, { upTo: null, percent: 40 }] });
  assert.equal(rules.status, 200);
  assert.equal((await send(ctx, "PUT", "/price-book/markup", owner.token, { rules: [{ upTo: null, percent: 1 }, { upTo: null, percent: 2 }] })).status, 400);
  assert.equal((await send(ctx, "POST", "/price-book/markup/apply", owner.token)).status, 200);
  // Burden.
  const adamId = one<{ id: string }>(ctx.db, `SELECT id FROM users WHERE email = ?`, ADAM)!.id;
  const pay = await body<{ loadedRate: number }>(await send(ctx, "PATCH", `/time/pay/${adamId}`, owner.token, { hourlyRate: 20, burdenPercent: 15 }));
  assert.equal(pay.loadedRate, 23);
  // Saving only the burden keeps the hourly rate.
  const burdenOnly = await body<{ hourlyRate: number; loadedRate: number }>(await send(ctx, "PATCH", `/time/pay/${adamId}`, owner.token, { burdenPercent: 25 }));
  assert.equal(burdenOnly.hourlyRate, 20);
  assert.equal(burdenOnly.loadedRate, 25);
  const csv = await send(ctx, "GET", "/time/payroll.csv", owner.token);
  assert.equal(csv.status, 200);
  assert.ok((await csv.text()).startsWith("Week of,Name,Role"));
});
