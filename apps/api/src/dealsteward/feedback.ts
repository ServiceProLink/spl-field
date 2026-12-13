import { canSeeEveryDeal, showingFeedbackRequest } from "@serviceprolink/shared";
import { id, many, one, run } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal } from "./access";
import { emitDealStewardEvent } from "./integrations";
import { queueSmsDraft } from "./service";

const INTEREST = new Set(["high", "medium", "low", "none"]);
const CONDITION = new Set(["excellent", "good", "fair", "poor"]);

type EventBits = { id: string; company_id: string; deal_id: string | null; event_type: string; title: string; party_ids_json: string; feedback_draft_id: string | null; agent_id: string };

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function eventForFeedback(deps: AppDeps, user: SessionUser, eventId: string): EventBits {
  const row = one<EventBits>(deps.db, `SELECT id, company_id, deal_id, event_type, title, party_ids_json, feedback_draft_id, agent_id FROM deal_events WHERE id = ? AND company_id = ?`, eventId, user.companyId);
  if (!row || (!canSeeEveryDeal(user.role) && row.agent_id !== user.id)) throw new ApiError(404, "NOT_FOUND", "Event not found.");
  if (row.deal_id) assertDeal(deps.db, user, row.deal_id);
  return row;
}

function feedbackParty(deps: AppDeps, event: EventBits): { id: string; deal_id: string; name: string } | null {
  const ids = JSON.parse(event.party_ids_json) as string[];
  const listed = ids.length
    ? many<{ id: string; deal_id: string; name: string; role: string }>(deps.db, `SELECT id, deal_id, name, role FROM deal_parties WHERE company_id = ? AND id IN (${ids.map(() => "?").join(",")})`, event.company_id, ...ids)
    : [];
  const coop = listed.find((party) => party.role === "co_op_agent")
    ?? (event.deal_id ? one<{ id: string; deal_id: string; name: string; role: string }>(deps.db, `SELECT id, deal_id, name, role FROM deal_parties WHERE company_id = ? AND deal_id = ? AND role = 'co_op_agent' LIMIT 1`, event.company_id, event.deal_id) : undefined);
  return coop ?? listed[0] ?? null;
}

export function queueShowingFeedback(deps: AppDeps, user: SessionUser, eventId: string) {
  const event = eventForFeedback(deps, user, eventId);
  if (event.event_type !== "showing" && event.event_type !== "open_house") {
    throw new ApiError(400, "BAD_REQUEST", "Feedback texts are for showings and open houses.");
  }
  if (!event.deal_id) throw new ApiError(400, "BAD_REQUEST", "Link the showing to a deal before requesting feedback.");
  if (event.feedback_draft_id) {
    const existing = one(deps.db, `SELECT id FROM deal_messages WHERE id = ? AND company_id = ?`, event.feedback_draft_id, user.companyId);
    if (existing) return { draftId: event.feedback_draft_id, alreadyQueued: true };
  }
  const party = feedbackParty(deps, event);
  if (!party) return { draftId: null, alreadyQueued: false, reason: "Add the cooperating agent before requesting feedback." };
  const body = showingFeedbackRequest({ partyName: party.name, property: event.title });
  const queued = queueSmsDraft(deps, user, event.deal_id, party.id, body);
  run(deps.db, `UPDATE deal_events SET feedback_draft_id = ?, updated_at = ? WHERE id = ? AND company_id = ?`, queued.message.id, deps.now().toISOString(), event.id, user.companyId);
  return { draftId: queued.message.id, alreadyQueued: false, partyId: party.id };
}

export function recordShowingFeedback(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  assertDeal(deps.db, user, dealId);
  const interest = text(body.interestLevel);
  const condition = text(body.conditionRating);
  if (interest && !INTEREST.has(interest)) throw new ApiError(400, "BAD_REQUEST", "Interest level must be high, medium, low, or none.");
  if (condition && !CONDITION.has(condition)) throw new ApiError(400, "BAD_REQUEST", "Condition rating must be excellent, good, fair, or poor.");
  const eventId = text(body.eventId) || null;
  if (eventId) {
    const event = one<{ deal_id: string | null }>(deps.db, `SELECT deal_id FROM deal_events WHERE id = ? AND company_id = ?`, eventId, user.companyId);
    if (!event || event.deal_id !== dealId) throw new ApiError(404, "NOT_FOUND", "Showing not found.");
  }
  const feedbackId = id("sfb");
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO showing_feedback (id, company_id, deal_id, event_id, interest_level, price_opinion, condition_rating, notes, recorded_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    feedbackId,
    user.companyId,
    dealId,
    eventId,
    interest || null,
    text(body.priceOpinion) || null,
    condition || null,
    text(body.notes) || null,
    user.id,
    now,
  );
  emitDealStewardEvent(deps.db, user.companyId, "showing.feedback_logged", { feedbackId, dealId, eventId, interestLevel: interest || null }, deps.now());
  return { feedback: one(deps.db, `SELECT * FROM showing_feedback WHERE id = ? AND company_id = ?`, feedbackId, user.companyId) };
}

export function listShowingFeedback(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  const rows = many<Record<string, unknown>>(deps.db, `SELECT * FROM showing_feedback WHERE deal_id = ? AND company_id = ? ORDER BY recorded_at DESC`, dealId, user.companyId);
  return {
    feedback: rows.map((row) => ({
      id: row.id,
      dealId: row.deal_id,
      eventId: row.event_id,
      interestLevel: row.interest_level,
      priceOpinion: row.price_opinion,
      conditionRating: row.condition_rating,
      notes: row.notes,
      recordedBy: row.recorded_by,
      recordedAt: row.recorded_at,
    })),
  };
}
