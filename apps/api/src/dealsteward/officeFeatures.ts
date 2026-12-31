import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  AUTOPILOT_DISCLAIMER,
  WIRE_WARNING,
  autopilotTerms,
  canSeeEveryDeal,
  commissionBreakdown,
  dateChanges,
  planContractDates,
  type AutopilotTerms,
  type PlannedDate,
} from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal } from "./access";
import { applyConfirmedContract, buildContractRead, type ContractRead } from "./aiFeatures";
import { calendarIcs } from "./calendar";
import { renderApprovedPdf } from "./pdf";
import {
  companyForAccount,
  connectionStatus,
  docusignCompleted,
  docusignCreate,
  docusignDownload,
  docusignStatus,
  dotloopCompleted,
  dotloopCreate,
  dotloopDownload,
  dotloopStatus,
  providerConfigured,
  pushCalendar,
  sha256,
  verifyWebhook,
  type ConnectProvider,
} from "./providers";

const CHECKLIST_LABEL: Record<string, string> = {
  escrow: "Deposit due",
  inspection: "Inspection period",
  financing: "Financing / loan approval",
  appraisal: "Appraisal",
  title: "Title evidence",
  title_cure: "Title cure",
  closing: "Closing",
};

const DEFAULT_REQUIRED: Record<string, string[]> = {
  buyer: ["Contract", "Inspection", "Financing", "Appraisal", "Title"],
  seller: ["Listing agreement", "Disclosures", "Contract"],
  dual: ["Contract", "Inspection", "Title"],
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function brokerOnly(user: SessionUser): void {
  if (!canSeeEveryDeal(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the managing broker can do that.");
}

type DeadlineRow = { id: string; type: string; due_date: string; basis: string | null; status: string };

function deadlines(db: DB, companyId: string, dealId: string): DeadlineRow[] {
  return many<DeadlineRow>(db, `SELECT id, type, due_date, basis, status FROM deal_deadlines WHERE company_id = ? AND deal_id = ?`, companyId, dealId);
}

function writeDeadlines(db: DB, companyId: string, dealId: string, planned: PlannedDate[], now: string): void {
  const current = deadlines(db, companyId, dealId);
  for (const row of planned) {
    const existing = current.find((item) => item.type === row.type);
    if (existing) {
      run(db, `UPDATE deal_deadlines SET due_date = ?, basis = ?, origin = 'autopilot', status = 'pending' WHERE id = ? AND company_id = ?`, row.dueDate, row.basis, existing.id, companyId);
    } else {
      run(
        db,
        `INSERT INTO deal_deadlines (id, deal_id, company_id, type, due_date, status, basis, origin) VALUES (?, ?, ?, ?, ?, 'pending', ?, 'autopilot')`,
        id("ddl"),
        dealId,
        companyId,
        row.type,
        row.dueDate,
        row.basis,
      );
    }
    const label = CHECKLIST_LABEL[row.type] ?? row.type;
    const have = one(db, `SELECT id FROM deal_checklist_items WHERE company_id = ? AND deal_id = ? AND label = ?`, companyId, dealId, label);
    if (!have) {
      const position = (one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) AS n FROM deal_checklist_items WHERE company_id = ? AND deal_id = ?`, companyId, dealId)?.n ?? 0) + 1;
      run(db, `INSERT INTO deal_checklist_items (id, deal_id, company_id, label, position, done) VALUES (?, ?, ?, ?, ?, 0)`, id("chk"), dealId, companyId, label, position);
    }
  }
}

export function previewDates(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  const deal = assertDeal(deps.db, user, dealId);
  const effective = text(body.effectiveDate) || deal.effective_date || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effective)) throw new ApiError(400, "BAD_REQUEST", "Enter the effective date as YYYY-MM-DD.");
  const terms = termsFrom(body, text(body.closingDate) || deal.closing_date);
  const planned = planContractDates(effective, terms);
  const before = deadlines(deps.db, user.companyId, dealId).map((row) => ({ type: row.type, dueDate: row.due_date }));
  return { disclaimer: AUTOPILOT_DISCLAIMER, terms, planned, changes: dateChanges(before, planned) };
}

export function applyDates(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  const preview = previewDates(deps, user, dealId, body);
  const before = deadlines(deps.db, user.companyId, dealId);
  const effective = text(body.effectiveDate);
  const now = deps.now().toISOString();
  writeDeadlines(deps.db, user.companyId, dealId, preview.planned, now);
  run(
    deps.db,
    `UPDATE deals SET effective_date = ?, closing_date = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    effective,
    preview.terms.closingDate,
    now,
    dealId,
    user.companyId,
  );
  run(
    deps.db,
    `INSERT INTO deal_date_snapshots (id, company_id, deal_id, before_json, after_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    id("snap"),
    user.companyId,
    dealId,
    JSON.stringify(before),
    JSON.stringify(preview.planned),
    now,
  );
  queueWireDrafts(deps, user, dealId);
  return { ...preview, saved: true };
}

export function undoDates(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  const snap = one<{ id: string; before_json: string }>(deps.db, `SELECT id, before_json FROM deal_date_snapshots WHERE company_id = ? AND deal_id = ? ORDER BY created_at DESC LIMIT 1`, user.companyId, dealId);
  if (!snap) throw new ApiError(404, "NOT_FOUND", "There is no date change to undo.");
  const before = JSON.parse(snap.before_json) as DeadlineRow[];
  const current = deadlines(deps.db, user.companyId, dealId);
  const keep = new Set(before.map((row) => row.type));
  for (const row of current) {
    if (!keep.has(row.type)) run(deps.db, `DELETE FROM deal_deadlines WHERE id = ? AND company_id = ?`, row.id, user.companyId);
  }
  for (const row of before) {
    const existing = current.find((item) => item.type === row.type);
    if (existing) run(deps.db, `UPDATE deal_deadlines SET due_date = ?, basis = ?, status = ? WHERE id = ? AND company_id = ?`, row.due_date, row.basis, row.status, existing.id, user.companyId);
    else run(deps.db, `INSERT INTO deal_deadlines (id, deal_id, company_id, type, due_date, status, basis, origin) VALUES (?, ?, ?, ?, ?, ?, ?, 'autopilot')`, row.id || id("ddl"), dealId, user.companyId, row.type, row.due_date, row.status, row.basis);
  }
  run(deps.db, `DELETE FROM deal_date_snapshots WHERE id = ? AND company_id = ?`, snap.id, user.companyId);
  return { restored: before.map((row) => ({ type: row.type, dueDate: row.due_date })) };
}

function termsFrom(body: Record<string, unknown>, closing: string | null): AutopilotTerms {
  const num = (key: string) => (typeof body[key] === "number" ? body[key] as number : undefined);
  return autopilotTerms({
    inspectionDays: num("inspectionDays"),
    financingDays: num("financingDays"),
    appraisalDays: num("appraisalDays"),
    titleEvidenceDays: num("titleEvidenceDays"),
    titleCureDays: num("titleCureDays"),
    depositDays: num("depositDays"),
    closingDate: closing,
    dayBasis: text(body.dayBasis) === "business" ? "business" : "calendar",
    roll: text(body.roll) === "none" || text(body.roll) === "weekend" ? text(body.roll) as "none" | "weekend" : "weekend_and_holiday",
  });
}

export type ContractFields = {
  buyer: string;
  seller: string;
  property: string;
  price: string;
  deposit: string;
  financing: string;
  effectiveDate: string;
  closingDate: string;
  inspectionDays: string;
};

export async function readContract(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  assertDeal(deps.db, user, dealId);
  const read = await buildContractRead(deps, user, body);
  const readId = id("crd");
  const stored = { ...read.fields, extractions: read.extractions, parties: read.parties, dayCounts: read.dayCounts, bindingDate: read.bindingDate, sourceLabel: read.sourceLabel };
  run(
    deps.db,
    `INSERT INTO deal_contract_reads (id, company_id, deal_id, fields_json, status, created_by, created_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
    readId,
    user.companyId,
    dealId,
    JSON.stringify(stored),
    user.id,
    deps.now().toISOString(),
  );
  return { readId, fields: read.fields, extractions: read.extractions, sourceLabel: read.sourceLabel, applied: false, note: read.note };
}

export function latestContractRead(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  const row = one<{ id: string; fields_json: string; status: string }>(deps.db, `SELECT id, fields_json, status FROM deal_contract_reads WHERE company_id = ? AND deal_id = ? ORDER BY created_at DESC LIMIT 1`, user.companyId, dealId);
  if (!row) return { read: null };
  const stored = JSON.parse(row.fields_json) as ContractRead["fields"] & { extractions?: ContractRead["extractions"]; sourceLabel?: string };
  const fields = {
    buyer: stored.buyer || "",
    seller: stored.seller || "",
    property: stored.property || "",
    price: stored.price || "",
    deposit: stored.deposit || "",
    financing: stored.financing || "",
    effectiveDate: stored.effectiveDate || "",
    closingDate: stored.closingDate || "",
    inspectionDays: stored.inspectionDays || "",
  };
  return { read: { readId: row.id, status: row.status, fields, extractions: stored.extractions ?? [], sourceLabel: stored.sourceLabel ?? "Rule-based — no model configured", applied: row.status === "applied" } };
}

export function applyContractRead(deps: AppDeps, user: SessionUser, dealId: string, readId: string, body: Record<string, unknown>) {
  assertDeal(deps.db, user, dealId);
  const row = one<{ fields_json: string; status: string }>(deps.db, `SELECT fields_json, status FROM deal_contract_reads WHERE id = ? AND company_id = ? AND deal_id = ?`, readId, user.companyId, dealId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "That contract read was not found.");
  if (row.status === "applied") throw new ApiError(409, "CONFLICT", "Those fields were already applied.");
  const stored = JSON.parse(row.fields_json) as ContractFields & { extractions?: ContractRead["extractions"]; parties?: ContractRead["parties"]; dayCounts?: ContractRead["dayCounts"]; bindingDate?: string; sourceLabel?: string };
  const edited = { ...stored };
  for (const key of ["buyer", "seller", "property", "price", "deposit", "financing", "effectiveDate", "closingDate", "inspectionDays"] as const) {
    if (body[key] !== undefined) edited[key] = text(body[key]);
  }
  const now = deps.now().toISOString();
  if (edited.property) run(deps.db, `UPDATE deals SET property_address = ?, updated_at = ? WHERE id = ? AND company_id = ?`, edited.property, now, dealId, user.companyId);
  const price = Number(edited.price.replace(/[^0-9.]/g, ""));
  if (Number.isFinite(price) && price > 0) run(deps.db, `UPDATE deals SET purchase_price = ? WHERE id = ? AND company_id = ?`, price, dealId, user.companyId);
  for (const role of ["buyer", "seller"] as const) {
    const name = edited[role];
    if (!name) continue;
    const party = one<{ id: string }>(deps.db, `SELECT id FROM deal_parties WHERE company_id = ? AND deal_id = ? AND role = ?`, user.companyId, dealId, role);
    if (party) run(deps.db, `UPDATE deal_parties SET name = ? WHERE id = ? AND company_id = ?`, name, party.id, user.companyId);
  }
  run(deps.db, `UPDATE deal_contract_reads SET fields_json = ?, status = 'applied' WHERE id = ? AND company_id = ?`, JSON.stringify(edited), readId, user.companyId);
  let dates: ReturnType<typeof applyDates> | null = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(edited.effectiveDate)) {
    dates = applyDates(deps, user, dealId, {
      effectiveDate: edited.effectiveDate,
      closingDate: /^\d{4}-\d{2}-\d{2}$/.test(edited.closingDate) ? edited.closingDate : null,
      inspectionDays: edited.dayCounts?.inspectionDays ?? (Number(edited.inspectionDays) || undefined),
      financingDays: edited.dayCounts?.financingDays,
      appraisalDays: edited.dayCounts?.appraisalDays,
      titleEvidenceDays: edited.dayCounts?.titleEvidenceDays,
      depositDays: edited.dayCounts?.depositDays,
    });
  }
  const extras = applyConfirmedContract(deps, user, dealId, edited);
  return { fields: edited, dates, extras, applied: true };
}

function storePdf(deps: AppDeps, user: SessionUser, dealId: string, name: string, bytes: Buffer, source: { provider: string; externalId: string; signedAt: string | null }): string {
  const existing = one<{ id: string }>(deps.db, `SELECT id FROM deal_documents WHERE company_id = ? AND deal_id = ? AND source_provider = ? AND source_external_id = ? AND name = ?`, user.companyId, dealId, source.provider, source.externalId, name);
  if (existing) return existing.id;
  const docId = id("ddoc");
  const folder = path.join(deps.uploadDir, "dealsteward", user.companyId, "documents");
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, docId), bytes);
  const version = (one<{ version: number }>(deps.db, `SELECT COALESCE(MAX(version), 0) AS version FROM deal_documents WHERE company_id = ? AND deal_id = ? AND name = ?`, user.companyId, dealId, name)?.version ?? 0) + 1;
  run(
    deps.db,
    `INSERT INTO deal_documents (
      id, company_id, deal_id, category, name, version, storage_path, file_url, sha256, content_type, uploaded_by, review_status, created_at,
      signature_status, signed_at, source_provider, source_external_id, shared_with_client
    ) VALUES (?, ?, ?, 'contract', ?, ?, ?, ?, ?, 'application/pdf', ?, 'pending_review', ?, 'signed', ?, ?, ?, 0)`,
    docId,
    user.companyId,
    dealId,
    name,
    version,
    path.join(folder, docId),
    `/dealsteward/documents/${docId}/file`,
    sha256(bytes),
    user.id,
    deps.now().toISOString(),
    source.signedAt,
    source.provider,
    source.externalId,
  );
  return docId;
}

async function pullCompleted(deps: AppDeps, user: SessionUser, dealId: string, provider: "docusign" | "dotloop", externalId: string, title: string, signedAt: string | null) {
  if (provider === "docusign") {
    const files = await docusignDownload(deps, user.companyId, externalId);
    const signed = storePdf(deps, user, dealId, `${title} (signed)`, files.pdf, { provider, externalId, signedAt });
    const certificate = storePdf(deps, user, dealId, `${title} certificate of completion`, files.certificate, { provider, externalId: `${externalId}:certificate`, signedAt });
    return [signed, certificate];
  }
  const file = await dotloopDownload(deps, user.companyId, externalId);
  const signed = storePdf(deps, user, dealId, `${file.name} (signed)`, file.pdf, { provider, externalId, signedAt });
  return [signed];
}

export async function sendWithProvider(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  assertDeal(deps.db, user, dealId);
  const provider = text(body.provider);
  if (provider !== "docusign" && provider !== "dotloop") throw new ApiError(400, "BAD_REQUEST", "Choose DocuSign, Dotloop, or the built-in signing link.");
  if (!providerConfigured(provider)) throw new ApiError(404, "NOT_CONFIGURED", "That provider is not configured. Use built-in signing.");
  const signers = Array.isArray(body.signers) ? body.signers.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { name?: string; email?: string };
    return text(row.name) && text(row.email) ? [{ name: text(row.name), email: text(row.email) }] : [];
  }) : [];
  if (signers.length === 0) throw new ApiError(400, "BAD_REQUEST", "Add at least one signer name and email.");
  const title = text(body.title) || "Deal document";
  const pdf = body.fileBase64 ? Buffer.from(text(body.fileBase64), "base64") : renderApprovedPdf(title, [title, "Sent from DealSteward for signature."]);
  const externalId = provider === "docusign"
    ? await docusignCreate(deps, user.companyId, { subject: title, name: title, pdf, signers })
    : await dotloopCreate(deps, user.companyId, title);
  run(
    deps.db,
    `INSERT INTO provider_envelopes (id, company_id, deal_id, provider, external_id, title, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'sent', ?)`,
    id("env"),
    user.companyId,
    dealId,
    provider,
    externalId,
    title,
    deps.now().toISOString(),
  );
  return { provider, externalId, status: "sent", note: "The envelope stays in this brokerage's own account. DealSteward copies it back when it is signed." };
}

export async function syncDealSignatures(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  const rows = many<{ provider: string; external_id: string; title: string | null; status: string }>(deps.db, `SELECT provider, external_id, title, status FROM provider_envelopes WHERE company_id = ? AND deal_id = ? AND status != 'completed'`, user.companyId, dealId);
  const imported: string[] = [];
  for (const row of rows) {
    if (row.provider !== "docusign" && row.provider !== "dotloop") continue;
    if (!providerConfigured(row.provider)) continue;
    const status = row.provider === "docusign" ? await docusignStatus(deps, user.companyId, row.external_id) : await dotloopStatus(deps, user.companyId, row.external_id);
    if (status.status !== "completed") continue;
    await pullCompleted(deps, user, dealId, row.provider, row.external_id, row.title || "Document", status.completedAt);
    run(deps.db, `UPDATE provider_envelopes SET status = 'completed' WHERE company_id = ? AND provider = ? AND external_id = ?`, user.companyId, row.provider, row.external_id);
    imported.push(row.external_id);
  }
  return { imported };
}

export async function listImportable(deps: AppDeps, user: SessionUser, provider: "docusign" | "dotloop") {
  if (!providerConfigured(provider)) return { configured: false, connected: false, items: [] as { id: string; title: string; completedAt: string | null }[] };
  try {
    const items = provider === "docusign" ? await docusignCompleted(deps, user.companyId) : await dotloopCompleted(deps, user.companyId);
    const taken = new Set(many<{ source_external_id: string }>(deps.db, `SELECT source_external_id FROM deal_documents WHERE company_id = ? AND source_provider = ? AND source_external_id IS NOT NULL`, user.companyId, provider).map((row) => row.source_external_id));
    return { configured: true, connected: true, items: items.filter((item) => !taken.has(item.id)) };
  } catch (error) {
    if (error instanceof ApiError && error.code === "NOT_CONNECTED") return { configured: true, connected: false, items: [] as { id: string; title: string; completedAt: string | null }[] };
    throw error;
  }
}

export async function importEnvelope(deps: AppDeps, user: SessionUser, dealId: string, provider: "docusign" | "dotloop", externalId: string) {
  assertDeal(deps.db, user, dealId);
  if (!providerConfigured(provider)) throw new ApiError(404, "NOT_CONFIGURED", "That provider is not configured.");
  const list = provider === "docusign" ? await docusignCompleted(deps, user.companyId) : await dotloopCompleted(deps, user.companyId);
  const item = list.find((row) => row.id === externalId);
  if (!item) throw new ApiError(404, "NOT_FOUND", "That completed item is not on this brokerage's account.");
  const docs = await pullCompleted(deps, user, dealId, provider, externalId, item.title, item.completedAt);
  run(
    deps.db,
    `INSERT INTO provider_envelopes (id, company_id, deal_id, provider, external_id, title, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'completed', ?)
     ON CONFLICT(company_id, provider, external_id) DO UPDATE SET deal_id = excluded.deal_id, status = 'completed'`,
    id("env"),
    user.companyId,
    dealId,
    provider,
    externalId,
    item.title,
    deps.now().toISOString(),
  );
  return { documents: docs, signedAt: item.completedAt, note: "A copy is on the deal. The original stays in the brokerage's provider account." };
}

export async function handleSignatureWebhook(deps: AppDeps, provider: "docusign" | "dotloop", raw: string, signature: string | null) {
  verifyWebhook(provider, raw, signature);
  const payload = JSON.parse(raw) as { event?: string; data?: { accountId?: string; envelopeId?: string; envelopeSummary?: { status?: string; completedDateTime?: string } }; profileId?: string; loopId?: string; accountId?: string };
  const accountId = provider === "docusign" ? payload.data?.accountId || "" : payload.profileId || payload.accountId || "";
  const externalId = provider === "docusign" ? payload.data?.envelopeId || "" : payload.loopId || "";
  const companyId = companyForAccount(deps.db, provider, accountId);
  if (!companyId || !externalId) return { attached: false };
  const row = one<{ deal_id: string; title: string | null }>(deps.db, `SELECT deal_id, title FROM provider_envelopes WHERE company_id = ? AND provider = ? AND external_id = ?`, companyId, provider, externalId);
  if (!row) return { attached: false, reason: "Signed outside a DealSteward envelope. Import it onto a deal by hand." };
  const completedAt = payload.data?.envelopeSummary?.completedDateTime || deps.now().toISOString();
  const actor = one<{ id: string; name: string; email: string; role: string }>(deps.db, `SELECT id, name, email, role FROM users WHERE company_id = ? AND role = 'owner' AND active = 1 LIMIT 1`, companyId);
  if (!actor) return { attached: false };
  const user = sessionFrom(actor, companyId);
  await pullCompleted(deps, user, row.deal_id, provider, externalId, row.title || "Document", completedAt);
  run(deps.db, `UPDATE provider_envelopes SET status = 'completed' WHERE company_id = ? AND provider = ? AND external_id = ?`, companyId, provider, externalId);
  return { attached: true, dealId: row.deal_id };
}

function sessionFrom(row: { id: string; name: string; email: string; role: string }, companyId: string): SessionUser {
  return { id: row.id, companyId, officeId: null, name: row.name, email: row.email, phone: null, role: row.role as SessionUser["role"], notes: null, crewIds: [], mustChangePassword: false };
}

export function createShare(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  assertDeal(deps.db, user, dealId);
  const token = randomBytes(32).toString("base64url");
  const expires = text(body.expiresAt) || null;
  run(deps.db, `INSERT INTO deal_share_links (id, company_id, deal_id, token, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("shr"), user.companyId, dealId, token, expires, user.id, deps.now().toISOString());
  return { token, path: `/client/${token}`, expiresAt: expires };
}

export function revokeShare(deps: AppDeps, user: SessionUser, dealId: string, token: string) {
  assertDeal(deps.db, user, dealId);
  run(deps.db, `UPDATE deal_share_links SET revoked_at = ? WHERE company_id = ? AND deal_id = ? AND token = ?`, deps.now().toISOString(), user.companyId, dealId, token);
  return { revoked: true };
}

export function setDocumentShared(deps: AppDeps, user: SessionUser, documentId: string, shared: boolean) {
  const doc = one<{ deal_id: string }>(deps.db, `SELECT deal_id FROM deal_documents WHERE id = ? AND company_id = ?`, documentId, user.companyId);
  if (!doc) throw new ApiError(404, "NOT_FOUND", "Document not found.");
  assertDeal(deps.db, user, doc.deal_id);
  run(deps.db, `UPDATE deal_documents SET shared_with_client = ? WHERE id = ? AND company_id = ?`, shared ? 1 : 0, documentId, user.companyId);
  return { shared };
}

export function publicClientPage(deps: AppDeps, token: string) {
  const link = one<{ company_id: string; deal_id: string; expires_at: string | null; revoked_at: string | null }>(deps.db, `SELECT company_id, deal_id, expires_at, revoked_at FROM deal_share_links WHERE token = ?`, token);
  if (!link || link.revoked_at) throw new ApiError(404, "NOT_FOUND", "This link is not active.");
  if (link.expires_at && link.expires_at.slice(0, 10) < deps.now().toISOString().slice(0, 10)) throw new ApiError(404, "NOT_FOUND", "This link has expired.");
  const deal = one<{ property_address: string; stage: string; agent_id: string; side: string }>(deps.db, `SELECT property_address, stage, agent_id, side FROM deals WHERE id = ? AND company_id = ?`, link.deal_id, link.company_id);
  if (!deal) throw new ApiError(404, "NOT_FOUND", "This link is not active.");
  const agent = one<{ name: string; email: string; phone: string | null }>(deps.db, `SELECT name, email, phone FROM users WHERE id = ?`, deal.agent_id);
  const office = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, link.company_id);
  const steps = many<{ label: string }>(deps.db, `SELECT label FROM deal_checklist_items WHERE company_id = ? AND deal_id = ? AND done = 0 ORDER BY position LIMIT 6`, link.company_id, link.deal_id);
  const dates = many<{ type: string; due_date: string }>(deps.db, `SELECT type, due_date FROM deal_deadlines WHERE company_id = ? AND deal_id = ? AND status = 'pending' ORDER BY due_date`, link.company_id, link.deal_id);
  const docs = many<{ name: string }>(deps.db, `SELECT name FROM deal_documents WHERE company_id = ? AND deal_id = ? AND shared_with_client = 1 ORDER BY name`, link.company_id, link.deal_id);
  return {
    address: deal.property_address,
    stage: deal.stage,
    side: deal.side,
    brokerage: office?.name || "Your brokerage",
    agent: agent ? { name: agent.name, email: agent.email, phone: agent.phone } : null,
    nextSteps: steps.map((row) => row.label),
    dates: dates.map((row) => ({ label: (CHECKLIST_LABEL[row.type] ?? row.type).replaceAll("_", " "), due: row.due_date })),
    documents: docs.map((row) => row.name),
    wireWarning: WIRE_WARNING,
  };
}

function requiredFor(db: DB, companyId: string, side: string): string[] {
  const raw = one<{ required_docs_json: string | null }>(db, `SELECT required_docs_json FROM realtor_settings WHERE company_id = ?`, companyId)?.required_docs_json;
  const parsed = raw ? JSON.parse(raw) as Record<string, string[]> : DEFAULT_REQUIRED;
  return parsed[side] ?? parsed.buyer ?? DEFAULT_REQUIRED.buyer;
}

export function fileReviewFor(deps: AppDeps, user: SessionUser, dealId: string) {
  const deal = one<{ side: string; agent_id: string }>(deps.db, `SELECT side, agent_id FROM deals WHERE id = ? AND company_id = ?`, dealId, user.companyId);
  if (!deal || (!canSeeEveryDeal(user.role) && deal.agent_id !== user.id)) throw new ApiError(404, "NOT_FOUND", "Deal not found.");
  const required = requiredFor(deps.db, user.companyId, deal.side);
  const docs = many<{ name: string; signature_status: string | null }>(deps.db, `SELECT name, signature_status FROM deal_documents WHERE company_id = ? AND deal_id = ?`, user.companyId, dealId);
  const missing = required.filter((label) => !docs.some((doc) => doc.name.toLowerCase().includes(label.toLowerCase())));
  const unsigned = required.filter((label) => /contract/i.test(label) && docs.some((doc) => doc.name.toLowerCase().includes(label.toLowerCase()) && doc.signature_status !== "signed"));
  const review = one<{ status: string; comment: string | null; override_reason: string | null }>(deps.db, `SELECT status, comment, override_reason FROM deal_file_reviews WHERE deal_id = ? AND company_id = ?`, dealId, user.companyId);
  return { status: review?.status ?? "not_submitted", comment: review?.comment ?? null, overrideReason: review?.override_reason ?? null, required, missing, unsigned };
}

export function saveRequiredDocs(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  brokerOnly(user);
  const payload = {
    buyer: Array.isArray(body.buyer) ? body.buyer.map((item) => text(item)).filter(Boolean) : DEFAULT_REQUIRED.buyer,
    seller: Array.isArray(body.seller) ? body.seller.map((item) => text(item)).filter(Boolean) : DEFAULT_REQUIRED.seller,
    dual: Array.isArray(body.dual) ? body.dual.map((item) => text(item)).filter(Boolean) : DEFAULT_REQUIRED.dual,
  };
  run(deps.db, `UPDATE realtor_settings SET required_docs_json = ?, updated_at = ? WHERE company_id = ?`, JSON.stringify(payload), deps.now().toISOString(), user.companyId);
  return payload;
}

export function submitFile(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO deal_file_reviews (deal_id, company_id, status, submitted_by, updated_at) VALUES (?, ?, 'submitted', ?, ?)
     ON CONFLICT(deal_id) DO UPDATE SET status = 'submitted', submitted_by = excluded.submitted_by, comment = NULL, updated_at = excluded.updated_at`,
    dealId,
    user.companyId,
    user.id,
    now,
  );
  return fileReviewFor(deps, user, dealId);
}

export function decideFile(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  brokerOnly(user);
  assertDeal(deps.db, user, dealId);
  const status = text(body.status);
  if (status !== "approved" && status !== "returned") throw new ApiError(400, "BAD_REQUEST", "Approve the file or return it.");
  const comment = text(body.comment);
  if (status === "returned" && !comment) throw new ApiError(400, "BAD_REQUEST", "Tell the agent what to fix.");
  run(
    deps.db,
    `INSERT INTO deal_file_reviews (deal_id, company_id, status, comment, reviewed_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(deal_id) DO UPDATE SET status = excluded.status, comment = excluded.comment, reviewed_by = excluded.reviewed_by, updated_at = excluded.updated_at`,
    dealId,
    user.companyId,
    status,
    comment || null,
    user.id,
    deps.now().toISOString(),
  );
  return fileReviewFor(deps, user, dealId);
}

export function assertFileAllowsClose(deps: AppDeps, user: SessionUser, dealId: string, override: string): void {
  const review = one<{ status: string }>(deps.db, `SELECT status FROM deal_file_reviews WHERE deal_id = ? AND company_id = ?`, dealId, user.companyId);
  if (review?.status === "approved") return;
  if (canSeeEveryDeal(user.role) && override.trim().length >= 8) {
    run(
      deps.db,
      `INSERT INTO deal_file_reviews (deal_id, company_id, status, override_reason, reviewed_by, updated_at) VALUES (?, ?, 'approved', ?, ?, ?)
       ON CONFLICT(deal_id) DO UPDATE SET override_reason = excluded.override_reason, reviewed_by = excluded.reviewed_by, updated_at = excluded.updated_at`,
      dealId,
      user.companyId,
      override.trim(),
      user.id,
      deps.now().toISOString(),
    );
    return;
  }
  throw new ApiError(409, "FILE_REVIEW", "The broker has to approve the file before it can be Closed. A broker can override with a reason.");
}

export function fileReviewMap(db: DB, companyId: string, dealIds: string[]): Map<string, string> {
  const map = new Map<string, string>();
  if (dealIds.length === 0) return map;
  const marks = dealIds.map(() => "?").join(", ");
  const rows = many<{ deal_id: string; status: string }>(db, `SELECT deal_id, status FROM deal_file_reviews WHERE company_id = ? AND deal_id IN (${marks})`, companyId, ...dealIds);
  for (const row of rows) map.set(row.deal_id, row.status);
  return map;
}

export function listOpenReviews(deps: AppDeps, user: SessionUser) {
  brokerOnly(user);
  const rows = many<{ deal_id: string; status: string; property_address: string; comment: string | null }>(
    deps.db,
    `SELECT r.deal_id, r.status, d.property_address, r.comment FROM deal_file_reviews r JOIN deals d ON d.id = r.deal_id AND d.company_id = r.company_id WHERE r.company_id = ? AND r.status IN ('submitted', 'returned') ORDER BY r.updated_at DESC`,
    user.companyId,
  );
  return { reviews: rows.map((row) => ({ dealId: row.deal_id, status: row.status, address: row.property_address, comment: row.comment })) };
}

function commissionRow(db: DB, companyId: string, dealId: string) {
  return one<{
    deal_id: string; agent_id: string; mode: string; gross_percent: number | null; gross_flat: number | null; sale_price: number | null;
    agent_split_percent: number; referral_percent: number; referral_flat: number; franchise_fee: number; transaction_fee: number; cap_amount: number | null;
    approved_by: string | null; approved_at: string | null;
  }>(db, `SELECT * FROM deal_commissions WHERE company_id = ? AND deal_id = ?`, companyId, dealId);
}

function yearToDate(db: DB, companyId: string, agentId: string, exceptDeal: string): number {
  const rows = many<{ gross_percent: number | null; gross_flat: number | null; sale_price: number | null; mode: string; agent_split_percent: number; referral_percent: number; referral_flat: number }>(
    db,
    `SELECT mode, gross_percent, gross_flat, sale_price, agent_split_percent, referral_percent, referral_flat FROM deal_commissions WHERE company_id = ? AND agent_id = ? AND deal_id != ? AND approved_at IS NOT NULL`,
    companyId,
    agentId,
    exceptDeal,
  );
  return rows.reduce((sum, row) => sum + commissionBreakdown({
    salePrice: row.sale_price ?? 0,
    mode: row.mode === "flat" ? "flat" : "percent",
    grossPercent: row.gross_percent ?? undefined,
    grossFlat: row.gross_flat ?? undefined,
    agentSplitPercent: row.agent_split_percent,
    referralPercent: row.referral_percent,
    referralFlat: row.referral_flat,
  }).agentShare, 0);
}

export function getCommission(deps: AppDeps, user: SessionUser, dealId: string) {
  const deal = assertDeal(deps.db, user, dealId);
  const row = commissionRow(deps.db, user.companyId, dealId);
  if (!row) return { commission: null, breakdown: null };
  const breakdown = commissionBreakdown({
    salePrice: row.sale_price ?? 0,
    mode: row.mode === "flat" ? "flat" : "percent",
    grossPercent: row.gross_percent ?? undefined,
    grossFlat: row.gross_flat ?? undefined,
    agentSplitPercent: row.agent_split_percent,
    referralPercent: row.referral_percent,
    referralFlat: row.referral_flat,
    franchiseFee: row.franchise_fee,
    transactionFee: row.transaction_fee,
    capAmount: row.cap_amount,
    yearToDateBefore: yearToDate(deps.db, user.companyId, row.agent_id, dealId),
  });
  return { commission: { ...row, agentId: row.agent_id, approved: Boolean(row.approved_at) }, breakdown, dealAgentId: deal.agent_id };
}

export function saveCommission(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  const deal = assertDeal(deps.db, user, dealId);
  const priceRow = one<{ purchase_price: number | null }>(deps.db, `SELECT purchase_price FROM deals WHERE id = ? AND company_id = ?`, dealId, user.companyId);
  const mode = text(body.mode) === "flat" ? "flat" : "percent";
  run(
    deps.db,
    `INSERT INTO deal_commissions (
      deal_id, company_id, agent_id, mode, gross_percent, gross_flat, sale_price, agent_split_percent, referral_percent, referral_flat, franchise_fee, transaction_fee, cap_amount, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(deal_id) DO UPDATE SET
      mode = excluded.mode, gross_percent = excluded.gross_percent, gross_flat = excluded.gross_flat, sale_price = excluded.sale_price,
      agent_split_percent = excluded.agent_split_percent, referral_percent = excluded.referral_percent, referral_flat = excluded.referral_flat,
      franchise_fee = excluded.franchise_fee, transaction_fee = excluded.transaction_fee, cap_amount = excluded.cap_amount, updated_at = excluded.updated_at,
      approved_by = NULL, approved_at = NULL`,
    dealId,
    user.companyId,
    deal.agent_id,
    mode,
    typeof body.grossPercent === "number" ? body.grossPercent : null,
    typeof body.grossFlat === "number" ? body.grossFlat : null,
    priceRow?.purchase_price ?? null,
    typeof body.agentSplitPercent === "number" ? body.agentSplitPercent : 70,
    typeof body.referralPercent === "number" ? body.referralPercent : 0,
    typeof body.referralFlat === "number" ? body.referralFlat : 0,
    typeof body.franchiseFee === "number" ? body.franchiseFee : 0,
    typeof body.transactionFee === "number" ? body.transactionFee : 0,
    typeof body.capAmount === "number" ? body.capAmount : null,
    deps.now().toISOString(),
  );
  return getCommission(deps, user, dealId);
}

export function approveCommission(deps: AppDeps, user: SessionUser, dealId: string) {
  brokerOnly(user);
  assertDeal(deps.db, user, dealId);
  if (!commissionRow(deps.db, user.companyId, dealId)) throw new ApiError(404, "NOT_FOUND", "Enter the commission before approving it.");
  run(deps.db, `UPDATE deal_commissions SET approved_by = ?, approved_at = ? WHERE deal_id = ? AND company_id = ?`, user.id, deps.now().toISOString(), dealId, user.companyId);
  return getCommission(deps, user, dealId);
}

export function commissionTotals(deps: AppDeps, user: SessionUser) {
  const mine = canSeeEveryDeal(user.role) ? "" : " AND agent_id = ?";
  const params = canSeeEveryDeal(user.role) ? [user.companyId] : [user.companyId, user.id];
  const rows = many<{ deal_id: string; agent_id: string }>(deps.db, `SELECT deal_id, agent_id FROM deal_commissions WHERE company_id = ?${mine}`, ...params);
  const byAgent = new Map<string, { agentId: string; gross: number; agentNet: number; deals: number }>();
  for (const row of rows) {
    const detail = getCommission(deps, { ...user, role: "owner", id: row.agent_id }, row.deal_id);
    const bucket = byAgent.get(row.agent_id) ?? { agentId: row.agent_id, gross: 0, agentNet: 0, deals: 0 };
    bucket.gross += detail.breakdown?.gross ?? 0;
    bucket.agentNet += detail.breakdown?.agentNet ?? 0;
    bucket.deals += 1;
    byAgent.set(row.agent_id, bucket);
  }
  return { totals: [...byAgent.values()] };
}

export function cdaPdf(deps: AppDeps, user: SessionUser, dealId: string): Buffer {
  const deal = assertDeal(deps.db, user, dealId);
  const detail = getCommission(deps, user, dealId);
  if (!detail.commission?.approved) throw new ApiError(409, "NOT_APPROVED", "The broker approves the commission before a disbursement authorization is created.");
  const numbers = detail.breakdown;
  return renderApprovedPdf("Commission disbursement authorization", [
    "Commission disbursement authorization",
    "Confirm with your broker and the title company before anyone is paid.",
    deal.property_address,
    `Gross ${numbers?.gross ?? 0}`,
    `Referral ${numbers?.referral ?? 0}`,
    `Franchise fee ${numbers?.franchiseFee ?? 0}`,
    `Transaction fee ${numbers?.transactionFee ?? 0}`,
    `Agent ${numbers?.agentNet ?? 0}`,
    `Brokerage ${numbers?.brokerageNet ?? 0}`,
    numbers?.capped ? "Agent cap reached on prior approved deals." : "Cap not reached.",
  ]);
}

function lifecycleSettings(db: DB, companyId: string): { reviewLink: string; postClose: boolean } {
  const raw = one<{ lifecycle_json: string | null; review_link: string | null }>(db, `SELECT lifecycle_json, review_link FROM realtor_settings WHERE company_id = ?`, companyId);
  const parsed = raw?.lifecycle_json ? JSON.parse(raw.lifecycle_json) as { postClose?: boolean } : {};
  return { reviewLink: raw?.review_link || "", postClose: parsed.postClose !== false };
}

export function saveLifecycleSettings(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  brokerOnly(user);
  run(
    deps.db,
    `UPDATE realtor_settings SET review_link = ?, lifecycle_json = ?, updated_at = ? WHERE company_id = ?`,
    text(body.reviewLink),
    JSON.stringify({ postClose: body.postClose !== false }),
    deps.now().toISOString(),
    user.companyId,
  );
  return lifecycleSettings(deps.db, user.companyId);
}

export function getLifecycleSettings(deps: AppDeps, user: SessionUser) {
  return lifecycleSettings(deps.db, user.companyId);
}

function queueDraft(deps: AppDeps, user: SessionUser, dealId: string, key: string, body: string, channel: "sms" | "email", scheduledFor: string | null) {
  const existing = one(deps.db, `SELECT id FROM deal_messages WHERE company_id = ? AND deal_id = ? AND provider_message_id = ?`, user.companyId, dealId, key);
  if (existing) return;
  const party = one<{ id: string; name: string }>(deps.db, `SELECT id, name FROM deal_parties WHERE company_id = ? AND deal_id = ? AND role IN ('buyer', 'seller') ORDER BY role LIMIT 1`, user.companyId, dealId)
    ?? one<{ id: string; name: string }>(deps.db, `SELECT id, name FROM deal_parties WHERE company_id = ? AND deal_id = ? LIMIT 1`, user.companyId, dealId);
  if (!party) return;
  const agent = one<{ name: string }>(deps.db, `SELECT name FROM users WHERE id = ?`, user.id);
  const textBody = body.replaceAll("{client}", party.name).replaceAll("{agent}", agent?.name || "your agent");
  run(
    deps.db,
    `INSERT INTO deal_messages (
      id, company_id, deal_id, party_id, channel, direction, body, subject, status, automated, ai_draft, provider_message_id, quiet_hours_warning, scheduled_for, created_at
    ) VALUES (?, ?, ?, ?, ?, 'outbound', ?, ?, 'draft', 1, 0, ?, 0, ?, ?)`,
    id("dmsg"),
    user.companyId,
    dealId,
    party.id,
    channel,
    textBody,
    channel === "email" ? "About your closing" : null,
    key,
    scheduledFor,
    deps.now().toISOString(),
  );
}

export function queueWireDrafts(deps: AppDeps, user: SessionUser, dealId: string) {
  const deal = one<{ closing_date: string | null }>(deps.db, `SELECT closing_date FROM deals WHERE id = ? AND company_id = ?`, dealId, user.companyId);
  const line = `Hi {client}, it's {agent}. ${WIRE_WARNING}`;
  queueDraft(deps, user, dealId, "lifecycle:wire-contract", line, "sms", null);
  queueDraft(deps, user, dealId, "lifecycle:wire-contract-email", line, "email", null);
  if (deal?.closing_date) {
    const when = new Date(`${deal.closing_date}T12:00:00.000Z`);
    when.setUTCDate(when.getUTCDate() - 3);
    queueDraft(deps, user, dealId, "lifecycle:wire-closing", line, "sms", when.toISOString());
    queueDraft(deps, user, dealId, "lifecycle:wire-closing-email", line, "email", when.toISOString());
  }
}

export function queuePostCloseDrafts(deps: AppDeps, user: SessionUser, dealId: string) {
  const settings = lifecycleSettings(deps.db, user.companyId);
  if (!settings.postClose) return;
  const deal = one<{ closing_date: string | null }>(deps.db, `SELECT closing_date FROM deals WHERE id = ? AND company_id = ?`, dealId, user.companyId);
  const review = settings.reviewLink
    ? `Hi {client}, it's {agent}. If you have a minute, a short review helps other people find us. ${settings.reviewLink}`
    : "Hi {client}, it's {agent}. If you have a minute, a short review helps other people find us. I'll send the review link once it is on file.";
  queueDraft(deps, user, dealId, "lifecycle:review", review, "email", null);
  queueDraft(deps, user, dealId, "lifecycle:referral", "Hi {client}, it's {agent}. If someone you know is thinking about buying or selling, I would be glad to help them.", "email", null);
  if (deal?.closing_date) {
    const when = new Date(`${deal.closing_date}T12:00:00.000Z`);
    when.setUTCDate(when.getUTCDate() + 365);
    queueDraft(deps, user, dealId, "lifecycle:anniversary", "Hi {client}, it's {agent}. It has been a year at the house. I hope it still feels like home.", "email", when.toISOString());
  }
}

export function ensureCalendarFeed(deps: AppDeps, user: SessionUser) {
  const existing = one<{ token: string; revoked_at: string | null }>(deps.db, `SELECT token, revoked_at FROM deal_calendar_feeds WHERE user_id = ? AND company_id = ?`, user.id, user.companyId);
  if (existing && !existing.revoked_at) return { path: `/dealsteward/calendar/feed/${existing.token}.ics`, revoked: false };
  if (existing?.revoked_at) return { path: null, revoked: true };
  const token = randomBytes(32).toString("base64url");
  run(deps.db, `INSERT INTO deal_calendar_feeds (user_id, company_id, token, created_at) VALUES (?, ?, ?, ?)`, user.id, user.companyId, token, deps.now().toISOString());
  return { path: `/dealsteward/calendar/feed/${token}.ics`, revoked: false };
}

export function revokeCalendarFeed(deps: AppDeps, user: SessionUser) {
  run(deps.db, `UPDATE deal_calendar_feeds SET revoked_at = ? WHERE user_id = ? AND company_id = ?`, deps.now().toISOString(), user.id, user.companyId);
  return { revoked: true, path: null };
}

export function regenerateCalendarFeed(deps: AppDeps, user: SessionUser) {
  const token = randomBytes(32).toString("base64url");
  const existing = one(deps.db, `SELECT user_id FROM deal_calendar_feeds WHERE user_id = ? AND company_id = ?`, user.id, user.companyId);
  if (existing) run(deps.db, `UPDATE deal_calendar_feeds SET token = ?, revoked_at = NULL, created_at = ? WHERE user_id = ? AND company_id = ?`, token, deps.now().toISOString(), user.id, user.companyId);
  else run(deps.db, `INSERT INTO deal_calendar_feeds (user_id, company_id, token, created_at) VALUES (?, ?, ?, ?)`, user.id, user.companyId, token, deps.now().toISOString());
  return { path: `/dealsteward/calendar/feed/${token}.ics`, revoked: false };
}

export function publicCalendarFeed(deps: AppDeps, token: string): string {
  const feed = one<{ user_id: string; company_id: string; revoked_at: string | null }>(deps.db, `SELECT user_id, company_id, revoked_at FROM deal_calendar_feeds WHERE token = ?`, token);
  if (!feed || feed.revoked_at) throw new ApiError(404, "NOT_FOUND", "This calendar link is not active.");
  const row = one<{ id: string; name: string; email: string; role: string }>(deps.db, `SELECT id, name, email, role FROM users WHERE id = ? AND company_id = ?`, feed.user_id, feed.company_id);
  if (!row) throw new ApiError(404, "NOT_FOUND", "This calendar link is not active.");
  const from = "2020-01-01";
  const to = "2035-01-01";
  return calendarIcs(deps, sessionFrom(row, feed.company_id), { from, to });
}

export async function syncCalendars(deps: AppDeps, user: SessionUser) {
  const events = many<{ title: string; start_at: string }>(deps.db, `SELECT title, start_at FROM deal_events WHERE company_id = ? AND agent_id = ? AND status != 'canceled' ORDER BY start_at LIMIT 20`, user.companyId, user.id);
  const payload = events.map((row) => ({ title: row.title, start: row.start_at }));
  const oneProvider = async (provider: "google_calendar" | "outlook") => {
    if (!providerConfigured(provider)) return { configured: false, connected: false, pushed: 0, pulled: 0 };
    try {
      return { configured: true, connected: true, ...(await pushCalendar(deps, user.companyId, provider, payload)) };
    } catch (error) {
      if (error instanceof ApiError && error.code === "NOT_CONNECTED") return { configured: true, connected: false, pushed: 0, pulled: 0 };
      throw error;
    }
  };
  return { google: await oneProvider("google_calendar"), outlook: await oneProvider("outlook") };
}

export function integrationsOverview(deps: AppDeps, user: SessionUser) {
  return { providers: connectionStatus(deps.db, user.companyId), wireWarning: WIRE_WARNING, disclaimer: AUTOPILOT_DISCLAIMER };
}

export function isConnectProvider(value: string): value is ConnectProvider {
  return value === "docusign" || value === "dotloop" || value === "google_calendar" || value === "outlook";
}
