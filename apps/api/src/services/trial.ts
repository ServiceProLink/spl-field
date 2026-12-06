import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { activeSeats, billingProvider, createTrialSubscription, seatQuote, stripeSetCancelAtPeriodEnd, stripeSetTrialEnd } from "./stripeBilling";
import type { AppDeps, SessionUser } from "./types";

/**
 * SPL Field Management App: 30-day free trial (Michael, Dec 5 2026).
 *  - First month free. SPL does the hands-on setup with the customer during the trial.
 *  - A card is collected up front (SPL_TRIAL_CARD_REQUIRED=1 makes a new trial company read-only until a card is added).
 *  - The 30-day clock starts when texting is turned on for that company (companies.ghl_direct_send), not at signup.
 *    Until then the trial shows as not started: full access (after the card), no billing date.
 *  - Billing starts the day after the trial ends unless the owner cancels. Cancelling during the trial keeps access to the end of the trial, no charge.
 *  - Mock provider (demo and tests): a demo card form that only accepts Stripe TEST card numbers. Only the brand and last four
 *    digits are stored. It is refused on any server that is not DEMO_MODE or a test run, so a real card number can never be typed
 *    into a build that has no Stripe behind it.
 *  - Stripe test provider: Stripe Checkout collects the card (trial_end carried over); Stripe bills at the end of the trial and the
 *    webhook updates the app. Cancel sets cancel_at_period_end on the Stripe subscription.
 *  - Live Stripe billing is NOT wired in this build (live keys are refused at startup).
 */

const DAY = 86_400_000;
const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY).toISOString();

type TrialRow = {
  company_id: string;
  plan: string;
  status: string;
  trial_ends_at: string | null;
  provider: string;
  provider_subscription_id: string | null;
  card_brand: string | null;
  card_last4: string | null;
  card_added_at: string | null;
  card_required: number;
  cancel_at_trial_end: number;
};

function subRow(db: DB, companyId: string): TrialRow | undefined {
  return one<TrialRow>(db, `SELECT * FROM subscriptions WHERE company_id = ?`, companyId);
}

function event(db: DB, companyId: string, kind: string, detail: string, actorId: string | null, now: Date, amountCents: number | null = null): void {
  run(db, `INSERT INTO billing_events (id, company_id, kind, amount_cents, detail, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("bev"), companyId, kind, amountCents, detail, actorId, now.toISOString());
}

export type TrialSummary = {
  /** True once texting has been turned on and the 30-day clock is running (or has ended). */
  started: boolean;
  /** True while the company is on the free trial (not ended). True before the clock starts too. */
  active: boolean;
  daysLeft: number;
  endsAt: string | null;
  cardRequired: boolean;
  cardOnFile: boolean;
  cardLabel: string | null;
  cancelScheduled: boolean;
  /** What the first bill will be (cents) given today's active users. */
  firstChargeCents: number;
  firstChargeLabel: string;
};

/** What the office sees: whether the clock has started, days left, card on file, cancel scheduled. No card details beyond brand and last four. */
export function trialSummary(db: DB, companyId: string, now: Date): TrialSummary | null {
  const sub = subRow(db, companyId);
  if (!sub || sub.plan === "partner" || sub.status !== "trialing") return null;
  const quote = seatQuote(Math.max(1, activeSeats(db, companyId)));
  const base = {
    cardRequired: Boolean(sub.card_required),
    cardOnFile: Boolean(sub.card_added_at),
    cardLabel: sub.card_added_at ? (sub.card_last4 ? `${sub.card_brand ?? "Card"} ending ${sub.card_last4}` : "Card on file") : null,
    cancelScheduled: Boolean(sub.cancel_at_trial_end),
    firstChargeCents: quote.totalCents,
    firstChargeLabel: quote.label,
  };
  if (!sub.trial_ends_at) {
    return { started: false, active: true, daysLeft: 30, endsAt: null, ...base };
  }
  const msLeft = new Date(sub.trial_ends_at).getTime() - now.getTime();
  return { started: true, active: msLeft > 0, daysLeft: Math.max(0, Math.ceil(msLeft / DAY)), endsAt: sub.trial_ends_at, ...base };
}

/**
 * Start the 30-day clock when texting is turned on for this company (ghl_direct_send goes on).
 * Does nothing if the clock already started, the company isn't on a trial, or it's a Partner account.
 * If the company has a Stripe test subscription with a placeholder trial end, that is updated to now + 30 days.
 */
export async function startTrialWhenTextingEnabled(deps: AppDeps, companyId: string, actorId: string | null = null): Promise<boolean> {
  const sub = subRow(deps.db, companyId);
  if (!sub || sub.plan === "partner" || sub.status !== "trialing" || sub.trial_ends_at) return false;
  const now = deps.now();
  const ends = addDays(now, 30);
  run(deps.db, `UPDATE subscriptions SET trial_ends_at = ?, updated_at = ? WHERE company_id = ? AND status = 'trialing' AND trial_ends_at IS NULL`, ends, now.toISOString(), companyId);
  event(deps.db, companyId, "trial_started", `Free month started when texting was turned on. Ends ${ends.slice(0, 10)}. Billing starts the day after unless they cancel.`, actorId, now);
  if (billingProvider() === "stripe_test" && sub.provider === "stripe_test") {
    const endsUnix = Math.floor(new Date(ends).getTime() / 1000);
    // Card collected earlier in setup mode: the Stripe subscription is created now, with the real trial end. A subscription made
    // by an older Checkout (placeholder trial end) is moved to the real end instead.
    if (sub.provider_subscription_id) await stripeSetTrialEnd(sub.provider_subscription_id, endsUnix);
    else await createTrialSubscription(deps, companyId, endsUnix);
  }
  return true;
}

/* ------------------------------------------------------------------ card */

const DEMO_CARDS: Record<string, { brand: string; ok: boolean }> = {
  "4242424242424242": { brand: "Visa", ok: true },
  "4000000000000002": { brand: "Visa", ok: false },
};

function demoCardsAllowed(): boolean {
  return process.env.DEMO_MODE === "1" || process.env.NODE_ENV === "test";
}

export type CardInput = { number?: unknown; exp?: unknown; cvc?: unknown };

/**
 * Mock provider only. Accepts Stripe's test numbers (4242 4242 4242 4242 works; 4000 0000 0000 0002 saves, then declines at the
 * first charge so the failed-payment path can be shown). Anything else is refused. Never stores the number, expiry or CVC.
 */
export function saveDemoCard(deps: AppDeps, user: SessionUser, input: CardInput): { cardLabel: string } {
  if (user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only an owner can change billing.");
  if (billingProvider() !== "mock") throw new ApiError(409, "USE_CHECKOUT", "This server uses Stripe Checkout for cards. Use Add card.");
  if (!demoCardsAllowed()) throw new ApiError(409, "CARD_NOT_AVAILABLE", "Card collection isn't turned on yet. Nothing was saved. Please don't enter a real card number.");
  const sub = subRow(deps.db, user.companyId);
  if (!sub || sub.plan === "partner") throw new ApiError(409, "PARTNER_PLAN", "This company isn't billed.");
  const digits = String(input.number ?? "").replace(/[\s-]/g, "");
  const card = DEMO_CARDS[digits];
  if (!card) throw new ApiError(400, "DEMO_CARD_ONLY", "This demo only takes Stripe test cards. Use 4242 4242 4242 4242 (works) or 4000 0000 0000 0002 (declines at the first charge).");
  const exp = String(input.exp ?? "").trim();
  const match = /^(0[1-9]|1[0-2])\s*\/\s*(\d{2})$/.exec(exp);
  const now = deps.now();
  if (!match || new Date(2000 + Number(match[2]), Number(match[1]), 1).getTime() <= now.getTime()) throw new ApiError(400, "BAD_EXPIRY", "Enter a card expiry in the future, like 12/29.");
  if (!/^\d{3,4}$/.test(String(input.cvc ?? "").trim())) throw new ApiError(400, "BAD_CVC", "Enter the 3 or 4 digit security code.");
  const last4 = digits.slice(-4);
  run(deps.db, `UPDATE subscriptions SET card_brand = ?, card_last4 = ?, card_added_at = ?, updated_at = ? WHERE company_id = ?`, card.brand, last4, now.toISOString(), now.toISOString(), user.companyId);
  event(deps.db, user.companyId, "card_added", `${card.brand} ending ${last4} saved (demo test card, nothing charged).`, user.id, now);
  return { cardLabel: `${card.brand} ending ${last4}` };
}

/* ---------------------------------------------------------------- cancel */

/**
 * Owner cancels. During the trial: access runs to the end of the trial and nothing is charged. Returns true when it was a trial cancel
 * (the caller falls back to the existing immediate cancel for a paid plan).
 */
export async function cancelTrial(deps: AppDeps, user: SessionUser): Promise<boolean> {
  if (user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only an owner can change billing.");
  const sub = subRow(deps.db, user.companyId);
  const now = deps.now();
  if (!sub || sub.plan === "partner" || sub.status !== "trialing") return false;
  if (sub.trial_ends_at && new Date(sub.trial_ends_at) <= now) return false;
  if (billingProvider() === "stripe_test" && sub.provider === "stripe_test" && sub.provider_subscription_id) await stripeSetCancelAtPeriodEnd(sub.provider_subscription_id, true);
  run(deps.db, `UPDATE subscriptions SET cancel_at_trial_end = 1, updated_at = ? WHERE company_id = ?`, now.toISOString(), user.companyId);
  const until = sub.trial_ends_at ? `until ${sub.trial_ends_at.slice(0, 10)}` : "until the free month ends (it starts when texting is turned on)";
  event(deps.db, user.companyId, "trial_cancel_scheduled", `Cancelled during the free trial. Full access ${until}, no charge.`, user.id, now);
  return true;
}

/** Owner changes their mind before the trial ends. */
export async function resumeTrial(deps: AppDeps, user: SessionUser): Promise<boolean> {
  if (user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only an owner can change billing.");
  const sub = subRow(deps.db, user.companyId);
  const now = deps.now();
  if (!sub || sub.status !== "trialing" || !sub.cancel_at_trial_end) return false;
  if (sub.trial_ends_at && new Date(sub.trial_ends_at) <= now) return false;
  if (billingProvider() === "stripe_test" && sub.provider === "stripe_test" && sub.provider_subscription_id) await stripeSetCancelAtPeriodEnd(sub.provider_subscription_id, false);
  run(deps.db, `UPDATE subscriptions SET cancel_at_trial_end = 0, updated_at = ? WHERE company_id = ?`, now.toISOString(), user.companyId);
  event(deps.db, user.companyId, "trial_cancel_undone", "Kept the plan. Billing starts when the trial ends.", user.id, now);
  return true;
}

/* ------------------------------------------------------------ day 31 */

/**
 * Mock provider: when a trial has ended, bill on day 31 unless cancelled. Test-card 0002 declines (the existing grace period then
 * applies). With no card on file the company simply goes read-only (TRIAL_ENDED) as before. Stripe-billed companies are handled by
 * Stripe and its webhook, not here. No real charge ever happens: this is the in-app mock.
 */
export function convertDueTrial(deps: AppDeps, companyId: string): "converted" | "canceled" | "declined" | null {
  if (billingProvider() !== "mock") return null;
  const sub = subRow(deps.db, companyId);
  const now = deps.now();
  if (!sub || sub.plan === "partner" || sub.status !== "trialing" || !sub.trial_ends_at || new Date(sub.trial_ends_at) > now || sub.provider !== "mock") return null;
  if (sub.cancel_at_trial_end) {
    run(deps.db, `UPDATE subscriptions SET status = 'canceled', canceled_at = ?, cancel_at_trial_end = 0, updated_at = ? WHERE company_id = ?`, sub.trial_ends_at, now.toISOString(), companyId);
    event(deps.db, companyId, "canceled", "Trial ended after the owner cancelled. Nothing was charged.", null, now);
    return "canceled";
  }
  if (!sub.card_added_at) return null;
  const quote = seatQuote(Math.max(1, activeSeats(deps.db, companyId)));
  if (sub.card_last4 === "0002") {
    run(deps.db, `UPDATE subscriptions SET status = 'past_due', current_period_end = ?, seats = ?, updated_at = ? WHERE company_id = ?`, now.toISOString(), quote.seats, now.toISOString(), companyId);
    event(deps.db, companyId, "payment_failed", `First bill of ${money(quote.totalCents)} was declined (demo test card). The grace period started.`, null, now, quote.totalCents);
    return "declined";
  }
  run(
    deps.db,
    `UPDATE subscriptions SET status = 'active', trial_ends_at = NULL, current_period_end = ?, seats = ?, canceled_at = NULL,
       provider_customer_id = COALESCE(provider_customer_id, ?), provider_subscription_id = COALESCE(provider_subscription_id, ?), updated_at = ? WHERE company_id = ?`,
    addDays(new Date(sub.trial_ends_at), 30),
    quote.seats,
    `cus_mock_${companyId.slice(-8)}`,
    `sub_mock_${companyId.slice(-8)}`,
    now.toISOString(),
    companyId,
  );
  event(deps.db, companyId, "trial_converted", `Day 31: first bill ${quote.label} (demo, nothing really charged).`, null, now, quote.totalCents);
  return "converted";
}

export function convertAllDueTrials(deps: AppDeps): number {
  if (billingProvider() !== "mock") return 0;
  let n = 0;
  for (const row of many<{ company_id: string }>(deps.db, `SELECT company_id FROM subscriptions WHERE status = 'trialing' AND plan != 'partner' AND trial_ends_at IS NOT NULL AND trial_ends_at <= ?`, deps.now().toISOString())) {
    if (convertDueTrial(deps, row.company_id)) n += 1;
  }
  return n;
}

function money(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
}

/** Slim version for /auth/me: days left, card yes/no, cancel scheduled. No prices or card details. */
export function trialForSession(db: DB, companyId: string, now: Date) {
  const t = trialSummary(db, companyId, now);
  return t ? { started: t.started, active: t.active, daysLeft: t.daysLeft, endsAt: t.endsAt, cardRequired: t.cardRequired, cardOnFile: t.cardOnFile, cancelScheduled: t.cancelScheduled } : null;
}
