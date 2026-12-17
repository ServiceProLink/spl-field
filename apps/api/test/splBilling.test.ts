import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { one, run } from "../src/db";
import { IDS } from "../src/seed";
import { assertBillingConfigSafe, billingProvider, seatQuote, setBillingFetch, syncSeats } from "../src/services/stripeBilling";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const json = async <T>(response: Response) => (await response.json()) as T;
const ENV = ["SPL_BILLING_PROVIDER", "SPL_BILLING_STRIPE_KEY", "SPL_BILLING_PRICE_ID", "SPL_BILLING_WEBHOOK_SECRET"] as const;
const WHSEC = "whsec_test_fake_secret";

async function withTestStripe(fn: (calls: { method: string; path: string; body: URLSearchParams }[]) => Promise<void>) {
  const saved = Object.fromEntries(ENV.map((key) => [key, process.env[key]]));
  process.env.SPL_BILLING_PROVIDER = "stripe_test";
  process.env.SPL_BILLING_STRIPE_KEY = "sk_test_fake_for_unit_tests";
  process.env.SPL_BILLING_PRICE_ID = "price_test_graduated";
  process.env.SPL_BILLING_WEBHOOK_SECRET = WHSEC;
  const calls: { method: string; path: string; body: URLSearchParams }[] = [];
  setBillingFetch(async (url, init) => {
    const path = new URL(url).pathname;
    const body = new URLSearchParams(init.body ?? "");
    calls.push({ method: init.method, path, body });
    assert.match(init.headers.Authorization, /^Bearer sk_test_/);
    let data: unknown = {};
    if (path === "/v1/customers") data = { id: "cus_test_1", livemode: false };
    else if (path === "/v1/checkout/sessions") data = { id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1", livemode: false };
    else if (path === "/v1/billing_portal/sessions") data = { url: "https://billing.stripe.com/p/session/test_1", livemode: false };
    else if (path.startsWith("/v1/subscriptions/")) data = { id: "sub_test_1", customer: "cus_test_1", status: "active", livemode: false, items: { data: [{ id: "si_test_1", quantity: 1 }] } };
    else if (path.startsWith("/v1/subscription_items/")) data = { id: "si_test_1", quantity: Number(body.get("quantity")), livemode: false };
    return { ok: true, json: async () => data };
  });
  try {
    await fn(calls);
  } finally {
    setBillingFetch(null);
    for (const key of ENV) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  }
}

async function signup(ctx: Ctx, name: string, email: string) {
  const response = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: name, ownerName: `${name} Owner`, email, password: "correct horse battery", phone: "(850) 555-0177", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true }),
  });
  assert.equal(response.status, 201);
  return json<{ token: string; companyId: string }>(response);
}

function signed(ctx: Ctx, event: unknown, secret = WHSEC) {
  const payload = JSON.stringify(event);
  const t = Math.floor(ctx.now.value.getTime() / 1000);
  const sig = createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
  return { method: "POST", headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=${sig}` }, body: payload };
}

test("seat math: $80 covers 5 users, $20 per user after that, Partner is free", () => {
  assert.equal(seatQuote(1).totalCents, 8000);
  assert.equal(seatQuote(5).totalCents, 8000);
  assert.equal(seatQuote(6).totalCents, 10000);
  assert.deepEqual([seatQuote(12).extraSeats, seatQuote(12).totalCents], [7, 22000]);
  assert.equal(seatQuote(40, true).totalCents, 0);
  assert.match(seatQuote(7).label, /\$80 \(first 5 users\) \+ 2 × \$20 = \$120\/mo/);
});

test("billing key guard: live keys only on the live app with stripe_live, test keys only on demo/tests; mock default; webhook 404 without config", async () => {
  const KEYS = ["SPL_BILLING_STRIPE_KEY", "SPL_BILLING_PROVIDER", "SPL_BILLING_PRICE_ID", "SPL_BILLING_WEBHOOK_SECRET", "DEMO_MODE", "NODE_ENV", "FLY_APP_NAME"] as const;
  const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  const reset = () => { for (const key of KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; };
  try {
    // Live keys on a non-live app (a test run, the demo, any other Fly app): refused.
    for (const key of ["sk_live_not_allowed", "rk_live_not_allowed"]) {
      process.env.SPL_BILLING_STRIPE_KEY = key;
      process.env.SPL_BILLING_PROVIDER = "stripe_live";
      process.env.SPL_BILLING_PRICE_ID = "price_live_x";
      process.env.SPL_BILLING_WEBHOOK_SECRET = "whsec_live_x";
      delete process.env.FLY_APP_NAME;
      assert.throws(() => assertBillingConfigSafe(), /only accepted on the live app/);
      process.env.FLY_APP_NAME = "spl-field-demo-api";
      assert.throws(() => assertBillingConfigSafe(), /only accepted on the live app/);
      process.env.FLY_APP_NAME = "serviceprolink-api";
      process.env.DEMO_MODE = "1";
      assert.throws(() => assertBillingConfigSafe(), /DEMO_MODE=1 refuses a live Stripe key/);
      delete process.env.DEMO_MODE;
      process.env.NODE_ENV = "production";
      assert.doesNotThrow(() => assertBillingConfigSafe(), "live key accepted on the live app");
      assert.equal(billingProvider(), "stripe_live");
      // Live key but provider still stripe_test / missing webhook secret / missing price: refused.
      process.env.SPL_BILLING_PROVIDER = "stripe_test";
      assert.throws(() => assertBillingConfigSafe(), /needs SPL_BILLING_PROVIDER=stripe_live/);
      process.env.SPL_BILLING_PROVIDER = "stripe_live";
      delete process.env.SPL_BILLING_WEBHOOK_SECRET;
      assert.throws(() => assertBillingConfigSafe(), /needs SPL_BILLING_WEBHOOK_SECRET/);
      process.env.SPL_BILLING_WEBHOOK_SECRET = "whsec_live_x";
      delete process.env.SPL_BILLING_PRICE_ID;
      assert.throws(() => assertBillingConfigSafe(), /needs SPL_BILLING_PRICE_ID/);
      reset();
    }
    // The live app never runs on a test key, even with stripe_live.
    process.env.FLY_APP_NAME = "serviceprolink-api";
    process.env.NODE_ENV = "production";
    delete process.env.DEMO_MODE;
    process.env.SPL_BILLING_STRIPE_KEY = "sk_test_ok_on_demo_only";
    process.env.SPL_BILLING_PROVIDER = "stripe_test";
    process.env.SPL_BILLING_PRICE_ID = "price_test_x";
    assert.throws(() => assertBillingConfigSafe(), /refused outside the demo/);
    process.env.SPL_BILLING_PROVIDER = "stripe_live";
    assert.throws(() => assertBillingConfigSafe(), /refused outside the demo/);
    assert.equal(billingProvider(), "mock", "stripe_live + test key is never live billing");
    // A test key is allowed on the demo.
    process.env.DEMO_MODE = "1";
    process.env.SPL_BILLING_PROVIDER = "stripe_test";
    assert.doesNotThrow(() => assertBillingConfigSafe());
    // stripe_live without any key, or a garbage key: refused.
    reset();
    process.env.SPL_BILLING_PROVIDER = "stripe_live";
    assert.throws(() => assertBillingConfigSafe(), /needs a live key/);
    process.env.SPL_BILLING_STRIPE_KEY = "pk_live_publishable";
    assert.throws(() => assertBillingConfigSafe(), /secret or restricted key/);
  } finally {
    reset();
  }
  const ctx = createContext();
  assert.equal((await ctx.app.request("/webhooks/spl-billing", { method: "POST", body: "{}" })).status, 404);
  const plans = await json<{ provider: string; pricing: { baseCents: number; extraSeatCents: number; includedSeats: number } }>(await ctx.app.request("/public/plans"));
  assert.deepEqual([plans.provider, plans.pricing.baseCents, plans.pricing.includedSeats, plans.pricing.extraSeatCents], ["mock", 8000, 5, 2000]);
});

test("Stripe test mode: Checkout uses the graduated price with quantity = active users; portal; webhooks drive status", async () => {
  await withTestStripe(async (calls) => {
    const ctx = createContext();
    const owner = await signup(ctx, "Stripe Test Floors", "owner@stripetest.example");
    for (const n of [1, 2, 3, 4, 5, 6]) {
      await ctx.app.request("/team/invite", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ name: `Tech ${n}`, email: `tech${n}@stripetest.example`, role: "crew_member" }) });
    }
    const billing = await json<{ provider: string; seats: number; quote: { totalCents: number; extraSeats: number } }>(await ctx.app.request("/billing", { headers: auth(owner.token) }));
    assert.deepEqual([billing.provider, billing.seats, billing.quote.extraSeats, billing.quote.totalCents], ["stripe_test", 7, 2, 12000]);
    // Mock subscribe is off when Stripe is configured.
    assert.equal((await ctx.app.request("/billing/subscribe", { method: "POST", headers: auth(owner.token), body: "{}" })).status, 409);

    // Clock already started (texting on, 20 days left): a normal subscription Checkout that carries the real trial end.
    const trialEnd = new Date(ctx.now.value.getTime() + 20 * 86_400_000);
    run(ctx.db, `UPDATE subscriptions SET trial_ends_at = ? WHERE company_id = ?`, trialEnd.toISOString(), owner.companyId);
    const checkout = await json<{ mode: string; url: string }>(await ctx.app.request("/billing/checkout", { method: "POST", headers: auth(owner.token) }));
    assert.equal(checkout.mode, "stripe_test");
    assert.match(checkout.url, /checkout\.stripe\.com/);
    const session = calls.find((call) => call.path === "/v1/checkout/sessions")!;
    assert.equal(session.body.get("mode"), "subscription");
    assert.equal(session.body.get("line_items[0][price]"), "price_test_graduated");
    assert.equal(session.body.get("line_items[0][quantity]"), "7");
    assert.equal(session.body.get("subscription_data[metadata][spl_company_id]"), owner.companyId);
    assert.equal(session.body.get("subscription_data[trial_end]"), String(Math.floor(trialEnd.getTime() / 1000)), "remaining trial carries into Stripe");
    assert.equal(session.body.get("allowed_payment_method_types[0]"), "card");
    assert.equal(session.body.get("automatic_tax[enabled]"), null, "tax stays off until a registration exists");
    process.env.SPL_BILLING_AUTOMATIC_TAX = "1";
    await ctx.app.request("/billing/checkout", { method: "POST", headers: auth(owner.token) });
    delete process.env.SPL_BILLING_AUTOMATIC_TAX;
    const taxed = calls.filter((call) => call.path === "/v1/checkout/sessions").at(-1)!;
    assert.deepEqual([taxed.body.get("automatic_tax[enabled]"), taxed.body.get("billing_address_collection"), taxed.body.get("customer_update[address]")], ["true", "required", "auto"]);
    assert.equal(calls.filter((call) => call.path === "/v1/customers").length, 1, "customer reused");
    assert.equal(one<{ provider_customer_id: string }>(ctx.db, `SELECT provider_customer_id FROM subscriptions WHERE company_id = ?`, owner.companyId)!.provider_customer_id, "cus_test_1");


    const sub = { id: "sub_test_1", object: "subscription", customer: "cus_test_1", status: "active", livemode: false, metadata: { spl_company_id: owner.companyId }, items: { data: [{ id: "si_test_1", quantity: 7, current_period_end: Math.floor(ctx.now.value.getTime() / 1000) + 30 * 86400 }] } };
    const ok = await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_1", type: "customer.subscription.created", livemode: false, data: { object: sub } }));
    assert.equal(ok.status, 200);
    let row = one<{ status: string; plan: string; provider: string; seats: number }>(ctx.db, `SELECT status, plan, provider, seats FROM subscriptions WHERE company_id = ?`, owner.companyId)!;
    assert.deepEqual([row.status, row.plan, row.provider, row.seats], ["active", "standard", "stripe_test", 7]);

    // Bad signature, live event and replay.
    assert.equal((await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_x", type: "customer.subscription.deleted", data: { object: sub } }, "whsec_wrong"))).status, 400);
    assert.equal((await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_live", type: "customer.subscription.deleted", livemode: true, data: { object: sub } }))).status, 400);
    const replay = await json<{ duplicate?: boolean }>(await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_1", type: "customer.subscription.created", livemode: false, data: { object: sub } })));
    assert.equal(replay.duplicate, true);

    // Failed invoice -> past_due -> read-only after the grace period.
    await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_2", type: "invoice.payment_failed", livemode: false, data: { object: { customer: "cus_test_1", amount_due: 12000 } } }));
    assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM subscriptions WHERE company_id = ?`, owner.companyId)!.status, "past_due");
    ctx.now.value = new Date(ctx.now.value.getTime() + 2 * 86_400_000);
    const inGrace = await json<{ access: { mode: string } }>(await ctx.app.request("/auth/me", { headers: auth(owner.token) }));
    assert.equal(inGrace.access.mode, "full", "still inside the 10-day grace period");
    await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_2b", type: "invoice.payment_failed", livemode: false, data: { object: { customer: "cus_test_1", amount_due: 12000 } } }));
    ctx.now.value = new Date(ctx.now.value.getTime() + 9 * 86_400_000);
    const me = await json<{ access: { mode: string; code: string } }>(await ctx.app.request("/auth/me", { headers: auth(owner.token) }));
    assert.deepEqual([me.access.mode, me.access.code], ["read_only", "PAST_DUE"]);
    // Card fixed in the portal -> Stripe sends active again -> full access.
    const portal = await json<{ url: string }>(await ctx.app.request("/billing/portal", { method: "POST", headers: auth(owner.token) }));
    assert.match(portal.url, /billing\.stripe\.com/);
    await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_3", type: "customer.subscription.updated", livemode: false, data: { object: { ...sub, items: { data: [{ id: "si_test_1", quantity: 7, current_period_end: Math.floor(ctx.now.value.getTime() / 1000) + 30 * 86400 }] } } } }));
    const me2 = await json<{ access: { mode: string } }>(await ctx.app.request("/auth/me", { headers: auth(owner.token) }));
    assert.equal(me2.access.mode, "full");

    // Seat sync: one user leaves -> quantity 6 (prorated by Stripe).
    run(ctx.db, `UPDATE users SET active = 0 WHERE lower(email) = 'tech6@stripetest.example'`);
    const synced = await syncSeats({ db: ctx.db, now: () => ctx.now.value } as never, owner.companyId);
    assert.deepEqual(synced, { changed: true, seats: 6 });
    const item = calls.find((call) => call.path === "/v1/subscription_items/si_test_1")!;
    assert.deepEqual([item.body.get("quantity"), item.body.get("proration_behavior")], ["6", "create_prorations"]);

    // Cancel in Stripe -> canceled -> read-only.
    await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_4", type: "customer.subscription.deleted", livemode: false, data: { object: { ...sub, status: "canceled" } } }));
    const me3 = await json<{ access: { code: string } }>(await ctx.app.request("/auth/me", { headers: auth(owner.token) }));
    assert.equal(me3.access.code, "CANCELED");
  });
});

test("Stripe webhooks can't move another company's billing, and never touch Partner (Fortress)", async () => {
  await withTestStripe(async () => {
    const ctx = createContext();
    const a = await signup(ctx, "Company A Floors", "owner@a-floors.example");
    const b = await signup(ctx, "Company B Floors", "owner@b-floors.example");
    run(ctx.db, `UPDATE subscriptions SET provider_customer_id = 'cus_test_A' WHERE company_id = ?`, a.companyId);
    run(ctx.db, `INSERT INTO subscriptions (company_id, plan, status, provider, updated_at) VALUES (?, 'partner', 'active', 'mock', ?) ON CONFLICT(company_id) DO UPDATE SET plan = 'partner', status = 'active'`, IDS.company, ctx.now.value.toISOString());
    const before = one<{ status: string }>(ctx.db, `SELECT status FROM subscriptions WHERE company_id = ?`, b.companyId)!.status;
    // A's customer id with B's company id in metadata: ignored.
    await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_mix", type: "customer.subscription.deleted", livemode: false, data: { object: { id: "sub_x", customer: "cus_test_A", status: "canceled", metadata: { spl_company_id: b.companyId } } } }));
    assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM subscriptions WHERE company_id = ?`, b.companyId)!.status, before);
    assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM subscriptions WHERE company_id = ?`, a.companyId)!.status, "trialing");
    // Partner: ignored.
    await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_p", type: "customer.subscription.deleted", livemode: false, data: { object: { id: "sub_p", customer: "cus_test_P", status: "canceled", metadata: { spl_company_id: IDS.company } } } }));
    assert.deepEqual(Object.values(one<{ plan: string; status: string }>(ctx.db, `SELECT plan, status FROM subscriptions WHERE company_id = ?`, IDS.company)!), ["partner", "active"]);
    const dawn = await login(ctx.app, "dmenke2222@gmail.com");
    const billing = await json<{ quote: { totalCents: number } }>(await ctx.app.request("/billing", { headers: auth(dawn.token) }));
    assert.equal(billing.quote.totalCents, 0, "Fortress is free");
    // Fortress owner can't start a Stripe checkout.
    const rickEmail = one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.rick)!.email;
    const rick = await login(ctx.app, rickEmail);
    assert.equal((await ctx.app.request("/billing/checkout", { method: "POST", headers: auth(rick.token) })).status, 409);
  });
});

test("Stripe LIVE mode (live app only): setup Checkout, live webhooks accepted, test objects/events refused, Partner untouched", async () => {
  const KEYS = ["SPL_BILLING_PROVIDER", "SPL_BILLING_STRIPE_KEY", "SPL_BILLING_PRICE_ID", "SPL_BILLING_WEBHOOK_SECRET", "FLY_APP_NAME", "DEMO_MODE"] as const;
  const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  process.env.FLY_APP_NAME = "serviceprolink-api";
  delete process.env.DEMO_MODE;
  process.env.SPL_BILLING_PROVIDER = "stripe_live";
  process.env.SPL_BILLING_STRIPE_KEY = "rk_live_fake_for_unit_tests";
  process.env.SPL_BILLING_PRICE_ID = "price_live_graduated";
  process.env.SPL_BILLING_WEBHOOK_SECRET = WHSEC;
  let liveFlag = true;
  const calls: { path: string; body: URLSearchParams }[] = [];
  setBillingFetch(async (url, init) => {
    const path = new URL(url).pathname;
    const body = new URLSearchParams(init.body ?? "");
    calls.push({ path, body });
    assert.match(init.headers.Authorization, /^Bearer rk_live_/);
    let data: unknown = {};
    if (path === "/v1/customers") data = { id: "cus_live_1", livemode: liveFlag };
    else if (path === "/v1/checkout/sessions") data = { id: "cs_live_1", url: "https://checkout.stripe.com/c/pay/cs_live_1", livemode: liveFlag };
    else if (path === "/v1/billing_portal/sessions") data = { url: "https://billing.stripe.com/p/session/live_1", livemode: liveFlag };
    return { ok: true, json: async () => data };
  });
  try {
    assert.doesNotThrow(() => assertBillingConfigSafe());
    const ctx = createContext();
    const owner = await signup(ctx, "Live Floors", "owner@livefloors.example");
    const billing = await json<{ provider: string; cardCollection: string }>(await ctx.app.request("/billing", { headers: auth(owner.token) }));
    assert.deepEqual([billing.provider, billing.cardCollection], ["stripe_live", "stripe"]);
    // Clock not started: setup-mode Checkout, card only.
    const checkout = await json<{ mode: string; url: string }>(await ctx.app.request("/billing/checkout", { method: "POST", headers: auth(owner.token) }));
    assert.equal(checkout.mode, "stripe_live");
    const session = calls.find((call) => call.path === "/v1/checkout/sessions")!;
    assert.deepEqual([session.body.get("mode"), session.body.get("allowed_payment_method_types[0]"), session.body.get("allowed_payment_method_types[1]")], ["setup", "card", null]);
    assert.equal(session.body.get("success_url"), "http://web.test/settings/billing?checkout=done", "returns to the office web app, not localhost");
    assert.equal(one<{ provider: string }>(ctx.db, `SELECT provider FROM subscriptions WHERE company_id = ?`, owner.companyId)!.provider, "stripe_live");
    // A test-mode object coming back on the live server is refused.
    liveFlag = false;
    assert.equal((await ctx.app.request("/billing/portal", { method: "POST", headers: auth(owner.token) })).status, 502);
    liveFlag = true;
    // Webhooks: live event accepted, test event refused, bad signature refused.
    const sub = { id: "sub_live_1", object: "subscription", customer: "cus_live_1", status: "trialing", livemode: true, trial_end: Math.floor(ctx.now.value.getTime() / 1000) + 30 * 86400, metadata: { spl_company_id: owner.companyId }, items: { data: [{ id: "si_live_1", quantity: 1 }] } };
    assert.equal((await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_test_on_live", type: "customer.subscription.created", livemode: false, data: { object: sub } }))).status, 400);
    assert.equal((await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_bad", type: "customer.subscription.created", livemode: true, data: { object: sub } }, "whsec_wrong"))).status, 400);
    assert.equal((await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_live_1", type: "customer.subscription.created", livemode: true, data: { object: sub } }))).status, 200);
    const row = one<{ status: string; provider: string; provider_subscription_id: string }>(ctx.db, `SELECT status, provider, provider_subscription_id FROM subscriptions WHERE company_id = ?`, owner.companyId)!;
    assert.deepEqual([row.status, row.provider, row.provider_subscription_id], ["trialing", "stripe_live", "sub_live_1"]);
    // Partner (Fortress) stays unbilled: no checkout, webhook ignored, no card prompt.
    run(ctx.db, `INSERT INTO subscriptions (company_id, plan, status, provider, updated_at) VALUES (?, 'partner', 'active', 'mock', ?) ON CONFLICT(company_id) DO UPDATE SET plan = 'partner', status = 'active'`, IDS.company, ctx.now.value.toISOString());
    const rickEmail = one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.rick)!.email;
    const rick = await login(ctx.app, rickEmail);
    assert.equal((await ctx.app.request("/billing/checkout", { method: "POST", headers: auth(rick.token) })).status, 409);
    const partnerBilling = await json<{ trial: unknown; quote: { totalCents: number } }>(await ctx.app.request("/billing", { headers: auth(rick.token) }));
    assert.deepEqual([partnerBilling.trial, partnerBilling.quote.totalCents], [null, 0]);
    await ctx.app.request("/webhooks/spl-billing", signed(ctx, { id: "evt_live_p", type: "customer.subscription.created", livemode: true, data: { object: { ...sub, id: "sub_p", customer: "cus_live_P", metadata: { spl_company_id: IDS.company } } } }));
    assert.deepEqual(Object.values(one<{ plan: string; status: string; provider: string }>(ctx.db, `SELECT plan, status, provider FROM subscriptions WHERE company_id = ?`, IDS.company)!), ["partner", "active", "mock"]);
  } finally {
    setBillingFetch(null);
    for (const key of KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  }
});
