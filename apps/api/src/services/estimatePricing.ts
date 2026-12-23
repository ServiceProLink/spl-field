/**
 * Estimate money rules, shared by the office screens, the customer page/email/PDF, deposits and invoices.
 *
 * Discount: either a flat amount (discount_amount, older estimates) or a percent of each option's subtotal
 * (discount_percent), capped at discount_cap dollars when a cap is set, and never more than the subtotal.
 * Deposit: either a flat amount (deposit_amount, older estimates) or a percent (deposit_percent) of the option total
 * after discount and tax. The percent, cap and label are stored on the estimate when the office applies them, so a
 * later change in Settings never changes the numbers on an estimate a customer already has.
 */
import { parseIdList } from "@serviceprolink/shared";
import { many, one, type DB } from "../db";

export type PricingRule = {
  taxRate: number;
  discountName: string | null;
  discountAmount: number;
  discountPercent: number | null;
  discountCap: number | null;
  depositAmount: number;
  depositPercent: number | null;
};

export type OptionPricing = {
  subtotal: number;
  discountName: string;
  discount: number;
  discountPercent: number | null;
  taxRate: number;
  tax: number;
  total: number;
  deposit: number;
  depositPercent: number | null;
};

export const round2 = (value: number) => Math.round((Number(value) || 0) * 100) / 100;

const pct = (value: unknown): number | null => (value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value));

export function priceOption(rule: PricingRule, optionSubtotal: number): OptionPricing {
  const subtotal = round2(optionSubtotal);
  const discountPercent = pct(rule.discountPercent);
  const cap = pct(rule.discountCap);
  let discount: number;
  if (discountPercent !== null && discountPercent > 0) {
    discount = round2(subtotal * (discountPercent / 100));
    if (cap !== null && cap > 0) discount = Math.min(discount, round2(cap));
  } else {
    discount = round2(Math.max(Number(rule.discountAmount) || 0, 0));
  }
  discount = round2(Math.min(Math.max(discount, 0), Math.max(subtotal, 0)));
  const taxRate = Number(rule.taxRate) || 0;
  const tax = round2((subtotal - discount) * (taxRate / 100));
  const total = round2(subtotal - discount + tax);
  const depositPercent = pct(rule.depositPercent);
  const deposit = depositPercent !== null ? round2(Math.max(total, 0) * (depositPercent / 100)) : round2(Number(rule.depositAmount) || 0);
  return {
    subtotal,
    discountName: rule.discountName?.trim() || "Discount",
    discount,
    discountPercent: discountPercent !== null && discountPercent > 0 ? discountPercent : null,
    taxRate,
    tax,
    total,
    deposit,
    depositPercent,
  };
}

type RuleRow = { id: string; tax_rate: number; discount_name: string | null; discount_amount: number; discount_percent?: number | null; discount_cap?: number | null; deposit_amount: number; deposit_percent?: number | null };

export function ruleFromRow(row: RuleRow): PricingRule {
  return {
    taxRate: Number(row.tax_rate) || 0,
    discountName: row.discount_name,
    discountAmount: Number(row.discount_amount) || 0,
    discountPercent: pct(row.discount_percent),
    discountCap: pct(row.discount_cap),
    depositAmount: Number(row.deposit_amount) || 0,
    depositPercent: pct(row.deposit_percent),
  };
}

/** The option the money is about: the approved option, else the recommended package, else the first one. */
export function chosenOptionId(db: DB, estimateId: string): string | null {
  const approved = one<{ option_id: string | null }>(db, `SELECT option_id FROM estimate_approvals WHERE estimate_id = ? AND option_id IS NOT NULL ORDER BY signed_at DESC LIMIT 1`, estimateId);
  if (approved?.option_id && one(db, `SELECT id FROM estimate_options WHERE id = ? AND estimate_id = ?`, approved.option_id, estimateId)) return approved.option_id;
  const recommended = one<{ id: string }>(db, `SELECT id FROM estimate_options WHERE estimate_id = ? AND recommended = 1 ORDER BY position LIMIT 1`, estimateId);
  if (recommended?.id) return recommended.id;
  return one<{ id: string }>(db, `SELECT id FROM estimate_options WHERE estimate_id = ? ORDER BY position LIMIT 1`, estimateId)?.id ?? null;
}

/** Add-on line ids locked at approval, else the estimator's default-on optional lines. */
export function selectedAddonIds(db: DB, estimateId: string, optionId?: string | null): string[] {
  const locked = one<{ selected_addon_ids: string | null }>(db, `SELECT selected_addon_ids FROM estimates WHERE id = ?`, estimateId);
  const approved = one<{ id: string }>(db, `SELECT id FROM estimate_approvals WHERE estimate_id = ? LIMIT 1`, estimateId);
  if (approved) return parseIdList(locked?.selected_addon_ids);
  const optionFilter = optionId ? `AND option_id = ?` : `AND option_id IN (SELECT id FROM estimate_options WHERE estimate_id = ?)`;
  const params = optionId ? [optionId] : [estimateId];
  return many<{ id: string }>(db, `SELECT id FROM estimate_lines WHERE optional = 1 AND optional_default = 1 ${optionFilter}`, ...params).map((line) => line.id);
}

export function lineCountsTowardTotal(line: { id: string; optional?: number | boolean | null }, selected: Iterable<string>): boolean {
  if (!line.optional) return true;
  const ids = selected instanceof Set ? selected : new Set(selected);
  return ids.has(line.id);
}

/** Gap 21: every option the customer approved (several when the estimate allows it). Empty before approval. */
export function approvedOptionIds(db: DB, estimateId: string): string[] {
  const row = one<{ option_id: string | null; option_ids: string | null }>(db, `SELECT option_id, option_ids FROM estimate_approvals WHERE estimate_id = ? AND option_id IS NOT NULL ORDER BY signed_at DESC LIMIT 1`, estimateId);
  if (!row) return [];
  const ids = (row.option_ids || row.option_id || "").split(",").map((value) => value.trim()).filter(Boolean);
  return ids.filter((value) => one(db, `SELECT id FROM estimate_options WHERE id = ? AND estimate_id = ?`, value, estimateId));
}

export function optionSubtotal(db: DB, optionId: string, addonIds?: string[] | null): number {
  const option = one<{ estimate_id: string }>(db, `SELECT estimate_id FROM estimate_options WHERE id = ?`, optionId);
  const selected = new Set(addonIds ?? (option ? selectedAddonIds(db, option.estimate_id, optionId) : []));
  const lines = many<{ id: string; qty: number; unit_price: number; optional?: number | null }>(db, `SELECT id, qty, unit_price, optional FROM estimate_lines WHERE option_id = ?`, optionId);
  return round2(lines.reduce((sum, line) => (lineCountsTowardTotal(line, selected) ? sum + round2((Number(line.qty) || 0) * (Number(line.unit_price) || 0)) : sum), 0));
}

/** Deposit due for the estimate (chosen option). Flat-deposit estimates return their stored amount unchanged. */
export function effectiveDepositAmount(db: DB, estimateId: string, storedAmount: number): number {
  const row = one<RuleRow>(db, `SELECT * FROM estimates WHERE id = ?`, estimateId);
  if (!row || pct(row.deposit_percent) === null) return round2(storedAmount);
  const stored = one<{ approved_deposit: number | null }>(db, `SELECT approved_deposit FROM estimates WHERE id = ?`, estimateId);
  if (stored?.approved_deposit != null && Number.isFinite(Number(stored.approved_deposit))) return round2(Number(stored.approved_deposit));
  const approved = approvedOptionIds(db, estimateId);
  const addons = selectedAddonIds(db, estimateId);
  if (approved.length > 1) return priceOption(ruleFromRow(row), round2(approved.reduce((sum, value) => sum + optionSubtotal(db, value, addons), 0))).deposit;
  const optionId = chosenOptionId(db, estimateId);
  return priceOption(ruleFromRow(row), optionId ? optionSubtotal(db, optionId, addons) : 0).deposit;
}

// ---------------------------------------------------------------- customer processing fees

/**
 * Payment methods the company accepts and the processing fee the customer pays on card and ACH (pass-through of
 * Stripe's published cost when the company turns it on). Cash and check never have a fee. The fee is always figured
 * on the server from the method and the amount being paid; a fee sent by the browser is ignored. Each payment stores
 * the fee it was charged, so a later Settings change never rewrites a recorded payment.
 */
export type CustomerPaymentInfo = {
  card: boolean;
  ach: boolean;
  cash: boolean;
  check: boolean;
  /** Customer pays the card/ACH processing fee on top of the amount. */
  passFees: boolean;
  cardFeePercent: number;
  cardFeeFixed: number;
  achFeePercent: number;
  /** Max ACH fee in dollars; 0 = no maximum. */
  achFeeCap: number;
};

export type PayMethod = "card" | "ach" | "cash" | "check";

/** Stripe's published US rates (card 2.9% + 30¢; ACH 0.8% up to $5). Used when the company hasn't typed its own. */
export const STRIPE_STANDARD_FEES = { cardFeePercent: 2.9, cardFeeFixed: 0.3, achFeePercent: 0.8, achFeeCap: 5 } as const;

type FeeRow = {
  accept_cash?: number | null;
  accept_check?: number | null;
  pass_processing_fees?: number | null;
  card_fee_percent?: number | null;
  card_fee_fixed?: number | null;
  ach_fee_percent?: number | null;
  ach_fee_cap?: number | null;
};

const num = (value: unknown, fallback: number) => (value === null || value === undefined || !Number.isFinite(Number(value)) ? fallback : Number(value));

export function customerPaymentInfo(db: DB, companyId: string): CustomerPaymentInfo {
  const company = one<FeeRow>(db, `SELECT * FROM companies WHERE id = ?`, companyId) ?? {};
  const account = one<{ accept_card: number; accept_ach: number }>(db, `SELECT accept_card, accept_ach FROM payment_accounts WHERE company_id = ?`, companyId);
  return {
    card: account ? Boolean(account.accept_card) : true,
    ach: account ? Boolean(account.accept_ach) : true,
    cash: Boolean(company.accept_cash),
    check: Boolean(company.accept_check),
    passFees: Boolean(company.pass_processing_fees),
    cardFeePercent: num(company.card_fee_percent, STRIPE_STANDARD_FEES.cardFeePercent),
    cardFeeFixed: num(company.card_fee_fixed, STRIPE_STANDARD_FEES.cardFeeFixed),
    achFeePercent: num(company.ach_fee_percent, STRIPE_STANDARD_FEES.achFeePercent),
    achFeeCap: num(company.ach_fee_cap, STRIPE_STANDARD_FEES.achFeeCap),
  };
}

/** Round half-up to cents (amounts are positive). */
function cents(value: number): number {
  return Math.round((value + 1e-9) * 100) / 100;
}

type FeeInfo = Pick<CustomerPaymentInfo, "passFees" | "cardFeePercent" | "cardFeeFixed" | "achFeePercent" | "achFeeCap">;

/** What Stripe itself takes from a charge of `total` dollars (card: % + fixed; ACH: %, capped). */
export function stripeCost(method: PayMethod | string, total: number, info: Omit<FeeInfo, "passFees">): number {
  if (method === "card") return cents(total * (info.cardFeePercent / 100) + info.cardFeeFixed);
  if (method === "ach") {
    const fee = cents(total * (info.achFeePercent / 100));
    return info.achFeeCap > 0 ? Math.min(fee, round2(info.achFeeCap)) : fee;
  }
  return 0;
}

/**
 * Fee the customer pays on top of `amount` so the company nets the full `amount` after Stripe's cut.
 * Stripe takes its percentage on the WHOLE charge (amount + fee), so the fee is grossed up:
 *   card: total = (amount + fixed) / (1 - %)      ACH: total = amount / (1 - %), fee never above the cap.
 * The fee is rounded up to the cent and nudged a cent at a time until the net is not short. Cash/check: 0.
 */
export function processingFee(method: PayMethod | string, amount: number, info: FeeInfo): number {
  const base = Math.max(Number(amount) || 0, 0);
  if (!info.passFees || base <= 0) return 0;
  if (method !== "card" && method !== "ach") return 0;
  const pct = (method === "card" ? info.cardFeePercent : info.achFeePercent) / 100;
  const fixed = method === "card" ? info.cardFeeFixed : 0;
  const cap = method === "ach" && info.achFeeCap > 0 ? round2(info.achFeeCap) : Infinity;
  if (pct >= 0.95) return 0;
  let fee = Math.ceil(((base + fixed) / (1 - pct) - base) * 100 - 1e-6) / 100;
  fee = Math.min(fee, cap);
  for (let i = 0; i < 5; i += 1) {
    const total = round2(base + fee);
    if (round2(total - stripeCost(method, total, info)) >= base - 1e-9 || fee >= cap) break;
    fee = round2(fee + 0.01);
  }
  return round2(fee);
}

const pctText = (value: number) => `${Number(value.toFixed(3))}%`;
const dollars = (value: number) => `$${value.toFixed(2)}`;

/** "2.9% + $0.30" / "0.8% (max $5.00)". */
export function feeRateText(method: "card" | "ach", info: CustomerPaymentInfo): string {
  if (method === "card") return info.cardFeeFixed > 0 ? `${pctText(info.cardFeePercent)} + ${dollars(info.cardFeeFixed)}` : pctText(info.cardFeePercent);
  return info.achFeeCap > 0 ? `${pctText(info.achFeePercent)} (max ${dollars(info.achFeeCap)})` : pctText(info.achFeePercent);
}
