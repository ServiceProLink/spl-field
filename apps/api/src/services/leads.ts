import { createHmac, timingSafeEqual } from "node:crypto";
import { canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { recordCustomerSend } from "./office";
import { aiStatusByLead, startAiConversation } from "./ai/rep";
import type { AppDeps, SessionUser } from "./types";

export const LEAD_STAGES = ["New Lead", "First Contact", "Second Contact", "Third Contact", "On Hold", "Won", "Lost"] as const;
export const ESTIMATE_STAGES = ["Unscheduled", "Scheduled", "In Progress", "Completed", "Sent", "Awaiting approval", "Customer approved", "Pro approved", "Lost", "Created on Job"] as const;
export const JOB_STAGES = ["Unscheduled", "Scheduled", "On my way", "In Progress", "Completed", "Invoice Sent", "Paid", "On Hold", "Canceled"] as const;

const DEFAULT_AUTOMATIONS = [
  { board: "leads", name: "New lead follow-up", type: "send_and_update", triggerStage: "New Lead", days: 0, actionStatus: "Second Contact", message: "Hi {Customer First Name}, thanks for contacting {Company Name}." },
  { board: "leads", name: "First contact", type: "send_and_update", triggerStage: "First Contact", days: 1, actionStatus: "Second Contact", message: "Hi {Customer First Name}, checking in from {Company Name}." },
  { board: "leads", name: "Second contact", type: "send_and_update", triggerStage: "Second Contact", days: 3, actionStatus: "Third Contact", message: "Hi {Customer First Name}, still happy to look at the floor." },
  { board: "leads", name: "Third contact lost", type: "update_status", triggerStage: "Third Contact", days: 30, actionStatus: "Lost", message: "" },
  { board: "leads", name: "Won archive", type: "archive", triggerStage: "Won", days: 7, actionStatus: "Won", message: "" },
  { board: "leads", name: "Lost archive", type: "archive", triggerStage: "Lost", days: 7, actionStatus: "Lost", message: "" },
];

const CONNECTORS = ["gohighlevel", "webhook", "email"] as const;

export function ensureLeadSetup(db: DB, companyId: string): void {
  for (const source of ["Office", "Website", "Angi", "Google Local Services", "GoHighLevel", "Webhook"]) {
    const existing = one(db, `SELECT id FROM lead_sources WHERE company_id = ? AND name = ?`, companyId, source);
    if (!existing) run(db, `INSERT INTO lead_sources (id, company_id, name) VALUES (?, ?, ?)`, id("src"), companyId, source);
  }
  for (const item of DEFAULT_AUTOMATIONS) {
    const existing = one(db, `SELECT id FROM pipeline_automations WHERE company_id = ? AND board = ? AND name = ?`, companyId, item.board, item.name);
    if (!existing) {
      run(
        db,
        `INSERT INTO pipeline_automations (id, company_id, board, name, type, trigger_stage, trigger_days, action_status, action_message, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        id("auto"),
        companyId,
        item.board,
        item.name,
        item.type,
        item.triggerStage,
        item.days,
        item.actionStatus,
        item.message,
      );
    }
  }
  for (const kind of CONNECTORS) {
    const existing = one(db, `SELECT kind FROM lead_connectors WHERE company_id = ? AND kind = ?`, companyId, kind);
    if (!existing) {
      run(
        db,
        `INSERT INTO lead_connectors (company_id, kind, enabled, secret, assignment, last_received_at, last_error) VALUES (?, ?, 0, ?, 'default', NULL, NULL)`,
        companyId,
        kind,
        id("sec").replace(/_/g, ""),
      );
    }
  }
}

type LeadInput = {
  firstName: string;
  lastName?: string;
  phone?: string | null;
  email?: string | null;
  address1?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  source?: string | null;
  notes?: string | null;
  externalId?: string | null;
  value?: number | null;
};

export function ingestLead(deps: AppDeps, companyId: string, input: LeadInput, connector: string): { leadId: string; deduped: boolean } {
  ensureLeadSetup(deps.db, companyId);
  const now = deps.now().toISOString();
  if (input.externalId) {
    const prior = one<{ id: string }>(deps.db, `SELECT id FROM leads WHERE company_id = ? AND external_id = ?`, companyId, input.externalId);
    if (prior) return { leadId: prior.id, deduped: true };
  }
  const phone = input.phone?.trim() || null;
  const email = input.email?.trim().toLowerCase() || null;
  const existingCustomer = phone || email
    ? one<{ id: string }>(
        deps.db,
        `SELECT id FROM customers WHERE company_id = ? AND ((? IS NOT NULL AND phone = ?) OR (? IS NOT NULL AND lower(email) = ?)) LIMIT 1`,
        companyId,
        phone,
        phone,
        email,
        email,
      )
    : undefined;
  const existingLead = phone || email
    ? one<{ id: string }>(
        deps.db,
        `SELECT id FROM leads WHERE company_id = ? AND archived = 0 AND ((? IS NOT NULL AND phone = ?) OR (? IS NOT NULL AND lower(email) = ?)) LIMIT 1`,
        companyId,
        phone,
        phone,
        email,
        email,
      )
    : undefined;
  if (existingLead) {
    run(deps.db, `UPDATE leads SET notes = COALESCE(?, notes), source = COALESCE(?, source), last_activity_at = ?, updated_at = ? WHERE id = ?`, input.notes ?? null, input.source ?? null, now, now, existingLead.id);
    return { leadId: existingLead.id, deduped: true };
  }
  const customerId = existingCustomer?.id ?? id("cus");
  if (!existingCustomer) {
    run(
      deps.db,
      `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, phone_type, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'mobile', ?)`,
      customerId,
      companyId,
      input.firstName || "Lead",
      input.lastName ?? "",
      phone,
      email,
      input.address1 ?? null,
      input.city ?? null,
      input.state ?? null,
      input.postalCode ?? null,
      now,
    );
  }
  const connectorRow = one<{ assignment: string; default_assignee: string | null }>(deps.db, `SELECT assignment, default_assignee FROM lead_connectors WHERE company_id = ? AND kind = ?`, companyId, connector);
  let assignee = connectorRow?.default_assignee ?? null;
  if (connectorRow?.assignment === "round_robin") {
    const staff = many<{ id: string }>(deps.db, `SELECT id FROM users WHERE company_id = ? AND active = 1 AND role IN ('owner','dispatcher') ORDER BY name`, companyId);
    if (staff.length) {
      const count = one<{ n: number }>(deps.db, `SELECT COUNT(*) AS n FROM leads WHERE company_id = ?`, companyId)?.n ?? 0;
      assignee = staff[count % staff.length].id;
    }
  }
  const number = nextLeadNumber(deps.db, companyId);
  const leadId = id("lead");
  run(
    deps.db,
    `INSERT INTO leads (
      id, company_id, number, customer_id, first_name, last_name, phone, email, address1, city, state, postal_code,
      source, notes, status, value, assignee_user_id, archived, external_id, created_at, updated_at, last_activity_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New Lead', ?, ?, 0, ?, ?, ?, ?)`,
    leadId,
    companyId,
    number,
    customerId,
    input.firstName || "Lead",
    input.lastName ?? "",
    phone,
    email,
    input.address1 ?? null,
    input.city ?? null,
    input.state ?? null,
    input.postalCode ?? null,
    input.source ?? connector,
    input.notes ?? null,
    input.value ?? 0,
    assignee,
    input.externalId ?? null,
    now,
    now,
    now,
  );
  run(deps.db, `UPDATE lead_connectors SET last_received_at = ?, last_error = NULL WHERE company_id = ? AND kind = ?`, now, companyId, connector);
  const office = many<{ id: string }>(deps.db, `SELECT id FROM users WHERE company_id = ? AND role IN ('owner','dispatcher') AND active = 1`, companyId);
  for (const person of office) {
    run(
      deps.db,
      `INSERT INTO staff_notifications (id, company_id, user_id, lead_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      id("note"),
      companyId,
      person.id,
      leadId,
      `New lead ${number} from ${input.source ?? connector}. This notice stays inside the office.`,
      now,
    );
  }
  // GB-7: the AI rep answers brand-new leads right away when the company has it on (demo / Phase 2 only).
  void startAiConversation(deps, companyId, leadId).catch((error: unknown) => {
    console.error("AI rep start failed", error instanceof Error ? error.message : error);
  });
  return { leadId, deduped: false };
}

function nextLeadNumber(db: DB, companyId: string): string {
  run(db, `INSERT INTO counters (company_id, name, value) VALUES (?, 'lead', 1000) ON CONFLICT(company_id, name) DO NOTHING`, companyId);
  run(db, `UPDATE counters SET value = value + 1 WHERE company_id = ? AND name = 'lead'`, companyId);
  const row = one<{ value: number }>(db, `SELECT value FROM counters WHERE company_id = ? AND name = 'lead'`, companyId);
  return `LD-${row?.value ?? 1001}`;
}

export function signBody(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

export function verifySignature(secret: string, body: string, signature: string | undefined): boolean {
  if (!signature) return false;
  const expected = signBody(secret, body);
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function connectorOrThrow(db: DB, companyId: string, kind: string) {
  ensureLeadSetup(db, companyId);
  const row = one<{ enabled: number; secret: string }>(db, `SELECT enabled, secret FROM lead_connectors WHERE company_id = ? AND kind = ?`, companyId, kind);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Connector not found.");
  if (!row.enabled) throw new ApiError(403, "CONNECTOR_OFF", "This lead connector is off.");
  return row;
}

export function listLeads(db: DB, user: SessionUser) {
  ensureLeadSetup(db, user.companyId);
  const ai = aiStatusByLead(db, user.companyId);
  return many<Record<string, unknown>>(
    db,
    `SELECT l.*, u.name AS assignee_name FROM leads l LEFT JOIN users u ON u.id = l.assignee_user_id WHERE l.company_id = ? ORDER BY l.created_at DESC`,
    user.companyId,
  ).map((row) => {
    const lead = presentLead(row);
    return { ...lead, ai: ai.get(lead.id) ?? null };
  });
}

export function updateLeadStage(db: DB, user: SessionUser, leadId: string, status: string) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can move pipeline cards.");
  const lead = one(db, `SELECT id FROM leads WHERE id = ? AND company_id = ?`, leadId, user.companyId);
  if (!lead) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  const now = new Date().toISOString();
  run(db, `UPDATE leads SET status = ?, last_activity_at = ?, updated_at = ? WHERE id = ?`, status, now, now, leadId);
  return presentLead(one<Record<string, unknown>>(db, `SELECT * FROM leads WHERE id = ?`, leadId) as Record<string, unknown>);
}

function presentLead(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    number: String(row.number),
    firstName: String(row.first_name),
    lastName: String(row.last_name ?? ""),
    phone: row.phone ? String(row.phone) : null,
    email: row.email ? String(row.email) : null,
    address1: row.address1 ? String(row.address1) : null,
    city: row.city ? String(row.city) : null,
    source: row.source ? String(row.source) : null,
    notes: row.notes ? String(row.notes) : null,
    status: String(row.status),
    value: Number(row.value ?? 0),
    assigneeUserId: row.assignee_user_id ? String(row.assignee_user_id) : null,
    assigneeName: row.assignee_name ? String(row.assignee_name) : null,
    archived: Boolean(row.archived),
    createdAt: String(row.created_at),
    lastActivityAt: String(row.last_activity_at),
  };
}

export function listAutomations(db: DB, companyId: string) {
  ensureLeadSetup(db, companyId);
  return many<Record<string, unknown>>(db, `SELECT * FROM pipeline_automations WHERE company_id = ? ORDER BY board, name`, companyId).map((row) => ({
    id: String(row.id),
    board: String(row.board),
    name: String(row.name),
    type: String(row.type),
    triggerStage: String(row.trigger_stage),
    triggerDays: Number(row.trigger_days),
    actionStatus: row.action_status ? String(row.action_status) : null,
    actionMessage: row.action_message ? String(row.action_message) : "",
    enabled: Boolean(row.enabled),
  }));
}

export function setAutomation(db: DB, user: SessionUser, automationId: string, enabled: boolean) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can edit automations.");
  run(db, `UPDATE pipeline_automations SET enabled = ? WHERE id = ? AND company_id = ?`, enabled ? 1 : 0, automationId, user.companyId);
  return listAutomations(db, user.companyId);
}

/** Enabled automations queue office outbox rows. They never call GoHighLevel directly. */
export async function runDueAutomations(deps: AppDeps, companyId: string): Promise<number> {
  ensureLeadSetup(deps.db, companyId);
  const rows = many<{ id: string; type: string; action_message: string; action_status: string | null; trigger_stage: string }>(
    deps.db,
    `SELECT id, type, action_message, action_status, trigger_stage FROM pipeline_automations WHERE company_id = ? AND enabled = 1 AND board = 'leads'`,
    companyId,
  );
  let queued = 0;
  for (const row of rows) {
    if (row.type !== "send_and_update" || !row.action_message) continue;
    const leads = many<{ id: string; phone: string | null }>(deps.db, `SELECT id, phone FROM leads WHERE company_id = ? AND status = ? AND archived = 0`, companyId, row.trigger_stage);
    for (const lead of leads) {
      await recordCustomerSend(deps, {
        companyId,
        estimateId: null,
        channel: "text",
        to: lead.phone,
        subject: null,
        body: `${row.action_message}\n\nReply STOP to opt out`,
        html: null,
        attachmentName: null,
        actorId: null,
        reason: "Automation queued. Outbound stays blocked unless the company turns on a direct send.",
      });
      if (row.action_status) run(deps.db, `UPDATE leads SET status = ?, updated_at = ? WHERE id = ?`, row.action_status, deps.now().toISOString(), lead.id);
      queued += 1;
    }
  }
  return queued;
}

export function listConnectors(db: DB, companyId: string) {
  ensureLeadSetup(db, companyId);
  return many<{ kind: string; enabled: number; secret: string; assignment: string; last_received_at: string | null; last_error: string | null }>(
    db,
    `SELECT kind, enabled, secret, assignment, last_received_at, last_error FROM lead_connectors WHERE company_id = ? ORDER BY kind`,
    companyId,
  ).map((row) => ({
    kind: row.kind,
    enabled: Boolean(row.enabled),
    secretMasked: `${row.secret.slice(0, 4)}…${row.secret.slice(-4)}`,
    assignment: row.assignment,
    lastReceivedAt: row.last_received_at,
    lastError: row.last_error,
    webhookPath: row.kind === "gohighlevel" ? `/webhooks/ghl-leads/${companyId}` : row.kind === "webhook" ? `/webhooks/leads/${companyId}` : `/intake/email/${companyId}`,
  }));
}

export function setConnector(db: DB, user: SessionUser, kind: string, input: Record<string, unknown>) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can edit connectors.");
  ensureLeadSetup(db, user.companyId);
  if (input.enabled !== undefined) run(db, `UPDATE lead_connectors SET enabled = ? WHERE company_id = ? AND kind = ?`, input.enabled ? 1 : 0, user.companyId, kind);
  if (input.assignment === "round_robin" || input.assignment === "default") {
    run(db, `UPDATE lead_connectors SET assignment = ?, default_assignee = ? WHERE company_id = ? AND kind = ?`, input.assignment, input.defaultAssignee ? String(input.defaultAssignee) : null, user.companyId, kind);
  }
  if (input.regenerate) run(db, `UPDATE lead_connectors SET secret = ? WHERE company_id = ? AND kind = ?`, id("sec").replace(/_/g, ""), user.companyId, kind);
  return listConnectors(db, user.companyId);
}

export function parseLeadEmail(raw: string): LeadInput & { leadIdExternal?: string } {
  const angi = /angi|homeadvisor/i.test(raw);
  const lsa = /local services|google ads|lsa/i.test(raw);
  const name = matchField(raw, angi ? ["Name"] : lsa ? ["Customer", "Name"] : ["Name", "Customer"]);
  const phone = matchField(raw, ["Phone", "Phone number"]);
  const city = matchField(raw, ["City"]);
  const service = matchField(raw, ["Service", "Job type", "Service type"]);
  const external = matchField(raw, ["Lead ID", "Lead id"]);
  const [firstName, ...rest] = (name || "Sample Lead").split(/\s+/);
  return {
    firstName,
    lastName: rest.join(" "),
    phone,
    city,
    notes: service,
    source: angi ? "Angi" : lsa ? "Google Local Services" : "Email",
    externalId: external,
  };
}

function matchField(raw: string, labels: string[]): string | null {
  for (const label of labels) {
    const found = raw.match(new RegExp(`${label}\\s*[:\\-]\\s*(.+)`, "i"));
    if (found) return found[1].trim();
  }
  return null;
}

export function recordIntake(db: DB, companyId: string, connector: string, payload: string, error: string | null, leadId: string | null): void {
  run(
    db,
    `INSERT INTO intake_events (id, company_id, connector, payload, error, lead_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id("in"),
    companyId,
    connector,
    payload,
    error,
    leadId,
    new Date().toISOString(),
  );
  if (error) run(db, `UPDATE lead_connectors SET last_error = ? WHERE company_id = ? AND kind = ?`, error, companyId, connector);
}

export function listIntake(db: DB, companyId: string) {
  return many<Record<string, unknown>>(db, `SELECT id, connector, error, lead_id, created_at FROM intake_events WHERE company_id = ? ORDER BY created_at DESC LIMIT 20`, companyId).map((row) => ({
    id: String(row.id),
    connector: String(row.connector),
    error: row.error ? String(row.error) : null,
    leadId: row.lead_id ? String(row.lead_id) : null,
    createdAt: String(row.created_at),
  }));
}

export function listSources(db: DB, companyId: string) {
  ensureLeadSetup(db, companyId);
  return many<{ id: string; name: string }>(db, `SELECT id, name FROM lead_sources WHERE company_id = ? ORDER BY name`, companyId);
}

export async function pollGhlReadonly(deps: AppDeps, user: SessionUser): Promise<{ imported: number; note: string }> {
  const row = connectorOrThrow(deps.db, user.companyId, "gohighlevel");
  if (!row.enabled) throw new ApiError(403, "CONNECTOR_OFF", "GoHighLevel lead intake is off.");
  // Read-only on purpose: this does not update opportunities, contacts, or stages in GoHighLevel.
  return { imported: 0, note: "Poll did not write to GoHighLevel. New contacts still arrive through the webhook." };
}
