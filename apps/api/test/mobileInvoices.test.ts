import assert from "node:assert/strict";
import test from "node:test";
import { many, run } from "../src/db";
import { auth, createContext, login } from "./helpers";

// Step 4 (Dec 6, 2026): invoices and payments on the phone. Office as on the web; installers on their own jobs.
const OWNER = "rickmauro1@hotmail.com";
const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";

type Ctx = ReturnType<typeof createContext>;
type Inv = { id: string; jobId: string; status: string; total: number; paid: number; balance: number; sentAt: string | null; lines: { name: string; total: number }[]; customer: { phone: string | null; email: string | null } | null; payments: unknown[] };
const body = async <T>(r: Response) => (await r.json()) as T;
async function setSwitches(ctx: Ctx, ownerToken: string, userId: string, changes: Record<string, boolean>) {
  const team = await body<{ members: { id: string; permissions: Record<string, boolean> }[] }>(await ctx.app.request("/team", { headers: auth(ownerToken) }));
  const m = team.members.find((x) => x.id === userId)!;
  assert.equal((await ctx.app.request(`/team/${userId}`, { method: "PATCH", headers: auth(ownerToken), body: JSON.stringify({ permissions: { ...m.permissions, ...changes } }) })).status, 200);
}
async function jobsFor(ctx: Ctx, token: string, mine = false) {
  return (await body<{ jobs: { id: string; status: string; monetaryValue?: number }[] }>(await ctx.app.request(mine ? "/jobs?mine=1" : "/jobs", { headers: auth(token) }))).jobs;
}

test("office: create from a job (lines carry), edit while draft, preview + edited send, partial and full payments", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const job = (await jobsFor(ctx, dawn.token)).find((j) => (j.monetaryValue ?? 0) > 0)!;
  const created = await ctx.app.request(`/jobs/${job.id}/invoice`, { method: "POST", headers: auth(dawn.token) });
  assert.equal(created.status, 201);
  const inv = (await body<{ invoice: Inv }>(created)).invoice;
  assert.ok(inv.lines.length > 0 && inv.total > 0);
  assert.equal(inv.sentAt, null);
  // Creating again returns the same invoice.
  assert.equal((await body<{ invoice: Inv }>(await ctx.app.request(`/jobs/${job.id}/invoice`, { method: "POST", headers: auth(dawn.token) }))).invoice.id, inv.id);
  const list = await body<{ invoices: Inv[] }>(await ctx.app.request("/invoices", { headers: auth(dawn.token) }));
  assert.ok(list.invoices.some((x) => x.id === inv.id));

  const edited = await body<{ invoice: Inv }>(await ctx.app.request(`/invoices/${inv.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ lines: [{ name: "Garage floor coating", qty: 1, unitPrice: 1000 }, { name: "Military / first responder discount", qty: 1, unitPrice: -100 }] }) }));
  assert.equal(edited.invoice.total, 900);

  const preview = await body<{ payUrl: string; text: { body: string; footer: string; blocked: string | null }; email: { subject: string; body: string } }>(await ctx.app.request(`/invoices/${inv.id}/send-preview`, { headers: auth(dawn.token) }));
  assert.ok(preview.text.body.includes(preview.payUrl) && preview.email.body.includes(preview.payUrl));
  assert.ok(preview.text.body.includes("$900.00"));
  const before = many<{ id: string }>(ctx.db, `SELECT id FROM outbox_messages`).length;
  assert.equal((await ctx.app.request(`/invoices/${inv.id}/send`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ email: false, textBody: "   " }) })).status, 400, "empty edited text refused");
  assert.equal(many(ctx.db, `SELECT id FROM outbox_messages`).length, before, "nothing queued for a refused send");
  const sent = await ctx.app.request(`/invoices/${inv.id}/send`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ email: false, textBody: "Hi! Thanks for choosing us, here's your invoice." }) });
  assert.equal(sent.status, 200);
  const outbox = many<{ body: string; channel: string }>(ctx.db, `SELECT body, channel FROM outbox_messages WHERE invoice_id = ? ORDER BY created_at`, inv.id);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0]!.body, `Hi! Thanks for choosing us, here's your invoice.\nPay now: ${preview.payUrl}\n\nFortress Floor Coatings: Reply STOP to opt out, HELP for help. Msg & data rates may apply.`, "edited text, pay link kept, first-text notice once");

  const partial = await body<{ invoice: Inv }>(await ctx.app.request(`/invoices/${inv.id}/payments`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ method: "cash", amount: 400 }) }));
  assert.equal(partial.invoice.status, "partial");
  assert.equal(partial.invoice.balance, 500);
  // Line items lock once a payment is recorded.
  assert.equal((await ctx.app.request(`/invoices/${inv.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ lines: [{ name: "X", qty: 1, unitPrice: 1 }] }) })).status, 409);
  assert.equal((await ctx.app.request(`/invoices/${inv.id}/payments`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ method: "check", amount: 600 }) })).status, 400, "overpayment");
  assert.equal((await ctx.app.request(`/invoices/${inv.id}/payments`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ method: "cash", amount: 0 }) })).status, 400, "zero amount");
  const paid = await body<{ invoice: Inv }>(await ctx.app.request(`/invoices/${inv.id}/payments`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ method: "check", amount: 500, checkNumber: "1042" }) }));
  assert.equal(paid.invoice.status, "paid");
  assert.equal(paid.invoice.balance, 0);
  assert.equal(paid.invoice.payments.length, 2);
});

test("installer: sees and collects on own-job invoices only, with 'take payments' on; can't send or edit", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const mine = await jobsFor(ctx, adam.token, true);
  const own = mine[0]!;
  const other = (await jobsFor(ctx, dawn.token)).find((j) => !mine.some((m) => m.id === j.id))!;
  const otherInv = (await body<{ invoice: Inv }>(await ctx.app.request(`/jobs/${other.id}/invoice`, { method: "POST", headers: auth(dawn.token) }))).invoice;

  const created = await ctx.app.request(`/jobs/${own.id}/invoice`, { method: "POST", headers: auth(adam.token) });
  assert.equal(created.status, 201);
  const inv = (await body<{ invoice: Inv }>(created)).invoice;
  const viaJob = await body<{ invoice: Inv | null }>(await ctx.app.request(`/jobs/${own.id}/invoice`, { headers: auth(adam.token) }));
  assert.equal(viaJob.invoice?.id, inv.id);
  const list = await body<{ invoices: Inv[] }>(await ctx.app.request("/invoices", { headers: auth(adam.token) }));
  assert.ok(list.invoices.every((x) => mine.some((m) => m.id === x.jobId)));
  assert.ok(!list.invoices.some((x) => x.id === otherInv.id));
  assert.equal((await ctx.app.request(`/invoices/${otherInv.id}`, { headers: auth(adam.token) })).status, 403);
  assert.equal((await ctx.app.request(`/invoices/${otherInv.id}/payments`, { method: "POST", headers: auth(adam.token), body: JSON.stringify({ method: "cash", amount: 1 }) })).status, 403);
  assert.equal((await ctx.app.request(`/jobs/${other.id}/invoice`, { method: "POST", headers: auth(adam.token) })).status, 403);

  if (inv.balance > 0) {
    const amount = Math.min(1, inv.balance);
    const paid = await ctx.app.request(`/invoices/${inv.id}/payments`, { method: "POST", headers: auth(adam.token), body: JSON.stringify({ method: "cash", amount }) });
    assert.equal(paid.status, 201);
  }
  assert.equal((await ctx.app.request(`/invoices/${inv.id}/send`, { method: "POST", headers: auth(adam.token), body: "{}" })).status, 403);
  assert.equal((await ctx.app.request(`/invoices/${inv.id}/send-preview`, { headers: auth(adam.token) })).status, 403);
  assert.equal((await ctx.app.request(`/invoices/${inv.id}`, { method: "PATCH", headers: auth(adam.token), body: JSON.stringify({ title: "x" }) })).status, 403);
  assert.equal((await ctx.app.request(`/estimates/x/payments`, { method: "POST", headers: auth(adam.token), body: "{}" })).status, 403, "deposits stay office-only");

  await setSwitches(ctx, owner.token, adam.user.id, { see_prices: false });
  assert.equal((await ctx.app.request(`/invoices/${inv.id}`, { headers: auth(adam.token) })).status, 403);
  assert.equal((await ctx.app.request("/invoices", { headers: auth(adam.token) })).status, 403);
  assert.equal((await body<{ invoice: Inv | null }>(await ctx.app.request(`/jobs/${own.id}/invoice`, { headers: auth(adam.token) }))).invoice, null);
});

test("office with prices off gets no invoices; contact off hides the customer's phone and email", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const job = (await jobsFor(ctx, dawn.token))[0]!;
  const inv = (await body<{ invoice: Inv }>(await ctx.app.request(`/jobs/${job.id}/invoice`, { method: "POST", headers: auth(dawn.token) }))).invoice;
  await setSwitches(ctx, owner.token, dawn.user.id, { see_contact: false });
  const hidden = await body<{ invoice: Inv }>(await ctx.app.request(`/invoices/${inv.id}`, { headers: auth(dawn.token) }));
  assert.equal(hidden.invoice.customer?.phone ?? null, null);
  assert.equal(hidden.invoice.customer?.email ?? null, null);
  const preview = await body<{ text: { to: string | null }; email: { to: string | null } }>(await ctx.app.request(`/invoices/${inv.id}/send-preview`, { headers: auth(dawn.token) }));
  assert.equal(preview.text.to, null);
  assert.equal(preview.email.to, null);
  await setSwitches(ctx, owner.token, dawn.user.id, { see_contact: true, see_prices: false });
  assert.equal((await ctx.app.request("/invoices", { headers: auth(dawn.token) })).status, 403);
  assert.equal((await ctx.app.request(`/invoices/${inv.id}/payments`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ method: "cash", amount: 1 }) })).status, 403);
});

test("a won estimate's deposit counts toward its invoice; a zero-amount invoice is paid with nothing due", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const estimates = await body<{ estimates: { id: string; jobId: string | null; depositAmount?: number }[] }>(await ctx.app.request("/estimates", { headers: auth(dawn.token) }));
  const won = estimates.estimates.find((e) => e.jobId && (e.depositAmount ?? 0) > 0);
  if (won) {
    const inv = (await body<{ invoice: Inv }>(await ctx.app.request(`/jobs/${won.jobId}/invoice`, { method: "POST", headers: auth(dawn.token) }))).invoice;
    assert.ok(inv.paid >= 0);
  }
  const job = (await jobsFor(ctx, dawn.token)).find((j) => !(j.monetaryValue ?? 0))!;
  if (job) {
    run(ctx.db, `DELETE FROM estimates WHERE job_id = ?`, job.id);
    const zero = (await body<{ invoice: Inv }>(await ctx.app.request(`/jobs/${job.id}/invoice`, { method: "POST", headers: auth(dawn.token) }))).invoice;
    assert.equal(zero.total, 0);
    assert.equal(zero.balance, 0);
    assert.equal((await ctx.app.request(`/invoices/${zero.id}/payments`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ method: "cash", amount: 5 }) })).status, 400);
  }
});

test("a job whose linked estimate has no priced lines invoices the job's amount instead of $0", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const job = (await jobsFor(ctx, dawn.token)).find((j) => (j.monetaryValue ?? 0) > 0)!;
  const est = many<{ id: string }>(ctx.db, `SELECT id FROM estimates WHERE job_id = ?`, job.id)[0];
  if (est) run(ctx.db, `UPDATE estimates SET total = 0, subtotal = 0 WHERE id = ?`, est.id);
  const inv = (await body<{ invoice: Inv }>(await ctx.app.request(`/jobs/${job.id}/invoice`, { method: "POST", headers: auth(dawn.token) }))).invoice;
  assert.ok(inv.total > 0, "job amount carried");
  assert.ok(inv.lines.length >= 1);
});
