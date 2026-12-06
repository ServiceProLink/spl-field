import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { many, one, run } from "../src/db";
import { setBillingFetch } from "../src/services/stripeBilling";
import { purgeCompany } from "../src/services/platform";
import { convertAllDueTrials } from "../src/services/trial";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const json = async <T = any>(response: Response) => (await response.json()) as T;
const DAY = 86_400_000;
const CARD = { number: "4242 4242 4242 4242", exp: "12/29", cvc: "123" };

async function signupCompany(ctx: Ctx, name: string, email: string) {
  const response = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: name, ownerName: `${name} Owner`, email, password: "correct horse battery", phone: "(850) 555-0177", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true }),
  });
  assert.equal(response.status, 201);
  return json<{ token: string; companyId: string }>(response);
}
const post = (ctx: Ctx, token: string, path: string, body?: unknown) => ctx.app.request(path, { method: "POST", headers: auth(token), body: body === undefined ? undefined : JSON.stringify(body) });
const me = async (ctx: Ctx, token: string) => json(await ctx.app.request("/auth/me", { headers: auth(token) }));
const sub = (ctx: Ctx, companyId: string) => one<any>(ctx.db, `SELECT * FROM subscriptions WHERE company_id = ?`, companyId)!;
/** Tokens last 30 days; after jumping the clock forward, sign in again like the owner would. */
async function fresh(ctx: Ctx, email: string): Promise<string> {
  const r = await ctx.app.request("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "correct horse battery" }) });
  return (await json<{ token: string }>(r)).token;
}
const writeStatus = async (ctx: Ctx, token: string) => (await post(ctx, token, "/lead-sources", { name: `Src ${Math.random()}` })).status;

async function withCardRequired<T>(fn: () => Promise<T>): Promise<T> {
  process.env.SPL_TRIAL_CARD_REQUIRED = "1";
  try {
    return await fn();
  } finally {
    delete process.env.SPL_TRIAL_CARD_REQUIRED;
  }
}

test("trial is 30 days; the office sees days left in /auth/me and /billing; the price is $80 incl. 5 users", async () => {
  const ctx = createContext();
  const a = await signupCompany(ctx, "Thirty Day Floors", "owner@thirty.example");
  assert.equal(sub(ctx, a.companyId).trial_ends_at, new Date(ctx.now.value.getTime() + 30 * DAY).toISOString());
  const m = await me(ctx, a.token);
  assert.deepEqual([m.trial.active, m.trial.daysLeft, m.trial.cardOnFile, m.trial.cancelScheduled], [true, 30, false, false]);
  assert.equal("firstChargeCents" in m.trial, false, "session payload has no prices");
  ctx.now.value = new Date(ctx.now.value.getTime() + 10 * DAY);
  const b = await json(await ctx.app.request("/billing", { headers: auth(a.token) }));
  assert.equal(b.trial.daysLeft, 20);
  assert.equal(b.trial.firstChargeCents, 8000);
  assert.equal(b.trialDays, 30);
  const plans = await json(await ctx.app.request("/public/plans"));
  assert.deepEqual([plans.trialDays, plans.cardRequired, plans.pricing.baseCents], [30, false, 8000]);
});

test("card required flag: read-only until a card is added, billing and card calls still allowed, bad cards refused, number never stored", async () => {
  await withCardRequired(async () => {
    const ctx = createContext();
    const a = await signupCompany(ctx, "Card First Floors", "owner@cardfirst.example");
    assert.equal((await json(await ctx.app.request("/public/plans"))).cardRequired, true);
    assert.equal((await me(ctx, a.token)).access.code, "CARD_REQUIRED");
    assert.equal(await writeStatus(ctx, a.token), 402);
    assert.equal((await ctx.app.request("/customers", { headers: auth(a.token) })).status, 200, "reads still work");
    // Refused cards.
    for (const bad of [{ ...CARD, number: "4111 1111 1111 1111" }, { ...CARD, number: "1234" }]) {
      const r = await post(ctx, a.token, "/billing/card", bad);
      assert.equal(r.status, 400);
      assert.equal((await json(r)).error.code, "DEMO_CARD_ONLY");
    }
    assert.equal((await post(ctx, a.token, "/billing/card", { ...CARD, exp: "01/20" })).status, 400);
    assert.equal((await post(ctx, a.token, "/billing/card", { ...CARD, cvc: "12" })).status, 400);
    assert.equal(sub(ctx, a.companyId).card_added_at, null);
    // Good card.
    const ok = await post(ctx, a.token, "/billing/card", CARD);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.trial.cardLabel, "Visa ending 4242");
    assert.equal((await me(ctx, a.token)).access.mode, "full");
    assert.notEqual(await writeStatus(ctx, a.token), 402);
    // Nothing but brand and last four is kept.
    const dump = JSON.stringify([many(ctx.db, `SELECT * FROM subscriptions`), many(ctx.db, `SELECT * FROM billing_events`)]);
    assert.doesNotMatch(dump, /4242424242424242|4242 4242|"cvc"/);
    assert.match(dump, /"card_last4":"4242"/);
  });
});

test("card collection is refused where it is not a demo or test run (a real number can't be typed into a build with no Stripe)", async () => {
  const ctx = createContext();
  const a = await signupCompany(ctx, "Off Floors", "owner@off.example");
  const saved = { env: process.env.NODE_ENV, demo: process.env.DEMO_MODE };
  process.env.NODE_ENV = "production";
  delete process.env.DEMO_MODE;
  try {
    const r = await post(ctx, a.token, "/billing/card", CARD);
    assert.equal(r.status, 409);
    assert.equal((await json(r)).error.code, "CARD_NOT_AVAILABLE");
    assert.equal((await json(await ctx.app.request("/billing", { headers: auth(a.token) }))).cardCollection, "off");
  } finally {
    process.env.NODE_ENV = saved.env;
    if (saved.demo !== undefined) process.env.DEMO_MODE = saved.demo;
  }
  assert.equal(sub(ctx, a.companyId).card_added_at, null);
});

test("day 31: first bill with the user count at that time; day 30 is still free", async () => {
  const ctx = createContext();
  const a = await signupCompany(ctx, "Bill On 31 Floors", "owner@bill31.example");
  assert.equal((await post(ctx, a.token, "/billing/card", CARD)).status, 200);
  const start = ctx.now.value.getTime();
  ctx.now.value = new Date(start + 29 * DAY + 3_600_000); // still inside the 30 days
  assert.equal((await me(ctx, a.token)).trial.daysLeft, 1);
  assert.equal(sub(ctx, a.companyId).status, "trialing");
  assert.equal(many(ctx.db, `SELECT 1 FROM billing_events WHERE company_id = ? AND kind = 'trial_converted'`, a.companyId).length, 0);
  ctx.now.value = new Date(start + 30 * DAY + 60_000); // trial over
  a.token = await fresh(ctx, "owner@bill31.example");
  assert.equal(convertAllDueTrials({ db: ctx.db, now: () => ctx.now.value } as any), 1);
  const s = sub(ctx, a.companyId);
  assert.deepEqual([s.status, s.trial_ends_at], ["active", null]);
  assert.equal(s.current_period_end, new Date(start + 60 * DAY).toISOString());
  const ev = one<any>(ctx.db, `SELECT * FROM billing_events WHERE company_id = ? AND kind = 'trial_converted'`, a.companyId)!;
  assert.equal(ev.amount_cents, 8000);
  assert.match(ev.detail, /Day 31/);
  assert.equal((await me(ctx, a.token)).trial, null);
  assert.equal((await me(ctx, a.token)).access.mode, "full");
  // Running it again does not bill twice.
  assert.equal(convertAllDueTrials({ db: ctx.db, now: () => ctx.now.value } as any), 0);
});

test("lazy day-31 conversion on a normal request, with 7 users priced $80 + 2 x $20", async () => {
  const ctx = createContext();
  const a = await signupCompany(ctx, "Seven Seat Floors", "owner@seven.example");
  await post(ctx, a.token, "/billing/card", CARD);
  const ownerId = one<{ id: string }>(ctx.db, `SELECT id FROM users WHERE company_id = ? LIMIT 1`, a.companyId)!.id;
  const office = one<{ default_office_id: string }>(ctx.db, `SELECT default_office_id FROM companies WHERE id = ?`, a.companyId)!.default_office_id;
  for (let i = 0; i < 6; i += 1) {
    run(ctx.db, `INSERT INTO users (id, company_id, office_id, name, email, role, password_hash, active, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, 'crew_member', 'x', 1, 0, ?)`, `usr_seat_${i}`, a.companyId, office, `Seat ${i}`, `seat${i}@seven.example`, ctx.now.value.toISOString());
  }
  assert.ok(ownerId);
  ctx.now.value = new Date(ctx.now.value.getTime() + 31 * DAY);
  a.token = await fresh(ctx, "owner@seven.example");
  const m = await me(ctx, a.token); // middleware converts
  assert.equal(m.trial, null);
  const ev = one<any>(ctx.db, `SELECT amount_cents FROM billing_events WHERE company_id = ? AND kind = 'trial_converted'`, a.companyId)!;
  assert.equal(ev.amount_cents, 12000);
});

test("cancel during the trial: full access to the last day, no charge, then read-only; undo works before the end", async () => {
  const ctx = createContext();
  const a = await signupCompany(ctx, "Cancel Floors", "owner@cancel.example");
  await post(ctx, a.token, "/billing/card", CARD);
  const start = ctx.now.value.getTime();
  const c = await json(await post(ctx, a.token, "/billing/cancel"));
  assert.equal(c.trial.cancelScheduled, true);
  assert.equal(c.access.mode, "full", "access continues");
  assert.equal(sub(ctx, a.companyId).status, "trialing");
  // Undo, then cancel again.
  assert.equal((await json(await post(ctx, a.token, "/billing/resume"))).trial.cancelScheduled, false);
  assert.equal((await post(ctx, a.token, "/billing/resume")).status, 409);
  await post(ctx, a.token, "/billing/cancel");
  ctx.now.value = new Date(start + 20 * DAY);
  assert.notEqual(await writeStatus(ctx, a.token), 402);
  ctx.now.value = new Date(start + 31 * DAY);
  a.token = await fresh(ctx, "owner@cancel.example");
  const m = await me(ctx, a.token);
  assert.equal(m.access.mode, "read_only");
  assert.equal(m.access.code, "CANCELED");
  assert.equal(one<any>(ctx.db, `SELECT status FROM subscriptions WHERE company_id = ?`, a.companyId).status, "canceled");
  assert.equal(many(ctx.db, `SELECT 1 FROM billing_events WHERE company_id = ? AND kind IN ('trial_converted','subscribed')`, a.companyId).length, 0, "never billed");
});

test("declined card at day 31 starts the existing grace period instead of billing", async () => {
  const ctx = createContext();
  const a = await signupCompany(ctx, "Decline Floors", "owner@decline.example");
  await post(ctx, a.token, "/billing/card", { ...CARD, number: "4000000000000002" });
  ctx.now.value = new Date(ctx.now.value.getTime() + 31 * DAY);
  a.token = await fresh(ctx, "owner@decline.example");
  const m = await me(ctx, a.token);
  assert.equal(one<any>(ctx.db, `SELECT status FROM subscriptions WHERE company_id = ?`, a.companyId).status, "past_due");
  assert.equal(m.access.mode, "full", "grace period");
  ctx.now.value = new Date(ctx.now.value.getTime() + 4 * DAY);
  assert.equal((await me(ctx, a.token)).access.code, "PAST_DUE");
});

test("no card and no cancel: when the trial ends the company is read-only (as before)", async () => {
  const ctx = createContext();
  const a = await signupCompany(ctx, "No Card Floors", "owner@nocard.example");
  ctx.now.value = new Date(ctx.now.value.getTime() + 31 * DAY);
  a.token = await fresh(ctx, "owner@nocard.example");
  assert.equal((await me(ctx, a.token)).access.code, "TRIAL_ENDED");
});

test("isolation: one company's card, cancel and trial never touch another; non-owners can't change billing", async () => {
  const ctx = createContext();
  const a = await signupCompany(ctx, "Alpha Floors", "owner@alpha.example");
  const b = await signupCompany(ctx, "Bravo Floors", "owner@bravo.example");
  await post(ctx, a.token, "/billing/card", CARD);
  await post(ctx, a.token, "/billing/cancel");
  const bs = sub(ctx, b.companyId);
  assert.deepEqual([bs.card_added_at, bs.cancel_at_trial_end, bs.status], [null, 0, "trialing"]);
  assert.equal((await me(ctx, b.token)).trial.cardOnFile, false);
  assert.equal((await me(ctx, a.token)).trial.cancelScheduled, true);
  // Fortress dispatcher/office user: no trial row shown, can't change billing.
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  assert.equal((await me(ctx, dawn.token)).trial, null);
  assert.equal((await post(ctx, dawn.token, "/billing/card", CARD)).status, 403);
  assert.equal((await post(ctx, dawn.token, "/billing/cancel")).status, 403);
});

test("Partner (free access) companies never show a trial and can't add a card", async () => {
  const ctx = createContext();
  const a = await signupCompany(ctx, "Partner Floors", "owner@partnerfloors.example");
  run(ctx.db, `UPDATE subscriptions SET plan = 'partner', status = 'active', trial_ends_at = NULL WHERE company_id = ?`, a.companyId);
  assert.equal((await me(ctx, a.token)).trial, null);
  assert.equal((await post(ctx, a.token, "/billing/card", CARD)).status, 409);
});

test("platform admin extend-trial defaults to 30 days and clears a scheduled cancel", async () => {
  const ctx = createContext();
  const a = await signupCompany(ctx, "Extend Floors", "owner@extend.example");
  await post(ctx, a.token, "/billing/cancel");
  run(ctx.db, `UPDATE users SET platform_admin = 1 WHERE email = 'dmenke2222@gmail.com'`);
  const admin = await login(ctx.app, "dmenke2222@gmail.com");
  ctx.now.value = new Date(ctx.now.value.getTime() + 25 * DAY);
  const r = await post(ctx, admin.token, `/platform/companies/${a.companyId}/extend-trial`, {});
  assert.ok(r.status < 300, `status ${r.status}`);
  const s = sub(ctx, a.companyId);
  assert.equal(s.trial_ends_at, new Date(ctx.now.value.getTime() + 30 * DAY).toISOString());
  assert.equal(s.cancel_at_trial_end, 0);
});

test("Stripe test mode: Checkout always collects a card and carries the trial end; cancel/resume set cancel_at_period_end; webhook marks the card on file", async () => {
  const ENV = ["SPL_BILLING_PROVIDER", "SPL_BILLING_STRIPE_KEY", "SPL_BILLING_PRICE_ID", "SPL_BILLING_WEBHOOK_SECRET"] as const;
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  process.env.SPL_BILLING_PROVIDER = "stripe_test";
  process.env.SPL_BILLING_STRIPE_KEY = "sk_test_fake_for_unit_tests";
  process.env.SPL_BILLING_PRICE_ID = "price_test_graduated";
  process.env.SPL_BILLING_WEBHOOK_SECRET = "whsec_test_fake_secret";
  const calls: { method: string; path: string; body: URLSearchParams }[] = [];
  setBillingFetch(async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ method: init.method, path, body: new URLSearchParams(init.body ?? "") });
    let data: unknown = { livemode: false };
    if (path === "/v1/customers") data = { id: "cus_test_trial", livemode: false };
    else if (path === "/v1/checkout/sessions") data = { id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1", livemode: false };
    else if (path.startsWith("/v1/subscriptions/")) data = { id: "sub_test_trial", livemode: false };
    return { ok: true, json: async () => data };
  });
  try {
    const ctx = createContext();
    const a = await signupCompany(ctx, "Stripe Trial Floors", "owner@stripetrial.example");
    assert.equal((await json(await ctx.app.request("/billing", { headers: auth(a.token) }))).cardCollection, "stripe");
    assert.equal((await post(ctx, a.token, "/billing/card", CARD)).status, 409, "no demo card form when Stripe is the provider");
    const checkout = await json(await post(ctx, a.token, "/billing/checkout"));
    assert.match(checkout.url, /checkout\.stripe\.com/);
    const session = calls.find((c) => c.path === "/v1/checkout/sessions")!;
    assert.equal(session.body.get("payment_method_collection"), "always");
    assert.equal(session.body.get("subscription_data[trial_end]"), String(Math.floor(new Date(sub(ctx, a.companyId).trial_ends_at).getTime() / 1000)));
    // Pretend Stripe confirmed: subscription exists and is trialing.
    run(ctx.db, `UPDATE subscriptions SET provider = 'stripe_test', provider_customer_id = 'cus_test_trial', provider_subscription_id = 'sub_test_trial' WHERE company_id = ?`, a.companyId);
    const c = await json(await post(ctx, a.token, "/billing/cancel"));
    assert.equal(c.trial.cancelScheduled, true);
    assert.equal(calls.filter((x) => x.path === "/v1/subscriptions/sub_test_trial").pop()!.body.get("cancel_at_period_end"), "true");
    await post(ctx, a.token, "/billing/resume");
    assert.equal(calls.filter((x) => x.path === "/v1/subscriptions/sub_test_trial").pop()!.body.get("cancel_at_period_end"), "false");
    assert.equal(sub(ctx, a.companyId).cancel_at_trial_end, 0);
    // Webhook: Stripe says the subscription is trialing, cancel at period end -> card on file and cancel scheduled.
    assert.equal(sub(ctx, a.companyId).card_added_at, null);
    const payload = JSON.stringify({ id: "evt_trial_1", type: "customer.subscription.created", livemode: false, data: { object: { id: "sub_test_trial", object: "subscription", customer: "cus_test_trial", status: "trialing", cancel_at_period_end: true, metadata: { spl_company_id: a.companyId }, trial_end: Math.floor((ctx.now.value.getTime() + 30 * DAY) / 1000), items: { data: [{ id: "si_1", quantity: 1 }] } } } });
    const t = Math.floor(ctx.now.value.getTime() / 1000);
    const sig = createHmac("sha256", "whsec_test_fake_secret").update(`${t}.${payload}`).digest("hex");
    const hook = await ctx.app.request("/webhooks/spl-billing", { method: "POST", headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=${sig}` }, body: payload });
    assert.equal(hook.status, 200);
    const after = sub(ctx, a.companyId);
    assert.ok(after.card_added_at);
    assert.equal(after.cancel_at_trial_end, 1);
    assert.equal(after.status, "trialing");
  } finally {
    setBillingFetch(null);
    for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});

test("purging a throwaway company also removes its intake_audit rows, including ones with no company_id", async () => {
  const ctx = createContext();
  const a = await signupCompany(ctx, "Purge Me Floors", "owner@purgeme.example");
  const link = one<{ id: string }>(ctx.db, `SELECT id FROM intake_links WHERE company_id = ?`, a.companyId)!;
  run(ctx.db, `INSERT INTO intake_audit (id, link_id, intake_id, company_id, actor, action, created_at) VALUES ('ia_test_open', ?, NULL, NULL, 'visitor', 'link_opened', ?)`, link.id, ctx.now.value.toISOString());
  run(ctx.db, `UPDATE companies SET status = 'closed' WHERE id = ?`, a.companyId);
  purgeCompany(ctx.db, a.companyId);
  assert.equal(many(ctx.db, `SELECT 1 FROM intake_audit WHERE link_id = ? OR company_id = ?`, link.id, a.companyId).length, 0);
  assert.equal(many(ctx.db, `SELECT 1 FROM companies WHERE id = ?`, a.companyId).length, 0);
  assert.equal(many(ctx.db, `SELECT 1 FROM subscriptions WHERE company_id = ?`, a.companyId).length, 0);
});
