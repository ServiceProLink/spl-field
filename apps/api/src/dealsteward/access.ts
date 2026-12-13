import { canManageBrokerage, canOpenBrokerOversight, canSeeEveryDeal, canSignOffCompliance } from "@serviceprolink/shared";
import { one, type DB } from "../db";
import { ApiError } from "../services/errors";
import { isPlatformAdmin } from "../services/platform";
import type { SessionUser } from "../services/types";

export type DealAccess = { id: string; company_id: string; agent_id: string; property_address: string; effective_date: string | null; closing_date: string | null };

/** Agents keep new work on themselves. Brokers and coordinators may pick any active user in the company. */
export function resolveAgent(db: DB, user: SessionUser, raw: unknown): string {
  const requested = typeof raw === "string" ? raw.trim() : "";
  if (!requested || requested === user.id) return user.id;
  if (!canSeeEveryDeal(user.role)) throw new ApiError(403, "FORBIDDEN", "You can only assign new work to yourself.");
  const member = one<{ id: string }>(db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, requested, user.companyId);
  if (!member) throw new ApiError(400, "BAD_REQUEST", "That agent is not in this brokerage.");
  return member.id;
}

export function assertDeal(db: DB, user: SessionUser, dealId: string): DealAccess {
  const deal = one<DealAccess>(db, `SELECT id, company_id, agent_id, property_address, effective_date, closing_date FROM deals WHERE id = ? AND company_id = ?`, dealId, user.companyId);
  if (!deal || (!canSeeEveryDeal(user.role) && deal.agent_id !== user.id)) throw new ApiError(404, "NOT_FOUND", "Deal not found.");
  return deal;
}

export function officeOnly(user: SessionUser): void {
  if (!canManageBrokerage(user.role)) throw new ApiError(403, "FORBIDDEN", "Only a managing broker or transaction coordinator can do that.");
}

export function complianceOnly(user: SessionUser): void {
  if (!canSignOffCompliance(user.role)) throw new ApiError(403, "FORBIDDEN", "Only a managing broker or transaction coordinator can sign off.");
}

/** Managing broker, brokerage owner, or platform admin. Agents and coordinators are refused. */
export function oversightOnly(db: DB, user: SessionUser): void {
  if (!canOpenBrokerOversight(user.role, isPlatformAdmin(db, user.id))) {
    throw new ApiError(403, "FORBIDDEN", "Only a managing broker can open brokerage oversight.");
  }
}

/** Same people as oversight, with copy for the playbook screen. */
export function playbooksOnly(db: DB, user: SessionUser): void {
  if (!canOpenBrokerOversight(user.role, isPlatformAdmin(db, user.id))) {
    throw new ApiError(403, "FORBIDDEN", "Only a managing broker can open stage playbooks.");
  }
}
