import { many, one, run, id, type DB } from "../db";
import { ApiError } from "./errors";
import { verifyStripeSignature } from "./payments";
import type { AppDeps, SessionUser } from "./types";

/**
 * SPL subscription billing through Stripe Billing.
 *
 * Config (all optional; without them billing stays the in-app mock):
 *   SPL_BILLING_PROVIDER=stripe_test   SPL_BILLING_STRIPE_KEY=sk_test_/rk_test_   demo (DEMO_MODE=1) or a test run only
 *   SPL_BILLING_PROVIDER=stripe_live   SPL_BILLING_STRIPE_KEY=sk_live_/rk_live_   ONLY on the live API app (FLY_APP_NAME=serviceprolink-api),
 *                                       never with DEMO_MODE=1, and it also needs SPL_BILLING_WEBHOOK_SECRET.
 *   Any other combination is refused at startup (assertBillingConfigSafe), and live/test objects never mix (livemode is checked).
 *   SPL_BILLING_PRICE_ID=price_...    one recurring monthly price, tiers_mode=graduated:
 *                                     tier 1 up_to 5: flat $80, unit $0; tier 2 inf: unit $20
 *   SPL_BILLING_WEBHOOK_SECRET=whsec_...   endpoint: POST /webhooks/spl-billing
 *   SPL_BILLING_AUTOMATIC_TAX=1      only after SPL has an active Stripe Tax registration (none as of Nov 20 2026).
 *                                    Without a registration Stripe collects no tax even with automatic_tax on.
 *
 * Quantity on the subscription item = active users in the company. Stripe does the seat math,
 * the app shows the same math from SEAT_PRICING.
 */

/** Michael, Nov 20 2026: $80/month includes the first 5 users, $20/user/month after that. */
export const SEAT_PRICING = { baseCents: 8000, includedSeats: 5, extraSeatCents: 2000, interval: "month" as const, currency: "usd" };

export type SeatQuote = { seats: number; includedSeats: number; extraSeats: number; baseCents: number; extraCents: number; totalCents: number; label: string };

export function seatQuote(seats: number, free = false): SeatQuote {
  const count = Math.max(0, Math.floor(seats));
  const extra = Math.max(0, count - SEAT_PRICING.includedSeats);
  const baseCents = free ? 0 : SEAT_PRICING.baseCents;
  const extraCents = free ? 0 : extra * SEAT_PRICING.extraSeatCents;
  const total = baseCents + extraCents;
  const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
  const label = free
    ? `No charge (Partner) · ${count} user${count === 1 ? "" : "s"}`
    : extra
      ? `${money(baseCents)} (first ${SEAT_PRICING.includedSeats} users) + ${extra} × ${money(SEAT_PRICING.extraSeatCents)} = ${money(total)}/mo`
      : `${money(baseCents)}/mo (${count} of ${SEAT_PRICING.includedSeats} included users)`;
  return { seats: count, includedSeats: SEAT_PRICING.includedSeats, extraSeats: extra, baseCents, extraCents, totalCents: total, label };
}

/** Billable seats: active, not deleted users of the company. */
export function activeSeats(db: DB, companyId: string): number {
  return one<{ n: number }>(db, `SELECT count(*) AS n FROM users WHERE company_id = ? AND active = 1 AND deleted_at IS NULL`, companyId)?.n ?? 0;
}

export type BillingProvider = "mock" | "stripe_test" | "stripe_live";

/** The only Fly app allowed to run SPL billing on a live Stripe key. */
export const LIVE_BILLING_APP = "serviceprolink-api";

const TEST_KEY = /^(sk|rk)_test_/;
const LIVE_KEY = /^(sk|rk)_live_/;

function billingKey(): string {
  return process.env.SPL_BILLING_STRIPE_KEY?.trim() ?? "";
}

/** Live keys only on the live API app, never on the demo. */
function liveBillingAllowedHere(): boolean {
  return process.env.DEMO_MODE !== "1" && process.env.FLY_APP_NAME === LIVE_BILLING_APP;
}

/** Test keys only on the demo or in a test run. */
function testBillingAllowedHere(): boolean {
  return process.env.DEMO_MODE === "1" || process.env.NODE_ENV === "test";
}

export function billingProvider(): BillingProvider {
  const provider = process.env.SPL_BILLING_PROVIDER;
  const key = billingKey();
  if (provider === "stripe_test" && TEST_KEY.test(key)) return "stripe_test";
  if (provider === "stripe_live" && LIVE_KEY.test(key) && liveBillingAllowedHere()) return "stripe_live";
  return "mock";
}

/** True when SPL billing goes through Stripe (test or live). */
export function stripeBillingOn(provider: BillingProvider = billingProvider()): boolean {
  return provider === "stripe_test" || provider === "stripe_live";
}

function stripeLabel(): string {
  return billingProvider() === "stripe_live" ? "Stripe" : "Stripe test";
}

/** Called at startup. Refuses every unsafe combination of key, provider and server. */
export function assertBillingConfigSafe(): void {
  const key = billingKey();
  const provider = process.env.SPL_BILLING_PROVIDER?.trim() ?? "";
  if (provider && provider !== "stripe_test" && provider !== "stripe_live" && provider !== "mock") {
    throw new Error("SPL_BILLING_PROVIDER must be stripe_test, stripe_live or mock.");
  }
  if (key && !TEST_KEY.test(key) && !LIVE_KEY.test(key)) {
    throw new Error("SPL_BILLING_STRIPE_KEY must be a Stripe secret or restricted key (sk_/rk_, test or live).");
  }
  if (TEST_KEY.test(key)) {
    // Test keys belong on the demo (or in a test run) only, so a test key can never be mistaken for real billing on the live app.
    if (!testBillingAllowedHere()) throw new Error("A Stripe TEST key (SPL_BILLING_STRIPE_KEY) is refused outside the demo: live apps never run on test keys.");
    if (provider === "stripe_live") throw new Error("SPL_BILLING_PROVIDER=stripe_live needs a live key (sk_live_/rk_live_), not a TEST key.");
  }
  if (LIVE_KEY.test(key)) {
    if (process.env.DEMO_MODE === "1") throw new Error("DEMO_MODE=1 refuses a live Stripe key (SPL_BILLING_STRIPE_KEY).");
    if (process.env.FLY_APP_NAME !== LIVE_BILLING_APP) throw new Error(`A live Stripe key (SPL_BILLING_STRIPE_KEY) is only accepted on the live app ${LIVE_BILLING_APP}.`);
    if (provider !== "stripe_live") throw new Error("A live Stripe key needs SPL_BILLING_PROVIDER=stripe_live.");
  }
  if (provider === "stripe_live") {
    if (!LIVE_KEY.test(key)) throw new Error("SPL_BILLING_PROVIDER=stripe_live needs a live key (sk_live_/rk_live_) in SPL_BILLING_STRIPE_KEY.");
    if (!process.env.SPL_BILLING_WEBHOOK_SECRET?.trim()) throw new Error("SPL_BILLING_PROVIDER=stripe_live needs SPL_BILLING_WEBHOOK_SECRET.");
  }
  if ((provider === "stripe_test" || provider === "stripe_live") && !process.env.SPL_BILLING_PRICE_ID?.trim()) {
    throw new Error(`SPL_BILLING_PROVIDER=${provider} needs SPL_BILLING_PRICE_ID (the graduated $80 + $20/user price).`);
  }
}

/** Stripe Tax on Checkout only when explicitly turned on (requires an active registration in Stripe). */
export function automaticTaxOn(): boolean {
  return process.env.SPL_BILLING_AUTOMATIC_TAX === "1";
}

export function billingConfigSummary() {
  return {
    automaticTax: automaticTaxOn(),
    provider: billingProvider(),
    priceConfigured: Boolean(process.env.SPL_BILLING_PRICE_ID?.trim()),
    webhookConfigured: Boolean(process.env.SPL_BILLING_WEBHOOK_SECRET?.trim()),
  };
}

/* -------------------------------------------------------------- Stripe calls */

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
let fetchImpl: FetchLike = (url, init) => fetch(url, init);
/** Tests swap in a fake Stripe. */
export function setBillingFetch(impl: FetchLike | null): void {
  fetchImpl = impl ?? ((url, init) => fetch(url, init));
}

function flatten(prefix: string, value: unknown, out: URLSearchParams): void {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) value.forEach((item, index) => flatten(`${prefix}[${index}]`, item, out));
  else if (typeof value === "object") for (const [key, inner] of Object.entries(value as Record<string, unknown>)) flatten(prefix ? `${prefix}[${key}]` : key, inner, out);
  else out.append(prefix, String(value));
}

async function stripe<T>(method: "GET" | "POST", path: string, params: Record<string, unknown> = {}, idempotencyKey?: string): Promise<T> {
  const provider = billingProvider();
  if (!stripeBillingOn(provider)) throw new ApiError(409, "BILLING_MOCK", "Stripe billing is not configured on this server.");
  const key = billingKey();
  const form = new URLSearchParams();
  flatten("", params, form);
  const query = method === "GET" && form.toString() ? `?${form}` : "";
  const response = await fetchImpl(`https://api.stripe.com${path}${query}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      "Stripe-Version": process.env.STRIPE_API_VERSION?.trim() || "2026-11-18.endive",
      "content-type": "application/x-www-form-urlencoded",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: method === "POST" ? form.toString() : undefined,
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: { message?: string }; livemode?: boolean };
  if (!response.ok) throw new ApiError(502, "STRIPE_ERROR", data.error?.message || "Stripe request failed.");
  // Test and live never mix: a test server refuses live objects and the live server refuses test objects.
  if (typeof data.livemode === "boolean" && data.livemode !== (provider === "stripe_live")) throw new ApiError(502, "STRIPE_MODE", "Refusing a Stripe object from the other mode (test/live).");
  return data;
}

type SubRow = { company_id: string; plan: string; status: string; trial_ends_at: string | null; provider: string; provider_customer_id: string | null; provider_subscription_id: string | null; seats: number | null };

/** Office web origin for Checkout/portal return links: same source as customer pay links (PUBLIC_WEB_URL, then the first CORS origin). */
function webBase(deps?: AppDeps): string {
  const corsFirst = (process.env.CORS_ORIGINS ?? "").split(",").map((item) => item.trim()).filter(Boolean)[0];
  return (deps?.publicWebUrl || process.env.PUBLIC_WEB_URL || corsFirst || "http://localhost:4421").replace(/\/$/, "");
}

async function ensureCustomer(deps: AppDeps, user: SessionUser): Promise<string> {
  const sub = one<SubRow>(deps.db, `SELECT * FROM subscriptions WHERE company_id = ?`, user.companyId);
  if (sub?.provider_customer_id?.startsWith("cus_") && !sub.provider_customer_id.startsWith("cus_mock_")) return sub.provider_customer_id;
  const company = one<{ name: string; support_email: string | null }>(deps.db, `SELECT name, support_email FROM companies WHERE id = ?`, user.companyId);
  const customer = await stripe<{ id: string }>(
    "POST",
    "/v1/customers",
    { name: company?.name ?? user.companyId, email: company?.support_email || user.email || undefined, metadata: { spl_company_id: user.companyId } },
    `spl-cus-${user.companyId}`,
  );
  run(deps.db, `UPDATE subscriptions SET provider_customer_id = ?, provider = ?, updated_at = ? WHERE company_id = ?`, customer.id, billingProvider(), deps.now().toISOString(), user.companyId);
  return customer.id;
}

/** Owner starts or restarts the subscription: Stripe-hosted Checkout, quantity = active users. */
export async function createBillingCheckout(deps: AppDeps, user: SessionUser): Promise<{ url: string; sessionId: string }> {
  const sub = one<SubRow>(deps.db, `SELECT * FROM subscriptions WHERE company_id = ?`, user.companyId);
  if (sub?.plan === "partner") throw new ApiError(409, "PARTNER_PLAN", "This company is on the internal Partner plan and isn't billed.");
  const customer = await ensureCustomer(deps, user);
  const seats = Math.max(1, activeSeats(deps.db, user.companyId));
  const now = deps.now();
  let trialEnd: number | undefined;
  if (sub?.status === "trialing") {
    if (sub.trial_ends_at && new Date(sub.trial_ends_at).getTime() - now.getTime() > 48 * 3_600_000) {
      trialEnd = Math.floor(new Date(sub.trial_ends_at).getTime() / 1000);
    }
  }
  // Clock not started: only collect the card (setup mode). The subscription is created when texting is turned on, so the customer never
  // sees a placeholder "699 days free". Clock already started (or a paid plan): a normal subscription Checkout with the real trial end.
  const setupOnly = sub?.status === "trialing" && !sub.trial_ends_at;
  const session = await stripe<{ id: string; url: string }>(
    "POST",
    "/v1/checkout/sessions",
    setupOnly
      ? {
          mode: "setup",
          allowed_payment_method_types: ["card"],
          customer,
          client_reference_id: user.companyId,
          setup_intent_data: { metadata: { spl_company_id: user.companyId } },
          metadata: { spl_company_id: user.companyId },
          // With Stripe Tax on, the subscription created later (createTrialSubscription) needs the customer's address, or Stripe refuses it
          // ("The customer's location isn't recognized", checked in test mode Dec 9 2026). Collect it with the card.
          ...(automaticTaxOn() ? { billing_address_collection: "required", customer_update: { address: "auto", name: "auto" } } : {}),
          success_url: `${webBase(deps)}/settings/billing?checkout=done`,
          cancel_url: `${webBase(deps)}/settings/billing?checkout=canceled`,
        }
      : {
          mode: "subscription",
          allowed_payment_method_types: ["card"],
          payment_method_collection: "always",
          customer,
          client_reference_id: user.companyId,
          line_items: [{ price: process.env.SPL_BILLING_PRICE_ID?.trim(), quantity: seats }],
          subscription_data: { metadata: { spl_company_id: user.companyId }, ...(trialEnd ? { trial_end: trialEnd } : {}) },
          metadata: { spl_company_id: user.companyId },
          ...(automaticTaxOn() ? { automatic_tax: { enabled: true }, billing_address_collection: "required", customer_update: { address: "auto", name: "auto" }, tax_id_collection: { enabled: true } } : {}),
          success_url: `${webBase(deps)}/settings/billing?checkout=done`,
          cancel_url: `${webBase(deps)}/settings/billing?checkout=canceled`,
        },
  );
  billingLog(deps.db, user.companyId, "checkout_started", `${stripeLabel()} Checkout for ${seats} user${seats === 1 ? "" : "s"}.`, user.id, now);
  return { url: session.url, sessionId: session.id };
}

/** Stripe customer portal (update card, see invoices, cancel). */
export async function createBillingPortal(deps: AppDeps, user: SessionUser): Promise<{ url: string }> {
  const sub = one<SubRow>(deps.db, `SELECT * FROM subscriptions WHERE company_id = ?`, user.companyId);
  if (!sub?.provider_customer_id || sub.provider_customer_id.startsWith("cus_mock_")) throw new ApiError(409, "NO_CUSTOMER", "Start the plan first.");
  const portal = await stripe<{ url: string }>("POST", "/v1/billing_portal/sessions", { customer: sub.provider_customer_id, return_url: `${webBase(deps)}/settings/billing` });
  return { url: portal.url };
}

/** Cancel (or undo cancel) at the end of the current period. During a trial that is the end of the trial, so nothing is billed. */
export async function stripeSetCancelAtPeriodEnd(subscriptionId: string, cancel: boolean): Promise<void> {
  await stripe("POST", `/v1/subscriptions/${subscriptionId}`, { cancel_at_period_end: cancel });
}

/** Update the Stripe trial end (used when the 30-day clock starts because texting was turned on). */
export async function stripeSetTrialEnd(subscriptionId: string, trialEndUnix: number): Promise<void> {
  await stripe("POST", `/v1/subscriptions/${subscriptionId}`, { trial_end: trialEndUnix, proration_behavior: "none" });
}

/** Keep the Stripe quantity equal to active users. Prorations are left to Stripe's default (create_prorations). */
export async function syncSeats(deps: AppDeps, companyId: string): Promise<{ changed: boolean; seats: number }> {
  const sub = one<SubRow & { provider_item_id?: string | null }>(deps.db, `SELECT * FROM subscriptions WHERE company_id = ?`, companyId);
  const seats = Math.max(1, activeSeats(deps.db, companyId));
  if (!sub || sub.plan === "partner" || !sub.provider_subscription_id || !stripeBillingOn() || sub.provider !== billingProvider()) return { changed: false, seats };
  if (sub.seats === seats) return { changed: false, seats };
  const live = await stripe<{ items: { data: { id: string; quantity: number }[] } }>("GET", `/v1/subscriptions/${sub.provider_subscription_id}`);
  const item = live.items.data[0];
  if (item && item.quantity !== seats) {
    await stripe("POST", `/v1/subscription_items/${item.id}`, { quantity: seats, proration_behavior: "create_prorations" }, `spl-seats-${companyId}-${seats}-${deps.now().toISOString().slice(0, 13)}`);
    billingLog(deps.db, companyId, "seats_changed", `Users changed from ${item.quantity} to ${seats} (${stripeLabel()}, prorated).`, null, deps.now());
  }
  run(deps.db, `UPDATE subscriptions SET seats = ?, updated_at = ? WHERE company_id = ?`, seats, deps.now().toISOString(), companyId);
  return { changed: true, seats };
}

/** Background: sync every Stripe-billed company's seat count. Failures are logged per company. */
export async function syncAllSeats(deps: AppDeps): Promise<void> {
  if (!stripeBillingOn()) return;
  for (const row of many<{ company_id: string }>(deps.db, `SELECT company_id FROM subscriptions WHERE provider = ? AND provider_subscription_id IS NOT NULL AND plan != 'partner'`, billingProvider())) {
    try {
      await syncSeats(deps, row.company_id);
    } catch (err) {
      billingLog(deps.db, row.company_id, "seat_sync_failed", err instanceof Error ? err.message : "Seat sync failed.", null, deps.now());
    }
  }
}

function billingLog(db: DB, companyId: string, kind: string, detail: string, actorId: string | null, now: Date, amountCents: number | null = null): void {
  run(db, `INSERT INTO billing_events (id, company_id, kind, amount_cents, detail, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("bev"), companyId, kind, amountCents, detail, actorId, now.toISOString());
}

/* ----------------------------------------------------------------- webhook */

type StripeSub = {
  id: string;
  object: "subscription";
  customer: string;
  status: string;
  livemode?: boolean;
  metadata?: Record<string, string>;
  trial_end?: number | null;
  current_period_end?: number | null;
  canceled_at?: number | null;
  cancel_at_period_end?: boolean;
  items?: { data: { id: string; quantity?: number; current_period_end?: number | null }[] };
};

/** Stripe status -> app status. past_due/unpaid start the grace clock; canceled and expired go read-only. */
export function mapStripeStatus(status: string): "trialing" | "active" | "past_due" | "canceled" {
  if (status === "trialing") return "trialing";
  if (status === "active") return "active";
  if (status === "past_due" || status === "unpaid" || status === "incomplete" || status === "paused") return "past_due";
  return "canceled";
}

const iso = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1000).toISOString() : null);

function companyForStripe(db: DB, sub: { customer?: string | null; metadata?: Record<string, string> }): string | null {
  const byCustomer = sub.customer ? one<{ company_id: string }>(db, `SELECT company_id FROM subscriptions WHERE provider_customer_id = ?`, sub.customer)?.company_id : undefined;
  const byMeta = sub.metadata?.spl_company_id;
  // Both present must agree: a customer id from one company can never move another company's billing.
  if (byCustomer && byMeta && byCustomer !== byMeta) return null;
  const companyId = byCustomer ?? byMeta ?? null;
  if (!companyId) return null;
  return one<{ id: string }>(db, `SELECT id FROM companies WHERE id = ?`, companyId) ? companyId : null;
}

function applySubscription(deps: AppDeps, sub: StripeSub, eventType: string): string | null {
  const companyId = companyForStripe(deps.db, sub);
  if (!companyId) return null;
  const current = one<SubRow>(deps.db, `SELECT * FROM subscriptions WHERE company_id = ?`, companyId);
  if (current?.plan === "partner") return null;
  if (current?.provider_customer_id && current.provider_customer_id !== sub.customer && !current.provider_customer_id.startsWith("cus_mock_")) return null;
  const status = eventType === "customer.subscription.deleted" ? "canceled" : mapStripeStatus(sub.status);
  const item = sub.items?.data?.[0];
  const now = deps.now().toISOString();
  // While past due, current_period_end holds when it first went past due, so the grace clock starts there.
  const periodEnd =
    status === "past_due"
      ? current?.status === "past_due"
        ? (one<{ current_period_end: string | null }>(deps.db, `SELECT current_period_end FROM subscriptions WHERE company_id = ?`, companyId)?.current_period_end ?? now)
        : now
      : iso(item?.current_period_end ?? sub.current_period_end ?? null);
  run(
    deps.db,
    `INSERT INTO subscriptions (company_id, plan, status, trial_ends_at, current_period_end, provider, provider_customer_id, provider_subscription_id, seats, canceled_at, updated_at)
     VALUES (?, 'standard', ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(company_id) DO UPDATE SET plan = 'standard', status = excluded.status, trial_ends_at = excluded.trial_ends_at,
       current_period_end = COALESCE(excluded.current_period_end, subscriptions.current_period_end), provider = excluded.provider,
       provider_customer_id = excluded.provider_customer_id, provider_subscription_id = excluded.provider_subscription_id,
       seats = CASE WHEN excluded.seats > 0 THEN excluded.seats ELSE subscriptions.seats END, canceled_at = excluded.canceled_at, updated_at = excluded.updated_at`,
    companyId,
    status,
    iso(sub.trial_end ?? null),
    periodEnd,
    billingProvider(),
    sub.customer,
    sub.id,
    item?.quantity ?? current?.seats ?? 0,
    status === "canceled" ? iso(sub.canceled_at ?? null) ?? now : null,
    now,
  );
  // Stripe collected a payment method at Checkout, so a trialing or active subscription means a card is on file.
  run(
    deps.db,
    `UPDATE subscriptions SET card_added_at = CASE WHEN ? IN ('trialing', 'active') THEN COALESCE(card_added_at, ?) ELSE card_added_at END,
       cancel_at_trial_end = CASE WHEN ? = 'trialing' THEN ? ELSE 0 END WHERE company_id = ?`,
    status,
    now,
    status,
    sub.cancel_at_period_end ? 1 : 0,
    companyId,
  );
  billingLog(deps.db, companyId, `stripe_${status}`, `${stripeLabel()}: subscription ${status} (${eventType}).`, null, deps.now());
  return companyId;
}

/**
 * Setup-mode Checkout finished: the card is saved on the Stripe customer as its default payment method and recorded locally
 * (brand and last four only). No subscription yet. If the 30-day clock has already started in the meantime, create it now.
 */
async function applyCardSetup(deps: AppDeps, session: Record<string, unknown>): Promise<string | null> {
  const intentId = typeof session.setup_intent === "string" ? session.setup_intent : null;
  const customerId = typeof session.customer === "string" ? session.customer : null;
  if (!intentId || !customerId) return null;
  const meta = (session.metadata as Record<string, string> | undefined) ?? {};
  const companyId = companyForStripe(deps.db, { customer: customerId, metadata: meta.spl_company_id ? { spl_company_id: meta.spl_company_id } : undefined });
  if (!companyId) return null;
  const current = one<SubRow>(deps.db, `SELECT * FROM subscriptions WHERE company_id = ?`, companyId);
  if (!current || current.plan === "partner") return null;
  const intent = await stripe<{ status: string; payment_method?: { id: string; card?: { brand?: string; last4?: string } } | null }>("GET", `/v1/setup_intents/${intentId}`, { expand: ["payment_method"] });
  const pm = intent.payment_method;
  if (intent.status !== "succeeded" || !pm?.id) return companyId;
  await stripe("POST", `/v1/customers/${customerId}`, { invoice_settings: { default_payment_method: pm.id } });
  const now = deps.now().toISOString();
  const brand = pm.card?.brand ? pm.card.brand.charAt(0).toUpperCase() + pm.card.brand.slice(1) : null;
  run(deps.db, `UPDATE subscriptions SET card_added_at = COALESCE(card_added_at, ?), card_brand = ?, card_last4 = ?, updated_at = ? WHERE company_id = ?`, now, brand, pm.card?.last4 ?? null, now, companyId);
  billingLog(deps.db, companyId, "card_added", `Card saved in ${stripeLabel()} (${brand ?? "card"} ending ${pm.card?.last4 ?? "????"}). No charge.`, null, deps.now());
  const fresh = one<SubRow>(deps.db, `SELECT * FROM subscriptions WHERE company_id = ?`, companyId);
  if (fresh?.status === "trialing" && fresh.trial_ends_at && !fresh.provider_subscription_id) {
    await createTrialSubscription(deps, companyId, Math.floor(new Date(fresh.trial_ends_at).getTime() / 1000));
  }
  return companyId;
}

/**
 * Create the Stripe subscription for a company whose card is on file: trial until trialEndUnix, then $80 (5 users) + $20 per extra user.
 * Called when the 30-day clock starts (texting turned on) after the card was collected in setup mode. Returns false if there is no card yet.
 */
export async function createTrialSubscription(deps: AppDeps, companyId: string, trialEndUnix: number): Promise<boolean> {
  const sub = one<SubRow & { cancel_at_trial_end?: number }>(deps.db, `SELECT * FROM subscriptions WHERE company_id = ?`, companyId);
  if (!sub?.provider_customer_id?.startsWith("cus_") || sub.provider_subscription_id) return false;
  const customer = await stripe<{ invoice_settings?: { default_payment_method?: string | null } }>("GET", `/v1/customers/${sub.provider_customer_id}`);
  const pmId = customer.invoice_settings?.default_payment_method;
  if (!pmId) return false;
  const seats = Math.max(1, activeSeats(deps.db, companyId));
  const created = await stripe<StripeSub>(
    "POST",
    "/v1/subscriptions",
    {
      customer: sub.provider_customer_id,
      items: [{ price: process.env.SPL_BILLING_PRICE_ID?.trim(), quantity: seats }],
      default_payment_method: pmId,
      trial_end: trialEndUnix,
      cancel_at_period_end: Boolean(sub.cancel_at_trial_end),
      payment_behavior: "error_if_incomplete",
      metadata: { spl_company_id: companyId },
      ...(automaticTaxOn() ? { automatic_tax: { enabled: true } } : {}),
    },
    `spl-sub-${companyId}-${trialEndUnix}`,
  );
  applySubscription(deps, { ...created, metadata: { ...(created.metadata ?? {}), spl_company_id: companyId } }, "customer.subscription.created");
  billingLog(deps.db, companyId, "stripe_subscription_created", `${stripeLabel()} subscription created for ${seats} user${seats === 1 ? "" : "s"}. First bill after the trial.`, null, deps.now());
  return true;
}

/** POST /webhooks/spl-billing. Signed with SPL_BILLING_WEBHOOK_SECRET; idempotent on event id. */
type BillingWebhookResult = { received: true; duplicate: true } | { received: true; companyId: boolean; duplicate?: undefined };

const activeBillingWebhooks = new WeakMap<DB, Map<string, Promise<BillingWebhookResult>>>();
const BILLING_WEBHOOK_LEASE_MS = 5 * 60_000;

function billingTransaction<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    if (result && typeof (result as { then?: unknown }).then === "function") throw new Error("Billing transaction must be synchronous.");
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

export async function handleBillingWebhook(deps: AppDeps, payload: string, signature: string): Promise<BillingWebhookResult> {
  const secret = process.env.SPL_BILLING_WEBHOOK_SECRET?.trim();
  const provider = billingProvider();
  if (!stripeBillingOn(provider) || !secret) throw new ApiError(404, "NOT_FOUND", "Not available.");
  if (!verifyStripeSignature(payload, signature, secret, Math.floor(deps.now().getTime() / 1000))) throw new ApiError(400, "BAD_SIGNATURE", "Signature check failed.");
  const event = JSON.parse(payload) as BillingEvent;
  if (Boolean(event.livemode) !== (provider === "stripe_live")) throw new ApiError(400, "WRONG_MODE_EVENT", "This server does not accept events from the other Stripe mode (test/live).");
  if (typeof event.id !== "string" || !event.id) throw new ApiError(400, "BAD_EVENT", "Stripe event id is missing.");

  let active = activeBillingWebhooks.get(deps.db);
  if (!active) {
    active = new Map();
    activeBillingWebhooks.set(deps.db, active);
  }
  const pending = active.get(event.id);
  if (pending) {
    try {
      await pending;
    } catch {
      // The first delivery failed and released its claim. This delivery may retry.
      return handleBillingWebhook(deps, payload, signature);
    }
    const receipt = one<{ status: string }>(deps.db, "SELECT status FROM billing_webhook_receipts WHERE event_id = ?", event.id);
    if (receipt?.status === "processed") return { received: true, duplicate: true };
    throw new ApiError(409, "WEBHOOK_IN_PROGRESS", "This billing event is still being processed. Try again.");
  }
  const processing = processBillingWebhook(deps, event);
  active.set(event.id, processing);
  try {
    return await processing;
  } finally {
    active.delete(event.id);
  }
}

type BillingEvent = { id: string; type: string; livemode?: boolean; data: { object: Record<string, unknown> } };

async function processBillingWebhook(deps: AppDeps, event: BillingEvent): Promise<BillingWebhookResult> {
  const db = deps.db;
  const object = event.data.object;
  const claim = id("bwc");
  const now = deps.now().toISOString();

  const claimEvent = (): "claimed" | "duplicate" | "busy" => {
    if (one(db, "SELECT 1 FROM billing_events WHERE kind = 'webhook' AND detail = ?", event.id)) return "duplicate";
    const inserted = db.prepare(
      "INSERT INTO billing_webhook_receipts (event_id, company_id, event_type, status, claim_token, lease_until, created_at) " +
      "VALUES (?, NULL, ?, 'processing', ?, ?, ?) ON CONFLICT(event_id) DO NOTHING"
    ).run(event.id, event.type, claim, Date.now() + BILLING_WEBHOOK_LEASE_MS, now);
    if (Number(inserted.changes) === 1) return "claimed";
    const receipt = one<{ status: string; lease_until: number | null }>(db, "SELECT status, lease_until FROM billing_webhook_receipts WHERE event_id = ?", event.id)!;
    if (receipt.status === "processed") return "duplicate";
    if ((receipt.lease_until ?? 0) <= Date.now()) {
      run(db, "UPDATE billing_webhook_receipts SET claim_token = ?, lease_until = ? WHERE event_id = ?", claim, Date.now() + BILLING_WEBHOOK_LEASE_MS, event.id);
      return "claimed";
    }
    return "busy";
  };

  const finish = (companyId: string | null): BillingWebhookResult => {
    const owned = one(db, "SELECT 1 FROM billing_webhook_receipts WHERE event_id = ? AND status = 'processing' AND claim_token = ?", event.id, claim);
    if (!owned) throw new ApiError(409, "WEBHOOK_IN_PROGRESS", "This billing event is being processed by another delivery.");
    if (companyId) {
      db.prepare(
        "INSERT INTO billing_events (id, company_id, kind, amount_cents, detail, actor_id, created_at) VALUES (?, ?, 'webhook', NULL, ?, NULL, ?) " +
        "ON CONFLICT(detail) WHERE kind = 'webhook' DO NOTHING"
      ).run(id("bev"), companyId, event.id, deps.now().toISOString());
    }
    run(db, "UPDATE billing_webhook_receipts SET company_id = ?, status = 'processed', claim_token = NULL, lease_until = NULL WHERE event_id = ?", companyId, event.id);
    return { received: true, companyId: companyId ? true : false };
  };

  const unavailable = (state: "duplicate" | "busy"): BillingWebhookResult => {
    if (state === "duplicate") return { received: true, duplicate: true };
    throw new ApiError(409, "WEBHOOK_IN_PROGRESS", "This billing event is still being processed. Try again.");
  };

  const isCardSetup = event.type === "checkout.session.completed" && object.mode === "setup";
  if (isCardSetup) {
    // Card setup calls Stripe several times. Reserve the event before any external call,
    // without holding a database transaction open across the network.
    const state = billingTransaction(db, claimEvent);
    if (state !== "claimed") return unavailable(state);
    try {
      const companyId = await applyCardSetup(deps, object);
      return billingTransaction(db, () => finish(companyId));
    } catch (error) {
      run(db, "DELETE FROM billing_webhook_receipts WHERE event_id = ? AND status = 'processing' AND claim_token = ?", event.id, claim);
      throw error;
    }
  }

  let fetchedSubscription: StripeSub | null = null;
  if (event.type === "checkout.session.completed" && object.mode === "subscription" && typeof object.subscription === "string") {
    const receipt = one<{ status: string }>(db, "SELECT status FROM billing_webhook_receipts WHERE event_id = ?", event.id);
    if (receipt?.status === "processed" || one(db, "SELECT 1 FROM billing_events WHERE kind = 'webhook' AND detail = ?", event.id)) {
      return { received: true, duplicate: true };
    }
    fetchedSubscription = await stripe<StripeSub>("GET", "/v1/subscriptions/" + object.subscription);
  }

  return billingTransaction(db, () => {
    const state = claimEvent();
    if (state !== "claimed") return unavailable(state);
    let companyId: string | null = null;
    if (event.type.startsWith("customer.subscription.")) {
      companyId = applySubscription(deps, object as unknown as StripeSub, event.type);
    } else if (fetchedSubscription) {
      const sub = fetchedSubscription;
      companyId = applySubscription(deps, { ...sub, metadata: { ...(sub.metadata ?? {}), spl_company_id: String((object.metadata as Record<string, string> | undefined)?.spl_company_id ?? sub.metadata?.spl_company_id ?? "") } }, event.type);
    } else if (event.type === "invoice.payment_failed" || event.type === "invoice.paid") {
      companyId = companyForStripe(db, { customer: typeof object.customer === "string" ? object.customer : null });
      if (companyId) {
        const amount = typeof object.amount_due === "number" ? object.amount_due : null;
        if (event.type === "invoice.paid" && amount !== null && amount > 0) {
          // A retry or new card paid the overdue bill: end the grace clock now instead of waiting on customer.subscription.updated.
          run(db, "UPDATE subscriptions SET status = 'active', updated_at = ? WHERE company_id = ? AND status = 'past_due' AND plan != 'partner'", deps.now().toISOString(), companyId);
        }
        if (event.type === "invoice.payment_failed") {
          // Grace starts at the first failure; later retries don't restart it.
          run(
            db,
            "UPDATE subscriptions SET current_period_end = CASE WHEN status = 'past_due' THEN current_period_end ELSE ? END, status = 'past_due', updated_at = ? WHERE company_id = ? AND plan != 'partner'",
            deps.now().toISOString(),
            deps.now().toISOString(),
            companyId,
          );
        }
        billingLog(db, companyId, event.type === "invoice.paid" ? "invoice_paid" : "payment_failed", stripeLabel() + " invoice " + (event.type === "invoice.paid" ? "paid" : "payment failed") + ".", null, deps.now(), amount);
      }
    }
    return finish(companyId);
  });
}
