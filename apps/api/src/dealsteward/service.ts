import { phoneOptedOut, SMS_LOG_BLOCK } from "../smsOptOut";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  BYO_LICENSE_ATTESTATION,
  DEAL_SIDES,
  DEAL_STAGES,
  DEADLINE_TYPES,
  PARTY_ROLES,
  deadlineWarnings,
  floridaDeadlines,
  isDealStage,
  isFloridaSmsWindow,
  mapIntakeToFields,
  nextFloridaSmsWindow,
  suggestFloridaAddenda,
  type DealSide,
  type DealStage,
  type DeadlineType,
  type FieldSpec,
  type PartyRole,
  canManageBrokerage,
  canSeeEveryDeal,
  checklistLabels,
  complianceTemplates,
  clientMessageTemplate,
  contactFollowUp,
  followUpDraft,
  normalizePhone,
  realtorRoleFor,
  SMS_OPT_OUT_FOOTER,
  STARTER_COMPLIANCE_TEMPLATES,
  STARTER_DEAL_CHECKLIST,
} from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "../services/errors";
import { ghlFor } from "../services/ghlConnect";
import type { AppDeps, SessionUser } from "../services/types";
import { extractFieldsWithModel, phraseListingCopy, tagPhotosWithVision } from "./ai";
import { isDealStewardDemoCompany } from "./demo";
import { resolveAgent } from "./access";
import { applyStagePlaybook, playbookDeadlineTypes, stageFileForDeal } from "./playbooks";
import { assertFileAllowsClose, fileReviewMap, queuePostCloseDrafts } from "./officeFeatures";
import { emitDealStewardEvent } from "./integrations";
import { parseAcroFormFields, renderApprovedPdf } from "./pdf";

type DealRow = {
  id: string;
  company_id: string;
  agent_id: string;
  side: DealSide;
  property_address: string;
  parcel_id: string | null;
  mls_number: string | null;
  stage: DealStage;
  purchase_price: number | null;
  effective_date: string | null;
  closing_date: string | null;
  beds?: number | null;
  baths?: number | null;
  status: string;
  lead_source?: string | null;
  binding_date?: string | null;
  created_at: string;
  updated_at: string;
};

type PartyRow = {
  id: string;
  deal_id: string;
  company_id: string;
  role: PartyRole;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  ghl_contact_id: string | null;
  sms_consent_status: string;
  sms_consent_source: string | null;
  sms_consent_at: string | null;
  sms_opted_out_at: string | null;
};

type DraftRow = {
  id: string;
  deal_id: string;
  company_id: string;
  template_id: string;
  version: number;
  extracted_fields_json: string;
  ai_warnings_json: string;
  rendered_pdf_url: string | null;
  storage_path: string | null;
  approval_status: string;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
};

type PackRow = {
  id: string;
  deal_id: string;
  company_id: string;
  property_facts_json: string;
  photos_json: string;
  photo_order_json: string;
  public_remarks: string | null;
  broker_remarks: string | null;
  feature_highlights_json: string;
  mls_field_map_json: string;
  kit_json?: string | null;
  approval_status: string;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
};

type SettingsRow = {
  company_id: string;
  ai_tone: string;
  ai_rules: string;
  a2p_status: string;
  a2p_brand: string | null;
  a2p_campaign: string | null;
  a2p_notes: string | null;
  sms_timezone: string | null;
  compliance_docs_json: string;
  updated_at: string;
  display_name: string | null;
  tagline: string | null;
  checklist_json: string | null;
  compliance_templates_json: string | null;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function jsonParse<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function assertOffice(user: SessionUser): void {
  if (!canManageBrokerage(user.role)) throw new ApiError(403, "FORBIDDEN", "Only a managing broker or transaction coordinator can change brokerage settings.");
}

function dealOrThrow(db: DB, user: SessionUser, dealId: string): DealRow {
  const deal = one<DealRow>(db, `SELECT * FROM deals WHERE id = ? AND company_id = ?`, dealId, user.companyId);
  if (!deal) throw new ApiError(404, "NOT_FOUND", "Deal not found.");
  if (!canSeeEveryDeal(user.role) && deal.agent_id !== user.id) throw new ApiError(404, "NOT_FOUND", "Deal not found.");
  return deal;
}

function audit(db: DB, user: SessionUser, action: string, detail: unknown, dealId: string | null, now: Date): void {
  run(
    db,
    `INSERT INTO deal_audit (id, company_id, deal_id, actor_id, action, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id("daud"),
    user.companyId,
    dealId,
    user.id,
    action,
    JSON.stringify(detail),
    now.toISOString(),
  );
}

function presentDeal(row: DealRow) {
  return {
    id: row.id,
    companyId: row.company_id,
    agentId: row.agent_id,
    side: row.side,
    propertyAddress: row.property_address,
    parcelId: row.parcel_id,
    mlsNumber: row.mls_number,
    stage: row.stage,
    purchasePrice: row.purchase_price,
    effectiveDate: row.effective_date,
    closingDate: row.closing_date,
    beds: row.beds ?? null,
    baths: row.baths ?? null,
    status: row.status,
    leadSource: row.lead_source ?? null,
    bindingDate: row.binding_date ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function presentParty(row: PartyRow) {
  return {
    id: row.id,
    dealId: row.deal_id,
    companyId: row.company_id,
    role: row.role,
    name: row.name,
    email: row.email,
    phone: row.phone,
    company: row.company,
    ghlContactId: row.ghl_contact_id,
    smsConsentStatus: row.sms_consent_status,
    smsConsentSource: row.sms_consent_source,
    smsConsentAt: row.sms_consent_at,
    smsOptedOutAt: row.sms_opted_out_at,
    followUp: contactFollowUp({ phone: row.phone, email: row.email }),
  };
}

function ensureSettings(db: DB, companyId: string, now: Date): SettingsRow {
  const existing = one<SettingsRow>(db, `SELECT * FROM realtor_settings WHERE company_id = ?`, companyId);
  if (existing) return existing;
  run(
    db,
    `INSERT INTO realtor_settings (
      company_id, ai_tone, ai_rules, a2p_status, compliance_docs_json, updated_at, checklist_json, compliance_templates_json
    ) VALUES (?, '', '', 'not_started', ?, ?, ?, ?)`,
    companyId,
    JSON.stringify(STARTER_COMPLIANCE_TEMPLATES.map((item) => ({ id: id("cdoc"), name: item.name, note: item.note, fileUrl: null, createdAt: now.toISOString() }))),
    now.toISOString(),
    JSON.stringify([...STARTER_DEAL_CHECKLIST]),
    JSON.stringify(STARTER_COMPLIANCE_TEMPLATES),
  );
  return one<SettingsRow>(db, `SELECT * FROM realtor_settings WHERE company_id = ?`, companyId)!;
}

function smsTimeZone(db: DB, companyId: string, settings: SettingsRow): string {
  if (settings.sms_timezone) return settings.sms_timezone;
  const connection = one<{ timezone: string }>(db, `SELECT timezone FROM ghl_connections WHERE company_id = ?`, companyId);
  if (connection?.timezone) return connection.timezone;
  const company = one<{ timezone: string }>(db, `SELECT timezone FROM companies WHERE id = ?`, companyId);
  return company?.timezone || "America/New_York";
}

function checklistFor(row: SettingsRow): string[] {
  return checklistLabels(row.checklist_json ? jsonParse<unknown>(row.checklist_json, null) : null);
}

function presentSettings(db: DB, row: SettingsRow) {
  const docs = jsonParse<{ id: string; name: string; note: string; fileUrl: string | null; createdAt: string }[]>(row.compliance_docs_json, []);
  const company = one<{ name: string }>(db, `SELECT name FROM companies WHERE id = ?`, row.company_id);
  return {
    companyId: row.company_id,
    displayName: row.display_name?.trim() || company?.name || "Brokerage",
    tagline: row.tagline ?? "",
    checklist: checklistFor(row),
    complianceTemplates: complianceTemplates(row.compliance_templates_json ? jsonParse<unknown>(row.compliance_templates_json, null) : null),
    demo: isDealStewardDemoCompany(row.company_id),
    aiTone: row.ai_tone,
    aiRules: row.ai_rules,
    smsTimeZone: smsTimeZone(db, row.company_id, row),
    a2p: {
      status: row.a2p_status,
      brand: row.a2p_brand,
      campaign: row.a2p_campaign,
      notes: row.a2p_notes,
      ready: row.a2p_status === "approved",
      checklist: [
        { item: "Brand recorded", done: Boolean(row.a2p_brand) },
        { item: "Campaign recorded", done: Boolean(row.a2p_campaign) },
        { item: "10DLC status approved", done: row.a2p_status === "approved" },
      ],
    },
    complianceDocs: docs,
    updatedAt: row.updated_at,
  };
}

function dirFor(deps: AppDeps, companyId: string, ...parts: string[]): string {
  const folder = path.join(deps.uploadDir, "dealsteward", companyId, ...parts);
  mkdirSync(folder, { recursive: true });
  return folder;
}

function syncDeadlines(db: DB, user: SessionUser, deal: DealRow, now: Date): void {
  if (!deal.effective_date) return;
  const drafts = floridaDeadlines({ effectiveDate: deal.effective_date, closingDate: deal.closing_date });
  const ownedByPlaybook = playbookDeadlineTypes(db, user.companyId, deal.stage);
  const existing = many<{ id: string; type: string; status: string; origin: string | null }>(
    db,
    `SELECT id, type, status, origin FROM deal_deadlines WHERE deal_id = ? AND company_id = ?`,
    deal.id,
    user.companyId,
  );
  for (const draft of drafts) {
    const current = existing.find((row) => row.type === draft.type);
    if (current?.origin === "playbook" || current?.origin === "autopilot" || ownedByPlaybook.has(draft.type)) continue;
    if (current && (current.status === "done" || current.status === "waived")) continue;
    if (current) {
      run(db, `UPDATE deal_deadlines SET due_date = ?, basis = ?, status = 'pending' WHERE id = ? AND company_id = ?`, draft.dueDate, draft.basis, current.id, user.companyId);
    } else {
      run(
        db,
        `INSERT INTO deal_deadlines (id, deal_id, company_id, type, due_date, status, basis, origin) VALUES (?, ?, ?, ?, ?, 'pending', ?, 'florida')`,
        id("ddl"),
        deal.id,
        user.companyId,
        draft.type,
        draft.dueDate,
        draft.basis,
      );
    }
  }
  void now;
}

export function listDeals(deps: AppDeps, user: SessionUser) {
  const mine = canSeeEveryDeal(user.role) ? "" : " AND agent_id = ?";
  const params = canSeeEveryDeal(user.role) ? [user.companyId] : [user.companyId, user.id];
  const rows = many<DealRow>(deps.db, `SELECT * FROM deals WHERE company_id = ?${mine} ORDER BY updated_at DESC`, ...params);
  const reviews = fileReviewMap(deps.db, user.companyId, rows.map((row) => row.id));
  const counts = new Map<string, number>();
  for (const stage of DEAL_STAGES) counts.set(stage.id, 0);
  for (const row of rows) counts.set(row.stage, (counts.get(row.stage) ?? 0) + 1);
  return {
    stages: DEAL_STAGES,
    counts: Object.fromEntries(counts),
    deals: rows.map((row) => ({ ...presentDeal(row), fileReview: reviews.get(row.id) ?? "not_submitted" })),
  };
}

export function createDeal(deps: AppDeps, user: SessionUser, body: Record<string, unknown>, options?: { allowBlankAddress?: boolean }) {
  const side = text(body.side);
  if (!DEAL_SIDES.includes(side as DealSide)) throw new ApiError(400, "BAD_REQUEST", "Side must be buyer, seller, or dual.");
  const address = text(body.propertyAddress);
  if (!address && !options?.allowBlankAddress) throw new ApiError(400, "BAD_REQUEST", "Property address is required.");
  const stage = text(body.stage) || "lead";
  if (!isDealStage(stage)) throw new ApiError(400, "BAD_REQUEST", "Unknown deal stage.");
  const now = deps.now();
  const dealId = id("deal");
  const price = typeof body.purchasePrice === "number" ? body.purchasePrice : null;
  const agentId = resolveAgent(deps.db, user, body.agentId);
  run(
    deps.db,
    `INSERT INTO deals (
      id, company_id, agent_id, side, property_address, parcel_id, mls_number, stage, purchase_price, effective_date, closing_date, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    dealId,
    user.companyId,
    agentId,
    side,
    address,
    text(body.parcelId) || null,
    text(body.mlsNumber) || null,
    stage,
    price,
    text(body.effectiveDate) || null,
    text(body.closingDate) || null,
    now.toISOString(),
    now.toISOString(),
  );
  const labels = checklistFor(ensureSettings(deps.db, user.companyId, now));
  labels.forEach((label, position) => {
    run(
      deps.db,
      `INSERT INTO deal_checklist_items (id, deal_id, company_id, label, position, done) VALUES (?, ?, ?, ?, ?, 0)`,
      id("dchk"),
      dealId,
      user.companyId,
      label,
      position,
    );
  });
  const deal = dealOrThrow(deps.db, user, dealId);
  syncDeadlines(deps.db, user, deal, now);
  audit(deps.db, user, "deal.created", { side, stage }, dealId, now);
  emitDealStewardEvent(deps.db, user.companyId, "deal.created", { dealId, propertyAddress: address, side, stage }, now);
  return getDeal(deps, user, dealId);
}

export function getDeal(deps: AppDeps, user: SessionUser, dealId: string) {
  const deal = dealOrThrow(deps.db, user, dealId);
  applyStagePlaybook(deps.db, user.companyId, dealId, deps.now());
  const parties = many<PartyRow>(deps.db, `SELECT * FROM deal_parties WHERE deal_id = ? AND company_id = ? ORDER BY name`, dealId, user.companyId);
  const deadlines = many<Record<string, unknown>>(deps.db, `SELECT * FROM deal_deadlines WHERE deal_id = ? AND company_id = ? ORDER BY due_date`, dealId, user.companyId);
  const checklist = many<Record<string, unknown>>(deps.db, `SELECT * FROM deal_checklist_items WHERE deal_id = ? AND company_id = ? ORDER BY position`, dealId, user.companyId);
  const drafts = many<DraftRow>(deps.db, `SELECT * FROM contract_drafts WHERE deal_id = ? AND company_id = ? ORDER BY version DESC`, dealId, user.companyId);
  const packs = many<PackRow>(deps.db, `SELECT * FROM listing_packs WHERE deal_id = ? AND company_id = ? ORDER BY updated_at DESC`, dealId, user.companyId);
  const warnings = deadlineWarnings({
    effectiveDate: deal.effective_date,
    closingDate: deal.closing_date,
    deadlines: deadlines.map((row) => ({ type: String(row.type), dueDate: String(row.due_date) })),
  });
  return {
    deal: presentDeal(deal),
    parties: parties.map(presentParty),
    deadlines: deadlines.map(presentDeadline),
    deadlineWarnings: warnings,
    checklist: checklist.map((row) => ({
      id: row.id,
      label: row.label,
      position: row.position,
      done: row.done === 1,
      doneAt: row.done_at,
      doneBy: row.done_by,
      playbookKey: row.playbook_key ?? null,
    })),
    stageFile: stageFileForDeal(deps.db, user.companyId, dealId, deps.now()),
    contracts: drafts.map(presentDraft),
    listingPacks: packs.map((pack) => presentPack(pack, false)),
  };
}

function presentDeadline(row: Record<string, unknown>) {
  return {
    id: row.id,
    dealId: row.deal_id,
    companyId: row.company_id,
    type: row.type,
    dueDate: row.due_date,
    status: row.status,
    reminderSentAt: row.reminder_sent_at,
    basis: row.basis ?? null,
  };
}

function presentDraft(row: DraftRow) {
  return {
    id: row.id,
    dealId: row.deal_id,
    companyId: row.company_id,
    templateId: row.template_id,
    version: row.version,
    extractedFields: jsonParse<Record<string, string>>(row.extracted_fields_json, {}),
    warnings: jsonParse<unknown[]>(row.ai_warnings_json, []),
    renderedPdfUrl: row.rendered_pdf_url,
    approvalStatus: row.approval_status,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    createdAt: row.created_at,
  };
}

function presentPack(row: PackRow, includePaths: boolean) {
  const photos = jsonParse<{ id: string; filename: string; contentType: string; storagePath?: string }[]>(row.photos_json, []);
  return {
    id: row.id,
    dealId: row.deal_id,
    companyId: row.company_id,
    propertyFacts: jsonParse<Record<string, unknown>>(row.property_facts_json, {}),
    photos: photos.map((photo) => ({ id: photo.id, filename: photo.filename, contentType: photo.contentType, ...(includePaths ? { storagePath: photo.storagePath } : {}) })),
    photoOrder: jsonParse<unknown[]>(row.photo_order_json, []),
    publicRemarks: row.public_remarks,
    brokerRemarks: row.broker_remarks,
    featureHighlights: jsonParse<string[]>(row.feature_highlights_json, []),
    mlsFieldMap: jsonParse<Record<string, string>>(row.mls_field_map_json, {}),
    kit: jsonParse<Record<string, unknown> | null>(row.kit_json || "null", null),
    approvalStatus: row.approval_status,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function updateDeal(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  const deal = dealOrThrow(deps.db, user, dealId);
  const stage = body.stage === undefined ? deal.stage : text(body.stage);
  if (!isDealStage(stage)) throw new ApiError(400, "BAD_REQUEST", "Unknown deal stage.");
  if (stage === "closed" && deal.stage !== "closed") assertFileAllowsClose(deps, user, dealId, text(body.closeOverride));
  const side = body.side === undefined ? deal.side : text(body.side);
  if (!DEAL_SIDES.includes(side as DealSide)) throw new ApiError(400, "BAD_REQUEST", "Side must be buyer, seller, or dual.");
  const now = deps.now();
  run(
    deps.db,
    `UPDATE deals SET side = ?, property_address = ?, parcel_id = ?, mls_number = ?, stage = ?, purchase_price = ?, effective_date = ?, closing_date = ?, status = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    side,
    body.propertyAddress === undefined ? deal.property_address : text(body.propertyAddress) || deal.property_address,
    body.parcelId === undefined ? deal.parcel_id : text(body.parcelId) || null,
    body.mlsNumber === undefined ? deal.mls_number : text(body.mlsNumber) || null,
    stage,
    body.purchasePrice === undefined ? deal.purchase_price : typeof body.purchasePrice === "number" ? body.purchasePrice : null,
    body.effectiveDate === undefined ? deal.effective_date : text(body.effectiveDate) || null,
    body.closingDate === undefined ? deal.closing_date : text(body.closingDate) || null,
    body.status === undefined ? deal.status : text(body.status) || deal.status,
    now.toISOString(),
    dealId,
    user.companyId,
  );
  const next = dealOrThrow(deps.db, user, dealId);
  syncDeadlines(deps.db, user, next, now);
  audit(deps.db, user, "deal.updated", { stage }, dealId, now);
  if (stage !== deal.stage) emitDealStewardEvent(deps.db, user.companyId, "deal.stage_changed", { dealId, from: deal.stage, to: stage }, now);
  if (stage === "closed" && deal.stage !== "closed") queuePostCloseDrafts(deps, user, dealId);
  return getDeal(deps, user, dealId);
}

export function setChecklist(deps: AppDeps, user: SessionUser, dealId: string, itemId: string, done: boolean) {
  dealOrThrow(deps.db, user, dealId);
  const item = one(deps.db, `SELECT id FROM deal_checklist_items WHERE id = ? AND deal_id = ? AND company_id = ?`, itemId, dealId, user.companyId);
  if (!item) throw new ApiError(404, "NOT_FOUND", "Checklist item not found.");
  const now = deps.now();
  run(
    deps.db,
    `UPDATE deal_checklist_items SET done = ?, done_at = ?, done_by = ? WHERE id = ? AND company_id = ?`,
    done ? 1 : 0,
    done ? now.toISOString() : null,
    done ? user.id : null,
    itemId,
    user.companyId,
  );
  return getDeal(deps, user, dealId);
}

export function addParty(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  dealOrThrow(deps.db, user, dealId);
  const role = text(body.role);
  if (!PARTY_ROLES.includes(role as PartyRole)) throw new ApiError(400, "BAD_REQUEST", "Unknown party role.");
  const name = text(body.name);
  if (!name) throw new ApiError(400, "BAD_REQUEST", "Party name is required.");
  const now = deps.now();
  const partyId = id("dpty");
  run(
    deps.db,
    `INSERT INTO deal_parties (
      id, deal_id, company_id, role, name, email, phone, company, ghl_contact_id, sms_consent_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unknown')`,
    partyId,
    dealId,
    user.companyId,
    role,
    name,
    text(body.email) || null,
    normalizePhone(text(body.phone)),
    text(body.company) || null,
    text(body.ghlContactId) || null,
  );
  audit(deps.db, user, "party.added", { partyId, role }, dealId, now);
  return presentParty(one<PartyRow>(deps.db, `SELECT * FROM deal_parties WHERE id = ? AND company_id = ?`, partyId, user.companyId)!);
}

export function recordConsent(deps: AppDeps, user: SessionUser, partyId: string, body: Record<string, unknown>) {
  const party = one<PartyRow>(deps.db, `SELECT * FROM deal_parties WHERE id = ? AND company_id = ?`, partyId, user.companyId);
  if (!party) throw new ApiError(404, "NOT_FOUND", "Party not found.");
  dealOrThrow(deps.db, user, party.deal_id);
  const source = text(body.source);
  if (body.granted !== true || !source) {
    throw new ApiError(400, "BAD_REQUEST", "Consent requires granted: true and a source describing how the person agreed to texts.");
  }
  const now = deps.now();
  run(
    deps.db,
    `UPDATE deal_parties SET sms_consent_status = 'granted', sms_consent_source = ?, sms_consent_at = ?, sms_opted_out_at = NULL WHERE id = ? AND company_id = ?`,
    source.slice(0, 200),
    now.toISOString(),
    partyId,
    user.companyId,
  );
  audit(deps.db, user, "sms.consent", { partyId, source }, party.deal_id, now);
  return presentParty(one<PartyRow>(deps.db, `SELECT * FROM deal_parties WHERE id = ? AND company_id = ?`, partyId, user.companyId)!);
}

function partyOrThrow(db: DB, user: SessionUser, partyId: string): PartyRow {
  const party = one<PartyRow>(db, `SELECT * FROM deal_parties WHERE id = ? AND company_id = ?`, partyId, user.companyId);
  if (!party) throw new ApiError(404, "NOT_FOUND", "Party not found.");
  dealOrThrow(db, user, party.deal_id);
  return party;
}

export function uploadTemplate(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  assertOffice(user);
  const name = text(body.name);
  if (!name) throw new ApiError(400, "BAD_REQUEST", "Template name is required.");
  const bytes = decodePdf(text(body.fileBase64));
  const fields = parseAcroFormFields(bytes);
  const now = deps.now();
  const templateId = id("ctpl");
  const attested = text(body.licenseAttestation) === BYO_LICENSE_ATTESTATION;
  const folder = dirFor(deps, user.companyId, "templates");
  const storage = path.join(folder, `${templateId}.pdf`);
  writeFileSync(storage, bytes);
  run(
    deps.db,
    `INSERT INTO contract_templates (
      id, company_id, uploaded_by, name, form_version, file_url, storage_path, field_schema_json, license_attestation_at, license_attested_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    templateId,
    user.companyId,
    user.id,
    name,
    text(body.formVersion) || null,
    `/dealsteward/templates/${templateId}/file`,
    storage,
    JSON.stringify({ fields, source: "acroform", parsedAt: now.toISOString(), fillable: fields.length > 0 }),
    attested ? now.toISOString() : null,
    attested ? user.id : null,
    now.toISOString(),
  );
  audit(deps.db, user, attested ? "template.attested" : "template.uploaded", { templateId, fields: fields.length }, null, now);
  return presentTemplate(one<TemplateRow>(deps.db, `SELECT * FROM contract_templates WHERE id = ? AND company_id = ?`, templateId, user.companyId)!);
}

type TemplateRow = {
  id: string;
  company_id: string;
  uploaded_by: string;
  name: string;
  form_version: string | null;
  file_url: string;
  storage_path: string;
  field_schema_json: string;
  license_attestation_at: string | null;
  license_attested_by: string | null;
  created_at: string;
};

function presentTemplate(row: TemplateRow) {
  const schema = jsonParse<{ fields: FieldSpec[]; fillable?: boolean }>(row.field_schema_json, { fields: [] });
  return {
    id: row.id,
    companyId: row.company_id,
    uploadedBy: row.uploaded_by,
    name: row.name,
    formVersion: row.form_version,
    fileUrl: row.file_url,
    fieldSchema: schema.fields,
    fillable: schema.fields.length > 0,
    active: Boolean(row.license_attestation_at && row.license_attested_by),
    licenseAttestationAt: row.license_attestation_at,
    licenseAttestedBy: row.license_attested_by,
    createdAt: row.created_at,
  };
}

function decodePdf(fileBase64: string): Buffer {
  if (!fileBase64) throw new ApiError(400, "BAD_REQUEST", "A PDF file is required.");
  const bytes = Buffer.from(fileBase64, "base64");
  if (bytes.length < 5 || bytes.subarray(0, 5).toString() !== "%PDF-") throw new ApiError(400, "BAD_REQUEST", "Upload a PDF template.");
  if (bytes.length > 8_000_000) throw new ApiError(400, "BAD_REQUEST", "Template PDFs are limited to 8 MB.");
  return bytes;
}

export function listTemplates(deps: AppDeps, user: SessionUser) {
  const rows = many<TemplateRow>(deps.db, `SELECT * FROM contract_templates WHERE company_id = ? ORDER BY created_at DESC`, user.companyId);
  return { templates: rows.map(presentTemplate), licenseAttestation: BYO_LICENSE_ATTESTATION };
}

export function attestTemplate(deps: AppDeps, user: SessionUser, templateId: string, body: Record<string, unknown>) {
  assertOffice(user);
  const row = one<TemplateRow>(deps.db, `SELECT * FROM contract_templates WHERE id = ? AND company_id = ?`, templateId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Template not found.");
  if (text(body.licenseAttestation) !== BYO_LICENSE_ATTESTATION) {
    throw new ApiError(400, "ATTESTATION_REQUIRED", "Check the license attestation before this template can be used.");
  }
  const now = deps.now();
  run(
    deps.db,
    `UPDATE contract_templates SET license_attestation_at = ?, license_attested_by = ? WHERE id = ? AND company_id = ?`,
    now.toISOString(),
    user.id,
    templateId,
    user.companyId,
  );
  audit(deps.db, user, "template.attested", { templateId }, null, now);
  return presentTemplate(one<TemplateRow>(deps.db, `SELECT * FROM contract_templates WHERE id = ? AND company_id = ?`, templateId, user.companyId)!);
}

export function readTemplateFile(deps: AppDeps, user: SessionUser, templateId: string): { bytes: Buffer; filename: string } {
  const row = one<TemplateRow>(deps.db, `SELECT * FROM contract_templates WHERE id = ? AND company_id = ?`, templateId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Template not found.");
  return { bytes: readFileSync(row.storage_path), filename: `${row.name}.pdf` };
}

function templateFields(row: TemplateRow): FieldSpec[] {
  return jsonParse<{ fields: FieldSpec[] }>(row.field_schema_json, { fields: [] }).fields;
}

export async function createContractDraft(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  const deal = dealOrThrow(deps.db, user, dealId);
  const template = one<TemplateRow>(deps.db, `SELECT * FROM contract_templates WHERE id = ? AND company_id = ?`, text(body.templateId), user.companyId);
  if (!template) throw new ApiError(404, "NOT_FOUND", "Template not found.");
  if (!template.license_attestation_at || !template.license_attested_by) {
    throw new ApiError(409, "ATTESTATION_REQUIRED", "This template is not active. Attest that the brokerage is licensed to use it before generating a draft.");
  }
  const intake = asStringRecord(body.intake);
  const prose = text(body.intakeText);
  const fields = templateFields(template);
  const corpus = `${prose}\n${Object.entries(intake).map(([key, value]) => `${key}: ${value}`).join("\n")}`;
  const rules = mapIntakeToFields(fields, intake, prose);
  const model = await extractFieldsWithModel(fields, corpus);
  const values = { ...model, ...rules.values };
  for (const field of fields) {
    if (!values[field.name] && rules.values[field.name]) values[field.name] = rules.values[field.name];
  }
  const missing = fields.filter((field) => field.required && !values[field.name]).map((field) => field.name);
  const effective = values.EffectiveDate || values.effective_date || intake.effectiveDate || intake.effective_date || deal.effective_date;
  const closing = values.ClosingDate || values.closing_date || intake.closingDate || intake.closing_date || deal.closing_date;
  const priceRaw = values.PurchasePrice || intake.purchasePrice || intake.purchase_price;
  const now = deps.now();
  if (effective || closing || priceRaw || intake.parcelId || intake.mlsNumber) {
    run(
      deps.db,
      `UPDATE deals SET effective_date = COALESCE(?, effective_date), closing_date = COALESCE(?, closing_date), purchase_price = COALESCE(?, purchase_price), parcel_id = COALESCE(?, parcel_id), mls_number = COALESCE(?, mls_number), updated_at = ? WHERE id = ? AND company_id = ?`,
      effective || null,
      closing || null,
      priceRaw && Number.isFinite(Number(priceRaw)) ? Number(priceRaw) : null,
      intake.parcelId || intake.parcel_id || null,
      intake.mlsNumber || intake.mls_number || null,
      now.toISOString(),
      dealId,
      user.companyId,
    );
  }
  const fresh = dealOrThrow(deps.db, user, dealId);
  syncDeadlines(deps.db, user, fresh, now);
  const deadlines = many<{ type: string; due_date: string }>(deps.db, `SELECT type, due_date FROM deal_deadlines WHERE deal_id = ? AND company_id = ?`, dealId, user.companyId);
  const year = Number(intake.yearBuilt ?? intake.year_built);
  const warnings = [
    ...missing.map((field) => ({ code: "MISSING_FIELD", field, message: `${field} is required on this form and was not in the intake.` })),
    ...deadlineWarnings({
      effectiveDate: fresh.effective_date,
      closingDate: fresh.closing_date,
      deadlines: deadlines.map((row) => ({ type: row.type, dueDate: row.due_date })),
    }),
    ...suggestFloridaAddenda({
      yearBuilt: Number.isFinite(year) ? year : null,
      propertyType: intake.propertyType || intake.property_type || null,
      hoa: intake.hoa === "true" || intake.hoa === "yes",
      prose,
    }).map((item) => ({ code: "SUGGEST_ADDENDUM", addendum: item.addendum, message: item.reason })),
    ...(fields.length === 0 ? [{ code: "NO_ACROFORM_FIELDS", message: "This PDF has no fillable AcroForm fields. The draft can still be reviewed, but there is nothing to merge." }] : []),
  ];
  const version = (one<{ version: number }>(deps.db, `SELECT COALESCE(MAX(version), 0) AS version FROM contract_drafts WHERE deal_id = ? AND company_id = ?`, dealId, user.companyId)?.version ?? 0) + 1;
  const draftId = id("cdft");
  run(
    deps.db,
    `INSERT INTO contract_drafts (
      id, deal_id, company_id, template_id, version, extracted_fields_json, ai_warnings_json, approval_status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
    draftId,
    dealId,
    user.companyId,
    template.id,
    version,
    JSON.stringify(values),
    JSON.stringify(warnings),
    now.toISOString(),
  );
  audit(deps.db, user, "contract.drafted", { draftId, version, missing }, dealId, now);
  return presentDraft(one<DraftRow>(deps.db, `SELECT * FROM contract_drafts WHERE id = ? AND company_id = ?`, draftId, user.companyId)!);
}

function asStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") out[key] = String(item);
  }
  return out;
}

function draftOrThrow(db: DB, user: SessionUser, draftId: string): DraftRow {
  const draft = one<DraftRow>(db, `SELECT * FROM contract_drafts WHERE id = ? AND company_id = ?`, draftId, user.companyId);
  if (!draft) throw new ApiError(404, "NOT_FOUND", "Contract draft not found.");
  dealOrThrow(db, user, draft.deal_id);
  return draft;
}

export function updateContractDraft(deps: AppDeps, user: SessionUser, draftId: string, body: Record<string, unknown>) {
  const draft = draftOrThrow(deps.db, user, draftId);
  const edits = asStringRecord(body.fields);
  const current = jsonParse<Record<string, string>>(draft.extracted_fields_json, {});
  const now = deps.now();
  if (draft.approval_status === "approved" || draft.approval_status === "exported") {
    const version = draft.version + 1;
    const nextId = id("cdft");
    run(
      deps.db,
      `INSERT INTO contract_drafts (
        id, deal_id, company_id, template_id, version, extracted_fields_json, ai_warnings_json, approval_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'reviewed', ?)`,
      nextId,
      draft.deal_id,
      user.companyId,
      draft.template_id,
      version,
      JSON.stringify({ ...current, ...edits }),
      draft.ai_warnings_json,
      now.toISOString(),
    );
    audit(deps.db, user, "contract.revised", { from: draft.id, draftId: nextId, version }, draft.deal_id, now);
    return presentDraft(one<DraftRow>(deps.db, `SELECT * FROM contract_drafts WHERE id = ? AND company_id = ?`, nextId, user.companyId)!);
  }
  run(
    deps.db,
    `UPDATE contract_drafts SET extracted_fields_json = ?, approval_status = 'reviewed', rendered_pdf_url = NULL, storage_path = NULL, approved_by = NULL, approved_at = NULL WHERE id = ? AND company_id = ?`,
    JSON.stringify({ ...current, ...edits }),
    draftId,
    user.companyId,
  );
  audit(deps.db, user, "contract.reviewed", { draftId }, draft.deal_id, now);
  return presentDraft(one<DraftRow>(deps.db, `SELECT * FROM contract_drafts WHERE id = ? AND company_id = ?`, draftId, user.companyId)!);
}

export function approveContract(deps: AppDeps, user: SessionUser, draftId: string, body: Record<string, unknown>) {
  const draft = draftOrThrow(deps.db, user, draftId);
  if (body.confirm !== true) throw new ApiError(400, "APPROVAL_REQUIRED", "Set confirm: true to approve this version.");
  if (draft.approval_status === "exported") return presentDraft(draft);
  const now = deps.now();
  run(
    deps.db,
    `UPDATE contract_drafts SET approval_status = 'approved', approved_by = ?, approved_at = ? WHERE id = ? AND company_id = ?`,
    user.id,
    now.toISOString(),
    draftId,
    user.companyId,
  );
  audit(deps.db, user, "contract.approved", { draftId, version: draft.version }, draft.deal_id, now);
  emitDealStewardEvent(deps.db, user.companyId, "contract.approved", { draftId, dealId: draft.deal_id, version: draft.version }, now);
  return presentDraft(one<DraftRow>(deps.db, `SELECT * FROM contract_drafts WHERE id = ? AND company_id = ?`, draftId, user.companyId)!);
}

export function generateContractPdf(deps: AppDeps, user: SessionUser, draftId: string) {
  const draft = draftOrThrow(deps.db, user, draftId);
  if (draft.approval_status !== "approved" && draft.approval_status !== "exported") {
    throw new ApiError(409, "APPROVAL_REQUIRED", "PDF generation is blocked until an agent approves this version.");
  }
  if (draft.approval_status === "exported" && draft.storage_path) {
    return presentDraft(draft);
  }
  const template = one<TemplateRow>(deps.db, `SELECT * FROM contract_templates WHERE id = ? AND company_id = ?`, draft.template_id, user.companyId);
  const deal = dealOrThrow(deps.db, user, draft.deal_id);
  const values = jsonParse<Record<string, string>>(draft.extracted_fields_json, {});
  const lines = [
    `DealSteward approved contract fields — version ${draft.version}`,
    `Template: ${template?.name ?? draft.template_id}`,
    `Property: ${deal.property_address}`,
    `Approved by agent ${user.name} at ${deps.now().toISOString()}`,
    "Values below were approved for merge. This file is not a substitute for the brokerage's licensed form.",
    "",
    ...Object.entries(values).map(([key, value]) => `${key}: ${value}`),
  ];
  const bytes = renderApprovedPdf(template?.name ?? "Contract", lines);
  const folder = dirFor(deps, user.companyId, "contracts");
  const storage = path.join(folder, `${draft.id}.pdf`);
  writeFileSync(storage, bytes);
  const url = `/dealsteward/contracts/${draft.id}/pdf`;
  const now = deps.now();
  run(
    deps.db,
    `UPDATE contract_drafts SET rendered_pdf_url = ?, storage_path = ?, approval_status = 'exported' WHERE id = ? AND company_id = ?`,
    url,
    storage,
    draft.id,
    user.companyId,
  );
  audit(deps.db, user, "contract.exported", { draftId: draft.id, version: draft.version }, draft.deal_id, now);
  return presentDraft(one<DraftRow>(deps.db, `SELECT * FROM contract_drafts WHERE id = ? AND company_id = ?`, draft.id, user.companyId)!);
}

export function readContractPdf(deps: AppDeps, user: SessionUser, draftId: string): { bytes: Buffer; filename: string } {
  const draft = draftOrThrow(deps.db, user, draftId);
  if (!draft.storage_path || draft.approval_status !== "exported") {
    throw new ApiError(409, "APPROVAL_REQUIRED", "No approved PDF exists for this version yet.");
  }
  return { bytes: readFileSync(draft.storage_path), filename: `contract-v${draft.version}.pdf` };
}

type PhotoMeta = { id: string; filename: string; contentType: string; storagePath: string };

export function createListingPack(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  dealOrThrow(deps.db, user, dealId);
  const facts = body.propertyFacts && typeof body.propertyFacts === "object" && !Array.isArray(body.propertyFacts) ? body.propertyFacts : {};
  const now = deps.now();
  const packId = id("lpk");
  run(
    deps.db,
    `INSERT INTO listing_packs (
      id, deal_id, company_id, property_facts_json, photos_json, photo_order_json, feature_highlights_json, mls_field_map_json, approval_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, '[]', '[]', '[]', '{}', 'draft', ?, ?)`,
    packId,
    dealId,
    user.companyId,
    JSON.stringify(facts),
    now.toISOString(),
    now.toISOString(),
  );
  audit(deps.db, user, "listing.created", { packId }, dealId, now);
  return presentPack(one<PackRow>(deps.db, `SELECT * FROM listing_packs WHERE id = ? AND company_id = ?`, packId, user.companyId)!, false);
}

function packOrThrow(db: DB, user: SessionUser, packId: string): PackRow {
  const pack = one<PackRow>(db, `SELECT * FROM listing_packs WHERE id = ? AND company_id = ?`, packId, user.companyId);
  if (!pack) throw new ApiError(404, "NOT_FOUND", "Listing pack not found.");
  dealOrThrow(db, user, pack.deal_id);
  return pack;
}

export function addListingPhotos(deps: AppDeps, user: SessionUser, packId: string, body: Record<string, unknown>) {
  const pack = packOrThrow(deps.db, user, packId);
  if (pack.approval_status === "exported") throw new ApiError(409, "APPROVAL_REQUIRED", "This pack was exported. Start a new draft before adding photos.");
  const images = Array.isArray(body.images) ? body.images : [];
  if (images.length === 0) throw new ApiError(400, "BAD_REQUEST", "Add at least one photo.");
  const existing = jsonParse<PhotoMeta[]>(pack.photos_json, []);
  if (existing.length + images.length > 24) throw new ApiError(400, "BAD_REQUEST", "A listing pack holds up to 24 photos.");
  const folder = dirFor(deps, user.companyId, "listings", packId);
  const added: PhotoMeta[] = [];
  for (const image of images.slice(0, 24)) {
    if (!image || typeof image !== "object") continue;
    const record = image as Record<string, unknown>;
    const contentType = text(record.contentType);
    if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) throw new ApiError(400, "BAD_REQUEST", "Photos must be JPEG, PNG, or WebP.");
    const bytes = Buffer.from(text(record.dataBase64), "base64");
    if (bytes.length < 32 || bytes.length > 6_000_000) throw new ApiError(400, "BAD_REQUEST", "Each photo must be under 6 MB.");
    const photoId = id("lph");
    const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
    const storagePath = path.join(folder, `${photoId}.${ext}`);
    writeFileSync(storagePath, bytes);
    added.push({ id: photoId, filename: text(record.filename) || `${photoId}.${ext}`, contentType, storagePath });
  }
  const now = deps.now();
  run(
    deps.db,
    `UPDATE listing_packs SET photos_json = ?, approval_status = 'draft', approved_by = NULL, approved_at = NULL, updated_at = ? WHERE id = ? AND company_id = ?`,
    JSON.stringify([...existing, ...added]),
    now.toISOString(),
    packId,
    user.companyId,
  );
  return presentPack(one<PackRow>(deps.db, `SELECT * FROM listing_packs WHERE id = ? AND company_id = ?`, packId, user.companyId)!, false);
}

function factLine(facts: Record<string, unknown>, deal: DealRow): string[] {
  const bits: string[] = [];
  const beds = facts.beds ?? facts.bedrooms;
  const baths = facts.baths ?? facts.bathrooms;
  const sqft = facts.sqft ?? facts.squareFeet;
  if (beds) bits.push(`${beds} bedroom`);
  if (baths) bits.push(`${baths} bathroom`);
  if (sqft) bits.push(`${sqft} sq ft`);
  if (facts.yearBuilt) bits.push(`built ${facts.yearBuilt}`);
  if (facts.pool === true) bits.push("pool");
  const address = text(facts.address) || deal.property_address;
  return [address, bits.join(", ")].filter(Boolean);
}

export async function generateListingPack(deps: AppDeps, user: SessionUser, packId: string) {
  const pack = packOrThrow(deps.db, user, packId);
  const deal = dealOrThrow(deps.db, user, pack.deal_id);
  const facts = jsonParse<Record<string, unknown>>(pack.property_facts_json, {});
  const photos = jsonParse<PhotoMeta[]>(pack.photos_json, []);
  const tagged = await tagPhotosWithVision(
    photos.slice(0, 8).map((photo, index) => ({
      filename: photo.filename,
      contentType: photo.contentType,
      dataBase64: readFileSync(photo.storagePath).toString("base64"),
      index,
    })),
    user.companyId,
  );
  const order = tagged.map((photo, position) => ({
    id: photos[photo.index]?.id ?? String(photo.index),
    filename: photo.filename,
    room: photo.room,
    tags: photo.tags,
    caption: photo.caption,
    position,
  }));
  const rooms = [...new Set(order.map((photo) => photo.room))].filter((room) => room !== "Other");
  const [address, summary] = factLine(facts, deal);
  const publicNotes = text(facts.publicNotes);
  const draftRemarks = [address ? `${address}.` : "", summary ? `${summary}.` : "", rooms.length ? `Photo set covers ${rooms.join(", ")}.` : "", publicNotes]
    .filter(Boolean)
    .join(" ");
  const settings = ensureSettings(deps.db, user.companyId, deps.now());
  const publicRemarks = await phraseListingCopy({ tone: settings.ai_tone, rules: settings.ai_rules, draft: draftRemarks || "Agent to write public remarks from confirmed property facts.", companyId: user.companyId });
  const safeRemarks = summary && !publicRemarks.includes(String(summary).slice(0, 8)) ? draftRemarks : publicRemarks;
  const highlights = [summary, rooms.length ? `Rooms photographed: ${rooms.join(", ")}` : ""].filter(Boolean);
  if (facts.pool === true) highlights.push("Pool noted on the intake");
  const brokerNotes = text(facts.brokerNotes);
  const brokerRemarks = brokerNotes
    ? `Private broker remarks (agent to confirm before pasting): ${brokerNotes}`
    : "Private broker remarks: no private notes were entered. Add only facts you can confirm.";
  const fieldMap: Record<string, string> = {
    "Property address": address || deal.property_address,
    "Public remarks": safeRemarks,
    "Private broker remarks": brokerRemarks,
    "Feature highlights": highlights.join("; "),
    "Photo order": order.map((photo, index) => `${index + 1}. ${photo.room} — ${photo.caption}`).join("\n"),
  };
  if (deal.mls_number) fieldMap["MLS number"] = deal.mls_number;
  if (deal.purchase_price != null) fieldMap["List price"] = String(deal.purchase_price);
  const now = deps.now();
  run(
    deps.db,
    `UPDATE listing_packs SET photo_order_json = ?, public_remarks = ?, broker_remarks = ?, feature_highlights_json = ?, mls_field_map_json = ?, approval_status = 'draft', approved_by = NULL, approved_at = NULL, updated_at = ? WHERE id = ? AND company_id = ?`,
    JSON.stringify(order),
    safeRemarks,
    brokerRemarks,
    JSON.stringify(highlights),
    JSON.stringify(fieldMap),
    now.toISOString(),
    packId,
    user.companyId,
  );
  audit(deps.db, user, "listing.generated", { packId, photos: order.length }, deal.id, now);
  return presentPack(one<PackRow>(deps.db, `SELECT * FROM listing_packs WHERE id = ? AND company_id = ?`, packId, user.companyId)!, false);
}

export function approveListingPack(deps: AppDeps, user: SessionUser, packId: string, body: Record<string, unknown>) {
  const pack = packOrThrow(deps.db, user, packId);
  if (body.confirm !== true) throw new ApiError(400, "APPROVAL_REQUIRED", "Set confirm: true to approve this listing pack.");
  if (!pack.public_remarks) throw new ApiError(409, "APPROVAL_REQUIRED", "Generate the listing pack before approving it.");
  const now = deps.now();
  run(
    deps.db,
    `UPDATE listing_packs SET approval_status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    user.id,
    now.toISOString(),
    now.toISOString(),
    packId,
    user.companyId,
  );
  audit(deps.db, user, "listing.approved", { packId }, pack.deal_id, now);
  emitDealStewardEvent(deps.db, user.companyId, "listing_pack.approved", { packId, dealId: pack.deal_id }, now);
  return presentPack(one<PackRow>(deps.db, `SELECT * FROM listing_packs WHERE id = ? AND company_id = ?`, packId, user.companyId)!, false);
}

export function exportListingPack(deps: AppDeps, user: SessionUser, packId: string) {
  const pack = packOrThrow(deps.db, user, packId);
  if (pack.approval_status !== "approved" && pack.approval_status !== "exported") {
    throw new ApiError(409, "APPROVAL_REQUIRED", "Export is blocked until an agent approves this listing pack.");
  }
  const now = deps.now();
  if (pack.approval_status !== "exported") {
    run(deps.db, `UPDATE listing_packs SET approval_status = 'exported', updated_at = ? WHERE id = ? AND company_id = ?`, now.toISOString(), packId, user.companyId);
    audit(deps.db, user, "listing.exported", { packId }, pack.deal_id, now);
  }
  const fresh = one<PackRow>(deps.db, `SELECT * FROM listing_packs WHERE id = ? AND company_id = ?`, packId, user.companyId)!;
  const presented = presentPack(fresh, false);
  const sheet = presented.mlsFieldMap;
  const copyText = Object.entries(sheet).map(([key, value]) => `${key}\n${value}`).join("\n\n");
  return { pack: presented, fieldSheet: sheet, copyText };
}

type MessageRow = {
  id: string;
  company_id: string;
  deal_id: string;
  party_id: string;
  channel: string;
  direction: string;
  body: string;
  subject: string | null;
  status: string;
  automated: number;
  ai_draft: number;
  approved_by: string | null;
  approved_at: string | null;
  provider_message_id: string | null;
  ghl_conversation_id: string | null;
  quiet_hours_warning: number;
  scheduled_for: string | null;
  error: string | null;
  created_at: string;
  read_at?: string | null;
};

function presentMessage(row: MessageRow) {
  return {
    id: row.id,
    dealId: row.deal_id,
    partyId: row.party_id,
    channel: row.channel,
    direction: row.direction,
    body: row.body,
    subject: row.subject,
    status: row.status,
    automated: row.automated === 1,
    aiDraft: row.ai_draft === 1,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    readAt: row.read_at ?? null,
    providerMessageId: row.provider_message_id,
    ghlConversationId: row.ghl_conversation_id,
    quietHoursWarning: row.quiet_hours_warning === 1,
    scheduledFor: row.scheduled_for,
    error: row.error,
    createdAt: row.created_at,
  };
}

export function listThreads(deps: AppDeps, user: SessionUser, dealId: string) {
  dealOrThrow(deps.db, user, dealId);
  const parties = many<PartyRow>(deps.db, `SELECT * FROM deal_parties WHERE deal_id = ? AND company_id = ? ORDER BY name`, dealId, user.companyId);
  const messages = many<MessageRow>(deps.db, `SELECT * FROM deal_messages WHERE deal_id = ? AND company_id = ? ORDER BY created_at`, dealId, user.companyId);
  return {
    threads: parties.map((party) => ({
      party: presentParty(party),
      smsConsent: party.sms_consent_status,
      messages: messages.filter((message) => message.party_id === party.id).map(presentMessage),
    })),
  };
}

type Gate = { queued: boolean; warning: boolean; scheduledFor: string | null };

function smsGate(deps: AppDeps, user: SessionUser, party: PartyRow, automated: boolean): Gate {
  const settings = ensureSettings(deps.db, user.companyId, deps.now());
  if (settings.a2p_status !== "approved") {
    throw new ApiError(409, "A2P_NOT_READY", "Outbound SMS is blocked until this brokerage's A2P 10DLC status is recorded as approved.");
  }
  if (party.sms_opted_out_at || party.sms_consent_status === "opted_out") {
    throw new ApiError(409, "SMS_OPTED_OUT", "This person opted out. Texting is blocked.");
  }
  if (party.sms_consent_status !== "granted" || !party.sms_consent_at || !party.sms_consent_source) {
    throw new ApiError(409, "SMS_CONSENT_REQUIRED", "Log SMS consent (who agreed, the source, and when) before sending a text.");
  }
  const zone = smsTimeZone(deps.db, user.companyId, settings);
  const now = deps.now();
  if (automated && !isFloridaSmsWindow(now, zone)) {
    return { queued: true, warning: false, scheduledFor: nextFloridaSmsWindow(now, zone).toISOString() };
  }
  return { queued: false, warning: !isFloridaSmsWindow(now, zone), scheduledFor: null };
}

async function deliver(deps: AppDeps, user: SessionUser, party: PartyRow, channel: "sms" | "email", bodyText: string, subject: string | null) {
  if (isDealStewardDemoCompany(user.companyId)) {
    return { messageId: "demo-not-delivered", conversationId: null };
  }
  const connection = one<{ location_id: string; sms_from_number: string }>(
    deps.db,
    `SELECT location_id, sms_from_number FROM ghl_connections WHERE company_id = ?`,
    user.companyId,
  );
  if (!connection?.location_id) throw new ApiError(409, "GHL_NOT_CONNECTED", "Connect GoHighLevel before sending from the deal thread.");
  const client = ghlFor(deps, user.companyId);
  let contactId = party.ghl_contact_id;
  if (!contactId) {
    const [firstName, ...rest] = party.name.split(/\s+/);
    const found = await client.findOrCreateContact({
      locationId: connection.location_id,
      firstName: firstName || party.name,
      lastName: rest.join(" "),
      email: party.email,
      phone: party.phone,
      address1: null,
      city: null,
      state: "FL",
      postalCode: null,
    });
    contactId = found.contactId;
    run(deps.db, `UPDATE deal_parties SET ghl_contact_id = ? WHERE id = ? AND company_id = ?`, contactId, party.id, user.companyId);
  }
  if (channel === "email") {
    return client.sendEmail({
      locationId: connection.location_id,
      contactId,
      subject: subject || "About your transaction",
      html: `<p>${bodyText.replace(/</g, "")}</p>`,
      message: bodyText,
      emailTo: party.email || undefined,
    });
  }
  if (phoneOptedOut(deps.db, user.companyId, party.phone)) throw new ApiError(409, "CANT_TEXT", SMS_LOG_BLOCK);
  if (!connection.sms_from_number) throw new ApiError(409, "GHL_NOT_CONNECTED", "This brokerage has no SMS from-number.");
  const message = bodyText.includes("Reply STOP") ? bodyText : `${bodyText}\n\n${SMS_OPT_OUT_FOOTER}`;
  return client.sendSms({ locationId: connection.location_id, contactId, message, fromNumber: connection.sms_from_number });
}

function insertMessage(deps: AppDeps, user: SessionUser, input: {
  party: PartyRow;
  channel: "sms" | "email" | "note";
  direction?: "outbound" | "note";
  body: string;
  subject: string | null;
  status: string;
  automated: boolean;
  aiDraft: boolean;
  warning: boolean;
  scheduledFor: string | null;
  providerMessageId?: string | null;
  ghlConversationId?: string | null;
  error?: string | null;
  approved?: boolean;
}): MessageRow {
  const now = deps.now();
  const messageId = id("dmsg");
  run(
    deps.db,
    `INSERT INTO deal_messages (
      id, company_id, deal_id, party_id, channel, direction, body, subject, status, automated, ai_draft,
      approved_by, approved_at, provider_message_id, ghl_conversation_id, quiet_hours_warning, scheduled_for, error, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    messageId,
    user.companyId,
    input.party.deal_id,
    input.party.id,
    input.channel,
    input.direction ?? "outbound",
    input.body,
    input.subject,
    input.status,
    input.automated ? 1 : 0,
    input.aiDraft ? 1 : 0,
    input.approved ? user.id : null,
    input.approved ? now.toISOString() : null,
    input.providerMessageId ?? null,
    input.ghlConversationId ?? null,
    input.warning ? 1 : 0,
    input.scheduledFor,
    input.error ?? null,
    now.toISOString(),
  );
  return one<MessageRow>(deps.db, `SELECT * FROM deal_messages WHERE id = ? AND company_id = ?`, messageId, user.companyId)!;
}

export async function sendDealMessage(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  dealOrThrow(deps.db, user, dealId);
  const party = partyOrThrow(deps.db, user, text(body.partyId));
  if (party.deal_id !== dealId) throw new ApiError(404, "NOT_FOUND", "Party not found.");
  const channel = text(body.channel) === "email" ? "email" : "sms";
  const messageBody = text(body.body);
  if (!messageBody) throw new ApiError(400, "BAD_REQUEST", "Message body is required.");
  const automated = body.automated === true;
  if (channel === "sms") {
    const gate = smsGate(deps, user, party, automated);
    if (gate.queued) {
      const queued = insertMessage(deps, user, {
        party, channel, body: messageBody, subject: null, status: "queued", automated: true, aiDraft: false, warning: false, scheduledFor: gate.scheduledFor,
      });
      return { message: presentMessage(queued) };
    }
    const sent = await deliver(deps, user, party, "sms", messageBody, null);
    const row = insertMessage(deps, user, {
      party, channel, body: messageBody, subject: null, status: "sent", automated, aiDraft: false, warning: gate.warning, scheduledFor: null,
      providerMessageId: sent.messageId, ghlConversationId: sent.conversationId, approved: true,
    });
    return { message: presentMessage(row) };
  }
  const sent = await deliver(deps, user, party, "email", messageBody, text(body.subject) || null);
  const row = insertMessage(deps, user, {
    party, channel, body: messageBody, subject: text(body.subject) || null, status: "sent", automated: false, aiDraft: false, warning: false, scheduledFor: null,
    providerMessageId: sent.messageId, ghlConversationId: sent.conversationId, approved: true,
  });
  return { message: presentMessage(row) };
}

export async function draftDealReply(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  const deal = dealOrThrow(deps.db, user, dealId);
  const party = partyOrThrow(deps.db, user, text(body.partyId));
  const channel = text(body.channel) === "email" ? "email" : "sms";
  const instruction = text(body.instruction);
  const deadline = one<{ type: string; due_date: string }>(
    deps.db,
    `SELECT type, due_date FROM deal_deadlines WHERE deal_id = ? AND company_id = ? AND status = 'pending' ORDER BY due_date LIMIT 1`,
    dealId,
    user.companyId,
  );
  const draft = followUpDraft({
    agentName: user.name,
    partyName: party.name,
    address: deal.property_address,
    deadline: deadline ? { type: deadline.type, dueDate: deadline.due_date } : null,
    instruction,
  });
  const settings = ensureSettings(deps.db, user.companyId, deps.now());
  const phrased = await phraseListingCopy({ tone: settings.ai_tone, rules: settings.ai_rules, draft, companyId: user.companyId });
  const safe = phrased.includes(deal.property_address) ? phrased : draft;
  const row = insertMessage(deps, user, {
    party, channel, body: safe, subject: channel === "email" ? `Following up on ${deal.property_address}` : null,
    status: "draft", automated: true, aiDraft: true, warning: false, scheduledFor: null,
  });
  return { message: presentMessage(row) };
}

export async function approveDealMessage(deps: AppDeps, user: SessionUser, messageId: string, body: Record<string, unknown>) {
  const message = one<MessageRow>(deps.db, `SELECT * FROM deal_messages WHERE id = ? AND company_id = ?`, messageId, user.companyId);
  if (!message) throw new ApiError(404, "NOT_FOUND", "Message not found.");
  dealOrThrow(deps.db, user, message.deal_id);
  if (message.channel === "note") throw new ApiError(409, "BAD_REQUEST", "Notes stay on the file. They are not sent.");
  if (message.status !== "draft") throw new ApiError(409, "APPROVAL_REQUIRED", "Only a draft can be approved.");
  if (body.confirm !== true) throw new ApiError(400, "APPROVAL_REQUIRED", "Set confirm: true to send this draft.");
  const party = partyOrThrow(deps.db, user, message.party_id);
  const channel = message.channel === "email" ? "email" : "sms";
  if (channel === "sms") {
    const gate = smsGate(deps, user, party, true);
    if (gate.queued) {
      run(
        deps.db,
        `UPDATE deal_messages SET status = 'queued', approved_by = ?, approved_at = ?, scheduled_for = ? WHERE id = ? AND company_id = ?`,
        user.id,
        deps.now().toISOString(),
        gate.scheduledFor,
        messageId,
        user.companyId,
      );
      return { message: presentMessage(one<MessageRow>(deps.db, `SELECT * FROM deal_messages WHERE id = ? AND company_id = ?`, messageId, user.companyId)!) };
    }
    const sent = await deliver(deps, user, party, "sms", message.body, null);
    run(
      deps.db,
      `UPDATE deal_messages SET status = 'sent', approved_by = ?, approved_at = ?, provider_message_id = ?, ghl_conversation_id = ?, quiet_hours_warning = ? WHERE id = ? AND company_id = ?`,
      user.id,
      deps.now().toISOString(),
      sent.messageId,
      sent.conversationId,
      gate.warning ? 1 : 0,
      messageId,
      user.companyId,
    );
  } else {
    const sent = await deliver(deps, user, party, "email", message.body, message.subject);
    run(
      deps.db,
      `UPDATE deal_messages SET status = 'sent', approved_by = ?, approved_at = ?, provider_message_id = ?, ghl_conversation_id = ? WHERE id = ? AND company_id = ?`,
      user.id,
      deps.now().toISOString(),
      sent.messageId,
      sent.conversationId,
      messageId,
      user.companyId,
    );
  }
  audit(deps.db, user, "message.approved", { messageId, channel }, message.deal_id, deps.now());
  return { message: presentMessage(one<MessageRow>(deps.db, `SELECT * FROM deal_messages WHERE id = ? AND company_id = ?`, messageId, user.companyId)!) };
}

export function updateDraft(deps: AppDeps, user: SessionUser, messageId: string, body: Record<string, unknown>) {
  const message = one<MessageRow>(deps.db, `SELECT * FROM deal_messages WHERE id = ? AND company_id = ?`, messageId, user.companyId);
  if (!message) throw new ApiError(404, "NOT_FOUND", "Message not found.");
  dealOrThrow(deps.db, user, message.deal_id);
  if (message.status !== "draft") throw new ApiError(409, "BAD_REQUEST", "Only a draft can be edited.");
  const next = text(body.body);
  if (!next) throw new ApiError(400, "BAD_REQUEST", "Write the message before saving it.");
  const subject = body.subject === undefined ? message.subject : text(body.subject) || null;
  run(deps.db, `UPDATE deal_messages SET body = ?, subject = ? WHERE id = ? AND company_id = ?`, next, subject, messageId, user.companyId);
  return { message: presentMessage(one<MessageRow>(deps.db, `SELECT * FROM deal_messages WHERE id = ? AND company_id = ?`, messageId, user.companyId)!) };
}

export function discardDraft(deps: AppDeps, user: SessionUser, messageId: string) {
  const message = one<MessageRow>(deps.db, `SELECT * FROM deal_messages WHERE id = ? AND company_id = ?`, messageId, user.companyId);
  if (!message) throw new ApiError(404, "NOT_FOUND", "Message not found.");
  dealOrThrow(deps.db, user, message.deal_id);
  if (message.status !== "draft" && message.status !== "queued") throw new ApiError(409, "BAD_REQUEST", "That message was already sent.");
  run(deps.db, `UPDATE deal_messages SET status = 'discarded' WHERE id = ? AND company_id = ?`, messageId, user.companyId);
  return { message: presentMessage(one<MessageRow>(deps.db, `SELECT * FROM deal_messages WHERE id = ? AND company_id = ?`, messageId, user.companyId)!) };
}

export async function releaseQueuedMessages(deps: AppDeps, user: SessionUser) {
  const now = deps.now();
  const queued = many<MessageRow>(
    deps.db,
    `SELECT * FROM deal_messages WHERE company_id = ? AND status = 'queued' AND (scheduled_for IS NULL OR scheduled_for <= ?) ORDER BY created_at`,
    user.companyId,
    now.toISOString(),
  );
  let sent = 0;
  for (const message of queued) {
    const party = one<PartyRow>(deps.db, `SELECT * FROM deal_parties WHERE id = ? AND company_id = ?`, message.party_id, user.companyId);
    if (!party || message.channel !== "sms") continue;
    let gate: Gate;
    try {
      gate = smsGate(deps, user, party, true);
    } catch (error) {
      const reason = error instanceof ApiError ? error.message : "Blocked.";
      run(deps.db, `UPDATE deal_messages SET status = 'blocked', error = ? WHERE id = ? AND company_id = ?`, reason, message.id, user.companyId);
      continue;
    }
    if (gate.queued) continue;
    const delivered = await deliver(deps, user, party, "sms", message.body, null);
    run(
      deps.db,
      `UPDATE deal_messages SET status = 'sent', provider_message_id = ?, ghl_conversation_id = ?, scheduled_for = NULL WHERE id = ? AND company_id = ?`,
      delivered.messageId,
      delivered.conversationId,
      message.id,
      user.companyId,
    );
    if (message.automated) {
      run(
        deps.db,
        `UPDATE deal_deadlines SET reminder_sent_at = ? WHERE deal_id = ? AND company_id = ? AND reminder_sent_at IS NULL AND due_date <= ?`,
        now.toISOString(),
        message.deal_id,
        user.companyId,
        now.toISOString().slice(0, 10),
      );
    }
    sent += 1;
  }
  return { released: sent };
}

export function getSettings(deps: AppDeps, user: SessionUser) {
  return { settings: presentSettings(deps.db, ensureSettings(deps.db, user.companyId, deps.now())) };
}

export function updateSettings(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  assertOffice(user);
  const current = ensureSettings(deps.db, user.companyId, deps.now());
  const status = body.a2pStatus === undefined ? current.a2p_status : text(body.a2pStatus);
  if (!["not_started", "pending", "approved", "rejected"].includes(status)) throw new ApiError(400, "BAD_REQUEST", "Unknown A2P status.");
  const now = deps.now();
  const checklist = body.checklist === undefined ? current.checklist_json : JSON.stringify(checklistLabels(body.checklist));
  const templates = body.complianceTemplates === undefined ? current.compliance_templates_json : JSON.stringify(complianceTemplates(body.complianceTemplates));
  run(
    deps.db,
    `UPDATE realtor_settings SET ai_tone = ?, ai_rules = ?, a2p_status = ?, a2p_brand = ?, a2p_campaign = ?, a2p_notes = ?, sms_timezone = ?, display_name = ?, tagline = ?, checklist_json = ?, compliance_templates_json = ?, updated_at = ? WHERE company_id = ?`,
    body.aiTone === undefined ? current.ai_tone : text(body.aiTone).slice(0, 500),
    body.aiRules === undefined ? current.ai_rules : text(body.aiRules).slice(0, 4000),
    status,
    body.a2pBrand === undefined ? current.a2p_brand : text(body.a2pBrand) || null,
    body.a2pCampaign === undefined ? current.a2p_campaign : text(body.a2pCampaign) || null,
    body.a2pNotes === undefined ? current.a2p_notes : text(body.a2pNotes) || null,
    body.smsTimeZone === undefined ? current.sms_timezone : text(body.smsTimeZone) || null,
    body.displayName === undefined ? current.display_name : text(body.displayName).slice(0, 80) || null,
    body.tagline === undefined ? current.tagline : text(body.tagline).slice(0, 160),
    checklist,
    templates,
    now.toISOString(),
    user.companyId,
  );
  audit(deps.db, user, "settings.updated", { a2pStatus: status }, null, now);
  return getSettings(deps, user);
}

export function addComplianceDoc(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  assertOffice(user);
  const name = text(body.name);
  if (!name) throw new ApiError(400, "BAD_REQUEST", "Document name is required.");
  const current = ensureSettings(deps.db, user.companyId, deps.now());
  const docs = jsonParse<{ id: string; name: string; note: string; fileUrl: string | null; createdAt: string }[]>(current.compliance_docs_json, []);
  const docId = id("cdoc");
  let fileUrl: string | null = null;
  if (text(body.fileBase64)) {
    const bytes = Buffer.from(text(body.fileBase64), "base64");
    if (bytes.length > 8_000_000) throw new ApiError(400, "BAD_REQUEST", "Compliance files are limited to 8 MB.");
    const storage = path.join(dirFor(deps, user.companyId, "compliance"), docId);
    writeFileSync(storage, bytes);
    fileUrl = `/dealsteward/compliance/${docId}/file`;
    run(deps.db, `INSERT INTO deal_audit (id, company_id, deal_id, actor_id, action, detail_json, created_at) VALUES (?, ?, NULL, ?, 'compliance.file', ?, ?)`, id("daud"), user.companyId, user.id, JSON.stringify({ docId, storage }), deps.now().toISOString());
  }
  docs.push({ id: docId, name, note: text(body.note).slice(0, 2000), fileUrl, createdAt: deps.now().toISOString() });
  run(deps.db, `UPDATE realtor_settings SET compliance_docs_json = ?, updated_at = ? WHERE company_id = ?`, JSON.stringify(docs), deps.now().toISOString(), user.companyId);
  return getSettings(deps, user);
}

export function listTeam(deps: AppDeps, user: SessionUser) {
  const everyone = canManageBrokerage(user.role);
  const people = many<{ id: string; name: string; email: string; role: string; active: number }>(
    deps.db,
    everyone
      ? `SELECT id, name, email, role, active FROM users WHERE company_id = ? AND active = 1 ORDER BY name`
      : `SELECT id, name, email, role, active FROM users WHERE company_id = ? AND id = ? AND active = 1`,
    ...(everyone ? [user.companyId] : [user.companyId, user.id]),
  );
  return {
    team: people.map((person) => ({
      id: person.id,
      name: person.name,
      email: person.email,
      realtorRole: realtorRoleFor(person.role).key,
      realtorRoleLabel: realtorRoleFor(person.role).label,
    })),
  };
}

export function listMlsConnections(deps: AppDeps, user: SessionUser) {
  const rows = many<Record<string, unknown>>(deps.db, `SELECT * FROM mls_board_connections WHERE company_id = ? ORDER BY created_at`, user.companyId);
  return {
    sync: "unavailable",
    note: "Live MLS board sync is a later release. This list is a placeholder only.",
    connections: rows.map((row) => ({
      id: row.id,
      companyId: row.company_id,
      boardName: row.board_name,
      boardCode: row.board_code,
      status: row.status,
      notes: row.notes,
      createdAt: row.created_at,
    })),
  };
}

export function createMlsPlaceholder(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  assertOffice(user);
  const name = text(body.boardName);
  if (!name) throw new ApiError(400, "BAD_REQUEST", "Board name is required.");
  const now = deps.now();
  const connectionId = id("mls");
  run(
    deps.db,
    `INSERT INTO mls_board_connections (id, company_id, board_name, board_code, status, notes, created_at) VALUES (?, ?, ?, ?, 'placeholder', ?, ?)`,
    connectionId,
    user.companyId,
    name,
    text(body.boardCode) || null,
    "Placeholder only. No sync worker is connected.",
    now.toISOString(),
  );
  return listMlsConnections(deps, user);
}

export function readComplianceFile(deps: AppDeps, user: SessionUser, docId: string): { bytes: Buffer; filename: string } {
  const settings = ensureSettings(deps.db, user.companyId, deps.now());
  const docs = jsonParse<{ id: string; name: string }[]>(settings.compliance_docs_json, []);
  const doc = docs.find((item) => item.id === docId);
  if (!doc) throw new ApiError(404, "NOT_FOUND", "Document not found.");
  const matches = many<{ detail_json: string }>(deps.db, `SELECT detail_json FROM deal_audit WHERE company_id = ? AND action = 'compliance.file'`, user.companyId);
  const detail = matches.map((row) => jsonParse<{ docId?: string; storage?: string }>(row.detail_json, {})).find((row) => row.docId === docId);
  if (!detail?.storage) throw new ApiError(404, "NOT_FOUND", "Document file not found.");
  return { bytes: readFileSync(detail.storage), filename: doc.name };
}

export const DEALSTEWARD_STAGES = DEAL_STAGES;
export const DEALSTEWARD_DEADLINE_TYPES = DEADLINE_TYPES;

/** A note on the person. It is stored on the thread and is never sent. */
export function saveDealNote(deps: AppDeps, user: SessionUser, partyId: string, bodyText: string) {
  const party = partyOrThrow(deps.db, user, partyId);
  const note = bodyText.trim();
  if (!note) throw new ApiError(400, "BAD_REQUEST", "Write the note before saving it.");
  const row = insertMessage(deps, user, {
    party,
    channel: "note",
    direction: "note",
    body: note,
    subject: null,
    status: "saved",
    automated: false,
    aiDraft: false,
    warning: false,
    scheduledFor: null,
  });
  return { message: presentMessage(row), party: presentParty(party) };
}

/**
 * Saves a text or email as a draft. Does not call GoHighLevel, Twilio, or email.
 * A person approves it later with the existing approve route.
 */
export function queueClientDraft(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const party = partyOrThrow(deps.db, user, text(body.partyId));
  const deal = dealOrThrow(deps.db, user, party.deal_id);
  const templateId = text(body.template);
  const built = templateId
    ? clientMessageTemplate({
      id: templateId,
      agentName: user.name,
      partyName: party.name,
      address: deal.property_address,
      whenLabel: text(body.whenLabel) || null,
    })
    : null;
  if (templateId && !built) throw new ApiError(400, "BAD_REQUEST", "Unknown message template.");
  const channel = text(body.channel) === "email" || (!text(body.channel) && built?.channel === "email") ? "email" : "sms";
  const messageBody = text(body.body) || built?.body || "";
  if (!messageBody) throw new ApiError(400, "BAD_REQUEST", "Write a message or pick a template.");
  const subject = text(body.subject) || built?.subject || (channel === "email" ? `About ${deal.property_address}` : null);
  const row = insertMessage(deps, user, {
    party,
    channel,
    body: messageBody,
    subject,
    status: "draft",
    automated: false,
    aiDraft: false,
    warning: false,
    scheduledFor: null,
  });
  return { message: presentMessage(row) };
}

/** Approve-first SMS draft. Does not call GoHighLevel. */
export function queueSmsDraft(deps: AppDeps, user: SessionUser, dealId: string, partyId: string, bodyText: string) {
  const party = partyOrThrow(deps.db, user, partyId);
  if (party.deal_id !== dealId) throw new ApiError(404, "NOT_FOUND", "Party not found.");
  const row = insertMessage(deps, user, {
    party,
    channel: "sms",
    body: bodyText,
    subject: null,
    status: "draft",
    automated: true,
    aiDraft: true,
    warning: false,
    scheduledFor: null,
  });
  return { message: presentMessage(row) };
}

/** Same consent, opt-out, A2P, and Florida quiet-hours gate used for automated texts, without sending. */
export function explainSmsGate(deps: AppDeps, user: SessionUser, partyId: string) {
  const party = partyOrThrow(deps.db, user, partyId);
  try {
    const gate = smsGate(deps, user, party, true);
    return { delivery: gate.queued ? "queued" as const : "ready" as const, scheduledFor: gate.scheduledFor, warning: gate.warning, code: null as string | null, message: null as string | null };
  } catch (error) {
    if (error instanceof ApiError) return { delivery: "blocked" as const, scheduledFor: null, warning: false, code: error.code, message: error.message };
    throw error;
  }
}
