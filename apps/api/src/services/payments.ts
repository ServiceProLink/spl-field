import { isPublicDemoCompany } from "../publicDemoIds";
import { userOnJob } from "./assignees";
import { customerLines } from "./materialLines";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB } from "../db";
import { withStopFooter } from "./compliance";
import { customerPaymentInfo, effectiveDepositAmount, feeRateText, processingFee, type CustomerPaymentInfo } from "./estimatePricing";
import { companyFinancing, companyFlakeSwatches, saveCompanyChoiceSettings } from "./estimateChoices";
import { ApiError } from "./errors";
import { autoCreateJobIfEnabled } from "./autoJob";
import { decodePngDataUrl } from "./png";
import { renderInvoicePdfDocument } from "./invoiceDocument";
import { assertPermission, estimateLink, getEstimate, hasPermission, loadCompany, presentCompany, recordCustomerSend, listNotifications } from "./office";
import type { AppDeps, SessionUser } from "./types";
import { emitWebhookEvent } from "./outboundWebhooks";

/**
 * GB-6: payments, Housecall Pro style.
 *
 * Money always goes to the contractor's own Stripe account (Stripe Connect,
 * direct charges, Accounts v2 with the full Stripe Dashboard). SPL can take an
 * application fee per payment; it defaults to 0 and is a platform env setting,
 * not something a contractor edits.
 *
 * Providers:
 *  - "demo":   fake card form, no network, no money. Forced when DEMO_MODE=1.
 *  - "stripe": real Stripe Checkout on the contractor's connected account. Only when
 *              PAYMENTS_PROVIDER=stripe and STRIPE_SECRET_KEY are both set (never in the demo).
 *  - "off":    no online payments; the office can still record cash and checks.
 */

export type PaymentMode = "demo" | "stripe" | "off";

export const DEMO_CARD_SUCCESS = "4242424242424242";
export const DEMO_CARD_DECLINE = "4000000000000002";
const STRIPE_API = "https://api.stripe.com";

export function paymentMode(): PaymentMode {
  // Same check as demo.ts isDemoMode(); not imported to avoid a seed/demo import cycle.
  if (process.env.DEMO_MODE === "1") return "demo";
  if (process.env.PAYMENTS_PROVIDER === "stripe" && process.env.STRIPE_SECRET_KEY?.trim()) return "stripe";
  if (process.env.PAYMENTS_PROVIDER === "off") return "off";
  if (process.env.NODE_ENV === "test") return "demo";
  if (process.env.PAYMENTS_PROVIDER === "demo" && process.env.NODE_ENV !== "production") return "demo";
  return "off";
}

/** SPL's platform fee in percent. 0 unless the platform sets SPL_APPLICATION_FEE_PERCENT. */
export function applicationFeePercent(): number {
  const value = Number(process.env.SPL_APPLICATION_FEE_PERCENT ?? 0);
  return Number.isFinite(value) && value > 0 && value < 20 ? value : 0;
}

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function usd(value: number): string {
  return `$${Number(value || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function publicWebUrl(deps: AppDeps): string {
  const base = deps.publicWebUrl || process.env.PUBLIC_WEB_URL || deps.corsOrigins?.[0] || "http://127.0.0.1:4311";
  return base.replace(/\/$/, "");
}

export function payLink(deps: AppDeps, token: string): string {
  return `${publicWebUrl(deps)}/pay/${token}`;
}

export function invoicePdfLink(deps: AppDeps, token: string): string {
  return `${deps.publicApiUrl.replace(/\/$/, "")}/public/invoices/${encodeURIComponent(token)}/document.pdf`;
}

/** Customer-facing invoice PDF (same token as the pay link). */
export function renderInvoicePdf(deps: AppDeps, token: string, now = deps.now()): Uint8Array {
  const data = publicInvoice(deps.db, token);
  const row = loadPublicInvoice(deps.db, token);
  const company = presentCompany(deps.db, loadCompany(deps.db, row.company_id));
  const job = row.job_id ? one<{ number: string }>(deps.db, `SELECT number FROM jobs WHERE id = ?`, row.job_id) : null;
  const customer = customerBrief(deps.db, row.customer_id);
  const logo = company.logoDataUrl ? decodePngDataUrl(company.logoDataUrl) : null;
  return renderInvoicePdfDocument(
    { ...company, payment: publicPaymentOptions(deps.db, row.company_id) },
    {
      number: data.invoice.number,
      title: data.invoice.title,
      jobNumber: job?.number ?? null,
      status: data.invoice.status,
      dueDate: data.invoice.dueDate,
      createdAt: row.created_at,
      customer: customer
        ? { firstName: customer.first_name, lastName: customer.last_name, address1: customer.address1, city: customer.city, state: customer.state, postalCode: customer.postal_code }
        : null,
      lines: data.invoice.lines,
      subtotal: data.invoice.subtotal,
      tax: data.invoice.tax,
      total: data.invoice.total,
      paid: data.invoice.paid,
      balance: data.invoice.balance,
      payments: data.invoice.payments.map((item) => ({
        methodLabel: item.methodLabel ?? item.method ?? "Payment",
        amount: item.amount,
        createdAt: item.createdAt ?? "",
        purposeLabel: item.purposeLabel,
        note: item.note ?? null,
      })),
    },
    { payUrl: payLink(deps, token) },
    logo,
    now,
  );
}

export function renderInvoicePdfForUser(deps: AppDeps, user: SessionUser, invoiceId: string): { bytes: Uint8Array; filename: string } {
  const invoice = getInvoice(deps.db, user, invoiceId);
  const safe = invoice.number.replace(/[^A-Za-z0-9._-]/g, "") || "invoice";
  return { bytes: renderInvoicePdf(deps, invoice.publicToken), filename: `${safe}.pdf` };
}

export function statusFor(total: number, paid: number): "paid" | "partial" | "unpaid" {
  if (total > 0 && paid >= total - 0.004) return "paid";
  if (paid > 0.004) return "partial";
  return "unpaid";
}

const METHOD_LABEL: Record<string, string> = {
  card: "Card",
  ach: "Bank transfer (ACH)",
  cash: "Cash",
  check: "Check",
  other: "Other",
  stripe: "Stripe",
};

// ---------------------------------------------------------------- accounts

type AccountRow = {
  company_id: string;
  provider: string;
  account_id: string | null;
  dashboard: string;
  charges_enabled: number;
  accept_card: number;
  accept_ach: number;
  application_fee_percent: number;
  /** "new" = Connect onboarding created the account; "existing" = the contractor linked an account they already had (OAuth). */
  connect_kind?: string | null;
  /** From the onboarding form: "existing" | "new" | "unsure" | "later". Only used to point the contractor at the right button first. */
  connect_intent?: string | null;
  /** Email the contractor said they use (or will use) for Stripe. Used to prefill Stripe's own screens. */
  stripe_email?: string | null;
  updated_at: string;
};

function accountRow(db: DB, companyId: string): AccountRow | undefined {
  return one<AccountRow>(db, `SELECT * FROM payment_accounts WHERE company_id = ?`, companyId);
}

function onlineReady(db: DB, companyId: string): boolean {
  const mode = paymentMode();
  if (mode === "off") return false;
  const row = accountRow(db, companyId);
  if (mode === "demo") return Boolean(row?.charges_enabled);
  return Boolean(row?.account_id && row.charges_enabled && row.provider === "stripe");
}

/** Drives the "Set up payments" reminder: shown until Stripe says this company can take charges. Estimates work without it. */
export function paymentsSetupState(db: DB, companyId: string) {
  const mode = paymentMode();
  const row = accountRow(db, companyId);
  const connected = Boolean(row?.account_id);
  const ready = onlineReady(db, companyId);
  return { mode, connected, ready, show: mode !== "off" && !ready, pendingVerification: connected && !ready };
}

export function presentPaymentSettings(db: DB, user: SessionUser) {
  const mode = paymentMode();
  const row = accountRow(db, user.companyId);
  const accountId = row?.account_id ?? null;
  return {
    mode,
    demo: mode === "demo",
    connected: Boolean(accountId),
    chargesEnabled: Boolean(row?.charges_enabled),
    provider: row?.provider ?? null,
    accountIdHint: accountId ? `${accountId.slice(0, 8)}…${accountId.slice(-4)}` : null,
    connectKind: accountId ? (row?.connect_kind === "existing" ? "existing" : "new") : null,
    /** What the contractor picked on the onboarding form (null if they never filled it in). The setup screen puts that option first. */
    connectIntent: row?.connect_intent === "existing" || row?.connect_intent === "new" || row?.connect_intent === "unsure" || row?.connect_intent === "later" ? row.connect_intent : null,
    stripeEmail: row?.stripe_email ?? null,
    existingConnectAvailable: existingStripeLinkAvailable(),
    dashboard: row?.dashboard ?? "full",
    acceptCard: row ? Boolean(row.accept_card) : true,
    acceptAch: row ? Boolean(row.accept_ach) : true,
    ...feeSettings(customerPaymentInfo(db, user.companyId)),
    autoSendReceipts: Boolean(loadCompany(db, user.companyId).auto_send_receipts),
    ...choiceSettings(db, user.companyId),
    applicationFeePercent: applicationFeePercent(),
    onlineReady: onlineReady(db, user.companyId),
    stripeConfigured: Boolean(process.env.STRIPE_SECRET_KEY?.trim()) && mode === "stripe",
    webhookConfigured: Boolean(process.env.STRIPE_WEBHOOK_SECRET?.trim()) && mode === "stripe",
  };
}

function choiceSettings(db: DB, companyId: string) {
  const financing = companyFinancing(db, companyId);
  const row = one<{ financing_enabled?: number | null }>(db, `SELECT financing_enabled FROM companies WHERE id = ?`, companyId);
  return {
    financingEnabled: row?.financing_enabled == null ? true : Boolean(row.financing_enabled),
    financingApr: financing.apr,
    financingTermMonths: financing.termMonths,
    financingApplyUrl: financing.applyUrl,
    financingUrl: financing.url,
    financingProvider: financing.provider,
    financingMinAmount: financing.minAmount,
    financingNote: financing.extraNote,
    financingAvailable: financing.available,
    flakeSwatches: companyFlakeSwatches(db, companyId),
  };
}

function feeSettings(info: CustomerPaymentInfo) {
  return {
    acceptCash: info.cash,
    acceptCheck: info.check,
    /** Customer pays the card/ACH processing fee on top of the amount (cash and check never have a fee). */
    passProcessingFees: info.passFees,
    cardFeePercent: info.cardFeePercent,
    cardFeeFixed: info.cardFeeFixed,
    achFeePercent: info.achFeePercent,
    achFeeCap: info.achFeeCap,
  };
}

export async function connectPayments(deps: AppDeps, user: SessionUser) {
  assertPermission(user, deps.db, "update_company");
  const mode = paymentMode();
  const now = deps.now().toISOString();
  if (mode === "off") throw new ApiError(409, "PAYMENTS_OFF", "Online payments are not set up on this server yet.");
  if (mode === "demo") {
    const fake = `acct_demo_${randomBytes(6).toString("hex")}`;
    run(
      deps.db,
      `INSERT INTO payment_accounts (company_id, provider, account_id, dashboard, charges_enabled, accept_card, accept_ach, application_fee_percent, updated_at)
       VALUES (?, 'demo', ?, 'full', 1, 1, 1, 0, ?)
       ON CONFLICT(company_id) DO UPDATE SET provider = 'demo', account_id = COALESCE(payment_accounts.account_id, excluded.account_id), charges_enabled = 1, updated_at = excluded.updated_at`,
      user.companyId,
      fake,
      now,
    );
    return { settings: presentPaymentSettings(deps.db, user), onboardingUrl: null, note: "DEMO: a pretend Stripe account was connected. No Stripe account was created." };
  }
  // Real path: Accounts v2 connected account with the full Stripe Dashboard; the
  // contractor pays Stripe fees and owns disputes (fees_collector/losses_collector = stripe).
  const company = loadCompany(deps.db, user.companyId);
  let row = accountRow(deps.db, user.companyId);
  if (!row?.account_id) {
    const account = await stripeJson<{ id: string }>("POST", "/v2/core/accounts", {
      contact_email: row?.stripe_email || company.support_email || user.email,
      display_name: company.name,
      dashboard: "full",
      identity: { country: "us", business_details: { registered_name: company.legal_name || company.name } },
      configuration: {
        merchant: {
          // ACH is on by default for a company (accept_ach = 1), so request it up front; without it an ACH checkout has no method to show.
          capabilities: { card_payments: { requested: true }, ach_debit_payments: { requested: true } },
        },
      },
      defaults: { currency: "usd", responsibilities: { fees_collector: "stripe", losses_collector: "stripe" }, locales: ["en-US"] },
      metadata: { spl_company_id: user.companyId },
    });
    run(
      deps.db,
      `INSERT INTO payment_accounts (company_id, provider, account_id, dashboard, charges_enabled, accept_card, accept_ach, application_fee_percent, updated_at)
       VALUES (?, 'stripe', ?, 'full', 0, 1, 1, 0, ?)
       ON CONFLICT(company_id) DO UPDATE SET provider = 'stripe', account_id = excluded.account_id, charges_enabled = 0, connect_kind = 'new', updated_at = excluded.updated_at`,
      user.companyId,
      account.id,
      now,
    );
    row = accountRow(deps.db, user.companyId);
  }
  const web = publicWebUrl(deps);
  const link = await stripeJson<{ url: string }>("POST", "/v2/core/account_links", {
    account: row!.account_id,
    use_case: {
      type: "account_onboarding",
      account_onboarding: {
        configurations: ["merchant"],
        collection_options: { fields: "eventually_due" },
        return_url: `${web}/settings/payments?onboarding=return`,
        refresh_url: `${web}/settings/payments?onboarding=refresh`,
      },
    },
  });
  return { settings: presentPaymentSettings(deps.db, user), onboardingUrl: link.url, note: null };
}

// ------------------------------------------- link an EXISTING Stripe account (Connect OAuth, Standard accounts)
//
// Stripe's OAuth flow lets a contractor connect the Stripe account they already have to the platform. Stripe no longer
// recommends it for NEW integrations (Connect Onboarding creates a fresh account instead), but it is the supported way to
// keep an existing account. Limits (Stripe docs, "Using OAuth with Standard accounts" and "OAuth changes for
// platform-controlled Standard accounts"): the platform must have Connect enabled with OAuth turned on and a redirect
// URI listed; scope must be read_write; an account that is already controlled by ANOTHER platform cannot be linked (Stripe
// makes the user create a separate account instead); anything the platform creates (charges, customers) shows in the
// contractor's own Stripe dashboard. The platform stores only the account id (stripe_user_id) and charges with the
// Stripe-Account header (direct charges), same as for accounts created by onboarding.

function connectClientId(): string {
  return process.env.STRIPE_CONNECT_CLIENT_ID?.trim() ?? "";
}

/** The "Connect your existing Stripe account" button: always in the demo, on a real install only when the Connect OAuth client id is set. */
export function existingStripeLinkAvailable(): boolean {
  const mode = paymentMode();
  return mode === "demo" || (mode === "stripe" && Boolean(connectClientId()));
}

const OAUTH_STATE_TTL_SECONDS = 15 * 60;

/** Signed, short-lived `state` value for the OAuth round trip (CSRF protection; ties the return to this user and company). */
export function signOAuthState(secret: string, user: { id: string; companyId: string }, now: Date): string {
  const body = Buffer.from(JSON.stringify({ u: user.id, c: user.companyId, exp: Math.floor(now.getTime() / 1000) + OAUTH_STATE_TTL_SECONDS, n: randomBytes(6).toString("hex") })).toString("base64url");
  const sig = createHmac("sha256", secret).update(`stripe-oauth:${body}`).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyOAuthState(secret: string, state: string, user: { id: string; companyId: string }, now: Date): boolean {
  const [body, sig] = String(state ?? "").split(".");
  if (!body || !sig) return false;
  const expected = createHmac("sha256", secret).update(`stripe-oauth:${body}`).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { u: string; c: string; exp: number };
    return data.u === user.id && data.c === user.companyId && data.exp >= Math.floor(now.getTime() / 1000);
  } catch {
    return false;
  }
}

/** Step 1: where to send the contractor to connect an account they already have. */
export async function startConnectExisting(deps: AppDeps, user: SessionUser) {
  assertPermission(user, deps.db, "update_company");
  const mode = paymentMode();
  if (mode === "off") throw new ApiError(409, "PAYMENTS_OFF", "Online payments are not set up on this server yet.");
  const state = signOAuthState(deps.authSecret, user, deps.now());
  const web = publicWebUrl(deps);
  const redirect = `${web}/settings/payments`;
  if (mode === "demo") {
    // DEMO: no Stripe. We send the browser straight back with a pretend authorization code, like Stripe would.
    const code = `demo_ac_${randomBytes(6).toString("hex")}`;
    return { authorizeUrl: `${redirect}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, demo: true, note: "DEMO: pretending to connect an existing Stripe account. No real Stripe account is touched." };
  }
  const clientId = connectClientId();
  if (!clientId) throw new ApiError(409, "CONNECT_OAUTH_OFF", "Linking an existing Stripe account isn't set up on this server yet.");
  const company = loadCompany(deps.db, user.companyId);
  const params = new URLSearchParams({ response_type: "code", client_id: clientId, scope: "read_write", state, redirect_uri: redirect });
  const prefillEmail = accountRow(deps.db, user.companyId)?.stripe_email || company.support_email || user.email;
  if (prefillEmail) params.set("stripe_user[email]", prefillEmail);
  if (company.name) params.set("stripe_user[business_name]", company.name);
  params.set("stripe_user[country]", "US");
  return { authorizeUrl: `https://connect.stripe.com/oauth/authorize?${params.toString()}`, demo: false, note: null };
}

/** Step 2: Stripe sent the contractor back with ?code=...&state=... . Swap the code for the account id and store it. */
export async function completeConnectExisting(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  assertPermission(user, deps.db, "update_company");
  const mode = paymentMode();
  if (mode === "off") throw new ApiError(409, "PAYMENTS_OFF", "Online payments are not set up on this server yet.");
  if (input.error) throw new ApiError(400, "CONNECT_DENIED", "The Stripe connection was cancelled. Nothing was linked.");
  const code = String(input.code ?? "").trim();
  if (!code) throw new ApiError(400, "BAD_CODE", "Missing the Stripe authorization code.");
  if (!verifyOAuthState(deps.authSecret, String(input.state ?? ""), user, deps.now())) {
    throw new ApiError(400, "BAD_STATE", "That Stripe connection link expired or didn't start here. Please start again.");
  }
  const now = deps.now().toISOString();
  let accountId: string;
  let chargesEnabled = false;
  if (mode === "demo") {
    if (!code.startsWith("demo_ac_")) throw new ApiError(400, "BAD_CODE", "That isn't a demo authorization code.");
    accountId = `acct_demo_existing_${randomBytes(5).toString("hex")}`;
    chargesEnabled = true;
  } else {
    const key = process.env.STRIPE_SECRET_KEY?.trim();
    if (!key || !connectClientId()) throw new ApiError(409, "CONNECT_OAUTH_OFF", "Linking an existing Stripe account isn't set up on this server yet.");
    const response = await fetch("https://connect.stripe.com/oauth/token", {
      method: "POST",
      headers: { Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code }).toString(),
    });
    const token = (await response.json().catch(() => ({}))) as { stripe_user_id?: string; error?: string; error_description?: string };
    if (!response.ok || !token.stripe_user_id) throw new ApiError(502, "STRIPE_ERROR", token.error_description || "Stripe didn't accept that connection. Please start again.");
    accountId = token.stripe_user_id;
    const account = await stripeJson<{ charges_enabled?: boolean }>("GET", `/v1/accounts/${encodeURIComponent(accountId)}`);
    chargesEnabled = Boolean(account.charges_enabled);
  }
  // One Stripe account belongs to one company here.
  const taken = one<{ company_id: string }>(deps.db, `SELECT company_id FROM payment_accounts WHERE account_id = ? AND company_id <> ?`, accountId, user.companyId);
  if (taken) throw new ApiError(409, "ACCOUNT_IN_USE", "That Stripe account is already connected to another company.");
  run(
    deps.db,
    `INSERT INTO payment_accounts (company_id, provider, account_id, dashboard, charges_enabled, accept_card, accept_ach, application_fee_percent, connect_kind, updated_at)
     VALUES (?, ?, ?, 'full', ?, 1, 1, 0, 'existing', ?)
     ON CONFLICT(company_id) DO UPDATE SET provider = excluded.provider, account_id = excluded.account_id, dashboard = 'full', charges_enabled = excluded.charges_enabled, connect_kind = 'existing', updated_at = excluded.updated_at`,
    user.companyId,
    mode === "demo" ? "demo" : "stripe",
    accountId,
    chargesEnabled ? 1 : 0,
    now,
  );
  return { settings: presentPaymentSettings(deps.db, user), note: mode === "demo" ? "DEMO: a pretend existing Stripe account was linked. No real Stripe account was touched." : null };
}

export async function refreshPaymentAccount(deps: AppDeps, user: SessionUser) {
  assertPermission(user, deps.db, "update_company");
  const row = accountRow(deps.db, user.companyId);
  if (paymentMode() === "stripe" && row?.account_id && row.connect_kind === "existing") {
    // A linked existing (Standard) account: Stripe's v1 account object says whether it can take charges.
    const account = await stripeJson<{ charges_enabled?: boolean }>("GET", `/v1/accounts/${encodeURIComponent(row.account_id)}`);
    run(deps.db, `UPDATE payment_accounts SET charges_enabled = ?, updated_at = ? WHERE company_id = ?`, account.charges_enabled ? 1 : 0, deps.now().toISOString(), user.companyId);
  } else if (paymentMode() === "stripe" && row?.account_id) {
    const account = await stripeJson<{ configuration?: { merchant?: { capabilities?: { card_payments?: { status?: string } } } } }>(
      "GET",
      `/v2/core/accounts/${encodeURIComponent(row.account_id)}?include=configuration.merchant&include=requirements`,
    );
    const active = account.configuration?.merchant?.capabilities?.card_payments?.status === "active";
    run(deps.db, `UPDATE payment_accounts SET charges_enabled = ?, updated_at = ? WHERE company_id = ?`, active ? 1 : 0, deps.now().toISOString(), user.companyId);
  }
  return presentPaymentSettings(deps.db, user);
}

export function updatePaymentSettings(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  assertPermission(user, deps.db, "update_company");
  const row = accountRow(deps.db, user.companyId);
  const mode = paymentMode();
  const now = deps.now().toISOString();
  if (!row) {
    run(
      deps.db,
      `INSERT INTO payment_accounts (company_id, provider, account_id, dashboard, charges_enabled, accept_card, accept_ach, application_fee_percent, updated_at)
       VALUES (?, ?, NULL, 'full', 0, 1, 1, 0, ?)`,
      user.companyId,
      mode,
      now,
    );
  }
  if (input.disconnect === true) {
    run(deps.db, `UPDATE payment_accounts SET account_id = NULL, charges_enabled = 0, connect_kind = NULL, updated_at = ? WHERE company_id = ?`, now, user.companyId);
  }
  const current = accountRow(deps.db, user.companyId)!;
  const card = input.acceptCard === undefined ? current.accept_card : input.acceptCard ? 1 : 0;
  const ach = input.acceptAch === undefined ? current.accept_ach : input.acceptAch ? 1 : 0;
  const company = one<{ accept_cash: number; accept_check: number }>(deps.db, `SELECT accept_cash, accept_check FROM companies WHERE id = ?`, user.companyId);
  const cash = input.acceptCash === undefined ? Number(company?.accept_cash ?? 0) : input.acceptCash ? 1 : 0;
  const check = input.acceptCheck === undefined ? Number(company?.accept_check ?? 0) : input.acceptCheck ? 1 : 0;
  if (!card && !ach && !cash && !check) throw new ApiError(400, "METHOD_REQUIRED", "Keep at least one payment method on.");
  run(deps.db, `UPDATE payment_accounts SET accept_card = ?, accept_ach = ?, updated_at = ? WHERE company_id = ?`, card, ach, now, user.companyId);
  run(deps.db, `UPDATE companies SET accept_cash = ?, accept_check = ? WHERE id = ?`, cash, check, user.companyId);
  const rate = (value: unknown, field: string, max: number): number => {
    const n = typeof value === "string" && value.trim() === "" ? 0 : Number(value);
    if (!Number.isFinite(n) || n < 0 || n > max) throw new ApiError(400, "BAD_NUMBER", `${field} must be between 0 and ${max}.`);
    return Math.round(n * 1000) / 1000;
  };
  if (input.passProcessingFees !== undefined) run(deps.db, `UPDATE companies SET pass_processing_fees = ? WHERE id = ?`, input.passProcessingFees ? 1 : 0, user.companyId);
  if (input.cardFeePercent !== undefined) run(deps.db, `UPDATE companies SET card_fee_percent = ? WHERE id = ?`, rate(input.cardFeePercent, "Card fee percent", 10), user.companyId);
  if (input.cardFeeFixed !== undefined) run(deps.db, `UPDATE companies SET card_fee_fixed = ? WHERE id = ?`, rate(input.cardFeeFixed, "Card fee per payment", 5), user.companyId);
  if (input.achFeePercent !== undefined) run(deps.db, `UPDATE companies SET ach_fee_percent = ? WHERE id = ?`, rate(input.achFeePercent, "ACH fee percent", 10), user.companyId);
  if (input.achFeeCap !== undefined) run(deps.db, `UPDATE companies SET ach_fee_cap = ? WHERE id = ?`, rate(input.achFeeCap, "ACH fee maximum", 100), user.companyId);
  if (input.autoSendReceipts !== undefined) run(deps.db, `UPDATE companies SET auto_send_receipts = ? WHERE id = ?`, input.autoSendReceipts ? 1 : 0, user.companyId);
  saveCompanyChoiceSettings(deps.db, user.companyId, input);
  return presentPaymentSettings(deps.db, user);
}

// ---------------------------------------------------------------- ledger

type PaymentRow = {
  id: string;
  company_id: string;
  invoice_id: string | null;
  estimate_id: string | null;
  job_id: string | null;
  purpose: string;
  method: string;
  provider: string;
  provider_ref: string | null;
  amount: number;
  application_fee: number;
  /** Card/ACH processing fee the customer paid on top of `amount` (0 for cash/check and older payments). */
  processing_fee?: number;
  fee_rate?: string | null;
  status: string;
  note: string | null;
  payer_name: string | null;
  recorded_by: string | null;
  created_at: string;
  receipt_sent_at?: string | null;
  receipt_sent_by?: string | null;
};

function presentPayment(db: DB, row: PaymentRow, internal: boolean) {
  const recorder = internal && row.recorded_by ? one<{ name: string }>(db, `SELECT name FROM users WHERE id = ?`, row.recorded_by)?.name ?? null : null;
  return {
    id: row.id,
    purpose: row.purpose,
    purposeLabel: row.purpose === "deposit" ? "Deposit" : row.purpose === "refund" ? "Refund" : row.purpose === "plan" ? "Service plan" : "Invoice payment",
    tipAmount: round2((row as PaymentRow & { tip_amount?: number }).tip_amount ?? 0),
    signed: Boolean((row as PaymentRow & { signature_data?: string | null }).signature_data),
    refundOf: (row as PaymentRow & { refund_of?: string | null }).refund_of ?? null,
    refunded: round2(-(many<{ amount: number }>(db, `SELECT amount FROM payments WHERE refund_of = ? AND status = 'succeeded'`, row.id).reduce((sum, item) => sum + Number(item.amount), 0))),
    method: row.method,
    methodLabel: METHOD_LABEL[row.method] ?? row.method,
    provider: row.provider,
    amount: round2(row.amount),
    processingFee: round2(row.processing_fee ?? 0),
    totalCharged: round2(row.amount + (row.processing_fee ?? 0) + Number((row as PaymentRow & { tip_amount?: number }).tip_amount ?? 0)),
    status: row.status,
    createdAt: row.created_at,
    payerName: row.payer_name,
    ...(internal
      ? {
          note: row.note,
          recordedBy: recorder,
          applicationFee: round2(row.application_fee),
          providerRef: row.provider_ref,
          receiptSentAt: row.receipt_sent_at ?? null,
          receiptSentBy: row.receipt_sent_by ? one<{ name: string }>(db, `SELECT name FROM users WHERE id = ?`, row.receipt_sent_by)?.name ?? null : row.receipt_sent_at ? "Automatic" : null,
        }
      : {}),
  };
}

function depositPayments(db: DB, estimateId: string): PaymentRow[] {
  return many<PaymentRow>(db, `SELECT p.* FROM payments p JOIN estimates e ON e.id = p.estimate_id AND e.company_id = p.company_id
    WHERE p.estimate_id = ? AND p.purpose = 'deposit' ORDER BY p.created_at`, estimateId);
}

function succeededSum(rows: PaymentRow[]): number {
  return round2(rows.filter((row) => row.status === "succeeded").reduce((sum, row) => sum + Number(row.amount), 0));
}

export function estimateDeposit(db: DB, estimateId: string, depositAmount: number) {
  const rows = depositPayments(db, estimateId);
  const paid = succeededSum(rows);
  // Percent deposits follow the chosen option's total (after discount); flat deposits use the stored amount.
  const amount = round2(effectiveDepositAmount(db, estimateId, depositAmount));
  return {
    amount,
    paid,
    balance: round2(Math.max(0, amount - paid)),
    status: amount > 0 ? statusFor(amount, paid) : ("none" as const),
    rows,
  };
}

/** Customer-safe deposit summary for the public estimate payload. */
export function publicDeposit(db: DB, estimateId: string, depositAmount: number) {
  const deposit = estimateDeposit(db, estimateId, depositAmount);
  return { amount: deposit.amount, paid: deposit.paid, balance: deposit.balance, status: deposit.status };
}

/** Office-side payment block for the estimate screen. */
export function internalEstimatePayments(db: DB, estimateId: string, depositAmount: number) {
  const deposit = estimateDeposit(db, estimateId, depositAmount);
  return {
    deposit: { amount: deposit.amount, paid: deposit.paid, balance: deposit.balance, status: deposit.status },
    history: deposit.rows.map((row) => presentPayment(db, row, true)),
  };
}

function presentPaymentCached(row: PaymentRow, userNames: Map<string, string>, refundedById: Map<string, number>) {
  const recorder = row.recorded_by ? userNames.get(row.recorded_by) ?? null : null;
  return {
    id: row.id,
    purpose: row.purpose,
    purposeLabel: row.purpose === "deposit" ? "Deposit" : row.purpose === "refund" ? "Refund" : row.purpose === "plan" ? "Service plan" : "Invoice payment",
    tipAmount: round2((row as PaymentRow & { tip_amount?: number }).tip_amount ?? 0),
    signed: Boolean((row as PaymentRow & { signature_data?: string | null }).signature_data),
    refundOf: (row as PaymentRow & { refund_of?: string | null }).refund_of ?? null,
    refunded: round2(-(refundedById.get(row.id) ?? 0)),
    method: row.method,
    methodLabel: METHOD_LABEL[row.method] ?? row.method,
    provider: row.provider,
    amount: round2(row.amount),
    processingFee: round2(row.processing_fee ?? 0),
    totalCharged: round2(row.amount + (row.processing_fee ?? 0) + Number((row as PaymentRow & { tip_amount?: number }).tip_amount ?? 0)),
    status: row.status,
    createdAt: row.created_at,
    payerName: row.payer_name,
    note: row.note,
    recordedBy: recorder,
    applicationFee: round2(row.application_fee),
    providerRef: row.provider_ref,
    receiptSentAt: row.receipt_sent_at ?? null,
    receiptSentBy: row.receipt_sent_by ? userNames.get(row.receipt_sent_by) ?? null : row.receipt_sent_at ? "Automatic" : null,
  };
}

/** Same payment block as internalEstimatePayments, loaded once for a list of estimates. */
export function internalEstimatePaymentsForList(db: DB, estimates: { id: string; depositDue: number }[]) {
  const result = new Map<string, ReturnType<typeof internalEstimatePayments>>();
  if (!estimates.length) return result;
  const ids = estimates.map((item) => item.id);
  const rows: PaymentRow[] = [];
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    rows.push(...many<PaymentRow>(db, `SELECT * FROM payments WHERE purpose = 'deposit' AND estimate_id IN (${chunk.map(() => "?").join(",")}) ORDER BY created_at`, ...chunk));
  }
  const paymentIds = rows.map((row) => row.id);
  const refundedById = new Map<string, number>();
  for (let i = 0; i < paymentIds.length; i += 400) {
    const chunk = paymentIds.slice(i, i + 400);
    for (const refund of many<{ refund_of: string; amount: number }>(db, `SELECT refund_of, amount FROM payments WHERE status = 'succeeded' AND refund_of IN (${chunk.map(() => "?").join(",")})`, ...chunk)) {
      refundedById.set(refund.refund_of, (refundedById.get(refund.refund_of) ?? 0) + Number(refund.amount));
    }
  }
  const userIds = [...new Set(rows.flatMap((row) => [row.recorded_by, row.receipt_sent_by].filter((id): id is string => Boolean(id))))];
  const userNames = new Map<string, string>();
  for (let i = 0; i < userIds.length; i += 400) {
    const chunk = userIds.slice(i, i + 400);
    for (const user of many<{ id: string; name: string }>(db, `SELECT id, name FROM users WHERE id IN (${chunk.map(() => "?").join(",")})`, ...chunk)) {
      userNames.set(user.id, user.name);
    }
  }
  const byEstimate = new Map<string, PaymentRow[]>();
  for (const row of rows) {
    if (!row.estimate_id) continue;
    const list = byEstimate.get(row.estimate_id);
    if (list) list.push(row);
    else byEstimate.set(row.estimate_id, [row]);
  }
  for (const estimate of estimates) {
    const depositRows = byEstimate.get(estimate.id) ?? [];
    const paid = succeededSum(depositRows);
    const amount = round2(estimate.depositDue);
    result.set(estimate.id, {
      deposit: { amount, paid, balance: round2(Math.max(0, amount - paid)), status: amount > 0 ? statusFor(amount, paid) : ("none" as const) },
      history: depositRows.map((row) => presentPaymentCached(row, userNames, refundedById)),
    });
  }
  return result;
}

// ---------------------------------------------------------------- invoices

type InvoiceRow = {
  id: string;
  company_id: string;
  number: string;
  job_id: string | null;
  estimate_id: string | null;
  customer_id: string;
  title: string | null;
  lines_json: string;
  subtotal: number;
  tax: number;
  total: number;
  due_date: string | null;
  public_token: string;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
  payment_terms_days?: number | null;
};

type InvoiceLine = { name: string; description: string | null; qty: number; unit: string | null; unitPrice: number; total: number; kind?: string };

function invoiceLines(row: InvoiceRow): InvoiceLine[] {
  try {
    const parsed = JSON.parse(row.lines_json || "[]") as InvoiceLine[];
    // Only customer-safe keys are ever stored or returned.
    return parsed.map((line) => ({
      name: String(line.name ?? ""),
      description: line.description ? String(line.description) : null,
      qty: Number(line.qty) || 0,
      unit: line.unit ? String(line.unit) : null,
      unitPrice: Number(line.unitPrice) || 0,
      total: Number(line.total) || 0,
      // Line kind (service / material / fee) so "Hide material lines" can fold materials for the customer.
      ...(line.kind === "material" || line.kind === "fee" || line.kind === "service" ? { kind: line.kind } : {}),
    }));
  } catch {
    return [];
  }
}

function invoiceLedger(db: DB, row: InvoiceRow) {
  const own = many<PaymentRow>(db, `SELECT * FROM payments WHERE invoice_id = ? ORDER BY created_at`, row.id);
  const deposits = row.estimate_id ? depositPayments(db, row.estimate_id).filter((item) => !item.invoice_id) : [];
  const rows = [...deposits, ...own].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const paid = succeededSum(rows);
  const total = round2(row.total);
  return { rows, paid, total, balance: round2(Math.max(0, total - paid)), status: statusFor(total, paid) };
}

function customerBrief(db: DB, customerId: string) {
  return one<{ first_name: string; last_name: string; phone: string | null; phone_type: string | null; sms_opted_out: number; updates_enabled: number | null; email: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null }>(
    db,
    `SELECT first_name, last_name, phone, phone_type, sms_opted_out, updates_enabled, email, address1, city, state, postal_code FROM customers WHERE id = ?`,
    customerId,
  );
}

function presentInvoice(db: DB, row: InvoiceRow) {
  const ledger = invoiceLedger(db, row);
  const customer = customerBrief(db, row.customer_id);
  const job = row.job_id ? one<{ number: string }>(db, `SELECT number FROM jobs WHERE id = ?`, row.job_id) : null;
  return {
    id: row.id,
    number: row.number,
    title: row.title,
    jobId: row.job_id,
    jobNumber: job?.number ?? null,
    estimateId: row.estimate_id,
    customer: customer
      ? { id: row.customer_id, firstName: customer.first_name, lastName: customer.last_name, phone: customer.phone, email: customer.email, address1: customer.address1, city: customer.city, state: customer.state }
      : null,
    lines: invoiceLines(row),
    subtotal: round2(row.subtotal),
    tax: round2(row.tax),
    total: ledger.total,
    paid: ledger.paid,
    balance: ledger.balance,
    status: ledger.status,
    dueDate: row.due_date,
    paymentTermsDays: row.payment_terms_days ?? null,
    sentAt: row.sent_at,
    publicToken: row.public_token,
    payments: ledger.rows.map((item) => presentPayment(db, item, true)),
    createdAt: row.created_at,
    fees: publicFees(customerPaymentInfo(db, row.company_id)),
  };
}

function loadInvoice(db: DB, companyId: string, invoiceId: string): InvoiceRow {
  const row = one<InvoiceRow>(db, `SELECT * FROM invoices WHERE id = ? AND company_id = ?`, invoiceId, companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Invoice not found.");
  return row;
}

function assertOffice(user: SessionUser, what: string, db?: DB) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", `Only the office can ${what}.`);
  // Invoices are all prices: office staff with "Take payments and see prices" off don't get them either.
  if (db && !hasPermission(db, user, "see_prices")) throw new ApiError(403, "FORBIDDEN", "Prices and payments are turned off for your account.");
}

/** Field techs: only jobs on their crew or assigned to them. */
function fieldOwnsJob(db: DB, user: SessionUser, jobId: string | null): boolean {
  if (!jobId) return false;
  const job = one<{ crew_id: string | null; assignee_user_id: string | null }>(db, `SELECT crew_id, assignee_user_id FROM jobs WHERE id = ? AND company_id = ?`, jobId, user.companyId);
  return Boolean(job && (job.assignee_user_id === user.id || userOnJob(db, user.id, jobId) || (job.crew_id !== null && user.crewIds.includes(job.crew_id))));
}

/**
 * Seeing an invoice and collecting payment on it (Michael, Dec 6: installers take payments on their own jobs).
 * Office: "Take payments and see prices" on. Field tech: same switch, and only for a job they're on.
 */
function assertInvoiceAccess(db: DB, user: SessionUser, jobId: string | null, what: string) {
  if (canDispatch(user.role)) return assertOffice(user, what, db);
  if (!hasPermission(db, user, "see_prices")) throw new ApiError(403, "FORBIDDEN", "Payments are turned off for your account.");
  if (!fieldOwnsJob(db, user, jobId)) throw new ApiError(403, "FORBIDDEN", `You can only ${what} for your own jobs.`);
}

export function listInvoices(db: DB, user: SessionUser) {
  const office = canDispatch(user.role);
  if (office) assertOffice(user, "see invoices", db);
  else if (!hasPermission(db, user, "see_prices")) throw new ApiError(403, "FORBIDDEN", "Payments are turned off for your account.");
  const rows = many<InvoiceRow>(db, `SELECT * FROM invoices WHERE company_id = ? ORDER BY created_at DESC`, user.companyId).filter((row) => office || fieldOwnsJob(db, user, row.job_id));
  const invoices = rows.map((row) => presentInvoice(db, row));
  const invoiced = new Set(rows.map((row) => row.job_id).filter(Boolean));
  const uninvoiced = many<{ id: string; number: string; title: string; monetary_value: number | null; first_name: string; last_name: string }>(
    db,
    `SELECT j.id, j.number, j.title, j.monetary_value, c.first_name, c.last_name FROM jobs j JOIN customers c ON c.id = j.customer_id
     WHERE j.company_id = ? AND j.status = 'complete' ORDER BY j.updated_at DESC`,
    user.companyId,
  )
    .filter((job) => !invoiced.has(job.id) && (office || fieldOwnsJob(db, user, job.id)))
    .map((job) => ({ id: job.id, number: job.number, title: job.title, amount: Number(job.monetary_value) || 0, customerName: `${job.first_name} ${job.last_name}`.trim() }));
  return { invoices, uninvoicedJobs: uninvoiced };
}

export function getInvoice(db: DB, user: SessionUser, invoiceId: string) {
  const row = loadInvoice(db, user.companyId, invoiceId);
  assertInvoiceAccess(db, user, row.job_id, "see invoices");
  return presentInvoice(db, row);
}

function canSeeJobInvoice(db: DB, user: SessionUser, jobId: string): boolean {
  try {
    assertInvoiceAccess(db, user, jobId, "see invoices");
    return true;
  } catch {
    return false;
  }
}

export function invoiceForJob(db: DB, user: SessionUser, jobId: string) {
  if (!one(db, `SELECT id FROM jobs WHERE id = ? AND company_id = ?`, jobId, user.companyId)) throw new ApiError(404, "NOT_FOUND", "Job not found.");
  const row = one<InvoiceRow>(db, `SELECT * FROM invoices WHERE company_id = ? AND (job_id = ? OR id IN (SELECT invoice_id FROM invoice_jobs WHERE job_id = ?)) ORDER BY created_at LIMIT 1`, user.companyId, jobId, jobId);
  const estimate = one<{ id: string; number: string; deposit_amount: number }>(db, `SELECT id, number, deposit_amount FROM estimates WHERE job_id = ? AND company_id = ?`, jobId, user.companyId);
  return {
    invoice: row && canSeeJobInvoice(db, user, jobId) ? presentInvoice(db, row) : null,
    invoiceStatus: row ? invoiceLedger(db, row).status : null,
    deposit: estimate ? { estimateId: estimate.id, estimateNumber: estimate.number, ...internalEstimatePayments(db, estimate.id, estimate.deposit_amount).deposit } : null,
  };
}

/** What the next invoice will be called, without using the number up (for previews). */
function peekInvoiceNumber(db: DB, companyId: string): string {
  const row = one<{ value: number }>(db, `SELECT value FROM counters WHERE company_id = ? AND name = 'invoice'`, companyId);
  return `INV-${(row?.value ?? 1000) + 1}`;
}

function nextInvoiceNumber(db: DB, companyId: string): string {
  run(db, `INSERT INTO counters (company_id, name, value) VALUES (?, 'invoice', 1000) ON CONFLICT(company_id, name) DO NOTHING`, companyId);
  run(db, `UPDATE counters SET value = value + 1 WHERE company_id = ? AND name = 'invoice'`, companyId);
  const row = one<{ value: number }>(db, `SELECT value FROM counters WHERE company_id = ? AND name = 'invoice'`, companyId);
  return `INV-${row?.value ?? 1001}`;
}

type InvoiceDraft = { jobId: string; customerId: string; title: string; estimateId: string | null; lines: InvoiceLine[]; subtotal: number; tax: number; total: number };

/** What an invoice for this job would say (from the job's estimate: chosen option plus discount, tax and total). Writes nothing. */
function invoiceDraftForJob(db: DB, user: SessionUser, jobId: string): InvoiceDraft {
  const job = one<{ id: string; number: string; title: string; customer_id: string; monetary_value: number | null }>(
    db,
    `SELECT id, number, title, customer_id, monetary_value FROM jobs WHERE id = ? AND company_id = ?`,
    jobId,
    user.companyId,
  );
  if (!job) throw new ApiError(404, "NOT_FOUND", "Job not found.");
  const estimateRow = one<{ id: string }>(db, `SELECT id FROM estimates WHERE job_id = ? AND company_id = ?`, job.id, user.companyId);
  let lines: InvoiceLine[];
  let subtotal: number;
  let tax = 0;
  let total: number;
  // An approved estimate with no priced lines (e.g. approved before pricing) falls back to the job's amount.
  const linkedEstimate = estimateRow ? getEstimate(db, user, estimateRow.id) : null;
  if (linkedEstimate && (linkedEstimate.total > 0 || !(Number(job.monetary_value) > 0))) {
    const estimate = linkedEstimate;
    const option = estimate.options.find((item) => item.id === estimate.chosenOptionId) ?? estimate.options[0];
    lines = (option?.lines ?? []).map((line) => ({
      name: line.name,
      description: (line as { description?: string | null }).description ?? null,
      qty: line.qty,
      unit: (line as { unit?: string | null }).unit ?? null,
      unitPrice: line.unitPrice,
      total: line.total,
      kind: (line as { kind?: string }).kind === "material" ? "material" : "service",
    }));
    if (estimate.discountAmount > 0) lines.push({ name: estimate.discountName || "Discount", description: null, qty: 1, unit: null, unitPrice: -estimate.discountAmount, total: -estimate.discountAmount });
    subtotal = round2(estimate.subtotal - estimate.discountAmount);
    tax = estimate.tax;
    total = estimate.total;
  } else {
    // No estimate: bill the job's own line items (Dec 9 2026). Before this, a job made straight from the schedule was
    // invoiced as one line named after the job title (often the customer's name) at the job value, which is $0 when unset.
    const jobLines = many<{ name: string; description: string | null; color: string | null; unit: string | null; qty: number; unit_price: number; kind: string | null }>(
      db,
      `SELECT name, description, color, unit, qty, unit_price, kind FROM job_lines WHERE job_id = ? ORDER BY position`,
      job.id,
    );
    if (jobLines.length) {
      lines = jobLines.map((line) => {
        const qty = Number(line.qty) || 0;
        const unitPrice = round2(Number(line.unit_price) || 0);
        const description = [line.description, line.color ? `Color: ${line.color}` : null].filter(Boolean).join(" · ") || null;
        return { name: line.name, description, qty, unit: line.unit, unitPrice, total: round2(qty * unitPrice), kind: line.kind === "material" ? "material" : "service" };
      });
      subtotal = round2(lines.reduce((sum, line) => sum + line.total, 0));
      total = subtotal;
    } else {
      const amount = round2(Number(job.monetary_value) || 0);
      lines = [{ name: job.title, description: null, qty: 1, unit: "each", unitPrice: amount, total: amount }];
      subtotal = amount;
      total = amount;
    }
    const taxRate = Number(one<{ default_tax_rate: number | null }>(db, `SELECT default_tax_rate FROM companies WHERE id = ?`, user.companyId)?.default_tax_rate) || 0;
    if (taxRate > 0) {
      tax = round2(subtotal * (taxRate / 100));
      total = round2(subtotal + tax);
    }
  }
  return { jobId: job.id, customerId: job.customer_id, title: job.title, estimateId: estimateRow?.id ?? null, lines, subtotal, tax, total };
}

export function createInvoiceForJob(deps: AppDeps, user: SessionUser, jobId: string) {
  assertInvoiceAccess(deps.db, user, jobId, "create invoices");
  const existing = one<{ id: string }>(deps.db, `SELECT id FROM invoices WHERE company_id = ? AND (job_id = ? OR id IN (SELECT invoice_id FROM invoice_jobs WHERE job_id = ?)) LIMIT 1`, user.companyId, jobId, jobId);
  if (existing) return getInvoice(deps.db, user, existing.id);
  const draft = invoiceDraftForJob(deps.db, user, jobId);
  const { lines, subtotal, tax, total } = draft;
  const job = { id: draft.jobId, title: draft.title, customer_id: draft.customerId };
  const estimateRow = draft.estimateId ? { id: draft.estimateId } : undefined;
  const now = deps.now();
  const terms = defaultTermsDays(deps.db, user.companyId, job.customer_id);
  const due = new Date(now);
  due.setUTCDate(due.getUTCDate() + terms);
  const invoiceId = id("inv");
  tx(deps.db, () => {
    run(
      deps.db,
      `INSERT INTO invoices (id, company_id, number, job_id, estimate_id, customer_id, title, lines_json, subtotal, tax, total, due_date, public_token, sent_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      invoiceId,
      user.companyId,
      nextInvoiceNumber(deps.db, user.companyId),
      job.id,
      estimateRow?.id ?? null,
      job.customer_id,
      job.title,
      JSON.stringify(lines),
      subtotal,
      tax,
      total,
      due.toISOString().slice(0, 10),
      `pay${randomBytes(12).toString("hex")}`,
      now.toISOString(),
      now.toISOString(),
    );
    run(deps.db, `UPDATE invoices SET payment_terms_days = ? WHERE id = ? AND company_id = ?`, terms, invoiceId, user.companyId);
  });
  return getInvoice(deps.db, user, invoiceId);
}

/** Allowed payment terms (days after the invoice date). 0 = due on receipt. */
export const PAYMENT_TERMS = [0, 7, 14, 15, 30, 45, 60];

function cleanTerms(value: unknown): number | null {
  if (value === null || value === "") return null;
  const days = Number(value);
  if (!PAYMENT_TERMS.includes(days)) throw new ApiError(400, "BAD_TERMS", "Pick due on receipt, Net 7, 14, 15, 30, 45 or 60.");
  return days;
}

/** Customer's own terms, else the company default, else Net 14 (the old fixed rule). */
export function defaultTermsDays(db: DB, companyId: string, customerId: string | null): number {
  const customer = customerId ? one<{ payment_terms_days: number | null }>(db, `SELECT payment_terms_days FROM customers WHERE id = ?`, customerId) : undefined;
  if (customer?.payment_terms_days !== null && customer?.payment_terms_days !== undefined) return customer.payment_terms_days;
  const company = one<{ default_payment_terms_days: number | null }>(db, `SELECT default_payment_terms_days FROM companies WHERE id = ?`, companyId);
  return company?.default_payment_terms_days ?? 14;
}

export function parsePaymentTerms(value: unknown): number | null {
  return cleanTerms(value);
}

function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([^{}]+)\}/g, (_, name: string) => vars[name.trim()] ?? "");
}

type InvoiceMessageInput = { number: string; total: number; paid: number; balance: number; url: string; customer: ReturnType<typeof customerBrief> };

/** The exact email and text the customer gets for an invoice balance. Used by the send and by the preview. */
function buildInvoiceMessages(deps: AppDeps, companyId: string, input: InvoiceMessageInput) {
  const company = presentCompany(deps.db, loadCompany(deps.db, companyId));
  const { customer, url } = input;
  const vars = {
    "Customer First Name": customer?.first_name ?? "",
    "Company Name": company.name,
    "Invoice Number": input.number,
  };
  const templates = listNotifications(deps.db, companyId);
  const emailTemplate = templates.find((item) => item.key === "invoice_sent" && item.channel === "email");
  const amountLine = input.paid > 0.004
    ? `Amount due: ${usd(input.balance)} (invoice total ${usd(input.total)}, less ${usd(input.paid)} already paid).`
    : `Amount due: ${usd(input.balance)} (invoice total ${usd(input.total)}).`;
  const emailBody = `${fill(emailTemplate?.body ?? "Hi {Customer First Name}, here is invoice {Invoice Number} from {Company Name}.", vars).trim()}\n\n${amountLine}\nPay now: ${url}`;
  const subject = fill(emailTemplate?.subject ?? "Invoice {Invoice Number} from {Company Name}", vars);
  const textBody = withStopFooter(`Hi ${customer?.first_name ?? ""}, invoice ${input.number} from ${company.name} is ready. ${amountLine} Pay now: ${url}`);
  const phoneType = customer?.phone_type ?? "mobile";
  const textBlock = !customer?.phone
    ? "No phone number on the customer."
    : customer.sms_opted_out
      ? "This number is opted out. Texting stays off until they reply START."
      : customer.updates_enabled === 0
        ? "Updates by text and email are turned off for this customer."
      : phoneType !== "mobile"
        ? `Text is only sent to mobile numbers. This number is a ${phoneType}.`
        : null;
  return {
    company,
    email: { to: customer?.email ?? null, subject, body: emailBody, html: invoiceEmailHtml(company, emailBody, url), attachmentName: `${input.number}.pdf`, blocked: customer?.email ? null : "No email on the customer." },
    text: { to: customer?.phone ?? null, body: textBody, blocked: textBlock },
  };
}

/** The suggested invoice email and text (before any edits on the phone). The text draft leaves off the opt-out line; it's added on send. */
function invoiceSendDraft(deps: AppDeps, user: SessionUser, row: InvoiceRow) {
  const invoice = presentInvoice(deps.db, row);
  const customer = customerBrief(deps.db, row.customer_id);
  const url = payLink(deps, row.public_token);
  const built = buildInvoiceMessages(deps, user.companyId, { number: invoice.number, total: invoice.total, paid: invoice.paid, balance: invoice.balance, url, customer });
  const textDraft = built.text.body.split(SMS_FOOTER_TEXT).join("").trim();
  return { invoice, customer, url, built, textDraft };
}

export const INVOICE_TEXT_MAX = 600;
export const INVOICE_EMAIL_MAX = 5000;
const SMS_FOOTER_TEXT = withStopFooter("x").slice(1).trim();

/** An edited body from the phone: trimmed, not empty, capped, and it always carries the pay link. */
function editedBody(value: unknown, fallback: string, url: string, max: number, label: string): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") throw new ApiError(400, "BAD_MESSAGE", `The ${label} must be words.`);
  const text = value.split(SMS_FOOTER_TEXT).join("").trim();
  if (!text) throw new ApiError(400, "EMPTY_MESSAGE", `Write the ${label} before sending.`);
  if (text.length > max) throw new ApiError(400, "TOO_LONG", `Keep the ${label} under ${max} characters.`);
  return text.includes(url) ? text : `${text}\nPay now: ${url}`;
}

/** What "Send" would send, so the phone can show it (and let the office edit it) before anything goes out. */
export function previewInvoiceSend(deps: AppDeps, user: SessionUser, invoiceId: string) {
  assertOffice(user, "send invoices", deps.db);
  const row = loadInvoice(deps.db, user.companyId, invoiceId);
  const { url, built, textDraft } = invoiceSendDraft(deps, user, row);
  const showContact = hasPermission(deps.db, user, "see_contact");
  return {
    payUrl: url,
    email: { to: showContact ? built.email.to : null, subject: built.email.subject, body: built.email.body, blocked: built.email.blocked, maxLength: INVOICE_EMAIL_MAX },
    text: { to: showContact ? built.text.to : null, body: textDraft, footer: SMS_FOOTER_TEXT, blocked: built.text.blocked, maxLength: INVOICE_TEXT_MAX },
    outbound: process.env.GHL_ALLOW_OUTBOUND === "1" ? "open" : "blocked",
  };
}

export async function sendInvoice(deps: AppDeps, user: SessionUser, invoiceId: string, input: Record<string, unknown>) {
  assertOffice(user, "send invoices", deps.db);
  const row = loadInvoice(deps.db, user.companyId, invoiceId);
  const draft = invoiceSendDraft(deps, user, row);
  const { invoice, url } = draft;
  // Validate both edits before anything is queued.
  const emailBody = input.email !== false ? editedBody(input.emailBody, draft.built.email.body, url, INVOICE_EMAIL_MAX, "email") : "";
  const textBody = input.text !== false ? withStopFooter(editedBody(input.textBody, draft.textDraft, url, INVOICE_TEXT_MAX, "text")) : "";
  const built = {
    email: { ...draft.built.email, body: emailBody, html: emailBody ? invoiceEmailHtml(draft.built.company, emailBody, url) : draft.built.email.html },
    text: { ...draft.built.text, body: textBody },
  };
  const results: Awaited<ReturnType<typeof recordCustomerSend>>[] = [];
  if (input.email !== false) {
    const sent = await recordCustomerSend(deps, {
      companyId: user.companyId,
      estimateId: null,
      customerId: row.customer_id,
      channel: "email",
      to: built.email.to,
      subject: built.email.subject,
      body: built.email.body,
      html: built.email.html,
      attachmentName: built.email.attachmentName,
      actorId: user.id,
      reason: built.email.blocked ?? undefined,
      forceStatus: built.email.blocked ? "blocked" : undefined,
      transactional: true,
    });
    run(deps.db, `UPDATE outbox_messages SET invoice_id = ? WHERE id = ? AND company_id = ?`, row.id, sent.id, user.companyId);
    results.push(sent);
  }
  if (input.text !== false) {
    const sent = await recordCustomerSend(deps, {
      companyId: user.companyId,
      estimateId: null,
      customerId: row.customer_id,
      channel: "text",
      to: built.text.to,
      subject: null,
      body: built.text.body,
      html: null,
      attachmentName: null,
      actorId: user.id,
      reason: built.text.blocked,
      forceStatus: built.text.blocked ? "blocked" : undefined,
    });
    run(deps.db, `UPDATE outbox_messages SET invoice_id = ? WHERE id = ? AND company_id = ?`, row.id, sent.id, user.companyId);
    results.push(sent);
  }
  const now = deps.now().toISOString();
  run(deps.db, `UPDATE invoices SET sent_at = COALESCE(sent_at, ?), updated_at = ? WHERE id = ? AND company_id = ?`, now, now, row.id, user.companyId);
  if (row.job_id && invoice.status !== "paid") run(deps.db, `UPDATE jobs SET pipeline_stage = 'Invoice Sent' WHERE id = ? AND company_id = ?`, row.job_id, user.companyId);
  return { invoice: getInvoice(deps.db, user, row.id), messages: results, payUrl: url, outbound: process.env.GHL_ALLOW_OUTBOUND === "1" ? "open" : "blocked" };
}

/**
 * "Job complete: send balance link", step 1. Shows exactly what would go out and what the customer owes
 * (invoice total minus any deposit already paid). Creates nothing and sends nothing.
 */
export function previewJobBalanceLink(deps: AppDeps, user: SessionUser, jobId: string) {
  assertOffice(user, "send balance links", deps.db);
  const existing = one<InvoiceRow>(deps.db, `SELECT * FROM invoices WHERE job_id = ? AND company_id = ?`, jobId, user.companyId);
  const job = one<{ number: string; title: string; customer_id: string }>(deps.db, `SELECT number, title, customer_id FROM jobs WHERE id = ? AND company_id = ?`, jobId, user.companyId);
  if (!job) throw new ApiError(404, "NOT_FOUND", "Job not found.");
  let numbers: { number: string; total: number; paid: number; balance: number };
  let url: string;
  if (existing) {
    const invoice = presentInvoice(deps.db, existing);
    numbers = { number: invoice.number, total: invoice.total, paid: invoice.paid, balance: invoice.balance };
    url = payLink(deps, existing.public_token);
  } else {
    const draft = invoiceDraftForJob(deps.db, user, jobId);
    const paid = draft.estimateId ? succeededSum(depositPayments(deps.db, draft.estimateId)) : 0;
    numbers = { number: peekInvoiceNumber(deps.db, user.companyId), total: round2(draft.total), paid, balance: round2(Math.max(0, draft.total - paid)) };
    url = `${publicWebUrl(deps)}/pay/(secure link is created when you send)`;
  }
  const customer = customerBrief(deps.db, job.customer_id);
  const built = buildInvoiceMessages(deps, user.companyId, { ...numbers, url, customer });
  const warnings: string[] = [];
  if (numbers.balance <= 0.004) warnings.push("Nothing is left to collect on this job.");
  if (!onlineReady(deps.db, user.companyId)) warnings.push("Online payments aren't turned on for this company yet. The link opens the invoice and tells the customer to call the office to pay.");
  if (built.email.blocked) warnings.push(`Email won't go out: ${built.email.blocked}`);
  if (built.text.blocked) warnings.push(`Text won't go out: ${built.text.blocked}`);
  return {
    jobId,
    jobNumber: job.number,
    invoice: { exists: Boolean(existing), number: numbers.number, total: numbers.total, depositPaid: numbers.paid, balance: numbers.balance },
    email: { to: built.email.to, subject: built.email.subject, body: built.email.body, blocked: built.email.blocked },
    text: { to: built.text.to, body: built.text.body, blocked: built.text.blocked },
    previewNote: existing ? null : "The invoice is created when you press Send. The real link replaces the placeholder above.",
    onlineReady: onlineReady(deps.db, user.companyId),
    warnings,
    outbound: process.env.GHL_ALLOW_OUTBOUND === "1" && process.env.DEMO_MODE !== "1" ? "open" : "blocked",
  };
}

/** Step 2: the office confirmed. Create the invoice if the job has none, then send the pay link by text and email. */
export async function sendJobBalanceLink(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  assertOffice(user, "send balance links", deps.db);
  const preview = previewJobBalanceLink(deps, user, jobId);
  if (preview.invoice.balance <= 0.004) throw new ApiError(409, "NOTHING_DUE", "Nothing is left to collect on this job.");
  if (input.confirm !== true) throw new ApiError(400, "CONFIRM_REQUIRED", "Confirm the preview first. Nothing was created or sent.");
  const invoice = createInvoiceForJob(deps, user, jobId);
  const sent = await sendInvoice(deps, user, invoice.id, { email: input.email, text: input.text });
  return sent;
}

function invoiceEmailHtml(company: ReturnType<typeof presentCompany>, message: string, url: string): string {
  const esc = (value: string) => value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
  const logo = company.logoDataUrl ? `<img alt="" src="${company.logoDataUrl}" width="56" height="56" />` : "";
  return `<!doctype html><html><body style="font-family:Manrope,Inter,sans-serif;color:#1c2430;background:#f4f6fb;padding:24px">
    <table style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e6eaf2;border-radius:8px;padding:24px">
      <tr><td>${logo}</td><td style="text-align:right;font-size:12px;color:#5c6b7a">${esc(company.name)}<br>${esc(company.phone ?? "")}</td></tr>
      <tr><td colspan="2" style="padding-top:16px;font-size:14px;white-space:pre-wrap">${esc(message)}</td></tr>
      <tr><td colspan="2" style="padding-top:16px"><a href="${url}" style="background:#0057ff;color:#fff;text-decoration:none;border-radius:999px;padding:8px 14px;font-size:12px">Pay now</a></td></tr>
      <tr><td colspan="2" style="padding-top:18px;font-size:11px;color:#5c6b7a">${esc(company.footerMessage ?? "")}</td></tr>
    </table></body></html>`;
}

function markJobPaidIfSettled(db: DB, invoiceRow: InvoiceRow) {
  const ledger = invoiceLedger(db, invoiceRow);
  if (ledger.status === "paid") {
    // Outbound webhook: fires once, when the payment just recorded is the one that settled the invoice.
    const latest = [...ledger.rows].reverse().find((payment) => payment.status === "succeeded" && payment.amount > 0);
    if (latest && round2(ledger.paid - latest.amount) < ledger.total) emitWebhookEvent(db, invoiceRow.company_id, "invoice.paid", { kind: "invoice", id: invoiceRow.id, extra: { paidAt: latest.created_at } });
  }
  if (!invoiceRow.job_id) return;
  if (ledger.status === "paid") {
    run(db, `UPDATE jobs SET pipeline_stage = 'Paid' WHERE id = ? AND company_id = ?`, invoiceRow.job_id, invoiceRow.company_id);
    // Batch invoice: every job on it is paid.
    run(db, `UPDATE jobs SET pipeline_stage = 'Paid' WHERE company_id = ? AND id IN (SELECT job_id FROM invoice_jobs WHERE invoice_id = ?)`, invoiceRow.company_id, invoiceRow.id);
  }
}

function insertPayment(db: DB, input: Omit<PaymentRow, "id"> & { id?: string }): string {
  const paymentId = input.id ?? id("pay");
  run(
    db,
    `INSERT INTO payments (id, company_id, invoice_id, estimate_id, job_id, purpose, method, provider, provider_ref, amount, application_fee, status, note, payer_name, recorded_by, created_at, processing_fee, fee_rate)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    paymentId,
    input.company_id,
    input.invoice_id,
    input.estimate_id,
    input.job_id,
    input.purpose,
    input.method,
    input.provider,
    input.provider_ref,
    round2(input.amount),
    round2(input.application_fee),
    input.status,
    input.note,
    input.payer_name,
    input.recorded_by,
    input.created_at,
    round2(input.processing_fee ?? 0),
    input.fee_rate ?? null,
  );
  return paymentId;
}

function manualAmount(value: unknown, balance: number): number {
  const amount = round2(Number(value));
  if (!Number.isFinite(amount) || amount <= 0) throw new ApiError(400, "BAD_AMOUNT", "Enter an amount above $0.");
  if (amount > balance + 0.004) throw new ApiError(400, "OVERPAYMENT", `That is more than the ${usd(balance)} balance.`);
  return amount;
}

function manualMethod(value: unknown): string {
  const method = String(value ?? "");
  if (!["cash", "check", "other"].includes(method)) throw new ApiError(400, "BAD_METHOD", "Record cash, check, or other.");
  return method;
}

export function recordInvoicePayment(deps: AppDeps, user: SessionUser, invoiceId: string, input: Record<string, unknown>) {
  const row = loadInvoice(deps.db, user.companyId, invoiceId);
  assertInvoiceAccess(deps.db, user, row.job_id, "record payments");
  const ledger = invoiceLedger(deps.db, row);
  const method = manualMethod(input.method);
  const amount = manualAmount(input.amount ?? ledger.balance, ledger.balance);
  const checkNumber = String(input.checkNumber ?? "").trim();
  const note = [checkNumber ? `Check #${checkNumber}` : "", String(input.note ?? "").trim()].filter(Boolean).join(" · ") || null;
  const paymentId = insertPayment(deps.db, {
    company_id: user.companyId,
    invoice_id: row.id,
    estimate_id: null,
    job_id: row.job_id,
    purpose: "invoice",
    method,
    provider: "manual",
    provider_ref: null,
    amount,
    application_fee: 0,
    status: "succeeded",
    note,
    payer_name: null,
    recorded_by: user.id,
    created_at: deps.now().toISOString(),
  });
  markJobPaidIfSettled(deps.db, row);
  return { invoice: getInvoice(deps.db, user, row.id), paymentId };
}

type EstimateBrief = { id: string; company_id: string; number: string; status: string; deposit_amount: number; job_id: string | null; public_token: string; customer_id: string };

export function recordDepositPayment(deps: AppDeps, user: SessionUser, estimateId: string, input: Record<string, unknown>) {
  assertOffice(user, "record payments", deps.db);
  const estimate = one<EstimateBrief>(deps.db, `SELECT id, company_id, number, status, deposit_amount, job_id, public_token, customer_id FROM estimates WHERE id = ? AND company_id = ?`, estimateId, user.companyId);
  if (!estimate) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  const deposit = estimateDeposit(deps.db, estimate.id, estimate.deposit_amount);
  if (deposit.amount <= 0) throw new ApiError(400, "NO_DEPOSIT", "Set a deposit amount on the estimate first.");
  const method = manualMethod(input.method);
  const amount = manualAmount(input.amount ?? deposit.balance, deposit.balance);
  const paymentId = insertPayment(deps.db, {
    company_id: user.companyId,
    invoice_id: null,
    estimate_id: estimate.id,
    job_id: estimate.job_id,
    purpose: "deposit",
    method,
    provider: "manual",
    provider_ref: null,
    amount,
    application_fee: 0,
    status: "succeeded",
    note: [String(input.checkNumber ?? "").trim() ? `Check #${String(input.checkNumber).trim()}` : "", String(input.note ?? "").trim()].filter(Boolean).join(" · ") || null,
    payer_name: null,
    recorded_by: user.id,
    created_at: deps.now().toISOString(),
  });
  autoCreateJobIfEnabled(deps, user.companyId, estimate.id, "deposit");
  return { estimate: getEstimate(deps.db, user, estimate.id), paymentId };
}


export const RECEIPT_TEXT_MAX = 600;
export const RECEIPT_EMAIL_MAX = 5000;

function loadPayment(db: DB, companyId: string, paymentId: string): PaymentRow {
  const row = one<PaymentRow>(db, `SELECT * FROM payments WHERE id = ? AND company_id = ?`, paymentId, companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Payment not found.");
  return row;
}

function assertPaymentAccess(db: DB, user: SessionUser, payment: PaymentRow, what: string) {
  if (payment.invoice_id) {
    const invoice = loadInvoice(db, user.companyId, payment.invoice_id);
    assertInvoiceAccess(db, user, invoice.job_id, what);
    return;
  }
  // Deposits are an office action (same as recording them).
  assertOffice(user, what, db);
}

type ReceiptContext = {
  payment: PaymentRow;
  company: ReturnType<typeof presentCompany>;
  customer: ReturnType<typeof customerBrief>;
  documentNumber: string;
  url: string;
  amount: number;
  balance: number;
  methodLabel: string;
  customerId: string | null;
};

function receiptContext(deps: AppDeps, payment: PaymentRow): ReceiptContext {
  const company = presentCompany(deps.db, loadCompany(deps.db, payment.company_id));
  let documentNumber = "your payment";
  let url = "";
  let balance = 0;
  let customerId: string | null = null;
  if (payment.invoice_id) {
    const invoice = one<InvoiceRow>(deps.db, `SELECT * FROM invoices WHERE id = ?`, payment.invoice_id);
    if (!invoice) throw new ApiError(404, "NOT_FOUND", "Invoice not found.");
    const ledger = invoiceLedger(deps.db, invoice);
    documentNumber = invoice.number;
    url = payLink(deps, invoice.public_token);
    balance = ledger.balance;
    customerId = invoice.customer_id;
  } else if (payment.estimate_id) {
    const estimate = one<EstimateBrief>(deps.db, `SELECT id, company_id, number, status, deposit_amount, job_id, public_token, customer_id FROM estimates WHERE id = ?`, payment.estimate_id);
    if (!estimate) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
    const deposit = estimateDeposit(deps.db, estimate.id, estimate.deposit_amount);
    documentNumber = estimate.number;
    url = estimateLink(deps, estimate.public_token);
    balance = deposit.balance;
    customerId = estimate.customer_id;
  } else {
    throw new ApiError(400, "NO_DOCUMENT", "This payment isn't tied to an invoice or estimate.");
  }
  const customer = customerId ? customerBrief(deps.db, customerId) : undefined;
  return {
    customerId,
    payment,
    company,
    customer,
    documentNumber,
    url,
    amount: round2(payment.amount),
    balance,
    methodLabel: METHOD_LABEL[payment.method] ?? payment.method,
  };
}

function receiptDraft(deps: AppDeps, ctx: ReceiptContext) {
  const balanceLine = ctx.balance > 0.004 ? `The remaining balance is ${usd(ctx.balance)}.` : "This is paid in full.";
  const vars = {
    "Customer First Name": ctx.customer?.first_name ?? "",
    "Company Name": ctx.company.name,
    "Payment Method": ctx.methodLabel,
    "Amount Paid": usd(ctx.amount),
    "Document Number": ctx.documentNumber,
    "Balance Line": balanceLine,
    "Balance Due": usd(ctx.balance),
    "Pay Link": ctx.url,
    "Invoice Number": ctx.documentNumber,
    "Estimate Number": ctx.documentNumber,
  };
  const templates = listNotifications(deps.db, ctx.payment.company_id);
  const emailTemplate = templates.find((item) => item.key === "receipt_sent" && item.channel === "email");
  const textTemplate = templates.find((item) => item.key === "receipt_sent" && item.channel === "text");
  const emailBody = fill(emailTemplate?.body ?? "Hi {Customer First Name}, we received your {Payment Method} payment of {Amount Paid} for {Document Number} from {Company Name}. {Balance Line}\n\nYou can view it here: {Pay Link}", vars).trim();
  const subject = fill(emailTemplate?.subject ?? "Receipt for {Document Number} from {Company Name}", vars);
  const textBody = fill(textTemplate?.body ?? "Hi {Customer First Name}, we received your {Payment Method} payment of {Amount Paid} for {Document Number} from {Company Name}. {Balance Line} View it here: {Pay Link}", vars).trim();
  const phoneType = ctx.customer?.phone_type ?? "mobile";
  const textBlock = !ctx.customer?.phone
    ? "No phone number on the customer."
    : ctx.customer.sms_opted_out
      ? "This number is opted out. Texting stays off until they reply START."
      : ctx.customer.updates_enabled === 0
        ? "Updates by text and email are turned off for this customer."
      : phoneType !== "mobile"
        ? `Text is only sent to mobile numbers. This number is a ${phoneType}.`
        : null;
  return {
    subject,
    emailBody,
    textBody,
    textBlock,
    emailBlock: ctx.customer?.email ? null : "No email on the customer.",
  };
}

/** What "Send receipt" would send, so the phone can show and edit it before anything goes out. */
export function previewPaymentReceipt(deps: AppDeps, user: SessionUser, paymentId: string) {
  const payment = loadPayment(deps.db, user.companyId, paymentId);
  if (payment.status !== "succeeded") throw new ApiError(409, "NOT_PAID", "A receipt is only sent for a successful payment.");
  assertPaymentAccess(deps.db, user, payment, "send receipts");
  const ctx = receiptContext(deps, payment);
  const draft = receiptDraft(deps, ctx);
  const showContact = hasPermission(deps.db, user, "see_contact");
  const recorder = payment.receipt_sent_by ? one<{ name: string }>(deps.db, `SELECT name FROM users WHERE id = ?`, payment.receipt_sent_by)?.name ?? null : payment.receipt_sent_at ? "Automatic" : null;
  return {
    paymentId: payment.id,
    alreadySent: Boolean(payment.receipt_sent_at),
    lastSentAt: payment.receipt_sent_at ?? null,
    lastSentBy: recorder,
    payUrl: ctx.url,
    email: { to: showContact ? ctx.customer?.email ?? null : null, subject: draft.subject, body: draft.emailBody, blocked: draft.emailBlock, maxLength: RECEIPT_EMAIL_MAX },
    text: { to: showContact ? ctx.customer?.phone ?? null : null, body: draft.textBody, footer: SMS_FOOTER_TEXT, blocked: draft.textBlock, maxLength: RECEIPT_TEXT_MAX },
    outbound: process.env.GHL_ALLOW_OUTBOUND === "1" ? "open" : "blocked",
  };
}

function editedReceiptBody(value: unknown, fallback: string, url: string, max: number, label: string): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") throw new ApiError(400, "BAD_MESSAGE", `The ${label} must be words.`);
  const text = value.split(SMS_FOOTER_TEXT).join("").trim();
  if (!text) throw new ApiError(400, "EMPTY_MESSAGE", `Write the ${label} before sending.`);
  if (text.length > max) throw new ApiError(400, "TOO_LONG", `Keep the ${label} under ${max} characters.`);
  return text.includes(url) ? text : `${text}\n${url}`;
}

async function deliverReceipt(
  deps: AppDeps,
  ctx: ReceiptContext,
  input: Record<string, unknown>,
  actorId: string | null,
) {
  const draft = receiptDraft(deps, ctx);
  const results: Awaited<ReturnType<typeof recordCustomerSend>>[] = [];
  const wantEmail = input.email !== false;
  const wantText = input.text !== false;
  if (!wantEmail && !wantText) throw new ApiError(400, "NO_CHANNEL", "Pick text, email, or both.");
  if (wantEmail) {
    const body = editedReceiptBody(input.emailBody, draft.emailBody, ctx.url, RECEIPT_EMAIL_MAX, "email");
    const sent = await recordCustomerSend(deps, {
      companyId: ctx.payment.company_id,
      estimateId: ctx.payment.estimate_id,
      customerId: ctx.customerId,
      channel: "email",
      to: ctx.customer?.email ?? null,
      subject: draft.subject,
      body,
      html: invoiceEmailHtml(ctx.company, body, ctx.url),
      attachmentName: null,
      actorId,
      reason: draft.emailBlock,
      forceStatus: draft.emailBlock ? "blocked" : undefined,
      transactional: true,
    });
    if (ctx.payment.invoice_id) run(deps.db, `UPDATE outbox_messages SET invoice_id = ? WHERE id = ?`, ctx.payment.invoice_id, sent.id);
    results.push(sent);
  }
  if (wantText) {
    const body = withStopFooter(editedReceiptBody(input.textBody, draft.textBody, ctx.url, RECEIPT_TEXT_MAX, "text"));
    const sent = await recordCustomerSend(deps, {
      companyId: ctx.payment.company_id,
      estimateId: ctx.payment.estimate_id,
      customerId: ctx.customerId,
      channel: "text",
      to: ctx.customer?.phone ?? null,
      subject: null,
      body,
      html: null,
      attachmentName: null,
      actorId,
      reason: draft.textBlock,
      forceStatus: draft.textBlock ? "blocked" : undefined,
    });
    if (ctx.payment.invoice_id) run(deps.db, `UPDATE outbox_messages SET invoice_id = ? WHERE id = ?`, ctx.payment.invoice_id, sent.id);
    results.push(sent);
  }
  // Mark sent if at least one channel could actually go out (or was stored because outbound is off). Contact blocks (no phone, opted out, no email) don't count.
  const attempted = (wantEmail && !draft.emailBlock) || (wantText && !draft.textBlock);
  if (attempted) {
    run(deps.db, `UPDATE payments SET receipt_sent_at = ?, receipt_sent_by = ? WHERE id = ?`, deps.now().toISOString(), actorId, ctx.payment.id);
  }
  return { messages: results, outbound: process.env.GHL_ALLOW_OUTBOUND === "1" ? "open" : "blocked" };
}

export async function sendPaymentReceipt(deps: AppDeps, user: SessionUser, paymentId: string, input: Record<string, unknown>) {
  if (input.confirm !== true) throw new ApiError(400, "CONFIRM", "Confirm before sending the receipt.");
  const payment = loadPayment(deps.db, user.companyId, paymentId);
  if (payment.status !== "succeeded") throw new ApiError(409, "NOT_PAID", "A receipt is only sent for a successful payment.");
  assertPaymentAccess(deps.db, user, payment, "send receipts");
  const ctx = receiptContext(deps, payment);
  const result = await deliverReceipt(deps, ctx, input, user.id);
  return { ...result, receipt: previewPaymentReceipt(deps, user, paymentId), payment: presentPayment(deps.db, loadPayment(deps.db, user.companyId, paymentId), true) };
}

/** When the company setting is on, send the default receipt after a successful online card/ACH payment. */
export async function maybeAutoSendReceipt(deps: AppDeps, paymentId: string): Promise<void> {
  const payment = one<PaymentRow>(deps.db, `SELECT * FROM payments WHERE id = ?`, paymentId);
  if (!payment || payment.status !== "succeeded") return;
  if (!["card", "ach", "stripe"].includes(payment.method)) return;
  const company = one<{ auto_send_receipts: number | null }>(deps.db, `SELECT auto_send_receipts FROM companies WHERE id = ?`, payment.company_id);
  if (!company?.auto_send_receipts) return;
  if (payment.receipt_sent_at) return;
  try {
    const ctx = receiptContext(deps, payment);
    await deliverReceipt(deps, ctx, { email: true, text: true }, null);
  } catch (error) {
    console.error("Automatic payment receipt failed", error instanceof Error ? error.message : error);
  }
}

// ---------------------------------------------------------------- public (customer) side

function brandFor(db: DB, companyId: string) {
  const company = presentCompany(db, loadCompany(db, companyId));
  return {
    name: company.name,
    logoDataUrl: company.logoDataUrl,
    phone: company.phone,
    email: company.email,
    website: company.website,
    address: [company.address1, company.city, company.state, company.postalCode].filter(Boolean).join(", "),
    footerMessage: company.footerMessage,
  };
}

export function publicPaymentOptions(db: DB, companyId: string) {
  const mode = paymentMode();
  const row = accountRow(db, companyId);
  return {
    mode,
    demo: mode === "demo",
    enabled: onlineReady(db, companyId),
    acceptCard: row ? Boolean(row.accept_card) : true,
    acceptAch: row ? Boolean(row.accept_ach) : true,
    ...publicFees(customerPaymentInfo(db, companyId)),
  };
}

/** Customer-safe method list and processing-fee rates (Stripe's published cost when passed through). */
function publicFees(info: CustomerPaymentInfo) {
  return {
    acceptCash: info.cash,
    acceptCheck: info.check,
    fees: {
      passFees: info.passFees,
      card: { percent: info.cardFeePercent, fixed: info.cardFeeFixed, text: feeRateText("card", info) },
      ach: { percent: info.achFeePercent, cap: info.achFeeCap, text: feeRateText("ach", info) },
    },
  };
}

/** The fee for an online method, figured here from the company's current rates. Any client-sent fee is ignored. */
function onlineCharge(db: DB, companyId: string, methodInput: unknown, amount: number) {
  const info = customerPaymentInfo(db, companyId);
  const method = methodInput === "ach" ? "ach" : methodInput === "card" || methodInput === undefined || methodInput === null || methodInput === "" ? "card" : String(methodInput);
  if (method === "cash" || method === "check") throw new ApiError(400, "PAY_OFFICE", "Cash and check are paid to the office directly. There's nothing to charge online.");
  if (method !== "card" && method !== "ach") throw new ApiError(400, "BAD_METHOD", "Choose card or bank transfer.");
  if ((method === "card" && !info.card) || (method === "ach" && !info.ach)) throw new ApiError(400, "METHOD_OFF", "This company doesn't take that payment method online.");
  const fee = processingFee(method, amount, info);
  return { method: method as "card" | "ach", fee, total: round2(amount + fee), rate: fee > 0 ? feeRateText(method, info) : null };
}

function loadPublicInvoice(db: DB, token: string): InvoiceRow {
  const row = one<InvoiceRow>(db, `SELECT * FROM invoices WHERE public_token = ?`, token);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Invoice not found.");
  return row;
}

/** Customer-facing invoice. Only customer-safe fields: no unit cost, profit, notes, or staff names. */
export function publicInvoice(db: DB, token: string) {
  const row = loadPublicInvoice(db, token);
  const ledger = invoiceLedger(db, row);
  const customer = customerBrief(db, row.customer_id);
  return {
    company: brandFor(db, row.company_id),
    invoice: {
      number: row.number,
      title: row.title,
      customer: customer ? { firstName: customer.first_name, lastName: customer.last_name, address1: customer.address1, city: customer.city, state: customer.state } : null,
      lines: customerLines(db, row.company_id, invoiceLines(row)),
      subtotal: round2(row.subtotal),
      tax: round2(row.tax),
      total: ledger.total,
      paid: ledger.paid,
      balance: ledger.balance,
      status: ledger.status,
      dueDate: row.due_date,
      payments: ledger.rows.filter((item) => item.status === "succeeded").map((item) => presentPayment(db, item, false)),
    },
    payments: publicPaymentOptions(db, row.company_id),
  };
}

type Payable = {
  companyId: string;
  purpose: "invoice" | "deposit";
  invoiceId: string | null;
  estimateId: string | null;
  jobId: string | null;
  label: string;
  balance: number;
  token: string;
  returnPath: string;
  customerEmail: string | null;
  allowPartial: boolean;
};

function invoicePayable(db: DB, token: string): Payable {
  const row = loadPublicInvoice(db, token);
  const ledger = invoiceLedger(db, row);
  return {
    companyId: row.company_id,
    purpose: "invoice",
    invoiceId: row.id,
    estimateId: null,
    jobId: row.job_id,
    label: `Invoice ${row.number}`,
    balance: ledger.balance,
    token,
    returnPath: `/pay/${token}`,
    customerEmail: customerBrief(db, row.customer_id)?.email ?? null,
    allowPartial: true,
  };
}

function depositPayable(db: DB, token: string): Payable {
  const estimate = one<EstimateBrief>(db, `SELECT id, company_id, number, status, deposit_amount, job_id, public_token, customer_id FROM estimates WHERE public_token = ?`, token);
  if (!estimate) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  const approved = estimate.status === "customer_approved" || Boolean(one(db, `SELECT id FROM estimate_approvals WHERE estimate_id = ? LIMIT 1`, estimate.id));
  if (!approved) throw new ApiError(409, "APPROVE_FIRST", "Approve the estimate first, then pay the deposit.");
  const deposit = estimateDeposit(db, estimate.id, estimate.deposit_amount);
  if (deposit.amount <= 0) throw new ApiError(400, "NO_DEPOSIT", "This estimate has no deposit.");
  return {
    companyId: estimate.company_id,
    purpose: "deposit",
    invoiceId: null,
    estimateId: estimate.id,
    jobId: estimate.job_id,
    label: `Deposit for estimate ${estimate.number}`,
    balance: deposit.balance,
    token,
    returnPath: `/e/${token}`,
    customerEmail: customerBrief(db, estimate.customer_id)?.email ?? null,
    allowPartial: false,
  };
}

function payableAmount(payable: Payable, value: unknown): number {
  if (payable.balance <= 0) throw new ApiError(409, "ALREADY_PAID", "This is already paid in full.");
  if (value === undefined || value === null || value === "" || !payable.allowPartial) return payable.balance;
  const amount = round2(Number(value));
  if (!Number.isFinite(amount) || amount < 1) throw new ApiError(400, "BAD_AMOUNT", "Enter at least $1.00.");
  if (amount > payable.balance + 0.004) throw new ApiError(400, "OVERPAYMENT", `That is more than the ${usd(payable.balance)} balance.`);
  return amount;
}

function feeFor(amount: number): number {
  return round2((amount * applicationFeePercent()) / 100);
}

/** Starts a payment. Demo mode returns a fake session; Stripe mode returns a Checkout URL on the contractor's account. */
export async function startCheckout(deps: AppDeps, kind: "invoice" | "deposit", token: string, input: Record<string, unknown>) {
  const payable = kind === "invoice" ? invoicePayable(deps.db, token) : depositPayable(deps.db, token);
  // Public demo company (GB-118): pay links never reach Stripe.
  if (isPublicDemoCompany(payable.companyId)) throw new ApiError(409, "PUBLIC_DEMO", "This is a sample invoice from the public ServiceProLink demo, so online payment is turned off. Nothing was charged.");
  const amount = payableAmount(payable, input.amount);
  const mode = paymentMode();
  if (!onlineReady(deps.db, payable.companyId)) {
    throw new ApiError(409, "ONLINE_PAY_OFF", "Online payment isn't turned on for this company yet. Please call the office to pay.");
  }
  const charge = onlineCharge(deps.db, payable.companyId, input.method, amount);
  if (mode === "demo") return { mode, amount, processingFee: charge.fee, total: charge.total, method: charge.method, demo: true, url: null };
  const account = accountRow(deps.db, payable.companyId)!;
  const web = publicWebUrl(deps);
  const form = new URLSearchParams();
  form.set("mode", "payment");
  form.set("line_items[0][quantity]", "1");
  form.set("line_items[0][price_data][currency]", "usd");
  form.set("line_items[0][price_data][unit_amount]", String(Math.round(amount * 100)));
  form.set("line_items[0][price_data][product_data][name]", payable.label);
  if (charge.fee > 0) {
    form.set("line_items[1][quantity]", "1");
    form.set("line_items[1][price_data][currency]", "usd");
    form.set("line_items[1][price_data][unit_amount]", String(Math.round(charge.fee * 100)));
    form.set("line_items[1][price_data][product_data][name]", `Processing fee (${charge.method === "card" ? "card" : "ACH"} ${charge.rate})`);
  }
  // The fee depends on the method, so Checkout offers only the method the customer chose.
  form.set("allowed_payment_method_types[0]", charge.method === "ach" ? "us_bank_account" : "card");
  form.set("success_url", `${web}${payable.returnPath}?paid=1&session_id={CHECKOUT_SESSION_ID}`);
  form.set("cancel_url", `${web}${payable.returnPath}?cancelled=1`);
  if (payable.customerEmail) form.set("customer_email", payable.customerEmail);
  const fee = feeFor(amount);
  if (fee > 0) form.set("payment_intent_data[application_fee_amount]", String(Math.round(fee * 100)));
  const meta = {
    spl_company_id: payable.companyId,
    spl_purpose: payable.purpose,
    spl_invoice_id: payable.invoiceId ?? "",
    spl_estimate_id: payable.estimateId ?? "",
    spl_method: charge.method,
    spl_base_amount: amount.toFixed(2),
    spl_processing_fee: charge.fee.toFixed(2),
    spl_fee_rate: charge.rate ?? "",
  };
  for (const [key, value] of Object.entries(meta)) {
    form.set(`metadata[${key}]`, value);
    form.set(`payment_intent_data[metadata][${key}]`, value);
  }
  form.set("integration_identifier", `spl_field_${payable.purpose}_${randomLetters(8)}`);
  const session = await stripeForm<{ id: string; url: string }>("/v1/checkout/sessions", form, account.account_id!);
  return { mode, amount, processingFee: charge.fee, total: charge.total, method: charge.method, demo: false, url: session.url };
}

function randomLetters(count: number): string {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  return Array.from(randomBytes(count), (byte) => letters[byte % letters.length]).join("");
}

/** DEMO ONLY. Simulates a card payment. Refused unless the payment mode is "demo". */
export async function demoPay(deps: AppDeps, kind: "invoice" | "deposit", token: string, input: Record<string, unknown>) {
  if (paymentMode() !== "demo") throw new ApiError(404, "NOT_FOUND", "Not available.");
  const payable = kind === "invoice" ? invoicePayable(deps.db, token) : depositPayable(deps.db, token);
  if (!onlineReady(deps.db, payable.companyId)) throw new ApiError(409, "ONLINE_PAY_OFF", "Online payment isn't turned on for this company yet.");
  const amount = payableAmount(payable, input.amount);
  const card = String(input.cardNumber ?? "").replace(/\D/g, "");
  const name = String(input.name ?? "").trim().slice(0, 80) || null;
  // The server figures the fee from the method and amount; a fee in the request is ignored.
  const charge = onlineCharge(deps.db, payable.companyId, input.method, amount);
  const method = charge.method;
  let outcome: "succeeded" | "failed";
  let message: string;
  if (method === "ach") {
    outcome = "succeeded";
    message = "DEMO bank transfer approved. No money moved.";
  } else if (card === DEMO_CARD_SUCCESS) {
    outcome = "succeeded";
    message = "DEMO payment approved. No card was charged.";
  } else if (card === DEMO_CARD_DECLINE) {
    outcome = "failed";
    message = "DEMO card declined. Try 4242 4242 4242 4242.";
  } else {
    throw new ApiError(400, "DEMO_CARD_ONLY", "This is a demo. Use test card 4242 4242 4242 4242 (approve) or 4000 0000 0000 0002 (decline).");
  }
  const paymentId = insertPayment(deps.db, {
    company_id: payable.companyId,
    invoice_id: payable.invoiceId,
    estimate_id: payable.estimateId,
    job_id: payable.jobId,
    purpose: payable.purpose,
    method,
    provider: "demo",
    provider_ref: `demo_${randomBytes(8).toString("hex")}`,
    amount,
    application_fee: feeFor(amount),
    processing_fee: charge.fee,
    fee_rate: charge.rate,
    status: outcome,
    note: outcome === "failed" ? "Demo decline" : method === "ach" ? "Demo bank transfer" : `Demo card ending ${card.slice(-4)}`,
    payer_name: name,
    recorded_by: null,
    created_at: deps.now().toISOString(),
  });
  if (payable.invoiceId && outcome === "succeeded") markJobPaidIfSettled(deps.db, loadPublicInvoice(deps.db, token));
  if (outcome === "succeeded") await maybeAutoSendReceipt(deps, paymentId);
  const feeNote = charge.fee > 0 ? ` ${usd(amount)} applied, plus a ${usd(charge.fee)} processing fee (total ${usd(charge.total)}).` : "";
  return { ok: outcome === "succeeded", message: `${message}${outcome === "succeeded" ? feeNote : ""}`, amount, processingFee: charge.fee, total: charge.total, method };
}

// ---------------------------------------------------------------- Stripe (real path, env-gated)

function stripeHeaders(extra?: Record<string, string>): Record<string, string> {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key || paymentMode() !== "stripe") throw new ApiError(409, "STRIPE_OFF", "Stripe is not configured on this server.");
  return {
    Authorization: `Bearer ${key}`,
    "Stripe-Version": process.env.STRIPE_API_VERSION?.trim() || "2026-11-18.endive",
    ...extra,
  };
}

async function stripeJson<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${STRIPE_API}${path}`, {
    method,
    headers: stripeHeaders(body ? { "content-type": "application/json" } : undefined),
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!response.ok) throw new ApiError(502, "STRIPE_ERROR", data.error?.message || "Stripe request failed.");
  return data;
}

async function stripeForm<T>(path: string, form: URLSearchParams, connectedAccount: string, idempotencyKey?: string): Promise<T> {
  const response = await fetch(`${STRIPE_API}${path}`, {
    method: "POST",
    // Stripe-Account makes this a direct charge on the contractor's own account.
    // Idempotency-Key: a double tap or a retried request can't charge or refund twice.
    headers: stripeHeaders({ "content-type": "application/x-www-form-urlencoded", "Stripe-Account": connectedAccount, ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) }),
    body: form.toString(),
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: { message?: string; code?: string; decline_code?: string; type?: string; payment_intent?: { id?: string } } };
  if (!response.ok) {
    if (data.error?.type === "card_error") throw new StripeCardError(data.error.message || "Card declined.", data.error.payment_intent?.id ?? null);
    throw new ApiError(502, "STRIPE_ERROR", data.error?.message || "Stripe request failed.");
  }
  return data;
}

/** A card decline from Stripe (HTTP 402, type card_error). Callers record a failed payment instead of erroring. */
export class StripeCardError extends ApiError {
  constructor(message: string, readonly paymentIntentId: string | null) {
    super(402, "CARD_DECLINED", message);
  }
}

async function stripeGetOnAccount<T>(path: string, connectedAccount: string): Promise<T> {
  const response = await fetch(`${STRIPE_API}${path}`, { method: "GET", headers: stripeHeaders({ "Stripe-Account": connectedAccount }) });
  const data = (await response.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!response.ok) throw new ApiError(502, "STRIPE_ERROR", data.error?.message || "Stripe request failed.");
  return data;
}

export function verifyStripeSignature(payload: string, header: string, secret: string, nowSeconds: number, toleranceSeconds = 300): boolean {
  const parts = Object.fromEntries(
    header.split(",").map((part) => {
      const [key, ...rest] = part.split("=");
      return [key.trim(), rest.join("=")];
    }),
  ) as Record<string, string>;
  const timestamp = Number(parts.t);
  const signatures = header
    .split(",")
    .filter((part) => part.trim().startsWith("v1="))
    .map((part) => part.trim().slice(3));
  if (!Number.isFinite(timestamp) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return signatures.some((sig) => sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)));
}

type CheckoutSession = {
  id: string;
  payment_intent?: string | null;
  amount_total: number | null;
  payment_status: string;
  metadata?: Record<string, string>;
  customer_details?: { name?: string | null } | null;
};

/** Connect webhook: checkout.session.completed / async_payment_succeeded / async_payment_failed. Idempotent on session id. */
export async function handleStripeWebhook(deps: AppDeps, payload: string, signature: string) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (paymentMode() !== "stripe" || !secret) throw new ApiError(404, "NOT_FOUND", "Not available.");
  if (!verifyStripeSignature(payload, signature, secret, Math.floor(deps.now().getTime() / 1000))) {
    throw new ApiError(400, "BAD_SIGNATURE", "Signature check failed.");
  }
  const event = JSON.parse(payload) as { type: string; account?: string; data: { object: CheckoutSession } };
  if (event.type === "account.application.deauthorized") {
    // The contractor disconnected us from their Stripe dashboard: stop charging on that account.
    const changed = event.account ? Number(deps.db.prepare(`UPDATE payment_accounts SET account_id = NULL, charges_enabled = 0, connect_kind = NULL, updated_at = ? WHERE account_id = ?`).run(deps.now().toISOString(), event.account).changes) : 0;
    return { received: true, recorded: false, disconnected: changed > 0 };
  }
  if (event.type === "account.updated") {
    // Stripe finished (or changed) verification on a connected account: card and ACH switch on for that company only.
    const object = event.data.object as unknown as { charges_enabled?: boolean };
    const changed = event.account && typeof object.charges_enabled === "boolean"
      ? Number(deps.db.prepare(`UPDATE payment_accounts SET charges_enabled = ?, updated_at = ? WHERE account_id = ?`).run(object.charges_enabled ? 1 : 0, deps.now().toISOString(), event.account).changes)
      : 0;
    return { received: true, recorded: false, accountUpdated: changed > 0 };
  }
  if (event.type === "refund.created" || event.type === "refund.updated" || event.type === "charge.refund.updated") {
    return recordStripeRefundEvent(deps, event.account, event.data.object as unknown as StripeRefund);
  }
  const handled = ["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed"];
  if (!handled.includes(event.type)) return { received: true, recorded: false };
  const session = event.data.object;
  const meta = session.metadata ?? {};
  const companyId = meta.spl_company_id;
  const account = companyId ? accountRow(deps.db, companyId) : undefined;
  if (!account || !event.account || account.account_id !== event.account) return { received: true, recorded: false };
  const failed = event.type === "checkout.session.async_payment_failed";
  if (!failed && session.payment_status !== "paid") return { received: true, recorded: false };
  // A connected Stripe account can create its own sessions. Never attach a payment to another company's records.
  for (const [table, ref] of [["estimates", meta.spl_estimate_id], ["invoices", meta.spl_invoice_id]] as const) {
    if (!ref) continue;
    const target = one<{ company_id: string }>(deps.db, "SELECT company_id FROM " + table + " WHERE id = ?", ref);
    if (target && target.company_id !== companyId) {
      console.warn("[payments] Ignored a Stripe payment that refers to another company's record.");
      return { received: true, recorded: false };
    }
  }
  const invoiceRow = meta.spl_invoice_id ? one<InvoiceRow>(deps.db, `SELECT * FROM invoices WHERE id = ? AND company_id = ?`, meta.spl_invoice_id, companyId) : undefined;
  const existing = one<{ id: string; status: string }>(deps.db, `SELECT id, status FROM payments WHERE provider = 'stripe' AND provider_ref = ? AND company_id = ?`, session.id, companyId);
  if (existing) {
    if (existing.status !== "succeeded" && !failed) {
      run(deps.db, `UPDATE payments SET status = 'succeeded' WHERE id = ? AND company_id = ?`, existing.id, companyId);
      if (session.payment_intent) run(deps.db, `UPDATE payments SET provider_intent = ? WHERE id = ? AND company_id = ?`, session.payment_intent, existing.id, companyId);
      if (invoiceRow) markJobPaidIfSettled(deps.db, invoiceRow);
      if (meta.spl_purpose === "deposit" && meta.spl_estimate_id) autoCreateJobIfEnabled(deps, companyId, meta.spl_estimate_id, "deposit");
      await maybeAutoSendReceipt(deps, existing.id);
      return { received: true, recorded: true };
    }
    return { received: true, recorded: false };
  }
  const charged = round2((session.amount_total ?? 0) / 100);
  // Checkout totals include the customer's processing fee; the base amount (what applies to the balance) is in metadata.
  const metaFee = Number(meta.spl_processing_fee);
  const fee = Number.isFinite(metaFee) && metaFee > 0 && metaFee < charged ? round2(metaFee) : 0;
  const amount = round2(charged - fee);
  const paymentId = insertPayment(deps.db, {
    company_id: companyId,
    invoice_id: invoiceRow?.id ?? null,
    estimate_id: meta.spl_estimate_id || null,
    job_id: invoiceRow?.job_id ?? null,
    purpose: meta.spl_purpose === "deposit" ? "deposit" : "invoice",
    method: meta.spl_method === "ach" ? "ach" : meta.spl_method === "card" ? "card" : "stripe",
    provider: "stripe",
    provider_ref: session.id,
    amount,
    application_fee: feeFor(amount),
    processing_fee: fee,
    fee_rate: meta.spl_fee_rate || null,
    status: failed ? "failed" : "succeeded",
    note: null,
    payer_name: session.customer_details?.name ?? null,
    recorded_by: null,
    created_at: deps.now().toISOString(),
  });
  if (invoiceRow && !failed) markJobPaidIfSettled(deps.db, invoiceRow);
  if (!failed && meta.spl_purpose === "deposit" && meta.spl_estimate_id) autoCreateJobIfEnabled(deps, companyId, meta.spl_estimate_id, "deposit");
  if (session.payment_intent) run(deps.db, `UPDATE payments SET provider_intent = ? WHERE id = ? AND company_id = ?`, session.payment_intent, paymentId, companyId);
  if (!failed) await maybeAutoSendReceipt(deps, paymentId);
  return { received: true, recorded: true };
}

type StripeRefund = { id: string; amount: number; status: string; payment_intent?: string | null; metadata?: Record<string, string> };

/**
 * refund.created / refund.updated / charge.refund.updated on a connected account: a refund made in the contractor's
 * Stripe dashboard (or by SPL) shows on the invoice once. Matched by the refund id, then by the PaymentIntent.
 */
function recordStripeRefundEvent(deps: AppDeps, account: string | undefined, refund: StripeRefund) {
  if (!account || !refund?.id) return { received: true, recorded: false };
  const existing = one<{ id: string; status: string; company_id: string }>(deps.db, `SELECT p.id, p.status, p.company_id FROM payments p
    JOIN payment_accounts a ON a.company_id = p.company_id
    WHERE p.provider = 'stripe' AND p.provider_ref = ? AND p.purpose = 'refund' AND a.account_id = ?`, refund.id, account);
  const dead = refund.status === "failed" || refund.status === "canceled";
  if (existing) {
    if (dead && existing.status !== "failed") run(deps.db, `UPDATE payments SET status = 'failed', note = COALESCE(note, '') || ' · Stripe refund ' || ? WHERE id = ? AND company_id = ?`, refund.status, existing.id, existing.company_id);
    return { received: true, recorded: false, refundUpdated: dead };
  }
  if (dead || !refund.payment_intent) return { received: true, recorded: false };
  const original = one<PaymentRow & { refund_of: string | null }>(
    deps.db,
    `SELECT p.* FROM payments p JOIN payment_accounts a ON a.company_id = p.company_id
     WHERE p.provider = 'stripe' AND p.status = 'succeeded' AND p.amount > 0 AND (p.provider_intent = ? OR p.provider_ref = ?) AND a.account_id = ? LIMIT 1`,
    refund.payment_intent,
    refund.payment_intent,
    account,
  );
  if (!original) return { received: true, recorded: false };
  const already = -many<{ amount: number }>(deps.db, `SELECT amount FROM payments WHERE refund_of = ? AND status = 'succeeded'`, original.id).reduce((sum, item) => sum + Number(item.amount), 0);
  const left = round2(original.amount - already);
  // A dashboard refund can include the customer's processing fee; only the part up to what's left applies to the balance.
  const amount = Math.min(round2(refund.amount / 100), left);
  if (amount <= 0) return { received: true, recorded: false };
  const refundId = insertPayment(deps.db, {
    company_id: original.company_id,
    invoice_id: original.invoice_id,
    estimate_id: original.estimate_id,
    job_id: original.job_id,
    purpose: "refund",
    method: original.method,
    provider: "stripe",
    provider_ref: refund.id,
    amount: -amount,
    application_fee: 0,
    processing_fee: 0,
    fee_rate: null,
    status: "succeeded",
    note: `Refunded in Stripe${refund.status === "pending" ? " (pending)" : ""}.`,
    payer_name: null,
    recorded_by: null,
    created_at: deps.now().toISOString(),
  });
  run(deps.db, `UPDATE payments SET refund_of = ?, provider_intent = ? WHERE id = ? AND company_id = ?`, original.id, refund.payment_intent, refundId, original.company_id);
  if (original.invoice_id) run(deps.db, `UPDATE jobs SET pipeline_stage = 'Invoice Sent' WHERE id = ? AND company_id = ? AND pipeline_stage = 'Paid'`, original.job_id, original.company_id);
  return { received: true, recorded: true, refund: true };
}

/** Internal ledger for reports and Ask. Office/owner only callers. Never sent to customers. */
export function invoiceBalances(db: DB, companyId: string) {
  const rows = many<InvoiceRow & { first_name: string; last_name: string; customer_phone: string | null }>(
    db,
    `SELECT i.*, c.first_name, c.last_name, c.phone AS customer_phone FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.company_id = ? ORDER BY i.created_at DESC`,
    companyId,
  );
  return rows.map((row) => {
    const ledger = invoiceLedger(db, row);
    return {
      id: row.id,
      number: row.number,
      jobId: row.job_id,
      customerId: row.customer_id,
      customerName: `${row.first_name} ${row.last_name}`.trim(),
      total: ledger.total,
      paid: ledger.paid,
      balance: ledger.balance,
      status: ledger.status,
      dueDate: row.due_date,
      sentAt: row.sent_at,
      createdAt: row.created_at,
    };
  });
}

/** Office edits an invoice: title and due date any time; line items only while nothing has been paid on it. */
export function editInvoice(db: DB, user: SessionUser, invoiceId: string, input: Record<string, unknown>) {
  assertOffice(user, "edit invoices", db);
  const row = loadInvoice(db, user.companyId, invoiceId);
  const ledger = invoiceLedger(db, row);
  let title = row.title;
  let dueDate = row.due_date;
  let linesJson = row.lines_json;
  let subtotal = row.subtotal;
  let tax = row.tax;
  let total = row.total;
  if (input.title !== undefined) {
    const text = input.title === null ? "" : typeof input.title === "string" ? input.title.trim() : null;
    if (text === null || text.length > 200) throw new ApiError(400, "BAD_TITLE", "Title must be text under 200 characters.");
    title = text || null;
  }
  if (input.dueDate !== undefined) {
    const text = input.dueDate === null ? "" : String(input.dueDate);
    if (text && !/^\d{4}-\d{2}-\d{2}$/.test(text.slice(0, 10))) throw new ApiError(400, "BAD_DATE", "Due date must be a date.");
    dueDate = text ? text.slice(0, 10) : null;
  }
  let termsDays = row.payment_terms_days ?? null;
  if (input.dueDate !== undefined && input.termsDays === undefined && dueDate !== row.due_date) termsDays = null;
  if (input.termsDays !== undefined) {
    termsDays = cleanTerms(input.termsDays);
    if (termsDays !== null) {
      const base = new Date(`${(row.sent_at ?? row.created_at).slice(0, 10)}T12:00:00.000Z`);
      base.setUTCDate(base.getUTCDate() + termsDays);
      dueDate = base.toISOString().slice(0, 10);
    }
  }
  if (input.lines !== undefined) {
    if (ledger.paid > 0) throw new ApiError(409, "INVOICE_PAID", "Payments are already recorded on this invoice, so its line items are locked. You can still change the title and due date.");
    if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > 200) throw new ApiError(400, "BAD_LINES", "Add at least one line item.");
    const lines: InvoiceLine[] = input.lines.map((raw) => {
      const line = (raw ?? {}) as Record<string, unknown>;
      const name = typeof line.name === "string" ? line.name.trim() : "";
      const qty = Number(line.qty);
      const unitPrice = Number(line.unitPrice);
      if (!name || name.length > 200) throw new ApiError(400, "BAD_LINES", "Each line needs a name under 200 characters.");
      if (!Number.isFinite(qty) || qty < 0 || qty > 1_000_000) throw new ApiError(400, "BAD_LINES", "Quantity must be between 0 and 1,000,000.");
      if (!Number.isFinite(unitPrice) || Math.abs(unitPrice) > 1_000_000) throw new ApiError(400, "BAD_LINES", "Price must be under $1,000,000.");
      return { name, description: typeof line.description === "string" && line.description.trim() ? line.description.trim().slice(0, 1000) : null, qty, unit: typeof line.unit === "string" && line.unit ? line.unit.slice(0, 20) : null, unitPrice: round2(unitPrice), total: round2(qty * unitPrice), ...(line.kind === "material" || line.kind === "fee" ? { kind: line.kind } : {}) };
    });
    const nextSubtotal = round2(lines.reduce((sum, line) => sum + line.total, 0));
    if (nextSubtotal < 0) throw new ApiError(400, "BAD_LINES", "The invoice total can't be negative.");
    const rate = row.subtotal > 0 ? row.tax / row.subtotal : 0;
    subtotal = nextSubtotal;
    tax = round2(nextSubtotal * rate);
    total = round2(subtotal + tax);
    linesJson = JSON.stringify(lines);
  }
  run(db, `UPDATE invoices SET title = ?, due_date = ?, payment_terms_days = ?, lines_json = ?, subtotal = ?, tax = ?, total = ?, updated_at = ? WHERE id = ? AND company_id = ?`, title, dueDate, termsDays, linesJson, subtotal, tax, total, new Date().toISOString(), row.id, user.companyId);
  return getInvoice(db, user, row.id);
}

// HCP parity (Dec 9 2026): field checkout, cards on file, refunds and auto-invoicing reuse these.
export { invoiceDraftForJob, nextInvoiceNumber, type InvoiceLine };
export { accountRow, stripeForm, stripeGetOnAccount, stripeJson, assertInvoiceAccess, assertOffice, feeFor, insertPayment, invoiceLedger, loadInvoice, markJobPaidIfSettled, onlineCharge, round2 as roundMoney };
export type { InvoiceRow, PaymentRow };
