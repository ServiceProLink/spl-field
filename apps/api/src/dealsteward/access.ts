import { canDispatch } from "@serviceprolink/shared";
import { one, type DB } from "../db";
import { ApiError } from "../services/errors";
import type { SessionUser } from "../services/types";

export type DealAccess = { id: string; company_id: string; agent_id: string; property_address: string; effective_date: string | null; closing_date: string | null };

export function assertDeal(db: DB, user: SessionUser, dealId: string): DealAccess {
  const deal = one<DealAccess>(db, `SELECT id, company_id, agent_id, property_address, effective_date, closing_date FROM deals WHERE id = ? AND company_id = ?`, dealId, user.companyId);
  if (!deal || (!canDispatch(user.role) && deal.agent_id !== user.id)) throw new ApiError(404, "NOT_FOUND", "Deal not found.");
  return deal;
}

export function officeOnly(user: SessionUser): void {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only a broker or broker associate can do that.");
}
