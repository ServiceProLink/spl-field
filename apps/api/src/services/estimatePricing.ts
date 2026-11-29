/**
 * Estimate money rules, shared by the office screens, the customer page/email/PDF, deposits and invoices.
 *
 * Discount: either a flat amount (discount_amount, older estimates) or a percent of each option's subtotal
 * (discount_percent), capped at discount_cap dollars when a cap is set, and never more than the subtotal.
 * Deposit: either a flat amount (deposit_amount, older estimates) or a percent (deposit_percent) of the option total
 * after discount and tax. The percent, cap and label are stored on the estimate when the office applies them, so a
 * later change in Settings never changes the numbers on an estimate a customer already has.
 */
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

/** The option the money is about: the approved option, else the first one. */
export function chosenOptionId(db: DB, estimateId: string): string | null {
  const approved = one<{ option_id: string | null }>(db, `SELECT option_id FROM estimate_approvals WHERE estimate_id = ? AND option_id IS NOT NULL ORDER BY signed_at DESC LIMIT 1`, estimateId);
  if (approved?.option_id && one(db, `SELECT id FROM estimate_options WHERE id = ? AND estimate_id = ?`, approved.option_id, estimateId)) return approved.option_id;
  return one<{ id: string }>(db, `SELECT id FROM estimate_options WHERE estimate_id = ? ORDER BY position LIMIT 1`, estimateId)?.id ?? null;
}

export function optionSubtotal(db: DB, optionId: string): number {
  const lines = many<{ qty: number; unit_price: number }>(db, `SELECT qty, unit_price FROM estimate_lines WHERE option_id = ?`, optionId);
  return round2(lines.reduce((sum, line) => sum + round2((Number(line.qty) || 0) * (Number(line.unit_price) || 0)), 0));
}

/** Deposit due for the estimate (chosen option). Flat-deposit estimates return their stored amount unchanged. */
export function effectiveDepositAmount(db: DB, estimateId: string, storedAmount: number): number {
  const row = one<RuleRow>(db, `SELECT * FROM estimates WHERE id = ?`, estimateId);
  if (!row || pct(row.deposit_percent) === null) return round2(storedAmount);
  const optionId = chosenOptionId(db, estimateId);
  return priceOption(ruleFromRow(row), optionId ? optionSubtotal(db, optionId) : 0).deposit;
}
