import {
  DEAL_STAGES,
  canOpenBrokerOversight,
  checklistKeyForDocument,
  checklistKeyForTask,
  dateKeyInZone,
  deadlineInReminderWindow,
  describeDealFile,
  dueDateForTask,
  isDealStage,
  parseStagePlaybook,
  reminderDraftText,
  requirementsForStage,
  shouldCreatePlaybookDeadline,
  starterStagePlaybooks,
  type DealFileInput,
  type FileDeadline,
  type FileDocument,
  type FileEvent,
  type StagePlaybook,
} from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "../services/errors";
import { isPlatformAdmin } from "../services/platform";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal, playbooksOnly } from "./access";

type PlaybookRow = { id: string; stage: string; enabled: number; documents_json: string; tasks_json: string };
type DealCore = {
  id: string;
  agent_id: string;
  side: string;
  property_address: string;
  stage: string;
  effective_date: string | null;
  closing_date: string | null;
  status: string;
};

const CLOSED_DEADLINE = new Set(["done", "waived", "canceled"]);

function officeZone(db: DB, companyId: string): string {
  return one<{ timezone: string | null }>(db, `SELECT timezone FROM companies WHERE id = ?`, companyId)?.timezone || "America/New_York";
}

function officeToday(db: DB, companyId: string, now: Date): string {
  return dateKeyInZone(now, officeZone(db, companyId));
}

function readJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function loadPlaybooks(db: DB, companyId: string): StagePlaybook[] {
  const rows = many<PlaybookRow>(db, `SELECT id, stage, enabled, documents_json, tasks_json FROM dealsteward_stage_playbooks WHERE company_id = ? ORDER BY stage`, companyId);
  const playbooks: StagePlaybook[] = [];
  for (const row of rows) {
    const parsed = parseStagePlaybook(
      { enabled: row.enabled === 1, documents: readJson(row.documents_json, []), tasks: readJson(row.tasks_json, []) },
      row.stage,
    );
    if (parsed) playbooks.push(parsed);
  }
  return playbooks;
}

export function listStagePlaybooks(deps: AppDeps, user: SessionUser) {
  playbooksOnly(deps.db, user);
  return { stages: DEAL_STAGES, playbooks: loadPlaybooks(deps.db, user.companyId), starter: starterStagePlaybooks() };
}

export function saveStagePlaybook(deps: AppDeps, user: SessionUser, stage: string, body: Record<string, unknown>) {
  playbooksOnly(deps.db, user);
  if (!isDealStage(stage)) throw new ApiError(400, "BAD_REQUEST", "Unknown deal stage.");
  const playbook = parseStagePlaybook({ ...body, enabled: body.enabled !== false }, stage);
  if (!playbook) throw new ApiError(400, "BAD_REQUEST", "Check the documents and tasks on that stage. Each needs a short name and a valid day offset.");
  if (body.enabled === false) playbook.enabled = false;
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO dealsteward_stage_playbooks (id, company_id, stage, enabled, documents_json, tasks_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(company_id, stage) DO UPDATE SET enabled = excluded.enabled, documents_json = excluded.documents_json, tasks_json = excluded.tasks_json, updated_at = excluded.updated_at`,
    id("dspb"),
    user.companyId,
    stage,
    playbook.enabled ? 1 : 0,
    JSON.stringify(playbook.documents),
    JSON.stringify(playbook.tasks),
    now,
  );
  applyPlaybooksForCompany(deps.db, user.companyId, deps.now());
  return { playbook, playbooks: loadPlaybooks(deps.db, user.companyId) };
}

/** Inserts the starter playbook only where this company has no row for that stage. */
export function ensureStarterPlaybooks(db: DB, companyId: string, now: Date): void {
  const stamp = now.toISOString();
  for (const playbook of starterStagePlaybooks()) {
    if (one(db, `SELECT id FROM dealsteward_stage_playbooks WHERE company_id = ? AND stage = ?`, companyId, playbook.stage)) continue;
    run(
      db,
      `INSERT INTO dealsteward_stage_playbooks (id, company_id, stage, enabled, documents_json, tasks_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      `dspb_${companyId}_${playbook.stage}`,
      companyId,
      playbook.stage,
      playbook.enabled ? 1 : 0,
      JSON.stringify(playbook.documents),
      JSON.stringify(playbook.tasks),
      stamp,
    );
  }
}

export function applyPlaybooksForCompany(db: DB, companyId: string, now: Date): void {
  const deals = many<{ id: string }>(db, `SELECT id FROM deals WHERE company_id = ? AND status = 'active'`, companyId);
  for (const deal of deals) applyStagePlaybook(db, companyId, deal.id, now);
}

export function applyStagePlaybook(db: DB, companyId: string, dealId: string, now: Date): void {
  const deal = one<DealCore>(db, `SELECT id, agent_id, side, property_address, stage, effective_date, closing_date, status FROM deals WHERE id = ? AND company_id = ?`, dealId, companyId);
  if (!deal) return;
  const playbooks = loadPlaybooks(db, companyId);
  if (playbooks.length === 0) return;
  const requirements = requirementsForStage(playbooks, deal.stage);
  const today = officeToday(db, companyId, now);
  const existingKeys = new Set(
    many<{ playbook_key: string | null }>(db, `SELECT playbook_key FROM deal_checklist_items WHERE deal_id = ? AND company_id = ?`, dealId, companyId)
      .map((row) => row.playbook_key)
      .filter((key): key is string => !!key),
  );
  let position = one<{ position: number }>(db, `SELECT COALESCE(MAX(position), -1) AS position FROM deal_checklist_items WHERE deal_id = ? AND company_id = ?`, dealId, companyId)?.position ?? -1;
  const dates = { effectiveDate: deal.effective_date, closingDate: deal.closing_date };
  for (const requirement of requirements.documents) {
    const key = checklistKeyForDocument(requirement.key);
    if (existingKeys.has(key)) continue;
    position += 1;
    existingKeys.add(key);
    run(
      db,
      `INSERT INTO deal_checklist_items (id, deal_id, company_id, label, position, done, playbook_key) VALUES (?, ?, ?, ?, ?, 0, ?)`,
      id("dchk"),
      dealId,
      companyId,
      requirement.label,
      position,
      key,
    );
  }
  for (const requirement of requirements.tasks) {
    const key = checklistKeyForTask(requirement.key);
    if (!existingKeys.has(key)) {
      position += 1;
      existingKeys.add(key);
      run(
        db,
        `INSERT INTO deal_checklist_items (id, deal_id, company_id, label, position, done, playbook_key) VALUES (?, ?, ?, ?, ?, 0, ?)`,
        id("dchk"),
        dealId,
        companyId,
        requirement.label,
        position,
        key,
      );
    }
    if (!requirement.deadlineType) continue;
    const due = dueDateForTask(requirement, dates);
    if (!due || !shouldCreatePlaybookDeadline(requirement.stage, deal.stage, due, today)) continue;
    if (one(db, `SELECT id FROM deal_deadlines WHERE deal_id = ? AND company_id = ? AND type = ?`, dealId, companyId, requirement.deadlineType)) continue;
    const basis = requirement.offsetDays < 0
      ? `${Math.abs(requirement.offsetDays)} days before ${requirement.anchor === "closing" ? "closing" : "the contract date"}`
      : `${requirement.offsetDays} days after ${requirement.anchor === "closing" ? "closing" : "the contract date"}`;
    run(
      db,
      `INSERT INTO deal_deadlines (id, deal_id, company_id, type, due_date, status, basis, origin) VALUES (?, ?, ?, ?, ?, 'pending', ?, 'playbook')`,
      id("ddl"),
      dealId,
      companyId,
      requirement.deadlineType,
      due,
      basis,
    );
  }
  syncPlaybookChecklist(db, companyId, dealId, now);
}

export function syncPlaybookChecklist(db: DB, companyId: string, dealId: string, now: Date): void {
  if (loadPlaybooks(db, companyId).length === 0) return;
  const snapshot = describeDealFile(loadDealFileInput(db, companyId, dealId, now));
  const stamp = now.toISOString();
  for (const item of snapshot.items) {
    if (!item.key.startsWith("doc:") && !item.key.startsWith("task:")) continue;
    if (item.state === "open") continue;
    const done = item.state === "done";
    const current = one<{ done: number }>(db, `SELECT done FROM deal_checklist_items WHERE deal_id = ? AND company_id = ? AND playbook_key = ?`, dealId, companyId, item.key);
    if (!current || (current.done === 1) === done) continue;
    run(
      db,
      `UPDATE deal_checklist_items SET done = ?, done_at = ?, done_by = NULL WHERE deal_id = ? AND company_id = ? AND playbook_key = ?`,
      done ? 1 : 0,
      done ? stamp : null,
      dealId,
      companyId,
      item.key,
    );
  }
}

function clientNames(parties: { role: string; name: string }[]): string[] {
  const buyers = parties.filter((party) => party.role === "buyer").map((party) => party.name);
  const sellers = parties.filter((party) => party.role === "seller").map((party) => party.name);
  const names = buyers.length ? buyers : sellers;
  return names.length ? names : parties.slice(0, 2).map((party) => party.name);
}

function loadDealFileInput(db: DB, companyId: string, dealId: string, now: Date): DealFileInput & { dealId: string } {
  const deal = one<DealCore>(db, `SELECT id, agent_id, side, property_address, stage, effective_date, closing_date, status FROM deals WHERE id = ? AND company_id = ?`, dealId, companyId);
  if (!deal) throw new ApiError(404, "NOT_FOUND", "Deal not found.");
  const bundle = loadCompanyFiles(db, companyId, now, deal.id);
  const input = bundle.get(deal.id);
  if (!input) throw new ApiError(404, "NOT_FOUND", "Deal not found.");
  return input;
}

function loadCompanyFiles(db: DB, companyId: string, now: Date, onlyDealId?: string): Map<string, DealFileInput & { dealId: string }> {
  const dealFilter = onlyDealId ? " AND id = ?" : "";
  const dealParams = onlyDealId ? [companyId, onlyDealId] : [companyId];
  const deals = many<DealCore>(db, `SELECT id, agent_id, side, property_address, stage, effective_date, closing_date, status FROM deals WHERE company_id = ?${dealFilter}`, ...dealParams);
  const playbooks = loadPlaybooks(db, companyId);
  const today = officeToday(db, companyId, now);
  const people = many<{ id: string; name: string }>(db, `SELECT id, name FROM users WHERE company_id = ?`, companyId);
  const names = new Map(people.map((person) => [person.id, person.name]));
  const documents = many<{ id: string; deal_id: string; category: string; name: string; version: number; review_status: string }>(
    db,
    `SELECT id, deal_id, category, name, version, review_status FROM deal_documents WHERE company_id = ?`,
    companyId,
  );
  const signatureRows = many<{ id: string; deal_id: string; title: string; status: string; category: string | null }>(
    db,
    `SELECT s.id, s.deal_id, s.title, s.status, d.category
     FROM signature_requests s
     LEFT JOIN deal_documents d ON d.id = s.document_id AND d.company_id = s.company_id
     WHERE s.company_id = ?`,
    companyId,
  );
  const signerRows = many<{ request_id: string; name: string }>(db, `SELECT request_id, name FROM signature_signers WHERE company_id = ? ORDER BY name`, companyId);
  const signersByRequest = new Map<string, string[]>();
  for (const signer of signerRows) {
    const list = signersByRequest.get(signer.request_id) ?? [];
    list.push(signer.name);
    signersByRequest.set(signer.request_id, list);
  }
  const deadlines = many<{ id: string; deal_id: string; type: string; due_date: string; status: string }>(db, `SELECT id, deal_id, type, due_date, status FROM deal_deadlines WHERE company_id = ?`, companyId);
  const events = many<{ id: string; deal_id: string | null; event_type: string; title: string; start_at: string; status: string }>(
    db,
    `SELECT id, deal_id, event_type, title, start_at, status FROM deal_events WHERE company_id = ?`,
    companyId,
  );
  const parties = many<{ deal_id: string; role: string; name: string }>(db, `SELECT deal_id, role, name FROM deal_parties WHERE company_id = ? ORDER BY name`, companyId);
  const compliance = many<{ deal_id: string; status: string; review_notes: string | null }>(db, `SELECT deal_id, status, review_notes FROM deal_compliance WHERE company_id = ?`, companyId);
  const complianceByDeal = new Map(compliance.map((row) => [row.deal_id, row]));
  const map = new Map<string, DealFileInput & { dealId: string }>();
  for (const deal of deals) {
    const review = complianceByDeal.get(deal.id);
    map.set(deal.id, {
      dealId: deal.id,
      propertyAddress: deal.property_address,
      stage: deal.stage,
      side: deal.side,
      agentName: names.get(deal.agent_id) ?? "Agent",
      clients: clientNames(parties.filter((party) => party.deal_id === deal.id)),
      today,
      effectiveDate: deal.effective_date,
      closingDate: deal.closing_date,
      playbooks,
      documents: documents.filter((row) => row.deal_id === deal.id).map((row) => ({
        id: row.id,
        category: row.category,
        name: row.name,
        version: row.version,
        reviewStatus: row.review_status,
      })),
      signatures: signatureRows
        .filter((row) => row.deal_id === deal.id)
        .map((row) => ({ id: row.id, title: row.title, status: row.status, category: row.category, signers: signersByRequest.get(row.id) ?? [] })),
      deadlines: deadlines.filter((row) => row.deal_id === deal.id).map((row) => ({ id: row.id, type: row.type, dueDate: row.due_date, status: row.status })),
      events: events.filter((row) => row.deal_id === deal.id).map((row) => ({
        id: row.id,
        eventType: row.event_type,
        title: row.title,
        startAt: row.start_at,
        status: row.status,
      })),
      complianceStatus: review?.status ?? null,
      complianceNotes: review?.review_notes ?? null,
    });
  }
  return map;
}

export function stageFileForDeal(db: DB, companyId: string, dealId: string, now: Date) {
  return describeDealFile(loadDealFileInput(db, companyId, dealId, now));
}

export function dealDrawer(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  applyStagePlaybook(deps.db, user.companyId, dealId, deps.now());
  const file = stageFileForDeal(deps.db, user.companyId, dealId, deps.now());
  return {
    ...file,
    dealId,
    canReview: canOpenBrokerOversight(user.role, isPlatformAdmin(deps.db, user.id)),
    reminderDrafts: listReminderDrafts(deps, user, dealId).drafts,
  };
}

export function blockerSummaries(db: DB, companyId: string, now: Date): Map<string, string[]> {
  const files = loadCompanyFiles(db, companyId, now);
  const summaries = new Map<string, string[]>();
  for (const [dealId, input] of files) summaries.set(dealId, describeDealFile(input).summary);
  return summaries;
}

function listReminderDrafts(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  const drafts = many<{
    id: string;
    audience: string;
    party_id: string | null;
    recipient_name: string;
    channel: string;
    subject: string | null;
    body: string;
    reason_key: string;
    created_at: string;
  }>(
    deps.db,
    `SELECT id, audience, party_id, recipient_name, channel, subject, body, reason_key, created_at
     FROM deal_reminder_drafts WHERE company_id = ? AND deal_id = ? AND status = 'draft' ORDER BY created_at DESC LIMIT 12`,
    user.companyId,
    dealId,
  );
  return {
    drafts: drafts.map((row) => ({
      id: row.id,
      audience: row.audience,
      partyId: row.party_id,
      recipientName: row.recipient_name,
      channel: row.channel,
      subject: row.subject,
      body: row.body,
      reasonKey: row.reason_key,
      createdAt: row.created_at,
    })),
  };
}

export function reminderDraftsForDeal(deps: AppDeps, user: SessionUser, dealId: string) {
  return listReminderDrafts(deps, user, dealId);
}

type Reason = { key: string; kind: "overdue" | "upcoming" | "unsigned"; label: string; dueDate: string | null };

/**
 * Queues review-only reminder drafts. It never calls a provider and never inserts a deal message.
 * The sample brokerage therefore sends nothing.
 */
export function scanReminderDrafts(deps: AppDeps, companyId: string) {
  const now = deps.now();
  const today = officeToday(deps.db, companyId, now);
  const nowIso = now.toISOString();
  const horizon = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
  const playbooks = loadPlaybooks(deps.db, companyId);
  const deals = many<DealCore>(
    deps.db,
    `SELECT id, agent_id, side, property_address, stage, effective_date, closing_date, status FROM deals WHERE company_id = ? AND status = 'active' AND stage != 'closed'`,
    companyId,
  );
  const coordinator = one<{ id: string; name: string }>(deps.db, `SELECT id, name FROM users WHERE company_id = ? AND role = 'dispatcher' AND active = 1 ORDER BY created_at LIMIT 1`, companyId);
  const agents = new Map(many<{ id: string; name: string }>(deps.db, `SELECT id, name FROM users WHERE company_id = ?`, companyId).map((person) => [person.id, person.name]));
  let created = 0;
  let alreadyQueued = 0;
  for (const deal of deals) {
    const requirements = requirementsForStage(playbooks, deal.stage);
    const deadlines = many<{ id: string; type: string; due_date: string; status: string }>(deps.db, `SELECT id, type, due_date, status FROM deal_deadlines WHERE company_id = ? AND deal_id = ?`, companyId, deal.id);
    const events = many<{ id: string; event_type: string; title: string; start_at: string; status: string }>(deps.db, `SELECT id, event_type, title, start_at, status FROM deal_events WHERE company_id = ? AND deal_id = ?`, companyId, deal.id);
    const signatures = many<{ id: string; title: string; status: string }>(deps.db, `SELECT id, title, status FROM signature_requests WHERE company_id = ? AND deal_id = ?`, companyId, deal.id);
    const reasons: Reason[] = [];
    for (const deadline of deadlines) {
      if (CLOSED_DEADLINE.has(deadline.status)) continue;
      const window = deadlineInReminderWindow(deadline.due_date, today);
      if (!window) continue;
      const label = requirements.tasks.find((task) => task.deadlineType === deadline.type)?.label ?? deadline.type.replaceAll("_", " ");
      reasons.push({ key: `deadline:${deadline.type}:${window}`, kind: window === "overdue" ? "overdue" : "upcoming", label, dueDate: deadline.due_date.slice(0, 10) });
    }
    for (const event of events) {
      if (event.event_type !== "inspection" || event.status !== "scheduled") continue;
      if (event.start_at < nowIso) reasons.push({ key: `event:${event.id}:overdue`, kind: "overdue", label: event.title, dueDate: event.start_at.slice(0, 10) });
      else if (event.start_at <= horizon) reasons.push({ key: `event:${event.id}:upcoming`, kind: "upcoming", label: event.title, dueDate: event.start_at.slice(0, 10) });
    }
    for (const signature of signatures) {
      if (signature.status !== "pending") continue;
      reasons.push({ key: `signature:${signature.id}:unsigned`, kind: "unsigned", label: signature.title, dueDate: null });
    }
    if (reasons.length === 0) continue;
    const agentName = agents.get(deal.agent_id) ?? "Your agent";
    const client = one<{ id: string; name: string; email: string | null; phone: string | null; role: string }>(
      deps.db,
      `SELECT id, name, email, phone, role FROM deal_parties WHERE company_id = ? AND deal_id = ? AND role IN ('buyer', 'seller') ORDER BY CASE role WHEN 'buyer' THEN 0 ELSE 1 END LIMIT 1`,
      companyId,
      deal.id,
    );
    const audiences: { audience: "agent" | "coordinator" | "client"; name: string; userId: string | null; partyId: string | null; channel: string }[] = [
      { audience: "agent", name: agentName, userId: deal.agent_id, partyId: null, channel: "in_app" },
    ];
    if (coordinator) audiences.push({ audience: "coordinator", name: coordinator.name, userId: coordinator.id, partyId: null, channel: "in_app" });
    if (client && (client.phone || client.email)) {
      audiences.push({ audience: "client", name: client.name, userId: null, partyId: client.id, channel: client.phone ? "sms" : "email" });
    }
    for (const reason of reasons) {
      for (const audience of audiences) {
        const existing = one(deps.db, `SELECT id FROM deal_reminder_drafts WHERE company_id = ? AND deal_id = ? AND audience = ? AND reason_key = ?`, companyId, deal.id, audience.audience, reason.key);
        if (existing) {
          alreadyQueued += 1;
          continue;
        }
        const copy = reminderDraftText({
          audience: audience.audience,
          recipientName: audience.name,
          agentName,
          address: deal.property_address,
          kind: reason.kind,
          label: reason.label,
          dueDate: reason.dueDate,
        });
        const draftId = id("drmd");
        run(
          deps.db,
          `INSERT INTO deal_reminder_drafts (
            id, company_id, deal_id, audience, party_id, recipient_user_id, recipient_name, channel, subject, body, reason_key, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
          draftId,
          companyId,
          deal.id,
          audience.audience,
          audience.partyId,
          audience.userId,
          audience.name,
          audience.channel,
          copy.subject,
          copy.body,
          reason.key,
          nowIso,
        );
        created += 1;
      }
    }
  }
  const recent = many<{
    id: string;
    deal_id: string;
    property_address: string;
    audience: string;
    recipient_name: string;
    subject: string | null;
    body: string;
  }>(
    deps.db,
    `SELECT r.id, r.deal_id, d.property_address, r.audience, r.recipient_name, r.subject, r.body
     FROM deal_reminder_drafts r
     JOIN deals d ON d.id = r.deal_id AND d.company_id = r.company_id
     WHERE r.company_id = ? AND r.status = 'draft'
     ORDER BY r.created_at DESC LIMIT 8`,
    companyId,
  );
  return {
    created,
    alreadyQueued,
    drafts: recent.map((row) => ({
      id: row.id,
      dealId: row.deal_id,
      address: row.property_address,
      audience: row.audience,
      recipientName: row.recipient_name,
      subject: row.subject ?? "",
      body: row.body,
    })),
  };
}

export function scanReminderDraftsForBroker(deps: AppDeps, user: SessionUser) {
  playbooksOnly(deps.db, user);
  return scanReminderDrafts(deps, user.companyId);
}

export function playbookDeadlineTypes(db: DB, companyId: string, stage: string): Set<string> {
  const types = new Set<string>();
  for (const task of requirementsForStage(loadPlaybooks(db, companyId), stage).tasks) {
    if (task.deadlineType) types.add(task.deadlineType);
  }
  return types;
}
