import { createHash, randomBytes } from "node:crypto";
import { PRIVACY_VERSION, TERMS_VERSION, TEMPLATE_SEEDS, isTradeKey, normalizePhone, tradePreset, zonedTimeToUtc, type Role } from "@serviceprolink/shared";
import { insertChecklistTemplate } from "./tradeConfig";
import { grantFloorVisualizer, revokeFloorVisualizer, syncFloorVisualizerForTrade } from "./features";
import { id, many, one, run, tx, type DB } from "../db";
import { hashPassword, verifyPassword } from "../password";
import { ensureCalendar, ensureNotifications } from "../seedOffice";
import { ApiError } from "./errors";
import { defaultHours, defaultPermissions } from "./office";
import { DEFAULT_PRICE_BOOK, seedPriceBook } from "./priceBook";
import { summarizeAiUsage } from "./ai/usage";
import { convertDueTrial, startTrialWhenTextingEnabled, trialSummary } from "./trial";
import { SEAT_PRICING, activeSeats, billingConfigSummary, billingProvider, seatQuote, stripeBillingOn } from "./stripeBilling";
import type { AppDeps, SessionUser } from "./types";

/* ------------------------------------------------------------------ plans */

/**
 * SPL subscription plans for contractor companies (Michael, Nov 20 2026):
 * one paid plan, $80/month including the first 5 users, $20/user/month after that (see SEAT_PRICING).
 * No user cap: extra users bill. Partner is internal (Fortress): never billed.
 */
export const PLANS = [
  {
    key: "standard",
    name: "SPL Field Management App",
    monthlyCents: SEAT_PRICING.baseCents as number | null,
    placeholder: "$80/month includes 5 users, $20 per extra user",
    seatsIncluded: SEAT_PRICING.includedSeats,
    extraSeatCents: SEAT_PRICING.extraSeatCents,
    features: [
      "Dispatch board and crew app",
      "Estimates, invoices and online payments",
      "Your own GoHighLevel connection and number",
      "AI rep and route-based estimator scheduling (the AI rep turns on once your business texting is approved)",
      "Time clock, timesheets, profit and reporting",
      "First month free, with hands-on setup from ServiceProLink",
      "First 5 users included, $20/month for each extra user (no cap)",
    ],
  },
  {
    key: "partner",
    name: "Free access (Partner)",
    monthlyCents: 0,
    placeholder: "No charge: SPL-owned company",
    seatsIncluded: 999,
    extraSeatCents: 0,
    features: ["Everything in the SPL Field Management App", "Not billed"],
  },
] as const;

/** Older rows (starter/pro placeholders) now mean the one paid plan. */
export function normalizePlanKey(key: unknown): string {
  return key === "starter" || key === "pro" ? "standard" : String(key ?? "");
}

export type PlanKey = (typeof PLANS)[number]["key"];
/** Michael, Dec 5 2026: the first month is free (30 days). The clock starts when texting is turned on for the company, not at signup. Billing starts the day after the trial ends unless they cancel. */
export const TRIAL_DAYS = 30;
/** SPL_TRIAL_CARD_REQUIRED=1: a new trial company is read-only until a card is added. Off by default (see services/trial.ts). */
export function trialCardRequired(): boolean {
  return process.env.SPL_TRIAL_CARD_REQUIRED === "1";
}
export const GRACE_DAYS = 10;
export const PURGE_AFTER_DAYS = 60;

function planOrThrow(key: unknown, allowPartner = false) {
  const plan = PLANS.find((item) => item.key === normalizePlanKey(key ?? "standard"));
  if (!plan || (plan.key === "partner" && !allowPartner)) throw new ApiError(400, "BAD_PLAN", "Pick the SPL Field Management App plan.");
  return plan;
}

export function addDays(date: Date, days: number): string {
  return new Date(date.getTime() + days * 86_400_000).toISOString();
}

/* -------------------------------------------------------------- access */

type CompanyStatusRow = { id: string; name: string; status: string; suspended_reason: string | null; purge_after: string | null };
type SubRow = { company_id: string; plan: string; status: string; trial_ends_at: string | null; current_period_end: string | null; provider: string; canceled_at: string | null; updated_at: string; card_added_at?: string | null; card_required?: number; cancel_at_trial_end?: number; free_until?: string | null; free_note?: string | null; free_granted_by?: string | null; free_granted_at?: string | null };

export type CompanyAccess = {
  mode: "full" | "read_only" | "closed";
  reason: string | null;
  code: string | null;
};

export function companyAccess(db: DB, companyId: string, now: Date): CompanyAccess {
  const company = one<CompanyStatusRow>(db, `SELECT id, name, status, suspended_reason, purge_after FROM companies WHERE id = ?`, companyId);
  if (!company || company.status === "closed") return { mode: "closed", reason: "This company account was closed.", code: "COMPANY_CLOSED" };
  if (company.status === "suspended") {
    return { mode: "read_only", reason: `ServiceProLink suspended this account${company.suspended_reason ? `: ${company.suspended_reason}` : ""}. You can still view everything.`, code: "SUSPENDED" };
  }
  const sub = one<SubRow>(db, `SELECT * FROM subscriptions WHERE company_id = ?`, companyId);
  if (!sub) return { mode: "full", reason: null, code: null };
  if (sub.plan === "partner") {
    // Free access never locks a company unless an optional end date has passed: then it is read-only immediately (no trial).
    if (!sub.free_until || new Date(sub.free_until) > now) return { mode: "full", reason: null, code: null };
    return { mode: "read_only", reason: "Your free access ended. Start the plan to keep adding and changing records.", code: "FREE_ACCESS_ENDED" };
  }
  if (sub.status === "trialing" && sub.card_required && !sub.card_added_at && new Date(sub.trial_ends_at ?? now.getTime() + 1) > now) {
    return { mode: "read_only", reason: `Add a card to use the app during your free month. The free month starts when texting is turned on for your account. You won't be charged until the day after it ends, and you can cancel before then.`, code: "CARD_REQUIRED" };
  }
  if (sub.status === "trialing" && sub.trial_ends_at && new Date(sub.trial_ends_at) <= now) {
    return { mode: "read_only", reason: "Your free trial ended. Pick a plan to keep adding and changing records.", code: "TRIAL_ENDED" };
  }
  if (sub.status === "past_due") {
    const due = sub.current_period_end ? new Date(sub.current_period_end) : now;
    if (now.getTime() > due.getTime() + GRACE_DAYS * 86_400_000) {
      return { mode: "read_only", reason: "Your ServiceProLink payment is past due. Update billing to unlock changes.", code: "PAST_DUE" };
    }
  }
  if (sub.status === "canceled") {
    return { mode: "read_only", reason: "Your plan or free access has ended. Start the plan to keep adding and changing records.", code: "CANCELED" };
  }
  return { mode: "full", reason: null, code: null };
}

/** Requests a read-only company may still make: billing, sign-in, its own account, closing, platform admin. */
export function allowedWhenReadOnly(method: string, path: string): boolean {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
  // Asking a question only reads (plus the usage log), so a company behind the card wall can still ask "how do I add a card".
  // Saving an Ask draft (/ask/estimate-draft) is a change and stays blocked.
  if (method === "POST" && path === "/ask") return true;
  if (method === "POST" && path === "/media/signed-urls") return true;
  return /^\/(billing|auth|account|company\/close|platform|onboarding\/status)/.test(path);
}

/* ---------------------------------------------------------- provisioning */

function slugify(name: string): string {
  return name.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "company";
}

export function uniqueSlug(db: DB, name: string): string {
  const base = slugify(name);
  let slug = base;
  for (let n = 2; one(db, `SELECT id FROM companies WHERE slug = ?`, slug); n += 1) slug = `${base}-${n}`;
  return slug;
}

export function jobPrefixFor(name: string): string {
  const words = name.replace(/[^A-Za-z ]/g, " ").split(/\s+/).filter((word) => word && !/^(llc|inc|co|the|of|and)$/i.test(word));
  const letters = words.map((word) => word[0]!.toUpperCase()).join("").slice(0, 3);
  return letters.length >= 2 ? letters : (words[0] ?? "JB").slice(0, 2).toUpperCase();
}

export const NEUTRAL_TERMS = (company: string) =>
  `1. Scope. ${company} will complete only the work in the option you approve.\n2. Return to use. Your crew lead will tell you when the area is ready to use.\n3. Samples. Colors and samples are a guide, not an exact match.`;

/**
 * Everything a company needs to run (idempotent): office, counters, job prefix, message
 * templates, checklist, notifications, calendar, a blank GoHighLevel record and booking prefs.
 * Used by self-serve signup and by the demo seed for the sample companies.
 */
export function ensureCompanyBasics(db: DB, companyId: string, now = new Date()): void {
  const company = one<{ id: string; name: string; city: string | null; state: string | null; postal_code: string | null; address1: string | null; timezone: string; job_prefix: string | null; default_office_id: string | null }>(
    db,
    `SELECT id, name, city, state, postal_code, address1, timezone, job_prefix, default_office_id FROM companies WHERE id = ?`,
    companyId,
  );
  if (!company) throw new Error(`No company ${companyId}`);
  const stamp = now.toISOString();
  if (!company.job_prefix) run(db, `UPDATE companies SET job_prefix = ? WHERE id = ?`, jobPrefixFor(company.name), companyId);
  let office = one<{ id: string }>(db, `SELECT id FROM offices WHERE company_id = ? ORDER BY name LIMIT 1`, companyId);
  if (!office) {
    const officeId = id("off");
    run(db, `INSERT INTO offices (id, company_id, name, address, city, state, postal_code) VALUES (?, ?, ?, ?, ?, ?, ?)`, officeId, companyId, company.city || "Main office", company.address1, company.city, company.state, company.postal_code);
    office = { id: officeId };
  }
  if (!company.default_office_id) run(db, `UPDATE companies SET default_office_id = ? WHERE id = ?`, office.id, companyId);
  run(db, `INSERT INTO counters (company_id, name, value) VALUES (?, 'job', 1000) ON CONFLICT(company_id, name) DO NOTHING`, companyId);
  run(db, `INSERT INTO counters (company_id, name, value) VALUES (?, 'estimate', 1000) ON CONFLICT(company_id, name) DO NOTHING`, companyId);
  run(db, `INSERT INTO booking_channel_preferences (company_id, google_ai_mode_enabled, updated_at, updated_by) VALUES (?, 0, ?, NULL) ON CONFLICT(company_id) DO NOTHING`, companyId, stamp);
  run(db, `UPDATE companies SET business_hours_json = COALESCE(business_hours_json, ?), terms_text = COALESCE(terms_text, ?) WHERE id = ?`, JSON.stringify(defaultHours()), NEUTRAL_TERMS(company.name), companyId);
  for (const template of TEMPLATE_SEEDS) {
    if (one(db, `SELECT id FROM message_templates WHERE company_id = ? AND key = ?`, companyId, template.key)) continue;
    run(
      db,
      `INSERT INTO message_templates (id, company_id, key, name, body, automated, send_local_time) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id("mt"),
      companyId,
      template.key,
      template.name,
      template.body,
      template.automated ? 1 : 0,
      template.sendLocalTime,
    );
  }
  // Starter checklist from the company's trade preset, only when the company has no checklist yet (never overwrites).
  if (!one(db, `SELECT id FROM checklist_templates WHERE company_id = ?`, companyId)) {
    const trade = one<{ trade: string | null }>(db, `SELECT trade FROM companies WHERE id = ?`, companyId)?.trade ?? null;
    insertChecklistTemplate(db, companyId, "Standard job", tradePreset(trade).checklist, true, stamp);
  }
  ensureNotifications(db, companyId);
  ensureCalendar(db, companyId, [company.city || "Main area"]);
  const trade = one<{ trade: string | null }>(db, `SELECT trade FROM companies WHERE id = ?`, companyId)?.trade ?? "concrete_coatings";
  syncFloorVisualizerForTrade(db, companyId, trade);
  run(
    db,
    `INSERT INTO ghl_connections (
      company_id, location_id, pipeline_id, pipeline_name, job_scheduled_stage_id, job_scheduled_stage_name,
      in_progress_stage_id, in_progress_stage_name, job_completed_stage_id, job_completed_stage_name,
      sms_from_number, timezone, quiet_start_hour, quiet_end_hour, webhook_secret, custom_field_ids_json, updated_at
    ) VALUES (?, '', '', 'Field Management', '', 'Job Scheduled', '', 'In Progress', '', 'Job Completed', '', ?, 7, 20, ?, '{"contact":{},"opportunity":{}}', ?)
    ON CONFLICT(company_id) DO NOTHING`,
    companyId,
    company.timezone,
    randomBytes(24).toString("hex"),
    stamp,
  );
}

export function ensureSubscription(db: DB, companyId: string, plan: PlanKey, status: string, now = new Date(), trialEndsAt: string | null = null, cardRequired: boolean = status === "trialing" && plan !== "partner" && trialCardRequired()): void {
  run(
    db,
    `INSERT INTO subscriptions (company_id, plan, status, trial_ends_at, current_period_end, provider, card_required, updated_at)
     VALUES (?, ?, ?, ?, ?, 'mock', ?, ?)
     ON CONFLICT(company_id) DO NOTHING`,
    companyId,
    plan,
    status,
    trialEndsAt,
    status === "active" ? addDays(now, 30) : null,
    cardRequired ? 1 : 0,
    now.toISOString(),
  );
}

export function audit(db: DB, companyId: string | null, actorId: string | null, action: string, detail: unknown, now: Date): void {
  run(db, `INSERT INTO platform_audit (id, company_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)`, id("pa"), companyId, actorId, action, JSON.stringify(detail ?? {}), now.toISOString());
}

/* ---------------------------------------------------------------- signup */

const signupHits = new Map<string, number[]>();

function rateLimit(key: string, max: number, windowMs: number, now: Date): void {
  const list = (signupHits.get(key) ?? []).filter((at) => now.getTime() - at < windowMs);
  if (list.length >= max) throw new ApiError(429, "SLOW_DOWN", "Too many attempts. Try again later.");
  list.push(now.getTime());
  signupHits.set(key, list);
}

export function cleanText(value: unknown, max = 120): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function validEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/**
 * Public self-serve signup is invite-only on live (Michael, Nov 30, 2026). Open on the demo (DEMO_MODE=1),
 * when SIGNUP_OPEN=1, and in tests (unless SIGNUP_OPEN=0). New companies on live come from an SPL admin
 * (POST /platform/companies) or the `company:create` script, which pass `{ admin: true }`.
 */
export function signupOpen(): boolean {
  if (process.env.SIGNUP_OPEN === "1" || process.env.DEMO_MODE === "1") return true;
  if (process.env.SIGNUP_OPEN === "0") return false;
  return process.env.NODE_ENV === "test";
}

export const SIGNUP_CLOSED_MESSAGE = "ServiceProLink is invite-only right now. To get started, contact us at admin@serviceprolink.io.";

export function signup(deps: AppDeps, input: Record<string, unknown>, ip: string, options?: { admin?: boolean }): { companyId: string; userId: string } {
  const now = deps.now();
  if (!options?.admin && !signupOpen()) throw new ApiError(403, "SIGNUP_CLOSED", SIGNUP_CLOSED_MESSAGE);
  if (!options?.admin) rateLimit(`signup:${ip}`, process.env.NODE_ENV === "test" ? 1000 : 5, 60 * 60_000, now);
  if (process.env.DEMO_MODE === "1") {
    const made = one<{ n: number }>(deps.db, `SELECT count(*) AS n FROM companies WHERE created_via = 'signup'`)?.n ?? 0;
    if (made >= 25) throw new ApiError(429, "DEMO_FULL", "The demo has enough sample companies for today. It resets on restart.");
  }
  const companyName = cleanText(input.companyName, 80);
  const ownerName = cleanText(input.ownerName, 80);
  const email = cleanText(input.email, 160).toLowerCase();
  const password = typeof input.password === "string" ? input.password : "";
  const phone = cleanText(input.phone, 30);
  const city = cleanText(input.city, 60);
  const state = cleanText(input.state, 2).toUpperCase();
  const postal = cleanText(input.postalCode, 10);
  const timezone = cleanText(input.timezone, 40) || "America/Chicago";
  const plan = planOrThrow(input.plan ?? "standard");
  // Trade preset: picks the starter checklist, estimate job types and report service types. Blank = concrete_coatings.
  if (input.trade !== undefined && input.trade !== null && input.trade !== "" && !isTradeKey(input.trade)) throw new ApiError(400, "BAD_TRADE", "Pick your trade from the list.");
  const trade = tradePreset(typeof input.trade === "string" ? input.trade : null).key;
  if (companyName.length < 2) throw new ApiError(400, "BAD_COMPANY", "Enter the company name.");
  if (ownerName.length < 2) throw new ApiError(400, "BAD_NAME", "Enter your name.");
  if (!validEmail(email)) throw new ApiError(400, "BAD_EMAIL", "Enter a valid email.");
  if (password.length < 10) throw new ApiError(400, "WEAK_PASSWORD", "Use at least 10 characters for the password.");
  if (phone && !normalizePhone(phone)) throw new ApiError(400, "BAD_PHONE", "Enter a 10-digit phone number.");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw new ApiError(400, "BAD_TIMEZONE", "Pick a valid time zone.");
  }
  if (input.acceptTerms !== true) throw new ApiError(400, "TERMS_REQUIRED", "Accept the ServiceProLink terms and privacy policy to continue.");
  // A double-click (or a second try) must not create a twin company for the same owner.
  const twins = many<{ password_hash: string }>(deps.db, `SELECT u.password_hash FROM users u JOIN companies co ON co.id = u.company_id WHERE lower(u.email) = ? AND u.role = 'owner' AND lower(trim(co.name)) = lower(?) AND co.status != 'closed'`, email, companyName);
  if (twins.some((row) => verifyPassword(password, row.password_hash))) {
    throw new ApiError(409, "ALREADY_SIGNED_UP", `You already have a company called ${companyName}. Sign in instead.`);
  }

  const companyId = id("co");
  const userId = id("usr");
  const stamp = now.toISOString();
  tx(deps.db, () => {
    run(
      deps.db,
      `INSERT INTO companies (id, name, slug, timezone, shop_phone, legal_name, created_at, city, state, postal_code, support_email, status, created_via, onboarding_json, trade)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'signup', ?, ?)`,
      companyId,
      companyName,
      uniqueSlug(deps.db, companyName),
      timezone,
      phone || null,
      companyName,
      stamp,
      city || null,
      state || null,
      postal || null,
      email,
      JSON.stringify({ company: true }),
      trade,
    );
    ensureCompanyBasics(deps.db, companyId, now);
    syncFloorVisualizerForTrade(deps.db, companyId, trade);
    const officeId = one<{ default_office_id: string }>(deps.db, `SELECT default_office_id FROM companies WHERE id = ?`, companyId)?.default_office_id ?? null;
    run(
      deps.db,
      `INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, permissions_json)
       VALUES (?, ?, ?, ?, ?, ?, 'owner', ?, 1, 0, 'Created at signup.', ?, ?)`,
      userId,
      companyId,
      officeId,
      ownerName,
      email,
      phone ? normalizePhone(phone) : null,
      hashPassword(password),
      stamp,
      JSON.stringify(defaultPermissions("owner")),
    );
    ensureSubscription(deps.db, companyId, plan.key, "trialing", now, null); // 30-day clock starts when texting is turned on
    audit(deps.db, companyId, userId, options?.admin ? "admin_create_company" : "signup", { plan: plan.key, trade }, now);
    // Clickwrap record (DSK NFL-WHD-8YM / NFL-82B-KRM): which App Terms and App Privacy versions were accepted, and when.
    if (input.acceptTerms === true) audit(deps.db, companyId, userId, "terms_accepted", { termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION, acceptedAt: now.toISOString(), via: options?.admin ? "admin" : "signup" }, now);
  });
  return { companyId, userId };
}

/* ------------------------------------------------------------ onboarding */

const STEPS = ["company", "team", "ghl", "priceBook", "payments"] as const;
type Step = (typeof STEPS)[number];

export function onboardingStatus(db: DB, user: SessionUser) {
  const company = one<{ onboarding_json: string | null; name: string; shop_phone: string | null; city: string | null; created_via: string | null }>(
    db,
    `SELECT onboarding_json, name, shop_phone, city, created_via FROM companies WHERE id = ?`,
    user.companyId,
  );
  const marks = (company?.onboarding_json ? JSON.parse(company.onboarding_json) : {}) as Partial<Record<Step | "done", boolean>>;
  const staff = one<{ n: number }>(db, `SELECT count(*) AS n FROM users WHERE company_id = ? AND active = 1`, user.companyId)?.n ?? 0;
  const conn = one<{ location_id: string }>(db, `SELECT location_id FROM ghl_connections WHERE company_id = ?`, user.companyId);
  const items = one<{ n: number }>(db, `SELECT count(*) AS n FROM price_book_items WHERE company_id = ? AND archived = 0`, user.companyId)?.n ?? 0;
  const payments = one<{ account_id: string | null; charges_enabled: number | null }>(db, `SELECT account_id, charges_enabled FROM payment_accounts WHERE company_id = ?`, user.companyId);
  // Payments counts as done only once Stripe says the account can take charges; skipping it never blocks the rest of setup.
  const paymentsReady = Boolean(payments?.account_id && payments.charges_enabled);
  const facts: Record<Step, boolean> = {
    company: Boolean(marks.company || (company?.shop_phone && company.city)),
    team: Boolean(marks.team || staff > 1),
    ghl: Boolean(marks.ghl || conn?.location_id),
    priceBook: Boolean(marks.priceBook || items > 0),
    payments: paymentsReady,
  };
  const settled: Record<Step, boolean> = { ...facts, payments: paymentsReady || Boolean(marks.payments) };
  // Optional step: bring data over from Housecall Pro / Jobber / a spreadsheet. Never required for "done".
  const imported = Boolean(one<{ n: number }>(db, `SELECT count(*) AS n FROM import_batches WHERE company_id = ? AND status = 'imported'`, user.companyId)?.n);
  const importMark = (marks as Record<string, boolean>).import;
  return {
    steps: [
      ...STEPS.map((key) => ({ key, done: facts[key], skipped: key === "payments" ? Boolean(marks.payments) && !paymentsReady : Boolean(marks[key]) && !facts[key], optional: false, ...(key === "payments" ? { pending: Boolean(payments?.account_id) && !paymentsReady } : {}) })),
      { key: "import", done: imported, skipped: Boolean(importMark) && !imported, optional: true },
    ],
    done: Boolean(marks.done) || STEPS.every((key) => settled[key]),
    selfServe: company?.created_via === "signup" || company?.created_via === "intake",
    /** Set when this company was created from the onboarding form: what came in, so the screens can say so. */
    intake: intakeSummary(db, user.companyId),
  };
}

function intakeSummary(db: DB, companyId: string) {
  const intake = one<{ created_at: string; ein_last4: string | null }>(db, `SELECT created_at, ein_last4 FROM onboarding_intakes WHERE company_id = ?`, companyId);
  if (!intake) return null;
  const a2p = one<{ status: string; status_note: string | null }>(db, `SELECT status, status_note FROM a2p_registrations WHERE company_id = ?`, companyId);
  return { submittedAt: intake.created_at, einLast4: intake.ein_last4, textingRegistration: a2p?.status ?? "collected", textingNote: a2p?.status_note ?? null };
}

export function markOnboarding(db: DB, user: SessionUser, step: string) {
  if (step !== "done" && step !== "import" && !STEPS.includes(step as Step)) throw new ApiError(400, "BAD_STEP", "Unknown onboarding step.");
  const row = one<{ onboarding_json: string | null }>(db, `SELECT onboarding_json FROM companies WHERE id = ?`, user.companyId);
  const marks = row?.onboarding_json ? (JSON.parse(row.onboarding_json) as Record<string, boolean>) : {};
  marks[step] = true;
  run(db, `UPDATE companies SET onboarding_json = ? WHERE id = ?`, JSON.stringify(marks), user.companyId);
  return onboardingStatus(db, user);
}

export function starterPriceBook(db: DB, user: SessionUser) {
  if (user.role !== "owner" && user.role !== "dispatcher") throw new ApiError(403, "FORBIDDEN", "Only the office can set up the price book.");
  const count = one<{ n: number }>(db, `SELECT count(*) AS n FROM price_book_items WHERE company_id = ?`, user.companyId)?.n ?? 0;
  if (!count) seedPriceBook(db, user.companyId, DEFAULT_PRICE_BOOK);
  return { added: count ? 0 : DEFAULT_PRICE_BOOK.length, status: markOnboarding(db, user, "priceBook") };
}

/* --------------------------------------------------------------- invites */

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function inviteStaff(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  if (user.role !== "owner" && user.role !== "dispatcher") throw new ApiError(403, "FORBIDDEN", "Only the office can invite staff.");
  const name = cleanText(input.name, 80);
  const email = cleanText(input.email, 160).toLowerCase();
  const phoneRaw = cleanText(input.phone, 30);
  const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
  const role = (["dispatcher", "crew_lead", "crew_member", "owner"].includes(String(input.role)) ? String(input.role) : "crew_member") as Role;
  if (role === "owner" && user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only an owner can invite another owner.");
  if (name.length < 2) throw new ApiError(400, "BAD_NAME", "Enter the person's name.");
  if (!email && !phoneRaw) throw new ApiError(400, "BAD_EMAIL", "Enter an email or a phone number.");
  if (!validEmail(email)) throw new ApiError(400, "BAD_EMAIL", "Enter a valid email so they can sign in. A phone number is saved on their profile.");
  if (phoneRaw && !phone) throw new ApiError(400, "BAD_PHONE", "Enter a valid phone number.");
  if (one(deps.db, `SELECT id FROM users WHERE company_id = ? AND lower(email) = ?`, user.companyId, email)) {
    throw new ApiError(409, "EMAIL_TAKEN", "Someone on this team already uses that email.");
  }
  const now = deps.now();
  const userId = id("usr");
  const token = randomBytes(24).toString("base64url");
  const office = one<{ default_office_id: string | null }>(deps.db, `SELECT default_office_id FROM companies WHERE id = ?`, user.companyId);
  const company = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, user.companyId);
  const link = `${(deps.publicWebUrl || "").replace(/\/$/, "")}/invite/${token}`;
  tx(deps.db, () => {
    run(
      deps.db,
      `INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, permissions_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'Invited.', ?, ?)`,
      userId,
      user.companyId,
      office?.default_office_id ?? null,
      name,
      email,
      phone,
      role,
      hashPassword(randomBytes(24).toString("hex")),
      now.toISOString(),
      JSON.stringify(defaultPermissions(role)),
    );
    run(
      deps.db,
      `INSERT INTO invites (id, company_id, user_id, token_hash, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id("inv"),
      user.companyId,
      userId,
      hashToken(token),
      addDays(now, 7),
      user.id,
      now.toISOString(),
    );
    run(
      deps.db,
      `INSERT INTO outbox_messages (id, company_id, estimate_id, channel, to_address, subject, body, html, attachment_name, status, reason, created_at)
       VALUES (?, ?, NULL, 'email', ?, ?, ?, NULL, NULL, 'blocked', ?, ?)`,
      id("out"),
      user.companyId,
      email,
      `You're invited to ${company?.name ?? "your team"} on ServiceProLink`,
      `Hi ${name}, ${user.name} added you to ${company?.name ?? "the team"} on ServiceProLink. Set your password here: ${link} (expires in 7 days).`,
      "Outbound email is off. Share the invite link yourself.",
      now.toISOString(),
    );
  });
  return { userId, inviteUrl: link, expiresAt: addDays(now, 7), emailed: false };
}

export function readInvite(db: DB, token: string, now: Date) {
  const row = one<{ id: string; user_id: string; company_id: string; expires_at: string; accepted_at: string | null }>(
    db,
    `SELECT id, user_id, company_id, expires_at, accepted_at FROM invites WHERE token_hash = ?`,
    hashToken(token),
  );
  if (!row || row.accepted_at || new Date(row.expires_at) <= now) throw new ApiError(404, "INVITE_INVALID", "This invite link expired or was already used. Ask your office for a new one.");
  const user = one<{ name: string; email: string; role: string }>(db, `SELECT name, email, role FROM users WHERE id = ? AND active = 1`, row.user_id);
  const company = one<{ name: string; status: string }>(db, `SELECT name, status FROM companies WHERE id = ?`, row.company_id);
  if (!user || !company || company.status === "closed") throw new ApiError(404, "INVITE_INVALID", "This invite is no longer valid.");
  return { invite: row, user, company };
}

export function acceptInvite(deps: AppDeps, token: string, password: string): { userId: string } {
  const now = deps.now();
  const { invite } = readInvite(deps.db, token, now);
  if (password.length < 10) throw new ApiError(400, "WEAK_PASSWORD", "Use at least 10 characters.");
  tx(deps.db, () => {
    run(deps.db, `UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1 WHERE id = ? AND company_id = ?`, hashPassword(password), invite.user_id, invite.company_id);
    run(deps.db, `UPDATE invites SET accepted_at = ? WHERE id = ? AND company_id = ?`, now.toISOString(), invite.id, invite.company_id);
  });
  return { userId: invite.user_id };
}

/* --------------------------------------------------------------- billing */

export function billingSummary(db: DB, user: SessionUser, now: Date) {
  expireFreeAccess(db, now);
  convertDueTrial({ db, now: () => now } as AppDeps, user.companyId);
  const sub = one<SubRow>(db, `SELECT * FROM subscriptions WHERE company_id = ?`, user.companyId);
  const seats = activeSeats(db, user.companyId);
  const events = many<{ id: string; kind: string; amount_cents: number | null; detail: string | null; created_at: string }>(
    db,
    `SELECT id, kind, amount_cents, detail, created_at FROM billing_events WHERE company_id = ? AND kind != 'webhook' ORDER BY created_at DESC LIMIT 20`,
    user.companyId,
  );
  const planKey = sub ? normalizePlanKey(sub.plan) : null;
  const plan = PLANS.find((item) => item.key === planKey) ?? null;
  const quote = seatQuote(seats, planKey === "partner");
  const config = billingConfigSummary();
  return {
    provider: config.provider,
    providerNote:
      config.provider === "stripe_live"
        ? "Billing runs through Stripe. Your card is entered on Stripe's secure page; ServiceProLink never sees the full card number."
        : config.provider === "stripe_test"
        ? "Stripe TEST mode: Checkout and the customer portal use Stripe test cards only. No real charge."
        : "Demo billing: no Stripe account, no card, no charge. Real billing uses Stripe Billing on SPL's own account once Michael approves it.",
    pricing: SEAT_PRICING,
    plans: PLANS.filter((item) => item.key !== "partner"),
    subscription: sub
      ? {
          plan: planKey,
          planName: plan?.name ?? sub.plan,
          status: sub.status,
          trialEndsAt: sub.trial_ends_at,
          currentPeriodEnd: sub.current_period_end,
          canceledAt: sub.canceled_at,
          provider: sub.provider,
          priceLabel: quote.label,
          freeUntil: planKey === "partner" ? sub.free_until ?? null : null,
        }
      : null,
    seats,
    seatsIncluded: planKey === "partner" ? null : SEAT_PRICING.includedSeats,
    quote,
    access: companyAccess(db, user.companyId, now),
    canManage: user.role === "owner",
    events: events.map((event) => ({ id: event.id, kind: event.kind, amountCents: event.amount_cents, detail: event.detail, at: event.created_at })),
    trialDays: TRIAL_DAYS,
    trial: trialSummary(db, user.companyId, now),
    cardCollection: stripeBillingOn() ? "stripe" : process.env.DEMO_MODE === "1" || process.env.NODE_ENV === "test" ? "demo" : "off",
    graceDays: GRACE_DAYS,
  };
}

function requireOwner(user: SessionUser): void {
  if (user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only an owner can change billing.");
}

function billingEvent(db: DB, companyId: string, kind: string, detail: string, actorId: string | null, now: Date, amountCents: number | null = null): void {
  run(db, `INSERT INTO billing_events (id, company_id, kind, amount_cents, detail, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("bev"), companyId, kind, amountCents, detail, actorId, now.toISOString());
}

/** Mock checkout: picks the plan and marks it paid for 30 days. No card, no Stripe call. */
export function mockSubscribe(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireOwner(user);
  if (billingProvider() !== "mock") throw new ApiError(409, "USE_CHECKOUT", "This server uses Stripe Checkout. Use Start plan.");
  const plan = planOrThrow(input.plan);
  const now = deps.now();
  const current = one<SubRow>(deps.db, `SELECT * FROM subscriptions WHERE company_id = ?`, user.companyId);
  if (current?.plan === "partner") throw new ApiError(409, "PARTNER_PLAN", "This company is on the internal Partner plan and isn't billed.");
  run(
    deps.db,
    `INSERT INTO subscriptions (company_id, plan, status, trial_ends_at, current_period_end, provider, provider_customer_id, provider_subscription_id, updated_at)
     VALUES (?, ?, 'active', NULL, ?, 'mock', ?, ?, ?)
     ON CONFLICT(company_id) DO UPDATE SET plan = excluded.plan, status = 'active', current_period_end = excluded.current_period_end,
       canceled_at = NULL, provider_customer_id = COALESCE(subscriptions.provider_customer_id, excluded.provider_customer_id),
       provider_subscription_id = excluded.provider_subscription_id, updated_at = excluded.updated_at`,
    user.companyId,
    plan.key,
    addDays(now, 30),
    `cus_mock_${randomBytes(5).toString("hex")}`,
    `sub_mock_${randomBytes(5).toString("hex")}`,
    now.toISOString(),
  );
  const quote = seatQuote(activeSeats(deps.db, user.companyId));
  run(deps.db, `UPDATE subscriptions SET seats = ? WHERE company_id = ?`, quote.seats, user.companyId);
  billingEvent(deps.db, user.companyId, "subscribed", `${plan.name}: ${quote.label} (mock checkout, no charge)`, user.id, now, quote.totalCents);
  return billingSummary(deps.db, user, now);
}

export function mockCancel(deps: AppDeps, user: SessionUser) {
  requireOwner(user);
  const now = deps.now();
  run(deps.db, `UPDATE subscriptions SET status = 'canceled', canceled_at = ?, updated_at = ? WHERE company_id = ? AND plan != 'partner'`, now.toISOString(), now.toISOString(), user.companyId);
  billingEvent(deps.db, user.companyId, "canceled", "Plan canceled (mock).", user.id, now);
  return billingSummary(deps.db, user, now);
}

/** Demo only: pretend the card on file failed and the grace period ran out, to show read-only mode. */
export function mockFailPayment(deps: AppDeps, user: SessionUser) {
  requireOwner(user);
  if (process.env.DEMO_MODE !== "1" && process.env.NODE_ENV !== "test") throw new ApiError(404, "NOT_FOUND", "Not available.");
  const now = deps.now();
  run(deps.db, `UPDATE subscriptions SET status = 'past_due', current_period_end = ?, updated_at = ? WHERE company_id = ? AND plan != 'partner'`, addDays(now, -(GRACE_DAYS + 1)), now.toISOString(), user.companyId);
  billingEvent(deps.db, user.companyId, "payment_failed", "Simulated failed payment; grace period over (demo).", user.id, now);
  return billingSummary(deps.db, user, now);
}

/* -------------------------------------------------------------- platform */

export function requirePlatformAdmin(db: DB, user: SessionUser): void {
  const row = one<{ platform_admin: number }>(db, `SELECT platform_admin FROM users WHERE id = ?`, user.id);
  if (!row?.platform_admin) throw new ApiError(404, "NOT_FOUND", "Not found.");
}

export function isPlatformAdmin(db: DB, userId: string): boolean {
  return Boolean(one<{ platform_admin: number }>(db, `SELECT platform_admin FROM users WHERE id = ?`, userId)?.platform_admin);
}

/** Marks platform admins from PLATFORM_ADMIN_EMAILS (comma list). SPL staff only. */
export function syncPlatformAdmins(db: DB): void {
  const emails = (process.env.PLATFORM_ADMIN_EMAILS || "").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
  // Emails are not verified: any contractor can invite an address. Only SPL's own partner company can grant this role.
  const trusted = one<{ id: string }>(db, `SELECT c.id FROM companies c
    WHERE c.slug = 'serviceprolink' AND (
      EXISTS (SELECT 1 FROM subscriptions s WHERE s.company_id = c.id AND s.plan = 'partner')
      OR EXISTS (SELECT 1 FROM users u WHERE u.company_id = c.id AND u.platform_admin = 1)
    )`)?.id ?? null;
  tx(db, () => {
    for (const email of emails) {
      // Remove grants the old email-only sync may have made in other companies. Other manual admins are untouched.
      run(db, `UPDATE users SET platform_admin = 0
        WHERE lower(email) = ? AND platform_admin = 1 AND (company_id IS NULL OR company_id IS NOT ?)`, email, trusted);
      if (trusted) run(db, `UPDATE users SET platform_admin = 1 WHERE lower(email) = ? AND active = 1 AND company_id = ?`, email, trusted);
    }
  });
}

/** Company list for SPL. Metadata and counts only; no customer records. */
export function platformCompanies(db: DB, now: Date) {
  expireFreeAccess(db, now);
  const rows = many<{
    id: string; name: string; slug: string; status: string; created_at: string; created_via: string | null; suspended_reason: string | null; purge_after: string | null;
    plan: string | null; sub_status: string | null; trial_ends_at: string | null; current_period_end: string | null;
    free_until: string | null; free_note: string | null; free_granted_at: string | null; free_granted_by_name: string | null;
    users: number; jobs: number; estimates: number; location_id: string | null;
  }>(
    db,
    `SELECT c.id, c.name, c.slug, c.status, c.created_at, c.created_via, c.suspended_reason, c.purge_after,
       s.plan, s.status AS sub_status, s.trial_ends_at, s.current_period_end, s.free_until, s.free_note, s.free_granted_at,
       (SELECT name FROM users fu WHERE fu.id = s.free_granted_by) AS free_granted_by_name,
       (SELECT count(*) FROM users u WHERE u.company_id = c.id AND u.active = 1) AS users,
       (SELECT count(*) FROM jobs j WHERE j.company_id = c.id) AS jobs,
       (SELECT count(*) FROM estimates e WHERE e.company_id = c.id) AS estimates,
       g.location_id
     FROM companies c
     LEFT JOIN subscriptions s ON s.company_id = c.id
     LEFT JOIN ghl_connections g ON g.company_id = c.id
     ORDER BY c.created_at`,
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status,
    access: companyAccess(db, row.id, now),
    createdAt: row.created_at,
    createdVia: row.created_via ?? "seed",
    suspendedReason: row.suspended_reason,
    purgeAfter: row.purge_after,
    plan: row.plan ? normalizePlanKey(row.plan) : null,
    subscriptionStatus: row.sub_status,
    trialEndsAt: row.trial_ends_at,
    currentPeriodEnd: row.current_period_end,
    users: row.users,
    jobs: row.jobs,
    estimates: row.estimates,
    ghlConnected: Boolean(row.location_id),
    freeAccess: normalizePlanKey(row.plan) === "partner" ? { until: row.free_until, note: row.free_note, grantedAt: row.free_granted_at, grantedBy: row.free_granted_by_name } : null,
    floorVisualizerAccess: Boolean(one<{ floor_visualizer_access: number }>(db, `SELECT floor_visualizer_access FROM companies WHERE id = ?`, row.id)?.floor_visualizer_access),
    aiUsage: normalizePlanKey(row.plan) === "partner" ? summarizeAiUsage(db, row.id, now) : null,
    ...(() => {
      const seats = activeSeats(db, row.id);
      const quote = seatQuote(seats, normalizePlanKey(row.plan) === "partner");
      return { seats, monthlyCents: row.status === "closed" || row.sub_status === "canceled" ? 0 : quote.totalCents, quoteLabel: quote.label };
    })(),
  }));
}

export async function platformAction(deps: AppDeps, admin: SessionUser, companyId: string, action: string, input: Record<string, unknown>) {
  const now = deps.now();
  const company = one<{ id: string; status: string }>(deps.db, `SELECT id, status FROM companies WHERE id = ?`, companyId);
  if (!company) throw new ApiError(404, "NOT_FOUND", "Company not found.");
  if (action === "suspend") {
    if (company.status === "closed") throw new ApiError(409, "CLOSED", "That company is closed.");
    if (companyId === admin.companyId) throw new ApiError(409, "OWN_COMPANY", "You can't suspend your own company.");
    run(deps.db, `UPDATE companies SET status = 'suspended', suspended_reason = ? WHERE id = ?`, cleanText(input.reason, 160) || "Suspended by ServiceProLink", companyId);
  } else if (action === "unsuspend") {
    run(deps.db, `UPDATE companies SET status = 'active', suspended_reason = NULL WHERE id = ? AND status = 'suspended'`, companyId);
  } else if (action === "grant-free" || (action === "plan" && normalizePlanKey(input.plan) === "partner")) {
    if (company.status === "closed") throw new ApiError(409, "CLOSED", "That company is closed.");
    const detail = grantFreeAccess(deps, admin, companyId, input);
    audit(deps.db, companyId, admin.id, "platform_grant-free", detail, now);
    return { companies: platformCompanies(deps.db, now), audit: platformAuditLog(deps.db) };
  } else if (action === "revoke-free" || (action === "plan" && normalizePlanKey(input.plan) === "standard")) {
    const detail = revokeFreeAccess(deps, companyId, now);
    audit(deps.db, companyId, admin.id, "platform_revoke-free", detail, now);
    return { companies: platformCompanies(deps.db, now), audit: platformAuditLog(deps.db) };
  } else if (action === "grant-visualizer") {
    grantFloorVisualizer(deps.db, companyId, "admin");
  } else if (action === "revoke-visualizer") {
    revokeFloorVisualizer(deps.db, companyId);
  } else if (action === "enable-texting") {
    if (company.status === "closed") throw new ApiError(409, "CLOSED", "That company is closed.");
    run(deps.db, `UPDATE companies SET ghl_direct_send = 1 WHERE id = ?`, companyId);
    await startTrialWhenTextingEnabled(deps, companyId, admin.id);
  } else if (action === "extend-trial") {
    const days = Math.max(1, Math.min(60, Number(input.days) || TRIAL_DAYS));
    run(deps.db, `UPDATE subscriptions SET status = 'trialing', trial_ends_at = ?, cancel_at_trial_end = 0, canceled_at = NULL, updated_at = ? WHERE company_id = ? AND plan != 'partner'`, addDays(now, days), now.toISOString(), companyId);
  } else if (action === "purge") {
    if (company.status !== "closed") throw new ApiError(409, "NOT_CLOSED", "Only a closed company can be purged.");
    purgeCompany(deps.db, companyId);
  } else {
    throw new ApiError(400, "BAD_ACTION", "Unknown action.");
  }
  audit(deps.db, companyId, admin.id, `platform_${action}`, input, now);
  return { companies: platformCompanies(deps.db, now), audit: platformAuditLog(deps.db) };
}

/* ------------------------------------------------------------ free access */

function centralDate(iso: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric" }).format(new Date(iso));
}

/**
 * SPL admin grants a company free access (the Partner plan Fortress is on).
 * Optional note and end date (omit the date and it never expires). No trial lockout, no grace-period lock,
 * no seat charge, no user cap. When an end date passes or access is revoked, the company is read-only immediately.
 */
export function grantFreeAccess(deps: AppDeps, admin: SessionUser, companyId: string, input: Record<string, unknown>) {
  const now = deps.now();
  const note = cleanText(input.note ?? input.reason, 200) || null;
  let until: string | null = null;
  if (typeof input.until === "string" && input.until.trim()) {
    const raw = input.until.trim();
    // A bare date means the end of that day in the company's own time zone; stored as UTC.
    const zone = one<{ timezone: string | null }>(deps.db, `SELECT timezone FROM companies WHERE id = ?`, companyId)?.timezone || "America/Chicago";
    const bare = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    const parsed = bare ? zonedTimeToUtc({ year: Number(bare[1]), month: Number(bare[2]), day: Number(bare[3]), hour: 23, minute: 59, second: 59 }, zone) : new Date(raw);
    if (Number.isNaN(parsed.getTime())) throw new ApiError(400, "BAD_DATE", "Pick a valid end date.");
    if (parsed <= now) throw new ApiError(400, "BAD_DATE", "The end date has to be in the future.");
    until = parsed.toISOString();
  }
  const before = one<SubRow & { provider_subscription_id?: string | null }>(deps.db, `SELECT * FROM subscriptions WHERE company_id = ?`, companyId);
  if (before && before.plan !== "partner" && before.provider !== "mock" && before.provider_subscription_id && before.status !== "canceled") {
    // Never leave a card being charged while the app says "free".
    throw new ApiError(409, "STRIPE_ACTIVE", "This company has a Stripe subscription. Cancel it in Stripe first, then grant free access.");
  }
  run(
    deps.db,
    `INSERT INTO subscriptions (company_id, plan, status, trial_ends_at, current_period_end, provider, free_until, free_note, free_granted_by, free_granted_at, updated_at)
     VALUES (?, 'partner', 'active', NULL, NULL, 'mock', ?, ?, ?, ?, ?)
     ON CONFLICT(company_id) DO UPDATE SET plan = 'partner', status = 'active', trial_ends_at = NULL, canceled_at = NULL,
       free_until = excluded.free_until, free_note = excluded.free_note, free_granted_by = excluded.free_granted_by,
       free_granted_at = excluded.free_granted_at, updated_at = excluded.updated_at`,
    companyId,
    until,
    note,
    admin.id,
    now.toISOString(),
    now.toISOString(),
  );
  billingEvent(deps.db, companyId, "free_access_granted", `Free access granted by ServiceProLink${until ? ` through ${centralDate(until)}` : ", no end date"}${note ? `: ${note}` : ""}.`, admin.id, now, 0);
  return { note, until, previousPlan: before ? normalizePlanKey(before.plan) : null, previousStatus: before?.status ?? null };
}

/** Ends free access immediately: the company is read-only until the owner starts the paid plan on the website. */
export function revokeFreeAccess(deps: AppDeps, companyId: string, now: Date) {
  const sub = one<SubRow>(deps.db, `SELECT * FROM subscriptions WHERE company_id = ?`, companyId);
  if (!sub || sub.plan !== "partner") throw new ApiError(409, "NOT_FREE", "That company doesn't have free access.");
  run(
    deps.db,
    `UPDATE subscriptions SET plan = 'standard', status = 'canceled', trial_ends_at = NULL, current_period_end = NULL, canceled_at = ?,
       free_until = NULL, free_note = NULL, free_granted_by = NULL, free_granted_at = NULL, updated_at = ? WHERE company_id = ?`,
    now.toISOString(),
    now.toISOString(),
    companyId,
  );
  billingEvent(deps.db, companyId, "free_access_ended", "Free access ended. The company is read-only until the paid plan is started.", null, now);
  return { hadNote: sub.free_note ?? null, hadUntil: sub.free_until ?? null };
}

/** Free access whose end date passed becomes read-only immediately. Runs on the sweep and on admin/billing reads. */
export function expireFreeAccess(db: DB, now: Date): string[] {
  const due = many<{ company_id: string; free_until: string }>(db, `SELECT company_id, free_until FROM subscriptions WHERE plan = 'partner' AND free_until IS NOT NULL AND free_until <= ?`, now.toISOString());
  for (const row of due) {
    revokeFreeAccess({ db, now: () => now } as AppDeps, row.company_id, now);
    audit(db, row.company_id, null, "free_access_expired", { until: row.free_until }, now);
  }
  return due.map((row) => row.company_id);
}

export function platformAuditLog(db: DB) {
  return many<{ id: string; company_id: string | null; company_name: string | null; actor_name: string | null; action: string; detail: string | null; created_at: string }>(
    db,
    `SELECT a.id, a.company_id, c.name AS company_name, u.name AS actor_name, a.action, a.detail, a.created_at
     FROM platform_audit a LEFT JOIN companies c ON c.id = a.company_id LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.action LIKE 'platform_%' OR a.action LIKE 'free_access%'
     ORDER BY a.created_at DESC, a.rowid DESC LIMIT 50`,
  ).map((row) => {
    let detail: Record<string, unknown> = {};
    try {
      detail = row.detail ? (JSON.parse(row.detail) as Record<string, unknown>) : {};
    } catch {
      detail = {};
    }
    return { id: row.id, companyId: row.company_id, companyName: row.company_name, actorName: row.actor_name ?? "System", action: row.action.replace(/^platform_/, ""), note: typeof detail.note === "string" ? detail.note : typeof detail.reason === "string" ? detail.reason : null, until: typeof detail.until === "string" ? detail.until : null, at: row.created_at };
  });
}

export function listDeletionRequests(db: DB) {
  return many<{ id: string; email: string; company_name: string | null; kind: string; note: string | null; status: string; created_at: string }>(
    db,
    `SELECT id, email, company_name, kind, note, status, created_at FROM deletion_requests ORDER BY created_at DESC LIMIT 100`,
  ).map((row) => ({ id: row.id, email: row.email, companyName: row.company_name, kind: row.kind, note: row.note, status: row.status, createdAt: row.created_at }));
}

export function handleDeletionRequest(deps: AppDeps, admin: SessionUser, requestId: string, status: string) {
  if (!["in_progress", "done", "rejected"].includes(status)) throw new ApiError(400, "BAD_STATUS", "Unknown status.");
  run(deps.db, `UPDATE deletion_requests SET status = ?, handled_by = ?, handled_at = ? WHERE id = ?`, status, admin.id, deps.now().toISOString(), requestId);
  return { requests: listDeletionRequests(deps.db) };
}

/* -------------------------------------------------------------- deletion */

export function requestDeletion(deps: AppDeps, input: Record<string, unknown>, ip: string) {
  const now = deps.now();
  rateLimit(`delete:${ip}`, process.env.NODE_ENV === "test" ? 1000 : 5, 60 * 60_000, now);
  const email = cleanText(input.email, 160).toLowerCase();
  if (!validEmail(email)) throw new ApiError(400, "BAD_EMAIL", "Enter the email you sign in with.");
  const kind = input.kind === "company" ? "company" : "user";
  run(
    deps.db,
    `INSERT INTO deletion_requests (id, email, company_name, kind, note, status, created_at) VALUES (?, ?, ?, ?, ?, 'received', ?)`,
    id("del"),
    email,
    cleanText(input.companyName, 120) || null,
    kind,
    cleanText(input.note, 500) || null,
    now.toISOString(),
  );
  // Same answer whether or not the email exists, so the form can't be used to look up accounts.
  return { received: true, message: "We got your request. ServiceProLink confirms by email and deletes the account within 30 days." };
}

function confirmPassword(db: DB, user: SessionUser, password: unknown): void {
  const row = one<{ password_hash: string }>(db, `SELECT password_hash FROM users WHERE id = ?`, user.id);
  if (!row || typeof password !== "string" || !verifyPassword(password, row.password_hash)) {
    throw new ApiError(401, "BAD_PASSWORD", "That password didn't match.");
  }
}

function canSkipPassword(): boolean {
  // The public demo has no passwords (it enters through /auth/demo), so it confirms by typed text only.
  return process.env.DEMO_MODE === "1";
}

/**
 * In-app "Delete my account". Removes the person's sign-in and personal details.
 * Business records they touched (jobs, notes, time entries) stay with the company and
 * show "Deleted user". The last owner must close the company or hand off ownership first.
 */
/** In the public demo the seeded sample companies stay intact for every visitor; companies signed up in the demo can be deleted/closed. */
const DEMO_SEEDED_COMPANIES = new Set(["co_fortress", "co_sample", "co_demo"]);
function guardDemoSample(user: SessionUser) {
  if (process.env.DEMO_MODE === "1" && DEMO_SEEDED_COMPANIES.has(user.companyId)) {
    throw new ApiError(403, "DEMO_PROTECTED", "The demo's sample companies can't be deleted or closed, so the demo keeps working for everyone. Sign up a test company to try this.");
  }
}

export function deleteMyAccount(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  guardDemoSample(user);
  if (!canSkipPassword()) confirmPassword(deps.db, user, input.password);
  if (String(input.confirm ?? "").trim().toUpperCase() !== "DELETE") throw new ApiError(400, "CONFIRM", 'Type DELETE to confirm.');
  if (user.role === "owner") {
    const owners = one<{ n: number }>(deps.db, `SELECT count(*) AS n FROM users WHERE company_id = ? AND role = 'owner' AND active = 1`, user.companyId)?.n ?? 0;
    if (owners <= 1) throw new ApiError(409, "SOLE_OWNER", "You're the only owner. Make someone else an owner, or close the company instead.");
  }
  const now = deps.now();
  tx(deps.db, () => {
    run(
      deps.db,
      `UPDATE users SET name = 'Deleted user', email = ?, phone = NULL, notes = NULL, password_hash = ?, token_version = token_version + 1, active = 0, platform_admin = 0, deleted_at = ?, hourly_rate = NULL WHERE id = ? AND company_id = ?`,
      `deleted+${user.id}@invalid.serviceprolink`,
      hashPassword(randomBytes(24).toString("hex")),
      now.toISOString(),
      user.id, user.companyId,
    );
    run(deps.db, `DELETE FROM invites WHERE user_id = ? AND company_id = ?`, user.id, user.companyId);
    run(deps.db, `DELETE FROM crew_members WHERE user_id = ? AND company_id = ?`, user.id, user.companyId);
    audit(deps.db, user.companyId, user.id, "user_deleted", {}, now);
  });
  return { deleted: true };
}

/**
 * Owner "Close company". Signs everyone out, disconnects GoHighLevel, cancels the plan,
 * hides public links, and schedules a full purge in 30 days.
 */
export function closeCompany(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  if (user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only an owner can close the company.");
  guardDemoSample(user);
  if (!canSkipPassword()) confirmPassword(deps.db, user, input.password);
  const company = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, user.companyId);
  if (!company || String(input.confirmName ?? "").trim().toLowerCase() !== company.name.trim().toLowerCase()) {
    throw new ApiError(400, "CONFIRM", "Type the company name exactly to confirm.");
  }
  if (isPlatformAdmin(deps.db, user.id) && one(deps.db, `SELECT 1 FROM companies WHERE id = ? AND id = 'co_fortress'`, user.companyId)) {
    throw new ApiError(409, "PLATFORM_COMPANY", "The SPL home company can't be closed from here.");
  }
  const now = deps.now();
  const purgeAfter = addDays(now, PURGE_AFTER_DAYS);
  tx(deps.db, () => {
    run(deps.db, `UPDATE companies SET status = 'closed', closed_at = ?, purge_after = ?, ghl_direct_send = 0 WHERE id = ?`, now.toISOString(), purgeAfter, user.companyId);
    run(deps.db, `UPDATE users SET active = 0 WHERE company_id = ?`, user.companyId);
    run(deps.db, `UPDATE ghl_connections SET location_id = '', pit_ciphertext = NULL, pit_hint = NULL WHERE company_id = ?`, user.companyId);
    run(deps.db, `UPDATE subscriptions SET status = 'canceled', canceled_at = ?, updated_at = ? WHERE company_id = ?`, now.toISOString(), now.toISOString(), user.companyId);
    run(deps.db, `DELETE FROM share_links WHERE company_id = ?`, user.companyId);
    audit(deps.db, user.companyId, user.id, "company_closed", { purgeAfter }, now);
  });
  return { closed: true, purgeAfter };
}

/** Deletes every row a company owns. Child rows first, then the company. */
export function purgeCompany(db: DB, companyId: string): { tables: number; rows: number } {
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[]).map((row) => row.name);
  const withCompany = tables.filter((table) => table !== "companies" && (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((col) => col.name === "company_id"));
  let rows = 0;
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.exec("BEGIN");
    // intake_audit rows written before a link is tied to a company (for example "link_opened") have no company_id: find them by link.
    if (tables.includes("intake_audit") && tables.includes("intake_links")) {
      rows += Number(db.prepare(`DELETE FROM intake_audit WHERE link_id IN (SELECT id FROM intake_links WHERE company_id = ?)`).run(companyId).changes);
      if (tables.includes("onboarding_intakes")) rows += Number(db.prepare(`DELETE FROM intake_audit WHERE intake_id IN (SELECT id FROM onboarding_intakes WHERE company_id = ?)`).run(companyId).changes);
    }
    for (const table of withCompany) {
      if (table === "platform_audit") continue; // keeps who closed it and when; no customer data
      const info = db.prepare(`DELETE FROM ${table} WHERE company_id = ?`).run(companyId);
      rows += Number(info.changes);
    }
    rows += Number(db.prepare(`DELETE FROM companies WHERE id = ?`).run(companyId).changes);
    const broken = db.prepare("PRAGMA foreign_key_check").all() as { table: string }[];
    if (broken.length) throw new Error(`Purge left ${broken.length} dangling rows (${[...new Set(broken.map((b) => b.table))].join(", ")}).`);
    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* none */ }
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
  return { tables: withCompany.length, rows };
}

export function purgeDueCompanies(db: DB, now: Date): string[] {
  const due = many<{ id: string }>(db, `SELECT id FROM companies WHERE status = 'closed' AND purge_after IS NOT NULL AND purge_after <= ?`, now.toISOString());
  for (const company of due) purgeCompany(db, company.id);
  return due.map((company) => company.id);
}

/* ----------------------------------------------------------------- login */

export type Membership = { userId: string; companyId: string; companyName: string; role: string };

/** Every active membership for an email whose password matches. */
export function matchingMemberships(db: DB, email: string, password: string): Membership[] {
  const rows = many<{ id: string; company_id: string; role: string; password_hash: string; name: string; status: string }>(
    db,
    `SELECT u.id, u.company_id, u.role, u.password_hash, c.name, c.status FROM users u JOIN companies c ON c.id = u.company_id
     WHERE lower(u.email) = lower(?) AND u.active = 1 AND c.status != 'closed' ORDER BY c.name`,
    email.trim(),
  );
  return rows.filter((row) => verifyPassword(password, row.password_hash)).map((row) => ({ userId: row.id, companyId: row.company_id, companyName: row.name, role: row.role }));
}

/** Other companies this person belongs to (same email). Names only, used for the switcher. */
export function otherMemberships(db: DB, user: SessionUser): Membership[] {
  return many<{ id: string; company_id: string; role: string; name: string }>(
    db,
    `SELECT u.id, u.company_id, u.role, c.name FROM users u JOIN companies c ON c.id = u.company_id
     WHERE lower(u.email) = lower(?) AND u.active = 1 AND c.status != 'closed' ORDER BY c.name`,
    user.email,
  ).map((row) => ({ userId: row.id, companyId: row.company_id, companyName: row.name, role: row.role }));
}
