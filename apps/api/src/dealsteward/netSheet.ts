import { commissionSplit, sellerNetSheet, type NetSheetInput, type SplitInput } from "@serviceprolink/shared";
import { id, one, run } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal } from "./access";

function num(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return parsed;
}

function asInput(body: Record<string, unknown>): NetSheetInput {
  const payoffs = Array.isArray(body.mortgagePayoffs) ? body.mortgagePayoffs.map(num) : [];
  return {
    salePrice: num(body.salePrice),
    mortgagePayoffs: payoffs,
    miamiDade: body.miamiDade === true,
    titleFees: num(body.titleFees),
    proratedTaxes: num(body.proratedTaxes),
    hoaFees: num(body.hoaFees),
    sellerConcessions: num(body.sellerConcessions),
    listingCommissionPercent: body.listingCommissionPercent === undefined ? undefined : num(body.listingCommissionPercent),
    listingCommissionFlat: body.listingCommissionFlat === undefined ? undefined : num(body.listingCommissionFlat),
    buyerBrokerPercent: body.buyerBrokerPercent === undefined ? undefined : num(body.buyerBrokerPercent),
    buyerBrokerFlat: body.buyerBrokerFlat === undefined ? undefined : num(body.buyerBrokerFlat),
  };
}

function asSplit(body: Record<string, unknown>): SplitInput {
  const split = body.split && typeof body.split === "object" && !Array.isArray(body.split) ? (body.split as Record<string, unknown>) : body;
  return {
    gross: num(split.gross),
    agentSplitPercent: num(split.agentSplitPercent),
    transactionFee: num(split.transactionFee),
    referralPercent: num(split.referralPercent),
    referralFlat: num(split.referralFlat),
  };
}

export function calculateNetSheet(body: Record<string, unknown>) {
  const sheet = sellerNetSheet(asInput(body));
  const splitInput = asSplit(body);
  if (!splitInput.gross) splitInput.gross = sheet.listingCommission;
  const split = commissionSplit(splitInput);
  return { sheet, split, summaryText: summary(sheet, split) };
}

function summary(sheet: ReturnType<typeof sellerNetSheet>, split: ReturnType<typeof commissionSplit>): string {
  const money = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD" });
  const lines = sheet.lines.map((line) => `${line.kind === "credit" ? "+" : "-"} ${line.label}: ${money(line.amount)}`);
  return [
    "Seller net sheet",
    ...lines,
    `Estimated net: ${money(sheet.estimatedNet)}`,
    "",
    "Commission split",
    `Gross: ${money(split.gross)}`,
    `Referral off the top: ${money(split.referral)}`,
    `Agent net: ${money(split.agentNet)}`,
    `Brokerage net: ${money(split.brokerageNet)}`,
  ].join("\n");
}

export function saveNetSheet(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  assertDeal(deps.db, user, dealId);
  if (!num(body.salePrice)) throw new ApiError(400, "BAD_REQUEST", "Sale price is required.");
  const result = calculateNetSheet(body);
  const now = deps.now().toISOString();
  const existing = one<{ id: string }>(deps.db, `SELECT id FROM deal_net_sheets WHERE deal_id = ? AND company_id = ?`, dealId, user.companyId);
  const sheetId = existing?.id ?? id("nets");
  if (existing) {
    run(deps.db, `UPDATE deal_net_sheets SET inputs_json = ?, result_json = ?, updated_at = ? WHERE id = ? AND company_id = ?`, JSON.stringify(body), JSON.stringify(result), now, sheetId, user.companyId);
  } else {
    run(
      deps.db,
      `INSERT INTO deal_net_sheets (id, company_id, deal_id, inputs_json, result_json, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      sheetId,
      user.companyId,
      dealId,
      JSON.stringify(body),
      JSON.stringify(result),
      user.id,
      now,
    );
  }
  return { id: sheetId, ...result };
}

export function getNetSheet(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  const row = one<{ id: string; inputs_json: string; result_json: string; updated_at: string }>(deps.db, `SELECT id, inputs_json, result_json, updated_at FROM deal_net_sheets WHERE deal_id = ? AND company_id = ?`, dealId, user.companyId);
  if (!row) return { sheet: null };
  return { id: row.id, updatedAt: row.updated_at, inputs: JSON.parse(row.inputs_json), ...JSON.parse(row.result_json) };
}
