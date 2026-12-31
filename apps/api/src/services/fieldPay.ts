/**
 * Field checkout, HCP style (Dec 9 2026): charge a saved card, type a card, Tap to Pay / card reader, tips,
 * customer signature, refunds. Each piece follows its Settings > Features switch.
 *
 * Money safety: the demo provider never moves money and only accepts Stripe's public test numbers. In Stripe
 * mode raw card numbers are never accepted by this server; cards are typed into Stripe-hosted pages or the
 * Stripe Terminal SDK, and the server only creates PaymentIntents / connection tokens on the contractor's account.
 */
import { randomBytes } from "node:crypto";
import { canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { featureOn, requireFeature } from "./features";
import {
  accountRow,
  assertInvoiceAccess,
  assertOffice,
  DEMO_CARD_DECLINE,
  DEMO_CARD_SUCCESS,
  feeFor,
  getInvoice,
  insertPayment,
  invoiceLedger,
  loadInvoice,
  markJobPaidIfSettled,
  maybeAutoSendReceipt,
  onlineCharge,
  paymentMode,
  roundMoney,
  stripeForm,
  stripeGetOnAccount,
  StripeCardError,
  type PaymentRow,
} from "./payments";
import type { AppDeps, SessionUser } from "./types";

type CardRow = { id: string; company_id: string; customer_id: string; brand: string; last4: string; exp_month: number | null; exp_year: number | null; provider: string; provider_ref: string | null; provider_customer: string | null; is_default: number; created_at: string; removed_at: string | null };

const DEMO_SAVE_DECLINE_LAST4 = "0002";

function brandFor(number: string): string {
  if (/^4/.test(number)) return "Visa";
  if (/^(5[1-5]|2[2-7])/.test(number)) return "Mastercard";
  if (/^3[47]/.test(number)) return "Amex";
  if (/^6/.test(number)) return "Discover";
  return "Card";
}

function presentCard(row: CardRow) {
  return { id: row.id, brand: row.brand, last4: row.last4, expMonth: row.exp_month, expYear: row.exp_year, isDefault: Boolean(row.is_default), provider: row.provider, label: `${row.brand} ending ${row.last4}`, createdAt: row.created_at };
}

function assertCustomer(db: DB, user: SessionUser, customerId: string) {
  const row = one<{ id: string }>(db, `SELECT id FROM customers WHERE id = ? AND company_id = ?`, customerId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
}

/** Who may see or use a customer's saved cards: office with prices on, or a field tech on one of the customer's jobs. */
function assertCardAccess(db: DB, user: SessionUser, customerId: string) {
  assertCustomer(db, user, customerId);
  if (canDispatch(user.role)) return assertOffice(user, "use saved cards", db);
  const job = one<{ id: string }>(
    db,
    `SELECT j.id FROM jobs j WHERE j.customer_id = ? AND j.company_id = ? AND (j.assignee_user_id = ? OR EXISTS (SELECT 1 FROM job_assignees ja WHERE ja.job_id = j.id AND ja.user_id = ?)) LIMIT 1`,
    customerId,
    user.companyId,
    user.id,
    user.id,
  );
  if (!job) throw new ApiError(403, "FORBIDDEN", "You can only use cards for customers on your jobs.");
  assertInvoiceAccess(db, user, job.id, "use saved cards");
}

export function listCards(db: DB, user: SessionUser, customerId: string) {
  requireFeature(db, user.companyId, "card_on_file");
  assertCardAccess(db, user, customerId);
  return { cards: many<CardRow>(db, `SELECT * FROM customer_cards WHERE company_id = ? AND customer_id = ? AND removed_at IS NULL ORDER BY is_default DESC, created_at DESC`, user.companyId, customerId).map(presentCard), mode: paymentMode() };
}

function cleanCardNumber(value: unknown): string {
  return String(value ?? "").replace(/\D/g, "");
}

function demoCardOrThrow(number: string): "approve" | "decline" {
  if (paymentMode() !== "demo") throw new ApiError(409, "USE_HOSTED_CARD_FORM", "Card numbers are never sent to SPL in live mode. Use the secure Stripe card form.");
  if (number === DEMO_CARD_SUCCESS) return "approve";
  if (number === DEMO_CARD_DECLINE) return "decline";
  throw new ApiError(400, "DEMO_CARD_ONLY", "This is a demo. Use test card 4242 4242 4242 4242 (approve) or 4000 0000 0000 0002 (decline).");
}

function saveDemoCard(deps: AppDeps, user: SessionUser, customerId: string, number: string, expMonth: unknown, expYear: unknown, consent: string) {
  const now = deps.now().toISOString();
  const cardId = id("card");
  const first = !one(deps.db, `SELECT id FROM customer_cards WHERE company_id = ? AND customer_id = ? AND removed_at IS NULL`, user.companyId, customerId);
  run(
    deps.db,
    `INSERT INTO customer_cards (id, company_id, customer_id, brand, last4, exp_month, exp_year, provider, provider_ref, is_default, consent_text, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'demo', ?, ?, ?, ?, ?)`,
    cardId,
    user.companyId,
    customerId,
    brandFor(number),
    number.slice(-4),
    Math.min(12, Math.max(1, Number(expMonth) || 12)),
    Math.max(2026, Number(expYear) || 2030),
    `demo_pm_${randomBytes(6).toString("hex")}`,
    first ? 1 : 0,
    consent,
    user.id,
    now,
  );
  return cardId;
}

const CONSENT = "Customer agreed to save this card for future payments to this company.";

export function addCard(deps: AppDeps, user: SessionUser, customerId: string, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "card_on_file");
  assertCardAccess(deps.db, user, customerId);
  if (input.consent !== true) throw new ApiError(400, "CONSENT_REQUIRED", "Ask the customer first: tick that they agree to save the card.");
  const number = cleanCardNumber(input.cardNumber);
  if (demoCardOrThrow(number) === "decline") throw new ApiError(402, "CARD_DECLINED", "DEMO card declined. Try 4242 4242 4242 4242.");
  const cardId = saveDemoCard(deps, user, customerId, number, input.expMonth, input.expYear, CONSENT);
  return { card: presentCard(one<CardRow>(deps.db, `SELECT * FROM customer_cards WHERE id = ?`, cardId)!), ...listCards(deps.db, user, customerId) };
}

export function removeCard(deps: AppDeps, user: SessionUser, cardId: string) {
  const card = one<CardRow>(deps.db, `SELECT * FROM customer_cards WHERE id = ? AND company_id = ? AND removed_at IS NULL`, cardId, user.companyId);
  if (!card) throw new ApiError(404, "NOT_FOUND", "Card not found.");
  assertCardAccess(deps.db, user, card.customer_id);
  run(deps.db, `UPDATE customer_cards SET removed_at = ?, is_default = 0 WHERE id = ? AND company_id = ?`, deps.now().toISOString(), card.id, user.companyId);
  return listCards(deps.db, user, card.customer_id);
}

const MAX_SIGNATURE = 200_000;

export function cleanSignature(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const strokes = typeof value === "string" ? (() => { try { return JSON.parse(value) as unknown; } catch { return null; } })() : value;
  if (!Array.isArray(strokes)) throw new ApiError(400, "BAD_SIGNATURE", "The signature didn't come through. Ask the customer to sign again.");
  const valid = strokes.filter((stroke) => stroke && typeof stroke === "object" && Array.isArray((stroke as { points?: unknown }).points) && (stroke as { points: unknown[] }).points.length >= 2);
  if (!valid.length) throw new ApiError(400, "SIGNATURE_REQUIRED", "Ask the customer to sign in the box.");
  const json = JSON.stringify(valid);
  if (json.length > MAX_SIGNATURE) throw new ApiError(413, "SIGNATURE_TOO_LARGE", "That signature is too large. Clear it and sign again.");
  return json;
}

function cleanTip(value: unknown, amount: number): number {
  const tip = roundMoney(Number(value ?? 0));
  if (!Number.isFinite(tip) || tip < 0) throw new ApiError(400, "BAD_TIP", "Tip can't be negative.");
  if (tip > Math.max(1000, amount)) throw new ApiError(400, "BAD_TIP", "That tip looks too high. Check the amount.");
  return tip;
}

type FieldMethod = "card_on_file" | "card" | "tap" | "reader";

/**
 * POST /invoices/:id/field-charge. One card payment on an invoice from the phone.
 * Body: { method, amount?, tip?, signature?, cardId?, cardNumber?, expMonth?, expYear?, saveCard?, consent? }
 */
/**
 * What the card will actually be charged (QA R20, Dec 9 2026): amount + tip + the card fee when the company passes
 * card fees on. The phone shows this in the "Charge the card?" prompt; before, it said "$115" and charged $118.30.
 */
export function fieldChargeQuote(deps: AppDeps, user: SessionUser, invoiceId: string, input: { amount?: unknown; tip?: unknown }) {
  const row = loadInvoice(deps.db, user.companyId, invoiceId);
  assertInvoiceAccess(deps.db, user, row.job_id, "take payments");
  const ledger = invoiceLedger(deps.db, row);
  const amount = roundMoney(Number(input.amount ?? ledger.balance));
  if (!Number.isFinite(amount) || amount <= 0) throw new ApiError(400, "BAD_AMOUNT", "Enter an amount above $0.");
  const tip = featureOn(deps.db, user.companyId, "tips") ? cleanTip(input.tip, amount) : 0;
  const charge = onlineCharge(deps.db, user.companyId, "card", amount);
  return { amount, tip, fee: charge.fee, feeRate: charge.rate, total: roundMoney(amount + charge.fee + tip) };
}

export async function fieldCharge(deps: AppDeps, user: SessionUser, invoiceId: string, input: Record<string, unknown>) {
  const row = loadInvoice(deps.db, user.companyId, invoiceId);
  assertInvoiceAccess(deps.db, user, row.job_id, "take payments");
  const method = String(input.method ?? "") as FieldMethod;
  if (!["card_on_file", "card", "tap", "reader"].includes(method)) throw new ApiError(400, "BAD_METHOD", "Choose saved card, card, Tap to Pay or card reader.");
  if (method === "card_on_file") requireFeature(deps.db, user.companyId, "card_on_file");
  if (method === "card") requireFeature(deps.db, user.companyId, "in_app_card");
  if (method === "tap" || method === "reader") requireFeature(deps.db, user.companyId, "tap_to_pay");
  const ledger = invoiceLedger(deps.db, row);
  if (ledger.balance <= 0) throw new ApiError(409, "ALREADY_PAID", "This invoice is already paid.");
  const amount = roundMoney(Number(input.amount ?? ledger.balance));
  if (!Number.isFinite(amount) || amount <= 0) throw new ApiError(400, "BAD_AMOUNT", "Enter an amount above $0.");
  if (amount > ledger.balance + 0.004) throw new ApiError(400, "OVERPAYMENT", `That is more than the $${ledger.balance.toFixed(2)} balance.`);
  const tip = featureOn(deps.db, user.companyId, "tips") ? cleanTip(input.tip, amount) : 0;
  if (!featureOn(deps.db, user.companyId, "tips") && Number(input.tip ?? 0) > 0) throw new ApiError(403, "FEATURE_OFF", "Tips are turned off for this company.");
  const signature = cleanSignature(input.signature);
  if (featureOn(deps.db, user.companyId, "payment_signature") && !signature) throw new ApiError(400, "SIGNATURE_REQUIRED", "Ask the customer to sign before you charge the card.");
  const charge = onlineCharge(deps.db, user.companyId, "card", amount);
  const mode = paymentMode();
  let outcome: "succeeded" | "failed" = "succeeded";
  let note = "";
  let cardId: string | null = null;
  let providerRef = `demo_${randomBytes(8).toString("hex")}`;
  if (mode === "stripe") {
    if (method !== "card_on_file") throw new ApiError(409, "USE_TERMINAL_OR_LINK", "In live mode, cards are typed into Stripe's secure form (pay link) or tapped with Stripe Terminal.");
    const card = one<CardRow>(deps.db, `SELECT * FROM customer_cards WHERE id = ? AND company_id = ? AND customer_id = ? AND removed_at IS NULL`, String(input.cardId ?? ""), user.companyId, row.customer_id);
    if (!card || card.provider !== "stripe" || !card.provider_ref || !card.provider_customer) throw new ApiError(404, "NOT_FOUND", "Saved card not found.");
    const account = accountRow(deps.db, user.companyId);
    if (!account?.account_id) throw new ApiError(409, "ONLINE_PAY_OFF", "Connect Stripe in Settings > Payments first.");
    const cents = Math.round((amount + charge.fee + tip) * 100);
    const form = new URLSearchParams({
      amount: String(cents),
      currency: "usd",
      customer: card.provider_customer,
      payment_method: card.provider_ref,
      off_session: "true",
      confirm: "true",
      "metadata[invoice_id]": row.id,
      "metadata[spl_company_id]": user.companyId,
    });
    // SPL's platform fee is collected on the charge itself (it was recorded but never sent to Stripe before).
    const platformFee = feeFor(amount);
    if (platformFee > 0) form.set("application_fee_amount", String(Math.round(platformFee * 100)));
    // Same invoice, card, amount and attempt number = same key, so a double tap can't charge twice.
    const attempt = many<{ id: string }>(deps.db, `SELECT id FROM payments WHERE invoice_id = ?`, row.id).length;
    cardId = card.id;
    try {
      const intent = await stripeForm<{ id: string; status: string }>("/v1/payment_intents", form, account.account_id, `spl_field_${row.id}_${card.id}_${cents}_${attempt}`);
      providerRef = intent.id;
      outcome = intent.status === "succeeded" ? "succeeded" : "failed";
      note = `${card.brand} ending ${card.last4} (saved card)${intent.status === "requires_action" ? ". The bank wants the customer to confirm; send a pay link instead." : ""}`;
    } catch (error) {
      if (!(error instanceof StripeCardError)) throw error;
      providerRef = error.paymentIntentId ?? `declined_${randomBytes(6).toString("hex")}`;
      outcome = "failed";
      note = `${card.brand} ending ${card.last4} (saved card). ${error.message}`;
    }
  } else {
    if (mode !== "demo") throw new ApiError(409, "ONLINE_PAY_OFF", "Online payments are off on this server.");
    if (method === "card_on_file") {
      const card = one<CardRow>(deps.db, `SELECT * FROM customer_cards WHERE id = ? AND company_id = ? AND customer_id = ? AND removed_at IS NULL`, String(input.cardId ?? ""), user.companyId, row.customer_id);
      if (!card) throw new ApiError(404, "NOT_FOUND", "Saved card not found.");
      cardId = card.id;
      outcome = card.last4 === DEMO_SAVE_DECLINE_LAST4 ? "failed" : "succeeded";
      note = `DEMO ${card.brand} ending ${card.last4} (saved card). No money moved.`;
    } else if (method === "card") {
      const number = cleanCardNumber(input.cardNumber);
      outcome = demoCardOrThrow(number) === "approve" ? "succeeded" : "failed";
      note = `DEMO ${brandFor(number)} ending ${number.slice(-4)} (typed in app). No money moved.`;
      if (outcome === "succeeded" && input.saveCard === true) {
        requireFeature(deps.db, user.companyId, "card_on_file");
        if (input.consent !== true) throw new ApiError(400, "CONSENT_REQUIRED", "Tick that the customer agrees to save the card.");
        cardId = saveDemoCard(deps, user, row.customer_id, number, input.expMonth, input.expYear, CONSENT);
      }
    } else {
      // Simulated Tap to Pay / reader: the phone shows a "Hold card here" screen; the demo approves it.
      note = `DEMO ${method === "tap" ? "Tap to Pay" : "card reader"} payment. No money moved.`;
    }
  }
  const paymentId = insertPayment(deps.db, {
    company_id: user.companyId,
    invoice_id: row.id,
    estimate_id: null,
    job_id: row.job_id,
    purpose: "invoice",
    method: "card",
    provider: mode === "stripe" ? "stripe" : "demo",
    provider_ref: providerRef,
    amount,
    application_fee: feeFor(amount),
    processing_fee: charge.fee,
    fee_rate: charge.rate,
    status: outcome,
    note: outcome === "failed" ? `Declined. ${note}` : note,
    payer_name: null,
    recorded_by: user.id,
    created_at: deps.now().toISOString(),
  });
  run(deps.db, `UPDATE payments SET tip_amount = ?, signature_data = ?, card_id = ? WHERE id = ? AND company_id = ?`, outcome === "succeeded" ? tip : 0, signature, cardId, paymentId, user.companyId);
  if (outcome === "succeeded") {
    markJobPaidIfSettled(deps.db, row);
    await maybeAutoSendReceipt(deps, paymentId);
  }
  return {
    ok: outcome === "succeeded",
    message: outcome === "succeeded" ? `Payment approved: $${(amount + charge.fee + tip).toFixed(2)}${tip ? ` (includes $${tip.toFixed(2)} tip)` : ""}.` : "Card declined. Try another card or method.",
    paymentId,
    invoice: getInvoice(deps.db, user, row.id),
  };
}

/** Stripe Terminal: a connection token for the phone's Terminal SDK, or the demo flag. */
export async function terminalConnectionToken(deps: AppDeps, user: SessionUser) {
  requireFeature(deps.db, user.companyId, "tap_to_pay");
  if (paymentMode() !== "stripe") return { mode: "demo" as const, secret: null, locationId: null };
  const account = accountRow(deps.db, user.companyId);
  if (!account?.account_id) throw new ApiError(409, "ONLINE_PAY_OFF", "Connect Stripe in Settings > Payments first.");
  const locationId = process.env.STRIPE_TERMINAL_LOCATION_ID?.trim() || null;
  if (!locationId) throw new ApiError(409, "TERMINAL_LOCATION_MISSING", "Tap to Pay needs a Stripe Terminal location. Ask SPL support to finish setup.");
  const token = await stripeForm<{ secret: string }>("/v1/terminal/connection_tokens", new URLSearchParams(), account.account_id);
  return { mode: "stripe" as const, secret: token.secret, locationId };
}

/** POST /payments/:id/refund { amount?, reason? }. Office only. Stripe payments are refunded through Stripe on the contractor's account. */
export async function refundPayment(deps: AppDeps, user: SessionUser, paymentId: string, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "refunds");
  assertOffice(user, "refund payments", deps.db);
  const payment = one<PaymentRow & { refund_of: string | null }>(deps.db, `SELECT * FROM payments WHERE id = ? AND company_id = ?`, paymentId, user.companyId);
  if (!payment) throw new ApiError(404, "NOT_FOUND", "Payment not found.");
  if (payment.status !== "succeeded" || payment.amount <= 0 || payment.refund_of) throw new ApiError(409, "NOT_REFUNDABLE", "Only a successful payment can be refunded.");
  const already = -many<{ amount: number }>(deps.db, `SELECT amount FROM payments WHERE refund_of = ? AND status = 'succeeded'`, payment.id).reduce((sum, item) => sum + Number(item.amount), 0);
  const left = roundMoney(payment.amount - already);
  if (left <= 0) throw new ApiError(409, "ALREADY_REFUNDED", "This payment is already fully refunded.");
  const amount = roundMoney(Number(input.amount ?? left));
  if (!Number.isFinite(amount) || amount <= 0 || amount > left + 0.004) throw new ApiError(400, "BAD_AMOUNT", `Refund between $0.01 and $${left.toFixed(2)}.`);
  const reason = String(input.reason ?? "").trim().slice(0, 200);
  let stripeRefund: { id: string; status: string; intent: string } | null = null;
  if (payment.provider === "stripe") {
    stripeRefund = await refundInStripe(deps, payment, amount, reason);
    // Stripe's refund.created webhook can land before this line; then it's already on the invoice.
    const recorded = one<{ id: string }>(deps.db, `SELECT id FROM payments WHERE provider = 'stripe' AND provider_ref = ?`, stripeRefund.id);
    if (recorded) return { refundId: recorded.id, invoice: payment.invoice_id ? getInvoice(deps.db, user, payment.invoice_id) : null };
  }
  const refundId = insertPayment(deps.db, {
    company_id: user.companyId,
    invoice_id: payment.invoice_id,
    estimate_id: payment.estimate_id,
    job_id: payment.job_id,
    purpose: "refund",
    method: payment.method,
    provider: payment.provider,
    provider_ref: stripeRefund?.id ?? null,
    amount: -amount,
    application_fee: 0,
    status: "succeeded",
    note: [
      payment.provider === "demo" ? "DEMO refund. No money moved." : stripeRefund ? `Refunded to the customer through Stripe${stripeRefund.status === "pending" ? " (pending at the bank)" : ""}.` : "Refund recorded (give the money back outside SPL).",
      reason,
    ].filter(Boolean).join(" · "),
    payer_name: null,
    recorded_by: user.id,
    created_at: deps.now().toISOString(),
  });
  run(deps.db, `UPDATE payments SET refund_of = ?, provider_intent = ? WHERE id = ? AND company_id = ?`, payment.id, stripeRefund?.intent ?? null, refundId, user.companyId);
  if (payment.invoice_id) {
    run(deps.db, `UPDATE jobs SET pipeline_stage = 'Invoice Sent' WHERE id = ? AND company_id = ? AND pipeline_stage = 'Paid'`, payment.job_id, user.companyId);
    return { refundId, invoice: getInvoice(deps.db, user, payment.invoice_id) };
  }
  return { refundId, invoice: null };
}

/** Refunds part or all of a Stripe payment on the contractor's connected account. Throws (nothing recorded) if Stripe refuses. */
async function refundInStripe(deps: AppDeps, payment: PaymentRow & { provider_intent?: string | null }, amount: number, reason: string) {
  if (paymentMode() !== "stripe") throw new ApiError(409, "STRIPE_OFF", "Stripe is not configured on this server, so this card payment can't be refunded here. Refund it in the Stripe dashboard.");
  const account = accountRow(deps.db, payment.company_id);
  if (!account?.account_id) throw new ApiError(409, "ONLINE_PAY_OFF", "Stripe isn't connected for this company anymore. Refund it in the Stripe dashboard.");
  let intent = payment.provider_intent || (payment.provider_ref?.startsWith("pi_") ? payment.provider_ref : null);
  if (!intent && payment.provider_ref?.startsWith("cs_")) {
    const session = await stripeGetOnAccount<{ payment_intent?: string | null }>(`/v1/checkout/sessions/${encodeURIComponent(payment.provider_ref)}`, account.account_id);
    intent = session.payment_intent ?? null;
    if (intent) run(deps.db, `UPDATE payments SET provider_intent = ? WHERE id = ? AND company_id = ?`, intent, payment.id, payment.company_id);
  }
  if (!intent) throw new ApiError(409, "REFUND_IN_STRIPE", "Couldn't find this payment in Stripe. Refund it in the Stripe dashboard.");
  const cents = Math.round(amount * 100);
  const count = many<{ id: string }>(deps.db, `SELECT id FROM payments WHERE refund_of = ?`, payment.id).length;
  const form = new URLSearchParams({ payment_intent: intent, amount: String(cents), "metadata[spl_payment_id]": payment.id, "metadata[spl_company_id]": payment.company_id });
  if (reason) form.set("metadata[reason]", reason.slice(0, 200));
  const refund = await stripeForm<{ id: string; status: string }>("/v1/refunds", form, account.account_id, `spl_refund_${payment.id}_${cents}_${count}`);
  if (refund.status === "failed" || refund.status === "canceled") throw new ApiError(402, "REFUND_FAILED", "Stripe couldn't refund this payment. Check the Stripe dashboard.");
  return { id: refund.id, status: refund.status, intent };
}
