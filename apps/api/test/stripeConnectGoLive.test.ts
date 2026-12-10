/**
 * Go-live check (Dec 9, 2026): Stripe Connect payments against a stubbed Stripe API (no key, no network, no money).
 * Covers onboarding a new connected account, card and ACH Checkout with the SPL application fee, the 50% deposit,
 * webhook signature + succeeded/failed/refunded handling, refunds through Stripe, and a saved-card charge.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { id, one, run } from "../src/db";
import { auth, createContext, login } from "./helpers";

const OWNER = "owner@samplecoatings.example";
const ACCT = "acct_1TestBayouConnect";
const WHSEC = "whsec_test_placeholder_go_live";
const json = async <T>(response: Response) => (await response.json()) as T;

type Call = { url: string; method: string; headers: Record<string, string>; body: string };

function stubStripe() {
  const calls: Call[] = [];
  const state = { declineNext: false, sessions: 0, refunds: 0 };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith("https://api.stripe.com/")) throw new Error(`Unexpected network call in a test: ${url}`);
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    const body = typeof init?.body === "string" ? init.body : "";
    const method = init?.method ?? "GET";
    calls.push({ url, method, headers, body });
    assert.match(headers.Authorization ?? "", /^Bearer sk_test_/, "only a test-mode key is ever sent");
    if (url.endsWith("/v2/core/accounts") && method === "POST") return Response.json({ id: ACCT });
    if (url.endsWith("/v2/core/account_links")) return Response.json({ url: "https://connect.stripe.test/setup/e/abc" });
    if (url.endsWith("/v1/checkout/sessions") && method === "POST") {
      state.sessions += 1;
      return Response.json({ id: `cs_test_${state.sessions}`, url: `https://checkout.stripe.test/c/cs_test_${state.sessions}` });
    }
    const session = /\/v1\/checkout\/sessions\/(cs_test_\d+)$/.exec(url);
    if (session) return Response.json({ id: session[1], payment_intent: `pi_for_${session[1]}` });
    if (url.endsWith("/v1/refunds")) {
      state.refunds += 1;
      return Response.json({ id: `re_test_${state.refunds}`, status: "succeeded" });
    }
    if (url.endsWith("/v1/payment_intents")) {
      if (state.declineNext) {
        state.declineNext = false;
        return Response.json({ error: { type: "card_error", code: "card_declined", decline_code: "insufficient_funds", message: "Your card has insufficient funds.", payment_intent: { id: "pi_declined_1" } } }, { status: 402 });
      }
      return Response.json({ id: "pi_saved_card_1", status: "succeeded" });
    }
    return Response.json({ error: { message: `unexpected ${method} ${url}` } }, { status: 500 });
  }) as typeof fetch;
  return { calls, state, fetchImpl };
}

function withStripeEnv(fetchImpl: typeof fetch) {
  const keys = ["PAYMENTS_PROVIDER", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "SPL_APPLICATION_FEE_PERCENT", "GHL_ALLOW_OUTBOUND", "DEMO_MODE"] as const;
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const realFetch = globalThis.fetch;
  process.env.PAYMENTS_PROVIDER = "stripe";
  process.env.STRIPE_SECRET_KEY = "sk_test_placeholder_not_real";
  process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
  process.env.SPL_APPLICATION_FEE_PERCENT = "1";
  delete process.env.GHL_ALLOW_OUTBOUND;
  delete process.env.DEMO_MODE;
  globalThis.fetch = fetchImpl;
  return () => {
    globalThis.fetch = realFetch;
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
}

function signer(ctx: ReturnType<typeof createContext>) {
  return (payload: string, secret = WHSEC) => {
    const t = Math.floor(ctx.now.value.getTime() / 1000);
    return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex")}`;
  };
}

async function hook(ctx: ReturnType<typeof createContext>, event: unknown, secret?: string) {
  const payload = JSON.stringify(event);
  const response = await ctx.app.request("/webhooks/stripe", { method: "POST", body: payload, headers: { "stripe-signature": signer(ctx)(payload, secret) } });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function metadataOf(call: Call): Record<string, string> {
  const form = new URLSearchParams(call.body);
  const meta: Record<string, string> = {};
  for (const [key, value] of form.entries()) if (key.startsWith("metadata[")) meta[key.slice(9, -1)] = value;
  return meta;
}

test("Stripe Connect (stubbed): onboarding, 50% deposit, card + ACH checkout with SPL fee, webhooks, refunds through Stripe and from the dashboard", async () => {
  const stripe = stubStripe();
  const restore = withStripeEnv(stripe.fetchImpl);
  try {
    const ctx = createContext();
    const owner = await login(ctx.app, OWNER);
    const companyId = one<{ company_id: string }>(ctx.db, `SELECT company_id FROM estimates WHERE id = 'est_casey'`)!.company_id;

    // 1. Onboarding: a new Accounts v2 connected account (card + ACH requested) and a hosted onboarding link.
    const connect = await json<{ onboardingUrl: string; settings: { connected: boolean; onlineReady: boolean } }>(await ctx.app.request("/settings/payments/connect", { method: "POST", headers: auth(owner.token) }));
    assert.equal(connect.onboardingUrl, "https://connect.stripe.test/setup/e/abc");
    const created = JSON.parse(stripe.calls.find((call) => call.url.endsWith("/v2/core/accounts"))!.body) as { dashboard: string; configuration: { merchant: { capabilities: Record<string, unknown> } }; defaults: { responsibilities: Record<string, string> } };
    assert.equal(created.dashboard, "full");
    assert.ok(created.configuration.merchant.capabilities.card_payments);
    assert.ok(created.configuration.merchant.capabilities.ach_debit_payments, "ACH requested so ACH checkout works");
    assert.deepEqual(created.defaults.responsibilities, { fees_collector: "stripe", losses_collector: "stripe" });
    assert.equal(connect.settings.onlineReady, false, "not ready until Stripe verifies the account");
    // Stripe finishes verification: account.updated (signed) switches card/ACH on for this company.
    assert.equal((await hook(ctx, { type: "account.updated", account: ACCT, data: { object: { charges_enabled: true } } }, "whsec_wrong")).status, 400, "bad signature refused");
    assert.equal((await hook(ctx, { type: "account.updated", account: ACCT, data: { object: { charges_enabled: true } } })).body.accountUpdated, true);

    // 2. 50% deposit on the estimate, paid by card through Checkout on the contractor's account.
    run(ctx.db, `UPDATE estimates SET deposit_percent = 50 WHERE id = 'est_casey'`);
    const option = (await json<{ estimate: { options: { id: string; total?: number }[] } }>(await ctx.app.request("/estimates/est_casey", { headers: auth(owner.token) }))).estimate.options[0]!;
    const approved = await ctx.app.request("/public/estimates/pubcaseysample/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ optionId: option.id, signerName: "Casey Sample", agreedToTerms: true }) });
    assert.equal(approved.status, 200);
    const publicEst = (await json<{ estimate: { deposit: { amount: number; balance: number }; options: { id: string; total?: number; subtotal?: number }[] } }>(await ctx.app.request("/public/estimates/pubcaseysample"))).estimate;
    const depositCheckout = await json<{ amount: number; url: string; demo: boolean }>(await ctx.app.request("/public/estimates/pubcaseysample/deposit/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "card", amount: 1 }) }));
    assert.equal(depositCheckout.demo, false);
    assert.equal(depositCheckout.amount, publicEst.deposit.amount, "deposit is a fixed amount; a smaller amount in the request is ignored");
    const chosen = publicEst.options.find((item) => item.id === option.id)!;
    const optionTotal = Number(chosen.total ?? chosen.subtotal ?? 0);
    assert.ok(optionTotal > 0, JSON.stringify(chosen).slice(0, 300));
    assert.ok(Math.abs(depositCheckout.amount - optionTotal / 2) <= 0.01, `50% deposit: ${depositCheckout.amount} of ${optionTotal}`);
    const depositCall = stripe.calls.filter((call) => call.url.endsWith("/v1/checkout/sessions")).at(-1)!;
    assert.equal(depositCall.headers["Stripe-Account"], ACCT, "direct charge on the contractor's account");
    const depositForm = new URLSearchParams(depositCall.body);
    assert.equal(depositForm.get("allowed_payment_method_types[0]"), "card");
    assert.equal(depositForm.get("payment_intent_data[application_fee_amount]"), String(Math.round(depositCheckout.amount)), "1% SPL fee in cents");
    const depositMeta = metadataOf(depositCall);
    const paidDeposit = await hook(ctx, { type: "checkout.session.completed", account: ACCT, data: { object: { id: "cs_test_1", payment_intent: "pi_for_cs_test_1", amount_total: Math.round(depositCheckout.amount * 100), payment_status: "paid", metadata: depositMeta } } });
    assert.equal(paidDeposit.body.recorded, true);
    assert.equal((await hook(ctx, { type: "checkout.session.completed", account: ACCT, data: { object: { id: "cs_test_1", amount_total: 1, payment_status: "paid", metadata: depositMeta } } })).body.recorded, false, "replayed event is not recorded twice");

    // 3. Invoice paid by ACH: completed arrives 'unpaid' (bank processing) and only async_payment_succeeded records it.
    const copy = await json<{ jobId: string }>(await ctx.app.request("/estimates/est_casey/copy", { method: "POST", headers: auth(owner.token) }));
    const invoice = (await json<{ invoice: { id: string; balance: number; publicToken: string } }>(await ctx.app.request(`/jobs/${copy.jobId}/invoice`, { method: "POST", headers: auth(owner.token) }))).invoice;
    assert.ok(invoice.balance > 0);
    const achCheckout = await json<{ amount: number; total: number }>(await ctx.app.request(`/public/invoices/${invoice.publicToken}/checkout`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "ach" }) }));
    const achCall = stripe.calls.filter((call) => call.url.endsWith("/v1/checkout/sessions")).at(-1)!;
    assert.equal(new URLSearchParams(achCall.body).get("allowed_payment_method_types[0]"), "us_bank_account");
    assert.equal(new URLSearchParams(achCall.body).get("payment_intent_data[application_fee_amount]"), String(Math.round(achCheckout.amount)), "1% of the invoice amount");
    const achMeta = metadataOf(achCall);
    const achSession = { id: "cs_test_2", payment_intent: "pi_for_cs_test_2", amount_total: Math.round(achCheckout.total * 100), metadata: achMeta };
    assert.equal((await hook(ctx, { type: "checkout.session.completed", account: ACCT, data: { object: { ...achSession, payment_status: "unpaid" } } })).body.recorded, false);
    const settled = await hook(ctx, { type: "checkout.session.async_payment_succeeded", account: ACCT, data: { object: { ...achSession, payment_status: "paid" } } });
    assert.equal(settled.body.recorded, true);
    const paidInvoice = await json<{ invoice: { status: string; balance: number } }>(await ctx.app.request(`/invoices/${invoice.id}`, { headers: auth(owner.token) }));
    assert.equal(paidInvoice.invoice.status, "paid");
    assert.equal(one<{ pipeline_stage: string }>(ctx.db, `SELECT pipeline_stage FROM jobs WHERE id = ?`, copy.jobId)!.pipeline_stage, "Paid");
    const achPayment = one<{ id: string; amount: number; application_fee: number; provider_intent: string }>(ctx.db, `SELECT id, amount, application_fee, provider_intent FROM payments WHERE provider_ref = 'cs_test_2'`)!;
    assert.equal(achPayment.provider_intent, "pi_for_cs_test_2");
    assert.equal(achPayment.application_fee, Math.round(achPayment.amount) / 100);

    // A failed ACH on another session is recorded as failed and doesn't touch the balance.
    const failed = await hook(ctx, { type: "checkout.session.async_payment_failed", account: ACCT, data: { object: { id: "cs_test_fail", amount_total: 5000, payment_status: "unpaid", metadata: achMeta } } });
    assert.equal(failed.body.recorded, true);
    assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM payments WHERE provider_ref = 'cs_test_fail'`)!.status, "failed");
    assert.equal((await json<{ invoice: { status: string } }>(await ctx.app.request(`/invoices/${invoice.id}`, { headers: auth(owner.token) }))).invoice.status, "paid");

    // 4. Refund $100 from SPL: goes to Stripe on the contractor's account (with an idempotency key), invoice reopens.
    await ctx.app.request("/settings/features", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ refunds: true }) });
    const refund = await ctx.app.request(`/payments/${achPayment.id}/refund`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ amount: 100, reason: "Touch-up not needed" }) });
    assert.equal(refund.status, 200, await refund.clone().text());
    const refundCall = stripe.calls.find((call) => call.url.endsWith("/v1/refunds"))!;
    assert.equal(refundCall.headers["Stripe-Account"], ACCT);
    assert.ok(refundCall.headers["Idempotency-Key"]);
    assert.equal(new URLSearchParams(refundCall.body).get("payment_intent"), "pi_for_cs_test_2");
    assert.equal(new URLSearchParams(refundCall.body).get("amount"), "10000");
    const afterRefund = await json<{ invoice: { status: string; balance: number } }>(await ctx.app.request(`/invoices/${invoice.id}`, { headers: auth(owner.token) }));
    assert.equal(afterRefund.invoice.balance, 100);
    // Stripe's refund.created webhook for that same refund doesn't double it.
    assert.equal((await hook(ctx, { type: "refund.created", account: ACCT, data: { object: { id: "re_test_1", amount: 10000, status: "succeeded", payment_intent: "pi_for_cs_test_2" } } })).body.recorded, false);
    // A refund made in the Stripe dashboard (new refund id) shows once, capped at what's left; a replay is ignored.
    const dash = { type: "refund.created", account: ACCT, data: { object: { id: "re_dashboard_9", amount: 5000, status: "succeeded", payment_intent: "pi_for_cs_test_2" } } };
    assert.equal((await hook(ctx, dash)).body.recorded, true);
    assert.equal((await hook(ctx, dash)).body.recorded, false);
    assert.equal((await json<{ invoice: { balance: number } }>(await ctx.app.request(`/invoices/${invoice.id}`, { headers: auth(owner.token) }))).invoice.balance, 150);
    // A refund event from someone else's account matches nothing.
    assert.equal((await hook(ctx, { type: "refund.created", account: "acct_someone_else", data: { object: { id: "re_x", amount: 100, status: "succeeded", payment_intent: "pi_for_cs_test_2" } } })).body.recorded, false);
    // The refund failed later at the bank: marked failed, balance back.
    await hook(ctx, { type: "refund.updated", account: ACCT, data: { object: { id: "re_dashboard_9", amount: 5000, status: "failed", payment_intent: "pi_for_cs_test_2" } } });
    assert.equal((await json<{ invoice: { balance: number } }>(await ctx.app.request(`/invoices/${invoice.id}`, { headers: auth(owner.token) }))).invoice.balance, 100);
    // Refunding the deposit (a Checkout payment without a stored intent) looks the intent up from the session first.
    const depositPayment = one<{ id: string }>(ctx.db, `SELECT id FROM payments WHERE provider_ref = 'cs_test_1'`)!;
    run(ctx.db, `UPDATE payments SET provider_intent = NULL WHERE id = ?`, depositPayment.id);
    assert.equal((await ctx.app.request(`/payments/${depositPayment.id}/refund`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ amount: 10 }) })).status, 200);
    assert.ok(stripe.calls.some((call) => call.method === "GET" && call.url.endsWith("/v1/checkout/sessions/cs_test_1") && call.headers["Stripe-Account"] === ACCT));
    assert.equal(companyId.length > 0, true);
  } finally {
    restore();
  }
});

test("Stripe Connect (stubbed): saved-card charge sends the SPL fee and an idempotency key; a decline is recorded as failed, not a 502", async () => {
  const stripe = stubStripe();
  const restore = withStripeEnv(stripe.fetchImpl);
  try {
    const ctx = createContext();
    const owner = await login(ctx.app, OWNER);
    await ctx.app.request("/settings/payments/connect", { method: "POST", headers: auth(owner.token) });
    await hook(ctx, { type: "account.updated", account: ACCT, data: { object: { charges_enabled: true } } });
    await ctx.app.request("/settings/features", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ card_on_file: true }) });
    await ctx.app.request("/estimates/est_casey", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ depositAmount: 0 }) });
    const option = (await json<{ estimate: { options: { id: string }[] } }>(await ctx.app.request("/estimates/est_casey", { headers: auth(owner.token) }))).estimate.options[0]!;
    await ctx.app.request("/public/estimates/pubcaseysample/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ optionId: option.id, signerName: "Casey Sample", agreedToTerms: true }) });
    const copy = await json<{ jobId: string }>(await ctx.app.request("/estimates/est_casey/copy", { method: "POST", headers: auth(owner.token) }));
    const invoice = (await json<{ invoice: { id: string; balance: number } }>(await ctx.app.request(`/jobs/${copy.jobId}/invoice`, { method: "POST", headers: auth(owner.token) }))).invoice;
    const customerId = one<{ customer_id: string; company_id: string }>(ctx.db, `SELECT customer_id, company_id FROM invoices WHERE id = ?`, invoice.id)!;
    const cardId = id("card");
    run(ctx.db, `INSERT INTO customer_cards (id, company_id, customer_id, brand, last4, exp_month, exp_year, provider, provider_ref, provider_customer, is_default, consent_text, created_by, created_at) VALUES (?, ?, ?, 'Visa', '4242', 12, 2030, 'stripe', 'pm_test_saved', 'cus_test_saved', 1, 'ok', NULL, ?)`, cardId, customerId.company_id, customerId.customer_id, ctx.now.value.toISOString());

    stripe.state.declineNext = true;
    const declined = await ctx.app.request(`/invoices/${invoice.id}/field-charge`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ method: "card_on_file", cardId, amount: 100 }) });
    assert.equal(declined.status, 200, await declined.clone().text());
    const declinedBody = await json<{ ok: boolean; paymentId: string }>(declined);
    assert.equal(declinedBody.ok, false);
    assert.equal(one<{ status: string; note: string }>(ctx.db, `SELECT status, note FROM payments WHERE id = ?`, declinedBody.paymentId)!.status, "failed");

    const charged = await json<{ ok: boolean }>(await ctx.app.request(`/invoices/${invoice.id}/field-charge`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ method: "card_on_file", cardId, amount: 100 }) }));
    assert.equal(charged.ok, true);
    const intents = stripe.calls.filter((call) => call.url.endsWith("/v1/payment_intents"));
    assert.equal(intents.length, 2);
    assert.equal(intents[1].headers["Stripe-Account"], ACCT);
    assert.equal(new URLSearchParams(intents[1].body).get("application_fee_amount"), "100", "1% of $100 = $1.00 collected on the charge");
    assert.ok(intents[0].headers["Idempotency-Key"] && intents[1].headers["Idempotency-Key"]);
    assert.notEqual(intents[0].headers["Idempotency-Key"], intents[1].headers["Idempotency-Key"], "a retry after a recorded decline is a new attempt");
  } finally {
    restore();
  }
});

test("Stripe webhook: refused outside Stripe mode and with stale or tampered signatures", async () => {
  const stripe = stubStripe();
  const restore = withStripeEnv(stripe.fetchImpl);
  try {
    const ctx = createContext();
    const event = { type: "account.updated", account: ACCT, data: { object: { charges_enabled: true } } };
    const payload = JSON.stringify(event);
    const t = Math.floor(ctx.now.value.getTime() / 1000) - 3600;
    const stale = `t=${t},v1=${createHmac("sha256", WHSEC).update(`${t}.${payload}`).digest("hex")}`;
    assert.equal((await ctx.app.request("/webhooks/stripe", { method: "POST", body: payload, headers: { "stripe-signature": stale } })).status, 400, "older than 5 minutes");
    const good = signer(ctx)(payload);
    assert.equal((await ctx.app.request("/webhooks/stripe", { method: "POST", body: payload.replace("true", "false"), headers: { "stripe-signature": good } })).status, 400, "body changed after signing");
    assert.equal((await ctx.app.request("/webhooks/stripe", { method: "POST", body: payload, headers: {} })).status, 400);
    delete process.env.STRIPE_WEBHOOK_SECRET;
    assert.equal((await ctx.app.request("/webhooks/stripe", { method: "POST", body: payload, headers: { "stripe-signature": good } })).status, 404, "no webhook secret: endpoint off");
  } finally {
    restore();
  }
});
