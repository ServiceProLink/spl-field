import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { one, run } from "../src/db";
import { setBillingFetch } from "../src/services/stripeBilling";
import { auth, createContext } from "./helpers";

// Connector go-live (Dec 9 2026): SPL subscription billing against a fake Stripe in test mode.
// The real Stripe test account was also checked on the demo machine (price tiers, webhook events, tax, cancel); see GO_LIVE_CONNECTORS.md.

type Ctx = ReturnType<typeof createContext>;
const json = async <T = any>(response: Response) => (await response.json()) as T;
const DAY = 86_400_000;
const ENV = ["SPL_BILLING_PROVIDER", "SPL_BILLING_STRIPE_KEY", "SPL_BILLING_PRICE_ID", "SPL_BILLING_WEBHOOK_SECRET", "SPL_BILLING_AUTOMATIC_TAX", "SPL_TRIAL_CARD_REQUIRED"] as const;

async function signup(ctx: Ctx, name: string, email: string) {
  const r = await ctx.app.request("/public/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ companyName: name, ownerName: `${name} Owner`, email, password: "correct horse battery", phone: "(850) 555-0177", city: "Pensacola", state: "FL", postalCode: "32501", acceptTerms: true }) });
  assert.equal(r.status, 201);
  return json<{ token: string; companyId: string }>(r);
}
const post = (ctx: Ctx, token: string, path: string, body?: unknown) => ctx.app.request(path, { method: "POST", headers: auth(token), body: body === undefined ? undefined : JSON.stringify(body) });
const sub = (ctx: Ctx, companyId: string) => one<any>(ctx.db, `SELECT * FROM subscriptions WHERE company_id = ?`, companyId)!;
function hook(ctx: Ctx, event: Record<string, unknown>) {
  const payload = JSON.stringify({ livemode: false, ...event });
  const t = Math.floor(ctx.now.value.getTime() / 1000);
  const sig = createHmac("sha256", "whsec_test_fake_secret").update(`${t}.${payload}`).digest("hex");
  return ctx.app.request("/webhooks/spl-billing", { method: "POST", headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=${sig}` }, body: payload });
}

async function withFakeStripe(tax: boolean, fn: (calls: { method: string; path: string; body: URLSearchParams }[]) => Promise<void>) {
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  process.env.SPL_BILLING_PROVIDER = "stripe_test";
  process.env.SPL_BILLING_STRIPE_KEY = "sk_test_fake_for_unit_tests";
  process.env.SPL_BILLING_PRICE_ID = "price_test_graduated";
  process.env.SPL_BILLING_WEBHOOK_SECRET = "whsec_test_fake_secret";
  if (tax) process.env.SPL_BILLING_AUTOMATIC_TAX = "1"; else delete process.env.SPL_BILLING_AUTOMATIC_TAX;
  const calls: { method: string; path: string; body: URLSearchParams }[] = [];
  setBillingFetch(async (url, init) => {
    const path = new URL(url).pathname;
    const body = new URLSearchParams(init.body ?? "");
    calls.push({ method: init.method, path, body });
    let data: unknown = { livemode: false };
    if (path === "/v1/customers") data = { id: "cus_test_golive", livemode: false };
    else if (path === "/v1/checkout/sessions") data = { id: `cs_test_${calls.length}`, url: "https://checkout.stripe.com/c/pay/cs_test", livemode: false };
    else if (path === "/v1/setup_intents/seti_1") data = { id: "seti_1", status: "succeeded", payment_method: { id: "pm_1", card: { brand: "visa", last4: "4242" } }, livemode: false };
    else if (path === "/v1/customers/cus_test_golive") data = init.method === "GET" ? { id: "cus_test_golive", invoice_settings: { default_payment_method: "pm_1" }, livemode: false } : { id: "cus_test_golive", livemode: false };
    else if (path === "/v1/subscriptions") data = { id: "sub_test_golive", object: "subscription", customer: "cus_test_golive", status: "trialing", livemode: false, metadata: {}, trial_end: Number(body.get("trial_end")), items: { data: [{ id: "si_1", quantity: Number(body.get("items[0][quantity]")) }] } };
    else if (path.startsWith("/v1/subscriptions/")) data = { id: "sub_test_golive", livemode: false };
    return { ok: true, json: async () => data };
  });
  try {
    await fn(calls);
  } finally {
    setBillingFetch(null);
    for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
}

for (const tax of [false, true]) {
  test(`billing go-live, tax flag ${tax ? "ON" : "off"}: card-first setup Checkout ${tax ? "collects the address Stripe Tax needs" : "asks for no address"}; trial subscription ${tax ? "has" : "has no"} automatic tax`, async () => {
    await withFakeStripe(tax, async (calls) => {
      process.env.SPL_TRIAL_CARD_REQUIRED = "1";
      const ctx = createContext();
      const a = await signup(ctx, `Tax ${tax} Floors`, `owner@tax${tax}.example`);
      assert.equal(sub(ctx, a.companyId).card_required, 1, "card-required flag stamped at signup");
      assert.equal((await post(ctx, a.token, "/lead-sources", { name: "x" })).status, 402, "read-only until a card is on file");
      assert.equal((await json(await ctx.app.request("/billing", { headers: auth(a.token) }))).config?.automaticTax ?? tax, tax);
      await post(ctx, a.token, "/billing/checkout");
      const setup = calls.find((c) => c.path === "/v1/checkout/sessions")!;
      assert.equal(setup.body.get("mode"), "setup");
      assert.equal(setup.body.get("billing_address_collection"), tax ? "required" : null);
      assert.equal(setup.body.get("customer_update[address]"), tax ? "auto" : null);
      assert.equal((await hook(ctx, { id: "evt_setup", type: "checkout.session.completed", data: { object: { id: "cs_x", mode: "setup", customer: "cus_test_golive", setup_intent: "seti_1", metadata: { spl_company_id: a.companyId } } } })).status, 200);
      assert.ok(sub(ctx, a.companyId).card_added_at);
      assert.ok((await post(ctx, a.token, "/lead-sources", { name: "after card" })).status < 300, "card on file unlocks the app");
      const r = await ctx.app.request("/settings/ghl-connection", { method: "PUT", headers: auth(a.token), body: JSON.stringify({ outboundEnabled: true }) });
      assert.ok(r.status < 300);
      const created = calls.find((c) => c.path === "/v1/subscriptions" && c.method === "POST")!;
      assert.ok(created, "subscription created when the trial clock starts");
      assert.equal(created.body.get("automatic_tax[enabled]"), tax ? "true" : null);
      assert.equal(created.body.get("payment_behavior"), "error_if_incomplete");
      assert.equal(created.body.get("trial_end"), String(Math.floor((ctx.now.value.getTime() + 30 * DAY) / 1000)));
    });
  });
}

test("billing go-live webhooks: invoice failed -> grace -> read-only; invoice paid unlocks at once; $0 trial invoice changes nothing; cancel -> read-only; duplicate ignored; Partner never moves", async () => {
  await withFakeStripe(false, async () => {
    const ctx = createContext();
    const a = await signup(ctx, "Webhook Floors", "owner@webhookfloors.example");
    run(ctx.db, `UPDATE subscriptions SET status = 'active', provider = 'stripe_test', provider_customer_id = 'cus_wh_1', provider_subscription_id = 'sub_wh_1', trial_ends_at = NULL WHERE company_id = ?`, a.companyId);
    const failed = { id: "evt_fail_1", type: "invoice.payment_failed", data: { object: { id: "in_1", customer: "cus_wh_1", amount_due: 12000 } } };
    assert.equal((await hook(ctx, failed)).status, 200);
    assert.equal(sub(ctx, a.companyId).status, "past_due");
    const graceStart = sub(ctx, a.companyId).current_period_end;
    assert.equal(((await json(await hook(ctx, failed))) as any).duplicate, true, "same event id twice is a no-op");
    ctx.now.value = new Date(ctx.now.value.getTime() + 2 * DAY);
    assert.equal((await hook(ctx, { ...failed, id: "evt_fail_2" })).status, 200);
    assert.equal(sub(ctx, a.companyId).current_period_end, graceStart, "a retry failure does not restart the grace clock");
    ctx.now.value = new Date(ctx.now.value.getTime() + 30 * DAY);
    const login = await json(await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "owner@webhookfloors.example", password: "correct horse battery" }) }));
    assert.equal((await post(ctx, login.token, "/lead-sources", { name: "locked" })).status, 402, "past grace -> read-only");
    assert.equal((await hook(ctx, { id: "evt_zero", type: "invoice.paid", data: { object: { id: "in_0", customer: "cus_wh_1", amount_due: 0 } } })).status, 200);
    assert.equal(sub(ctx, a.companyId).status, "past_due", "a $0 invoice is not the overdue bill");
    assert.equal((await hook(ctx, { id: "evt_paid", type: "invoice.paid", data: { object: { id: "in_1", customer: "cus_wh_1", amount_due: 12000 } } })).status, 200);
    assert.equal(sub(ctx, a.companyId).status, "active");
    assert.ok((await post(ctx, login.token, "/lead-sources", { name: "unlocked" })).status < 300, "paid bill unlocks without waiting for the subscription event");
    const events = one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM billing_events WHERE company_id = ? AND kind IN ('invoice_paid','payment_failed')`, a.companyId)!.n;
    assert.equal(events, 4);
    assert.equal((await hook(ctx, { id: "evt_del", type: "customer.subscription.deleted", data: { object: { id: "sub_wh_1", object: "subscription", customer: "cus_wh_1", status: "canceled", canceled_at: Math.floor(ctx.now.value.getTime() / 1000), metadata: { spl_company_id: a.companyId }, items: { data: [{ id: "si", quantity: 1 }] } } } })).status, 200);
    assert.equal(sub(ctx, a.companyId).status, "canceled");
    assert.equal((await post(ctx, login.token, "/lead-sources", { name: "after cancel" })).status, 402);
    assert.equal((await hook(ctx, { id: "evt_twe", type: "customer.subscription.trial_will_end", data: { object: { id: "sub_wh_1", object: "subscription", customer: "cus_wh_1", status: "canceled", metadata: { spl_company_id: a.companyId }, items: { data: [] } } } })).status, 200, "subscribed event types never 500");
    // Partner (Fortress) is never moved by billing events, even with a matching customer id.
    run(ctx.db, `INSERT INTO subscriptions (company_id, plan, status, provider, provider_customer_id, updated_at) VALUES ('co_fortress', 'partner', 'active', 'stripe_test', 'cus_fortress', ?)
      ON CONFLICT(company_id) DO UPDATE SET plan = 'partner', status = 'active', provider_customer_id = 'cus_fortress'`, ctx.now.value.toISOString());
    const before = sub(ctx, "co_fortress");
    await hook(ctx, { id: "evt_f1", type: "invoice.payment_failed", data: { object: { customer: "cus_fortress", amount_due: 8000 } } });
    await hook(ctx, { id: "evt_f2", type: "invoice.paid", data: { object: { customer: "cus_fortress", amount_due: 8000 } } });
    assert.equal(sub(ctx, "co_fortress").status, before.status);
    assert.equal(sub(ctx, "co_fortress").plan, "partner");
    // Wrong mode and bad signature are refused.
    const live = JSON.stringify({ id: "evt_live", type: "invoice.paid", livemode: true, data: { object: {} } });
    const t = Math.floor(ctx.now.value.getTime() / 1000);
    const sig = createHmac("sha256", "whsec_test_fake_secret").update(`${t}.${live}`).digest("hex");
    assert.equal((await ctx.app.request("/webhooks/spl-billing", { method: "POST", headers: { "stripe-signature": `t=${t},v1=${sig}` }, body: live })).status, 400);
    assert.equal((await ctx.app.request("/webhooks/spl-billing", { method: "POST", headers: { "stripe-signature": `t=${t},v1=${"0".repeat(64)}` }, body: JSON.stringify(failed) })).status, 400);
  });
});
