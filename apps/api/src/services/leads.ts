import { syncCustomerSmsOptOut } from "../smsOptOut";
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { canDispatch, leadCompleteness, normalizePhone } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { IMAGE_TYPES } from "./jobs";
import { recordCustomerSend } from "./office";
import { applyConsentCapture, findCustomerForSend, parseConsentFields, requireAutomationConsent } from "./consentRecords";
import { aiStatusByLead, startAiConversation } from "./ai/rep";
import { assertPipelineStage } from "./pipelineStages";
import { classifyService, cleanServiceType } from "./serviceTypes";
import { companyServiceTypes } from "./tradeConfig";
import type { AppDeps, SessionUser } from "./types";
import { emitWebhookEvent } from "./outboundWebhooks";

export { ESTIMATE_STAGES, JOB_STAGES, LEAD_STAGES, assertPipelineStage, pausePipelineMove } from "./pipelineStages";

const DEFAULT_AUTOMATIONS = [
  { board: "leads", name: "New lead follow-up", type: "send_and_update", triggerStage: "New Lead", days: 0, actionStatus: "Second Contact", message: "Hi {Customer First Name}, thanks for contacting {Company Name}." },
  { board: "leads", name: "First contact", type: "send_and_update", triggerStage: "First Contact", days: 1, actionStatus: "Second Contact", message: "Hi {Customer First Name}, checking in from {Company Name}." },
  { board: "leads", name: "Second contact", type: "send_and_update", triggerStage: "Second Contact", days: 3, actionStatus: "Third Contact", message: "Hi {Customer First Name}, still happy to look at the floor." },
  { board: "leads", name: "Third contact lost", type: "update_status", triggerStage: "Third Contact", days: 30, actionStatus: "Lost", message: "" },
  { board: "leads", name: "Won archive", type: "archive", triggerStage: "Won", days: 7, actionStatus: "Won", message: "" },
  { board: "leads", name: "Lost archive", type: "archive", triggerStage: "Lost", days: 7, actionStatus: "Lost", message: "" },
];

const CONNECTORS = ["gohighlevel", "webhook", "email"] as const;

/** Starting list for every company. Companies edit it under Settings > Lead sources. */
export const DEFAULT_SOURCES = ["Office", "Website", "Google Local Services", "Angi", "Facebook", "Referral", "Repeat customer", "Phone call", "GoHighLevel", "ChatGPT Ads", "Webhook"];

/** Any source name that arrives on a lead (webhook, GHL, AI rep) joins the picker list so reports and pickers agree. */
export function rememberSource(db: DB, companyId: string, name: string | null | undefined): void {
  const clean = String(name ?? "").trim().slice(0, 60);
  if (!clean) return;
  if (one(db, `SELECT id FROM lead_sources WHERE company_id = ? AND lower(name) = lower(?)`, companyId, clean)) return;
  const position = (one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) + 1 AS n FROM lead_sources WHERE company_id = ?`, companyId)?.n ?? 1) as number;
  run(db, `INSERT INTO lead_sources (id, company_id, name, position) VALUES (?, ?, ?, ?)`, id("src"), companyId, clean, position);
}

const leadSetupReady = new WeakMap<DB, Set<string>>();

export function ensureLeadSetup(db: DB, companyId: string): void {
  const ready = leadSetupReady.get(db) ?? new Set<string>();
  if (ready.has(companyId)) return;
  leadSetupReady.set(db, ready);
  for (const source of DEFAULT_SOURCES) {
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
  ready.add(companyId);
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
  ghlContactId?: string | null;
  value?: number | null;
  smsConsent?: unknown;
  callConsent?: unknown;
  emailConsent?: unknown;
  consentDisclosure?: unknown;
  consentVersion?: unknown;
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
  const ghlContactId = input.ghlContactId?.trim() || null;
  const existingByGhl = ghlContactId
    ? one<{ id: string }>(deps.db, `SELECT id FROM customers WHERE company_id = ? AND ghl_contact_id = ?`, companyId, ghlContactId)
    : undefined;
  const existingCustomer = existingByGhl ?? (phone || email
    ? one<{ id: string }>(
        deps.db,
        `SELECT id FROM customers WHERE company_id = ? AND ((? IS NOT NULL AND phone = ?) OR (? IS NOT NULL AND lower(email) = ?)) LIMIT 1`,
        companyId,
        phone,
        phone,
        email,
        email,
      )
    : undefined);
  const existingLead = phone || email
    ? one<{ id: string; customer_id: string | null }>(
        deps.db,
        `SELECT id, customer_id FROM leads WHERE company_id = ? AND archived = 0 AND ((? IS NOT NULL AND phone = ?) OR (? IS NOT NULL AND lower(email) = ?)) LIMIT 1`,
        companyId,
        phone,
        phone,
        email,
        email,
      )
    : undefined;
  if (existingLead) {
    run(deps.db, `UPDATE leads SET notes = COALESCE(?, notes), source = COALESCE(?, source), last_activity_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`, input.notes ?? null, input.source ?? null, now, now, existingLead.id, companyId);
    if (ghlContactId && existingLead.customer_id) linkGhlContactId(deps.db, companyId, existingLead.customer_id, ghlContactId, now);
    return { leadId: existingLead.id, deduped: true };
  }
  const customerId = existingCustomer?.id ?? id("cus");
  if (existingCustomer) {
    syncCustomerSmsOptOut(deps.db, companyId, existingCustomer.id);
  }
  if (!existingCustomer) {
    run(
      deps.db,
      `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, phone_type, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'mobile', ?)`,
      customerId,
      companyId,
      ghlContactId,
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
  } else if (ghlContactId) {
    linkGhlContactId(deps.db, companyId, customerId, ghlContactId, now);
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
  rememberSource(deps.db, companyId, input.source ?? connector);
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
  emitWebhookEvent(deps.db, companyId, "lead.created", { kind: "lead", id: leadId });
  applyConsentCapture(deps.db, companyId, parseConsentFields(input as unknown as Record<string, unknown>), {
    source: connector,
    customerId,
    leadId,
    phone,
    email,
  }, now);
  return { leadId, deduped: false };
}

/** Save a GoHighLevel contact id on the customer when the row is still unlinked and no other customer owns that id. */
function linkGhlContactId(db: DB, companyId: string, customerId: string, ghlContactId: string, now: string): void {
  const owner = one<{ id: string }>(db, `SELECT id FROM customers WHERE company_id = ? AND ghl_contact_id = ?`, companyId, ghlContactId);
  if (owner && owner.id !== customerId) return;
  run(
    db,
    `UPDATE customers SET ghl_contact_id = ?, updated_at = ? WHERE id = ? AND company_id = ? AND (ghl_contact_id IS NULL OR ghl_contact_id = '')`,
    ghlContactId,
    now,
    customerId,
    companyId,
  );
}

export function nextLeadNumber(db: DB, companyId: string): string {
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

/** Constant-time compare of a shared connector secret (headers or ?token=). Different lengths never match. */
export function verifySharedSecret(secret: string, provided: string | null | undefined): boolean {
  if (!provided) return false;
  const a = Buffer.from(secret);
  const b = Buffer.from(String(provided));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * GoHighLevel lead webhook auth. HMAC `x-lead-signature` still works. Standard GHL workflow posts cannot
 * sign the body, so the same connector secret is also accepted as X-Lead-Secret, X-Webhook-Secret,
 * Authorization: Bearer, or ?token=.
 */
export function verifyGhlLeadAuth(
  secret: string,
  raw: string,
  input: { signature?: string; leadSecret?: string; webhookSecret?: string; authorization?: string; token?: string },
): boolean {
  if (verifySignature(secret, raw, input.signature)) return true;
  const bearer = input.authorization?.match(/^Bearer\s+(\S+)/i)?.[1];
  return [input.leadSecret, input.webhookSecret, bearer, input.token].some((value) => verifySharedSecret(secret, value));
}

export function connectorOrThrow(db: DB, companyId: string, kind: string) {
  const company = one<{ status: string }>(db, `SELECT status FROM companies WHERE id = ?`, companyId);
  if (!company) throw new ApiError(404, "NOT_FOUND", "Company not found.");
  if (company.status === "closed") throw new ApiError(410, "COMPANY_CLOSED", "That company is closed.");
  ensureLeadSetup(db, companyId);
  const row = one<{ enabled: number; secret: string }>(db, `SELECT enabled, secret FROM lead_connectors WHERE company_id = ? AND kind = ?`, companyId, kind);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Connector not found.");
  if (!row.enabled) throw new ApiError(403, "CONNECTOR_OFF", "This lead connector is off.");
  return row;
}

/** Office-created lead. Does not text, email, or start the AI rep. Lands in New Lead. */
export function createLead(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can create leads.");
  ensureLeadSetup(deps.db, user.companyId);
  const now = deps.now().toISOString();
  const existingId = typeof input.customerId === "string" ? input.customerId.trim() : "";
  const existing = existingId
    ? one<{
        id: string;
        first_name: string;
        last_name: string;
        phone: string | null;
        email: string | null;
        address1: string | null;
        city: string | null;
        state: string | null;
        postal_code: string | null;
      }>(
        deps.db,
        `SELECT id, first_name, last_name, phone, email, address1, city, state, postal_code FROM customers WHERE id = ? AND company_id = ?`,
        existingId,
        user.companyId,
      )
    : undefined;
  if (existingId && !existing) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
  const first = (existing?.first_name || String(input.firstName ?? "")).trim();
  if (!first) throw new ApiError(400, "NAME_REQUIRED", "Customer first name is required.");
  const last = (existing?.last_name || String(input.lastName ?? "")).trim();
  const phone = existing?.phone ?? (typeof input.phone === "string" ? normalizePhone(input.phone) : null);
  const email = existing?.email ?? (typeof input.email === "string" && input.email.trim() ? input.email.trim().toLowerCase() : null);
  const address1 = existing?.address1 ?? (typeof input.address1 === "string" && input.address1.trim() ? input.address1.trim() : null);
  const city = existing?.city ?? (typeof input.city === "string" && input.city.trim() ? input.city.trim() : null);
  const state = existing?.state ?? (typeof input.state === "string" && input.state.trim() ? input.state.trim() : null);
  const postal = existing?.postal_code ?? (typeof input.postalCode === "string" && input.postalCode.trim() ? input.postalCode.trim() : null);
  const source = resolveSourceName(deps.db, user.companyId, input.source ?? input.leadSource) ?? "Office";
  const notes = typeof input.notes === "string" && input.notes.trim() ? input.notes.trim().slice(0, 2000) : null;
  const serviceType = leadServiceType(input.serviceType ?? input.projectType, companyServiceTypes(deps.db, user.companyId));
  const value = Number(input.value);
  const customerId = existing?.id ?? id("cus");
  const leadId = id("lead");
  if (!existing) {
    run(
      deps.db,
      `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, phone_type, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'mobile', ?)`,
      customerId,
      user.companyId,
      first,
      last,
      phone,
      email,
      address1,
      city,
      state,
      postal,
      now,
    );
  }
  const number = nextLeadNumber(deps.db, user.companyId);
  let assignee: string | null = user.id;
  if (input.assigneeUserId !== undefined) {
    assignee = input.assigneeUserId ? String(input.assigneeUserId) : null;
    if (assignee && !one(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ?`, assignee, user.companyId)) {
      throw new ApiError(400, "BAD_USER", "That team member isn't on this company.");
    }
  }
  const tags = serializeLeadTags(input.tags);
  run(
    deps.db,
    `INSERT INTO leads (
      id, company_id, number, customer_id, first_name, last_name, phone, email, address1, city, state, postal_code,
      source, notes, status, value, assignee_user_id, tags, archived, external_id, created_at, updated_at, last_activity_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New Lead', ?, ?, ?, 0, NULL, ?, ?, ?)`,
    leadId,
    user.companyId,
    number,
    customerId,
    first,
    last,
    phone,
    email,
    address1,
    city,
    state,
    postal,
    source,
    notes,
    Number.isFinite(value) && value > 0 ? value : 0,
    assignee,
    tags,
    now,
    now,
    now,
  );
  rememberSource(deps.db, user.companyId, source);
  if (serviceType) run(deps.db, `UPDATE leads SET service_type = ? WHERE id = ? AND company_id = ?`, serviceType, leadId, user.companyId);
  emitWebhookEvent(deps.db, user.companyId, "lead.created", { kind: "lead", id: leadId });
  applyConsentCapture(deps.db, user.companyId, parseConsentFields(input), {
    source: "office_lead",
    actorId: user.id,
    customerId,
    leadId,
    phone,
    email,
  }, now);
  const lead = one<Record<string, unknown>>(
    deps.db,
    `SELECT l.*, u.name AS assignee_name FROM leads l LEFT JOIN users u ON u.id = l.assignee_user_id WHERE l.id = ?`,
    leadId,
  );
  return presentLead(lead as Record<string, unknown>);
}

export function listLeads(db: DB, user: SessionUser, now = Date.now()) {
  ensureLeadSetup(db, user.companyId);
  const ai = aiStatusByLead(db, user.companyId);
  return many<Record<string, unknown>>(
    db,
    `SELECT l.*, u.name AS assignee_name,
            (SELECT count(*) FROM lead_attachments a WHERE a.lead_id = l.id) AS attachment_count
       FROM leads l LEFT JOIN users u ON u.id = l.assignee_user_id
      WHERE l.company_id = ?${canDispatch(user.role) ? "" : " AND l.assignee_user_id = ?"} ORDER BY l.created_at DESC`,
    // Crew only see leads assigned to them.
    ...(canDispatch(user.role) ? [user.companyId] : [user.companyId, user.id]),
  ).map((row) => {
    const lead = presentLead(row, now);
    return { ...lead, ai: ai.get(lead.id) ?? null };
  });
}

/** Won and Lost leads leave the board this long after their last stage change or activity (still in the archive). */
export const CLOSED_LEAD_ARCHIVE_DAYS = 60;
const CLOSED_LEAD_STAGES = new Set(["Won", "Lost"]);

function isAutoArchived(status: string, lastActivityAt: string | null | undefined, now = Date.now()): boolean {
  if (!CLOSED_LEAD_STAGES.has(status)) return false;
  const at = Date.parse(String(lastActivityAt ?? ""));
  return Number.isFinite(at) && now - at > CLOSED_LEAD_ARCHIVE_DAYS * 86_400_000;
}

/**
 * Archive or unarchive one lead by hand. Nothing is deleted. Unarchiving an old Won/Lost lead
 * counts as activity, so it stays on the board for another 60 days instead of dropping right back.
 */
export function updateLeadArchive(db: DB, user: SessionUser, leadId: string, archived: boolean) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can archive leads.");
  const lead = one<{ id: string; status: string; last_activity_at: string | null }>(db, `SELECT id, status, last_activity_at FROM leads WHERE id = ? AND company_id = ?`, leadId, user.companyId);
  if (!lead) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  const now = new Date().toISOString();
  if (archived) run(db, `UPDATE leads SET archived = 1, updated_at = ? WHERE id = ? AND company_id = ?`, now, leadId, user.companyId);
  else if (isAutoArchived(lead.status, lead.last_activity_at)) run(db, `UPDATE leads SET archived = 0, last_activity_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`, now, now, leadId, user.companyId);
  else run(db, `UPDATE leads SET archived = 0, updated_at = ? WHERE id = ? AND company_id = ?`, now, leadId, user.companyId);
  return loadPresentLead(db, leadId);
}

export function updateLeadStage(db: DB, user: SessionUser, leadId: string, status: string) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can move pipeline cards.");
  const stage = assertPipelineStage("leads", status);
  const lead = one(db, `SELECT id FROM leads WHERE id = ? AND company_id = ?`, leadId, user.companyId);
  if (!lead) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  const now = new Date().toISOString();
  // Moving a card is activity and brings an archived lead back onto the board.
  run(db, `UPDATE leads SET status = ?, archived = 0, last_activity_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`, stage, now, now, leadId, user.companyId);
  return loadPresentLead(db, leadId);
}


function parseLeadTags(value: unknown): string[] {
  const list = (Array.isArray(value) ? value : String(value ?? "").split(","))
    .map((tag) => String(tag).trim())
    .filter(Boolean)
    .map((tag) => tag.slice(0, 40));
  return [...new Set(list)].slice(0, 20);
}

function serializeLeadTags(value: unknown): string | null {
  const tags = parseLeadTags(value);
  return tags.length ? tags.join(", ") : null;
}

function leadPresentQuery(leadId: string) {
  return [
    `SELECT l.*, u.name AS assignee_name,
            (SELECT count(*) FROM lead_attachments a WHERE a.lead_id = l.id) AS attachment_count
       FROM leads l LEFT JOIN users u ON u.id = l.assignee_user_id WHERE l.id = ?`,
    leadId,
  ] as const;
}

function loadPresentLead(db: DB, leadId: string) {
  const row = one<Record<string, unknown>>(db, leadPresentQuery(leadId)[0], leadId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  return presentLead(row);
}

export function getVisibleLead(db: DB, user: SessionUser, leadId: string) {
  const row = one<Record<string, unknown>>(
    db,
    `SELECT l.*, u.name AS assignee_name,
            (SELECT count(*) FROM lead_attachments a WHERE a.lead_id = l.id) AS attachment_count
       FROM leads l LEFT JOIN users u ON u.id = l.assignee_user_id WHERE l.id = ? AND l.company_id = ?`,
    leadId,
    user.companyId,
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  if (!canDispatch(user.role) && String(row.assignee_user_id ?? "") !== user.id) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  return presentLead(row);
}

/** Pipeline Phase 1: red (no phone) / yellow (missing name, address or project) / green (ready to book). */
function presentCompleteness(row: Record<string, unknown>) {
  const text = (key: string) => (row[key] === null || row[key] === undefined ? null : String(row[key]));
  const result = leadCompleteness({
    firstName: text("first_name"),
    lastName: text("last_name"),
    phone: text("phone"),
    email: text("email"),
    address1: text("address1"),
    city: text("city"),
    postalCode: text("postal_code"),
    serviceType: text("service_type"),
    notes: text("notes"),
  });
  return { completeness: result.completeness, missingFields: result.missingFields, missing_fields: result.missingFields };
}

/** Free text from a form or the office ("garage epoxy") lands on one of the report service types. */
export function leadServiceType(value: unknown, serviceTypes?: readonly string[]): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  return cleanServiceType(text, serviceTypes) ?? classifyService(text, serviceTypes);
}

function presentLead(row: Record<string, unknown>, now = Date.now()) {
  return {
    id: String(row.id),
    number: String(row.number),
    firstName: String(row.first_name),
    lastName: String(row.last_name ?? ""),
    phone: row.phone ? String(row.phone) : null,
    email: row.email ? String(row.email) : null,
    address1: row.address1 ? String(row.address1) : null,
    city: row.city ? String(row.city) : null,
    state: row.state ? String(row.state) : null,
    postalCode: row.postal_code ? String(row.postal_code) : null,
    source: row.source ? String(row.source) : null,
    notes: row.notes ? String(row.notes) : null,
    serviceType: row.service_type ? String(row.service_type) : null,
    ...presentCompleteness(row),
    status: String(row.status),
    value: Number(row.value ?? 0),
    assigneeUserId: row.assignee_user_id ? String(row.assignee_user_id) : null,
    assigneeName: row.assignee_name ? String(row.assignee_name) : null,
    tags: parseLeadTags(row.tags),
    attachmentCount: Number(row.attachment_count ?? 0),
    // archived = off the board: archived by hand, or Won/Lost with no activity for 60 days (a date rule; data stays).
    archived: Boolean(row.archived) || isAutoArchived(String(row.status), row.last_activity_at as string | null, now),
    archivedReason: row.archived ? "manual" : isAutoArchived(String(row.status), row.last_activity_at as string | null, now) ? "older_than_60_days" : null,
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
  if (!one(db, `SELECT id FROM pipeline_automations WHERE id = ? AND company_id = ?`, automationId, user.companyId)) throw new ApiError(404, "NOT_FOUND", "Automation not found.");
  if (enabled) requireAutomationConsent(db, user.companyId);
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
    const leads = many<{ id: string; phone: string | null; email: string | null; customer_id: string | null }>(deps.db, `SELECT id, phone, email, customer_id FROM leads WHERE company_id = ? AND status = ? AND archived = 0`, companyId, row.trigger_stage);
    for (const lead of leads) {
      const customer = findCustomerForSend(deps.db, companyId, { customerId: lead.customer_id, to: lead.phone, channel: "text" })
        ?? findCustomerForSend(deps.db, companyId, { customerId: lead.customer_id, to: lead.email, channel: "email" });
      if (customer?.sms_opted_out) continue;
      await recordCustomerSend(deps, {
        companyId,
        estimateId: null,
        customerId: customer?.id ?? lead.customer_id,
        channel: "text",
        to: lead.phone,
        subject: null,
        body: `${row.action_message}\n\nReply STOP to opt out`,
        html: null,
        attachmentName: null,
        actorId: null,
        reason: "Automation queued. Outbound stays blocked unless the company turns on a direct send.",
      });
      if (row.action_status) run(deps.db, `UPDATE leads SET status = ?, updated_at = ? WHERE id = ? AND company_id = ?`, row.action_status, deps.now().toISOString(), lead.id, companyId);
      queued += 1;
    }
  }
  return queued;
}

export function listConnectors(db: DB, companyId: string, publicApiUrl?: string) {
  ensureLeadSetup(db, companyId);
  const base = (publicApiUrl ?? "").replace(/\/$/, "");
  return many<{ kind: string; enabled: number; secret: string; assignment: string; last_received_at: string | null; last_error: string | null }>(
    db,
    `SELECT kind, enabled, secret, assignment, last_received_at, last_error FROM lead_connectors WHERE company_id = ? ORDER BY kind`,
    companyId,
  ).map((row) => {
    const webhookPath = row.kind === "gohighlevel" ? `/webhooks/ghl-leads/${companyId}` : row.kind === "webhook" ? `/webhooks/leads/${companyId}` : `/intake/email/${companyId}`;
    return {
      kind: row.kind,
      enabled: Boolean(row.enabled),
      secretMasked: `${row.secret.slice(0, 4)}…${row.secret.slice(-4)}`,
      assignment: row.assignment,
      lastReceivedAt: row.last_received_at,
      lastError: row.last_error,
      webhookPath,
      webhookUrl: base ? `${base}${webhookPath}` : webhookPath,
      ...(row.kind === "gohighlevel"
        ? {
            authHint:
              "GoHighLevel workflows cannot sign the body. Paste this URL and send the connector secret as header X-Lead-Secret, X-Webhook-Secret, Authorization: Bearer <secret>, or ?token=<secret>. HMAC x-lead-signature still works.",
            tokenHeader: "X-Lead-Secret",
          }
        : {}),
    };
  });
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

/** New connector secret, returned once so the office can paste it into a GoHighLevel workflow. */
export function rotateConnectorSecret(db: DB, user: SessionUser, kind: string): { secret: string; connectors: ReturnType<typeof listConnectors> } {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can edit connectors.");
  ensureLeadSetup(db, user.companyId);
  if (!CONNECTORS.includes(kind as (typeof CONNECTORS)[number])) throw new ApiError(404, "NOT_FOUND", "Connector not found.");
  const secret = id("sec").replace(/_/g, "");
  run(db, `UPDATE lead_connectors SET secret = ? WHERE company_id = ? AND kind = ?`, secret, user.companyId, kind);
  return { secret, connectors: listConnectors(db, user.companyId) };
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

export function listSources(db: DB, companyId: string, includeArchived = false) {
  ensureLeadSetup(db, companyId);
  return many<{ id: string; name: string; archived: number; position: number }>(
    db,
    `SELECT id, name, archived, position FROM lead_sources WHERE company_id = ?${includeArchived ? "" : " AND archived = 0"} ORDER BY archived, position, name`,
    companyId,
  ).map((row) => ({ id: row.id, name: row.name, archived: Boolean(row.archived), position: row.position }));
}

/* GB-9 editable lead source list (Settings > Lead sources). Archiving keeps history; names stay on old records. */
function requireSourceAdmin(user: SessionUser) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can change lead sources.");
}

function cleanSourceName(value: unknown): string {
  const name = String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) throw new ApiError(400, "NAME_REQUIRED", "Enter a lead source name.");
  return name;
}

export function createSource(db: DB, user: SessionUser, input: Record<string, unknown>) {
  requireSourceAdmin(user);
  const name = cleanSourceName(input.name);
  const existing = one<{ id: string; archived: number }>(db, `SELECT id, archived FROM lead_sources WHERE company_id = ? AND lower(name) = lower(?)`, user.companyId, name);
  if (existing) {
    if (!existing.archived) throw new ApiError(409, "DUPLICATE", "That lead source already exists.");
    run(db, `UPDATE lead_sources SET archived = 0 WHERE id = ? AND company_id = ?`, existing.id, user.companyId);
    return listSources(db, user.companyId, true).find((item) => item.id === existing.id);
  }
  const position = (one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) + 1 AS n FROM lead_sources WHERE company_id = ?`, user.companyId)?.n ?? 1) as number;
  const sourceId = id("src");
  run(db, `INSERT INTO lead_sources (id, company_id, name, position) VALUES (?, ?, ?, ?)`, sourceId, user.companyId, name, position);
  return listSources(db, user.companyId, true).find((item) => item.id === sourceId);
}

export function updateSource(db: DB, user: SessionUser, sourceId: string, input: Record<string, unknown>) {
  requireSourceAdmin(user);
  const row = one<{ id: string; name: string }>(db, `SELECT id, name FROM lead_sources WHERE id = ? AND company_id = ?`, sourceId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Lead source not found.");
  if (input.name !== undefined) {
    const name = cleanSourceName(input.name);
    if (name !== row.name) {
      if (one(db, `SELECT id FROM lead_sources WHERE company_id = ? AND lower(name) = lower(?) AND id <> ?`, user.companyId, name, row.id)) throw new ApiError(409, "DUPLICATE", "That lead source already exists.");
      // Renaming carries over to every record that used the old name, so conversion reports stay together.
      run(db, `UPDATE lead_sources SET name = ? WHERE id = ? AND company_id = ?`, name, row.id, user.companyId);
      run(db, `UPDATE leads SET source = ? WHERE company_id = ? AND source = ?`, name, user.companyId, row.name);
      run(db, `UPDATE estimates SET lead_source = ? WHERE company_id = ? AND lead_source = ?`, name, user.companyId, row.name);
      run(db, `UPDATE jobs SET lead_source = ? WHERE company_id = ? AND lead_source = ?`, name, user.companyId, row.name);
    }
  }
  if (input.archived !== undefined) run(db, `UPDATE lead_sources SET archived = ? WHERE id = ? AND company_id = ?`, input.archived ? 1 : 0, row.id, user.companyId);
  if (input.position !== undefined && Number.isFinite(Number(input.position))) run(db, `UPDATE lead_sources SET position = ? WHERE id = ? AND company_id = ?`, Number(input.position), row.id, user.companyId);
  return listSources(db, user.companyId, true).find((item) => item.id === row.id);
}

/** Validate a picked source: must be on the company list (archived names are still accepted on old records). */
export function resolveSourceName(db: DB, companyId: string, value: unknown): string | null {
  if (value === null || value === "") return null;
  const name = String(value ?? "").trim();
  if (!name) return null;
  const row = one<{ name: string }>(db, `SELECT name FROM lead_sources WHERE company_id = ? AND lower(name) = lower(?)`, companyId, name);
  if (!row) throw new ApiError(400, "BAD_SOURCE", `"${name.slice(0, 40)}" isn't on your lead source list. Add it under Settings > Lead sources.`);
  return row.name;
}

export function updateLeadDetails(db: DB, user: SessionUser, leadId: string, input: Record<string, unknown>) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can edit leads.");
  const lead = one<{ id: string; source: string | null; assignee_user_id: string | null }>(db, `SELECT id, source, assignee_user_id FROM leads WHERE id = ? AND company_id = ?`, leadId, user.companyId);
  if (!lead) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  const source = input.source === undefined ? lead.source : resolveSourceName(db, user.companyId, input.source);
  let assignee = lead.assignee_user_id;
  if (input.assigneeUserId !== undefined) {
    assignee = input.assigneeUserId ? String(input.assigneeUserId) : null;
    if (assignee && !one(db, `SELECT id FROM users WHERE id = ? AND company_id = ?`, assignee, user.companyId)) throw new ApiError(400, "BAD_USER", "That team member isn't on this company.");
  }
  const now = new Date().toISOString();
  run(db, `UPDATE leads SET source = ?, assignee_user_id = ?, updated_at = ? WHERE id = ? AND company_id = ?`, source, assignee, now, lead.id, user.companyId);
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  const text = (key: string, column: string, max: number, required = false) => {
    if (input[key] === undefined) return;
    if (input[key] !== null && typeof input[key] !== "string") throw new ApiError(400, "BAD_FIELD", `${key} must be text.`);
    const value = String(input[key] ?? "").trim();
    if (required && !value) throw new ApiError(400, "BAD_FIELD", "First name is required.");
    if (value.length > max) throw new ApiError(400, "BAD_FIELD", `${key} is too long.`);
    sets.push(`${column} = ?`);
    values.push(value || (required ? value : null));
  };
  text("firstName", "first_name", 80, true);
  text("lastName", "last_name", 80);
  text("address1", "address1", 200);
  text("city", "city", 80);
  text("state", "state", 40);
  text("postalCode", "postal_code", 20);
  text("notes", "notes", 4000);
  if (input.email !== undefined) {
    const email = String(input.email ?? "").trim();
    if (email && (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) throw new ApiError(400, "BAD_EMAIL", "That email doesn't look right.");
    sets.push("email = ?");
    values.push(email || null);
  }
  if (input.phone !== undefined) {
    const raw = String(input.phone ?? "").trim();
    const phone = raw ? normalizePhone(raw) : null;
    if (raw && !phone) throw new ApiError(400, "BAD_PHONE", "That phone number doesn't look right.");
    sets.push("phone = ?");
    values.push(phone);
  }
  if (input.value !== undefined) {
    const value = Number(input.value ?? 0);
    if (!Number.isFinite(value) || value < 0 || value > 1_000_000) throw new ApiError(400, "BAD_VALUE", "Value must be between $0 and $1,000,000.");
    sets.push("value = ?");
    values.push(Math.round(value * 100) / 100);
  }
  if (input.tags !== undefined) {
    sets.push("tags = ?");
    values.push(serializeLeadTags(input.tags));
  }
  const serviceInput = input.serviceType !== undefined ? input.serviceType : input.projectType;
  if (serviceInput !== undefined) {
    sets.push("service_type = ?");
    values.push(leadServiceType(serviceInput, companyServiceTypes(db, user.companyId)));
  }
  if (sets.length) run(db, `UPDATE leads SET ${sets.join(", ")} WHERE id = ? AND company_id = ?`, ...values, lead.id, user.companyId);
  const customerId = one<{ customer_id: string | null }>(db, `SELECT customer_id FROM leads WHERE id = ?`, lead.id)?.customer_id ?? null;
  applyConsentCapture(db, user.companyId, parseConsentFields(input), {
    source: "office_lead_edit",
    actorId: user.id,
    customerId,
    leadId: lead.id,
    phone: typeof input.phone === "string" ? input.phone : null,
    email: typeof input.email === "string" ? input.email : null,
  }, now);
  return loadPresentLead(db, lead.id);
}


export function listLeadAttachments(db: DB, user: SessionUser, leadId: string) {
  getVisibleLead(db, user, leadId);
  return many<{ id: string; caption: string | null; content_type: string; taken_by: string | null; taken_by_name: string | null; created_at: string }>(
    db,
    `SELECT a.id, a.caption, a.content_type, a.taken_by, u.name AS taken_by_name, a.created_at
       FROM lead_attachments a LEFT JOIN users u ON u.id = a.taken_by
      WHERE a.lead_id = ? AND a.company_id = ? ORDER BY a.created_at`,
    leadId,
    user.companyId,
  ).map((row) => ({
    id: row.id,
    caption: row.caption,
    contentType: row.content_type,
    takenBy: row.taken_by,
    takenByName: row.taken_by_name,
    createdAt: row.created_at,
  }));
}

export function saveLeadAttachment(deps: AppDeps, user: SessionUser, leadId: string, input: { contentType?: unknown; dataBase64?: unknown; caption?: unknown }) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can add files to a lead.");
  const lead = getVisibleLead(deps.db, user, leadId);
  const contentType = String(input.contentType ?? "").toLowerCase();
  const ext = IMAGE_TYPES[contentType];
  if (!ext) throw new ApiError(400, "BAD_FILE", "Use a JPEG, PNG, WebP, or HEIC photo.");
  const bytes = Buffer.from(String(input.dataBase64 ?? "").replace(/^data:[^;]+;base64,/, ""), "base64");
  if (!bytes.length || bytes.length > 8_000_000) throw new ApiError(413, "FILE_TOO_LARGE", "Photos need to be under 8 MB.");
  const caption = String(input.caption ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || null;
  const photoId = id("lphoto");
  const dir = path.join(deps.uploadDir, user.companyId, "leads", lead.id);
  mkdirSync(dir, { recursive: true });
  const storagePath = path.join(dir, `${photoId}.${ext}`);
  writeFileSync(storagePath, bytes);
  const now = deps.now().toISOString();
  run(deps.db, `INSERT INTO lead_attachments (id, company_id, lead_id, caption, storage_path, content_type, taken_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, photoId, user.companyId, lead.id, caption, storagePath, contentType, user.id, now);
  run(deps.db, `UPDATE leads SET updated_at = ?, last_activity_at = ? WHERE id = ? AND company_id = ?`, now, now, lead.id, user.companyId);
  return { id: photoId, caption, contentType, createdAt: now };
}

export function readLeadAttachment(db: DB, user: SessionUser, attachmentId: string): { path: string; contentType: string } {
  const photo = one<{ storage_path: string; content_type: string; lead_id: string }>(db, `SELECT storage_path, content_type, lead_id FROM lead_attachments WHERE id = ? AND company_id = ?`, attachmentId, user.companyId);
  if (!photo) throw new ApiError(404, "NOT_FOUND", "Attachment not found.");
  getVisibleLead(db, user, photo.lead_id);
  return { path: photo.storage_path, contentType: photo.content_type };
}

export async function pollGhlReadonly(deps: AppDeps, user: SessionUser): Promise<{ imported: number; note: string }> {
  const row = connectorOrThrow(deps.db, user.companyId, "gohighlevel");
  if (!row.enabled) throw new ApiError(403, "CONNECTOR_OFF", "GoHighLevel lead intake is off.");
  // Read-only on purpose: this does not update opportunities, contacts, or stages in GoHighLevel.
  return { imported: 0, note: "Poll did not write to GoHighLevel. New contacts still arrive through the webhook." };
}

export type WonLeadSync = { leadId: string; created: boolean; previousStatus: string | null };

type WonLeadInput = {
  companyId: string;
  customerId: string | null;
  firstName: string;
  lastName: string;
  phone?: string | null;
  email?: string | null;
  address1?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  source?: string | null;
  value?: number;
  assigneeUserId?: string | null;
  note?: string | null;
  now: string;
};

type LeadRow = { id: string; status: string };

function findLeadForCustomer(db: DB, input: WonLeadInput): LeadRow | undefined {
  const prefer = `ORDER BY CASE status WHEN 'Won' THEN 0 ELSE 1 END, datetime(updated_at) DESC LIMIT 1`;
  if (input.customerId) {
    const row = one<LeadRow>(db, `SELECT id, status FROM leads WHERE company_id = ? AND customer_id = ? ${prefer}`, input.companyId, input.customerId);
    if (row) return row;
  }
  const phone = input.phone?.trim() || null;
  const normalized = normalizePhone(phone);
  if (phone || normalized) {
    const row = one<LeadRow>(
      db,
      `SELECT id, status FROM leads WHERE company_id = ? AND phone IS NOT NULL AND (phone = ? OR phone = ?) ${prefer}`,
      input.companyId,
      phone,
      normalized,
    );
    if (row) return row;
  }
  const email = input.email?.trim().toLowerCase() || null;
  if (email) {
    const row = one<LeadRow>(db, `SELECT id, status FROM leads WHERE company_id = ? AND lower(email) = ? ${prefer}`, input.companyId, email);
    if (row) return row;
  }
  const first = input.firstName.trim();
  const last = input.lastName.trim();
  const address = (input.address1 ?? "").trim();
  if (first && last && address) {
    return one<LeadRow>(
      db,
      `SELECT id, status FROM leads WHERE company_id = ? AND lower(first_name) = lower(?) AND lower(last_name) = lower(?) AND lower(coalesce(address1, '')) = lower(?) ${prefer}`,
      input.companyId,
      first,
      last,
      address,
    ) ?? undefined;
  }
  return undefined;
}

/**
 * When an estimate is marked won (or copied to a job), move or create the
 * matching pipeline lead so it shows in the Won column on the default board.
 * Does not text, email, or start the AI rep.
 */
export function syncLeadToWon(db: DB, input: WonLeadInput): WonLeadSync {
  ensureLeadSetup(db, input.companyId);
  const existing = findLeadForCustomer(db, input);
  const value = Number.isFinite(input.value) ? Math.max(0, Number(input.value)) : 0;
  if (existing) {
    run(
      db,
      `UPDATE leads SET status = 'Won', archived = 0, last_activity_at = ?, updated_at = ?,
        value = CASE WHEN ? > 0 THEN ? ELSE value END,
        customer_id = COALESCE(customer_id, ?),
        address1 = COALESCE(?, address1),
        city = COALESCE(?, city),
        state = COALESCE(?, state),
        postal_code = COALESCE(?, postal_code),
        notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes END
       WHERE id = ? AND company_id = ?`,
      input.now,
      input.now,
      value,
      value,
      input.customerId,
      input.address1?.trim() || null,
      input.city?.trim() || null,
      input.state?.trim() || null,
      input.postalCode?.trim() || null,
      input.note ?? null,
      existing.id, input.companyId,
    );
    return { leadId: existing.id, created: false, previousStatus: existing.status };
  }
  const leadId = id("lead");
  const number = nextLeadNumber(db, input.companyId);
  run(
    db,
    `INSERT INTO leads (
      id, company_id, number, customer_id, first_name, last_name, phone, email, address1, city, state, postal_code,
      source, notes, status, value, assignee_user_id, archived, external_id, created_at, updated_at, last_activity_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Won', ?, ?, 0, NULL, ?, ?, ?)`,
    leadId,
    input.companyId,
    number,
    input.customerId,
    input.firstName.trim() || "Customer",
    input.lastName.trim(),
    input.phone?.trim() || null,
    input.email?.trim().toLowerCase() || null,
    input.address1?.trim() || null,
    input.city?.trim() || null,
    input.state?.trim() || null,
    input.postalCode?.trim() || null,
    input.source ?? "Office",
    input.note ?? null,
    value,
    input.assigneeUserId ?? null,
    input.now,
    input.now,
    input.now,
  );
  rememberSource(db, input.companyId, input.source ?? "Office");
  return { leadId, created: true, previousStatus: null };
}

export function revertLeadWon(db: DB, companyId: string, leadId: string, previousStatus: string | null, created: boolean, now: string): void {
  const lead = one(db, `SELECT id FROM leads WHERE id = ? AND company_id = ?`, leadId, companyId);
  if (!lead) return;
  if (created) {
    run(db, `DELETE FROM staff_notifications WHERE lead_id = ? AND company_id = ?`, leadId, companyId);
    run(db, `DELETE FROM leads WHERE id = ? AND company_id = ?`, leadId, companyId);
    return;
  }
  run(db, `UPDATE leads SET status = ?, last_activity_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`, previousStatus || "New Lead", now, now, leadId, companyId);
}

/** For already-won estimates (including ones created before this sync existed). */
export function backfillWonLeads(db: DB, companyId: string, now: string): number {
  const rows = many<{
    id: string;
    number: string;
    assignee_user_id: string | null;
    lead_source: string | null;
    customer_id: string;
    first_name: string;
    last_name: string;
    phone: string | null;
    email: string | null;
    address1: string | null;
    city: string | null;
    state: string | null;
    postal_code: string | null;
    total: number;
  }>(
    db,
    `SELECT e.id, e.number, e.assignee_user_id, e.lead_source, c.id AS customer_id,
       c.first_name, c.last_name, c.phone, c.email, c.address1, c.city, c.state, c.postal_code,
       (SELECT COALESCE(SUM(l.unit_price * l.qty), 0) FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id WHERE o.estimate_id = e.id) AS total
     FROM estimates e JOIN customers c ON c.id = e.customer_id
     WHERE e.company_id = ? AND (e.pipeline_stage = 'Won Job' OR e.job_id IS NOT NULL)`,
    companyId,
  );
  for (const row of rows) {
    syncLeadToWon(db, {
      companyId,
      customerId: row.customer_id,
      firstName: row.first_name,
      lastName: row.last_name,
      phone: row.phone,
      email: row.email,
      address1: row.address1,
      city: row.city,
      state: row.state,
      postalCode: row.postal_code,
      source: row.lead_source,
      value: Number(row.total) || 0,
      assigneeUserId: row.assignee_user_id,
      note: `Won from estimate ${row.number}.`,
      now,
    });
  }
  return rows.length;
}
