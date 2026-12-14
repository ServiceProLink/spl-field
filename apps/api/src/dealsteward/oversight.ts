import {
  buildBrokerOversight,
  dateKeyInZone,
  describeOversightPacket,
  isDealStage,
  isOversightAttention,
  type OversightDealInput,
  type OversightDocumentInput,
  type OversightPacket,
  type OversightPersonInput,
} from "@serviceprolink/shared";
import { id, many, one, run } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { oversightOnly } from "./access";
import { brokerageZone } from "./clock";
import { blockerSummaries } from "./playbooks";

type DealRow = {
  id: string;
  agent_id: string;
  side: string;
  property_address: string;
  mls_number: string | null;
  stage: string;
  purchase_price: number | null;
};

type PersonRow = { id: string; name: string; email: string; role: string };
type DocRow = { id: string; deal_id: string; category: string; name: string; version: number; review_status: string; review_notes: string | null };
type DeadlineRow = { deal_id: string; type: string; due_date: string; status: string };
type ComplianceRow = { deal_id: string; status: string; review_notes: string | null };
type PartyRow = { deal_id: string; role: string; name: string };

function note(value: unknown, required: boolean): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  if (required && !text) throw new ApiError(400, "BAD_REQUEST", "Say what the agent should fix.");
  if (text.length > 2000) throw new ApiError(400, "BAD_REQUEST", "Keep the note under 2,000 characters.");
  return text || null;
}

function clientName(parties: PartyRow[]): string | null {
  return parties.find((party) => party.role === "buyer")?.name ?? parties.find((party) => party.role === "seller")?.name ?? parties[0]?.name ?? null;
}

function loadCompany(deps: AppDeps, user: SessionUser) {
  oversightOnly(deps.db, user);
  const company = one<{ name: string; timezone: string | null }>(deps.db, `SELECT name, timezone FROM companies WHERE id = ?`, user.companyId);
  const settings = one<{ display_name: string | null }>(deps.db, `SELECT display_name FROM realtor_settings WHERE company_id = ?`, user.companyId);
  const brokerage = settings?.display_name?.trim() || company?.name || "Brokerage";
  const today = dateKeyInZone(deps.now(), brokerageZone(deps.db, user.companyId, user.id));
  const people = many<PersonRow>(deps.db, `SELECT id, name, email, role FROM users WHERE company_id = ? AND active = 1`, user.companyId);
  const deals = many<DealRow>(
    deps.db,
    `SELECT id, agent_id, side, property_address, mls_number, stage, purchase_price FROM deals WHERE company_id = ? AND status = 'active'`,
    user.companyId,
  );
  const documents = many<DocRow>(
    deps.db,
    `SELECT id, deal_id, category, name, version, review_status, review_notes FROM deal_documents WHERE company_id = ?`,
    user.companyId,
  );
  const deadlines = many<DeadlineRow>(deps.db, `SELECT deal_id, type, due_date, status FROM deal_deadlines WHERE company_id = ?`, user.companyId);
  const compliance = many<ComplianceRow>(deps.db, `SELECT deal_id, status, review_notes FROM deal_compliance WHERE company_id = ?`, user.companyId);
  const parties = many<PartyRow>(deps.db, `SELECT deal_id, role, name FROM deal_parties WHERE company_id = ? ORDER BY name`, user.companyId);
  const docsByDeal = new Map<string, OversightDocumentInput[]>();
  for (const doc of documents) {
    const list = docsByDeal.get(doc.deal_id) ?? [];
    list.push({ id: doc.id, category: doc.category, name: doc.name, version: doc.version, reviewStatus: doc.review_status, reviewNotes: doc.review_notes });
    docsByDeal.set(doc.deal_id, list);
  }
  const deadlinesByDeal = new Map<string, { type: string; dueDate: string; status: string }[]>();
  for (const deadline of deadlines) {
    const list = deadlinesByDeal.get(deadline.deal_id) ?? [];
    list.push({ type: deadline.type, dueDate: deadline.due_date, status: deadline.status });
    deadlinesByDeal.set(deadline.deal_id, list);
  }
  const complianceByDeal = new Map(compliance.map((row) => [row.deal_id, row]));
  const partiesByDeal = new Map<string, PartyRow[]>();
  for (const party of parties) {
    const list = partiesByDeal.get(party.deal_id) ?? [];
    list.push(party);
    partiesByDeal.set(party.deal_id, list);
  }
  const peopleInput: OversightPersonInput[] = people.map((person) => ({ id: person.id, name: person.name, email: person.email, role: person.role }));
  const dealInput: OversightDealInput[] = deals.map((deal) => {
    const review = complianceByDeal.get(deal.id);
    return {
      id: deal.id,
      agentId: deal.agent_id,
      side: deal.side,
      propertyAddress: deal.property_address,
      stage: deal.stage,
      purchasePrice: deal.purchase_price,
      mlsNumber: deal.mls_number,
      complianceStatus: review?.status ?? null,
      complianceNotes: review?.review_notes ?? null,
      clientName: clientName(partiesByDeal.get(deal.id) ?? []),
      documents: docsByDeal.get(deal.id) ?? [],
      deadlines: deadlinesByDeal.get(deal.id) ?? [],
    };
  });
  return { brokerage, today, people: peopleInput, deals: dealInput };
}

function packetFor(loaded: ReturnType<typeof loadCompany>, dealId: string): OversightPacket {
  const deal = loaded.deals.find((item) => item.id === dealId);
  if (!deal) throw new ApiError(404, "NOT_FOUND", "Deal not found.");
  const agent = loaded.people.find((person) => person.id === deal.agentId);
  return describeOversightPacket(deal, loaded.today, agent?.name ?? "Former teammate");
}

function saveReview(deps: AppDeps, user: SessionUser, dealId: string, status: string, notes: string | null, action: string): void {
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO deal_compliance (deal_id, company_id, status, reviewed_by, reviewed_at, review_notes) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(deal_id) DO UPDATE SET status = excluded.status, reviewed_by = excluded.reviewed_by, reviewed_at = excluded.reviewed_at, review_notes = excluded.review_notes`,
    dealId,
    user.companyId,
    status,
    user.id,
    now,
    notes,
  );
  run(
    deps.db,
    `INSERT INTO deal_audit (id, company_id, deal_id, actor_id, action, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id("daud"),
    user.companyId,
    dealId,
    user.id,
    action,
    JSON.stringify({ status }),
    now,
  );
}

export function brokerOversight(deps: AppDeps, user: SessionUser, query: { agentId?: string; stage?: string; attention?: string }) {
  const loaded = loadCompany(deps, user);
  const agentId = query.agentId?.trim() || null;
  const stage = query.stage?.trim() || null;
  const attention = query.attention?.trim() || "all";
  if (agentId && !loaded.people.some((person) => person.id === agentId)) {
    throw new ApiError(400, "BAD_REQUEST", "That agent is not on this brokerage.");
  }
  if (stage && !isDealStage(stage)) throw new ApiError(400, "BAD_REQUEST", "Unknown deal stage.");
  if (!isOversightAttention(attention)) throw new ApiError(400, "BAD_REQUEST", "Unknown filter.");
  const board = buildBrokerOversight({ ...loaded, agentId, stage, attention });
  const summaries = blockerSummaries(deps.db, user.companyId, deps.now());
  const byAgent = new Map<string, string[]>();
  for (const deal of loaded.deals) {
    const lines = summaries.get(deal.id) ?? [];
    if (lines.length === 0) continue;
    const current = byAgent.get(deal.agentId) ?? [];
    for (const line of lines) {
      if (!current.includes(line)) current.push(line);
    }
    byAgent.set(deal.agentId, current);
  }
  return {
    ...board,
    deals: board.deals.map((deal) => ({ ...deal, blockers: summaries.get(deal.id) ?? [] })),
    agents: board.agents.map((agent) => ({ ...agent, blockers: (byAgent.get(agent.id) ?? []).slice(0, 3) })),
  };
}

function withBlockers(deps: AppDeps, user: SessionUser, packet: OversightPacket) {
  const lines = blockerSummaries(deps.db, user.companyId, deps.now()).get(packet.deal.id) ?? [];
  return { ...packet, blockers: lines };
}

export function oversightDeal(deps: AppDeps, user: SessionUser, dealId: string) {
  return withBlockers(deps, user, packetFor(loadCompany(deps, user), dealId));
}

export function signOffDeal(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  const loaded = loadCompany(deps, user);
  if (!loaded.deals.some((deal) => deal.id === dealId)) throw new ApiError(404, "NOT_FOUND", "Deal not found.");
  saveReview(deps, user, dealId, "approved", note(body.notes, false), "oversight.sign_off");
  return withBlockers(deps, user, packetFor(loadCompany(deps, user), dealId));
}

export function requestRevision(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  const loaded = loadCompany(deps, user);
  if (!loaded.deals.some((deal) => deal.id === dealId)) throw new ApiError(404, "NOT_FOUND", "Deal not found.");
  saveReview(deps, user, dealId, "needs_fix", note(body.notes, true), "oversight.request_revision");
  return withBlockers(deps, user, packetFor(loadCompany(deps, user), dealId));
}

export function flagDocument(deps: AppDeps, user: SessionUser, docId: string, body: Record<string, unknown>) {
  const loaded = loadCompany(deps, user);
  const doc = one<{ id: string; deal_id: string }>(deps.db, `SELECT id, deal_id FROM deal_documents WHERE id = ? AND company_id = ?`, docId, user.companyId);
  if (!doc || !loaded.deals.some((deal) => deal.id === doc.deal_id)) throw new ApiError(404, "NOT_FOUND", "Document not found.");
  const notes = note(body.notes, true);
  const now = deps.now().toISOString();
  run(
    deps.db,
    `UPDATE deal_documents SET review_status = 'needs_fix', reviewed_by = ?, reviewed_at = ?, review_notes = ? WHERE id = ? AND company_id = ?`,
    user.id,
    now,
    notes,
    docId,
    user.companyId,
  );
  saveReview(deps, user, doc.deal_id, "needs_fix", notes, "oversight.flag_document");
  return withBlockers(deps, user, packetFor(loadCompany(deps, user), doc.deal_id));
}
