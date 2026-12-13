import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DOCUMENT_CATEGORIES, REVIEW_STATUSES, canSeeEveryDeal } from "@serviceprolink/shared";
import { id, many, one, run } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal, officeOnly } from "./access";
import { emitDealStewardEvent } from "./integrations";
import { syncPlaybookChecklist } from "./playbooks";

type DocRow = {
  id: string;
  company_id: string;
  deal_id: string;
  category: string;
  name: string;
  version: number;
  storage_path: string;
  file_url: string;
  sha256: string;
  content_type: string;
  uploaded_by: string;
  review_status: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_notes: string | null;
  created_at: string;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function present(row: DocRow) {
  return {
    id: row.id,
    companyId: row.company_id,
    dealId: row.deal_id,
    category: row.category,
    name: row.name,
    version: row.version,
    fileUrl: row.file_url,
    sha256: row.sha256,
    contentType: row.content_type,
    uploadedBy: row.uploaded_by,
    reviewStatus: row.review_status,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    reviewNotes: row.review_notes,
    createdAt: row.created_at,
    signatureStatus: "signature_status" in row ? (row as DocRow & { signature_status?: string | null }).signature_status ?? null : null,
    signedAt: "signed_at" in row ? (row as DocRow & { signed_at?: string | null }).signed_at ?? null : null,
    sourceProvider: "source_provider" in row ? (row as DocRow & { source_provider?: string | null }).source_provider ?? null : null,
    sharedWithClient: "shared_with_client" in row ? (row as DocRow & { shared_with_client?: number | null }).shared_with_client === 1 : false,
  };
}

export function listDocuments(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  const rows = many<DocRow>(deps.db, `SELECT * FROM deal_documents WHERE deal_id = ? AND company_id = ? ORDER BY name, version DESC`, dealId, user.companyId);
  const compliance = one<{ status: string; reviewed_by: string | null; reviewed_at: string | null; review_notes: string | null }>(deps.db, `SELECT status, reviewed_by, reviewed_at, review_notes FROM deal_compliance WHERE deal_id = ? AND company_id = ?`, dealId, user.companyId);
  return { documents: rows.map(present), dealReview: compliance ?? { status: "pending_review", reviewedBy: null, reviewedAt: null, reviewNotes: null } };
}

export function uploadDocument(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  assertDeal(deps.db, user, dealId);
  const category = text(body.category);
  if (!DOCUMENT_CATEGORIES.includes(category as (typeof DOCUMENT_CATEGORIES)[number])) throw new ApiError(400, "BAD_REQUEST", "Unknown document category.");
  const name = text(body.name);
  if (!name) throw new ApiError(400, "BAD_REQUEST", "Document name is required.");
  const bytes = Buffer.from(text(body.fileBase64), "base64");
  if (bytes.length < 8 || bytes.length > 12_000_000) throw new ApiError(400, "BAD_REQUEST", "Upload a file under 12 MB.");
  const contentType = text(body.contentType) || "application/pdf";
  const version = (one<{ version: number }>(deps.db, `SELECT COALESCE(MAX(version), 0) AS version FROM deal_documents WHERE company_id = ? AND deal_id = ? AND category = ? AND name = ?`, user.companyId, dealId, category, name)?.version ?? 0) + 1;
  const docId = id("ddoc");
  const folder = path.join(deps.uploadDir, "dealsteward", user.companyId, "documents");
  mkdirSync(folder, { recursive: true });
  const storage = path.join(folder, `${docId}`);
  writeFileSync(storage, bytes);
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO deal_documents (
      id, company_id, deal_id, category, name, version, storage_path, file_url, sha256, content_type, uploaded_by, review_status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_review', ?)`,
    docId,
    user.companyId,
    dealId,
    category,
    name,
    version,
    storage,
    `/dealsteward/documents/${docId}/file`,
    createHash("sha256").update(bytes).digest("hex"),
    contentType,
    user.id,
    now,
  );
  run(
    deps.db,
    `INSERT INTO deal_compliance (deal_id, company_id, status) VALUES (?, ?, 'pending_review') ON CONFLICT(deal_id) DO UPDATE SET status = 'pending_review', reviewed_by = NULL, reviewed_at = NULL`,
    dealId,
    user.companyId,
  );
  syncPlaybookChecklist(deps.db, user.companyId, dealId, deps.now());
  return { document: present(one<DocRow>(deps.db, `SELECT * FROM deal_documents WHERE id = ? AND company_id = ?`, docId, user.companyId)!) };
}

export function readDocumentFile(deps: AppDeps, user: SessionUser, docId: string): { bytes: Buffer; filename: string; contentType: string } {
  const row = one<DocRow>(deps.db, `SELECT * FROM deal_documents WHERE id = ? AND company_id = ?`, docId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Document not found.");
  assertDeal(deps.db, user, row.deal_id);
  return { bytes: readFileSync(row.storage_path), filename: row.name, contentType: row.content_type };
}

export function reviewDocument(deps: AppDeps, user: SessionUser, docId: string, body: Record<string, unknown>) {
  officeOnly(user);
  const row = one<DocRow>(deps.db, `SELECT * FROM deal_documents WHERE id = ? AND company_id = ?`, docId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Document not found.");
  const status = text(body.status);
  if (!REVIEW_STATUSES.includes(status as (typeof REVIEW_STATUSES)[number]) || status === "pending_review") {
    throw new ApiError(400, "BAD_REQUEST", "Status must be approved or needs_fix.");
  }
  const now = deps.now().toISOString();
  run(
    deps.db,
    `UPDATE deal_documents SET review_status = ?, reviewed_by = ?, reviewed_at = ?, review_notes = ? WHERE id = ? AND company_id = ?`,
    status,
    user.id,
    now,
    text(body.notes) || null,
    docId,
    user.companyId,
  );
  emitDealStewardEvent(deps.db, user.companyId, "document.reviewed", { documentId: docId, dealId: row.deal_id, status }, deps.now());
  syncPlaybookChecklist(deps.db, user.companyId, row.deal_id, deps.now());
  return { document: present(one<DocRow>(deps.db, `SELECT * FROM deal_documents WHERE id = ? AND company_id = ?`, docId, user.companyId)!) };
}

export function reviewDeal(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  officeOnly(user);
  assertDeal(deps.db, user, dealId);
  const status = text(body.status);
  if (!REVIEW_STATUSES.includes(status as (typeof REVIEW_STATUSES)[number])) throw new ApiError(400, "BAD_REQUEST", "Unknown review status.");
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
    text(body.notes) || null,
  );
  return listDocuments(deps, user, dealId);
}

export function complianceQueue(deps: AppDeps, user: SessionUser) {
  officeOnly(user);
  const mine = canSeeEveryDeal(user.role) ? "" : " AND d.agent_id = ?";
  const params = canSeeEveryDeal(user.role) ? [user.companyId] : [user.companyId, user.id];
  const documents = many<DocRow>(
    deps.db,
    `SELECT doc.* FROM deal_documents doc JOIN deals d ON d.id = doc.deal_id AND d.company_id = doc.company_id WHERE doc.company_id = ? AND doc.review_status = 'pending_review'${mine} ORDER BY doc.created_at`,
    ...params,
  );
  const deals = many<{ deal_id: string; status: string; property_address: string }>(
    deps.db,
    `SELECT c.deal_id, c.status, d.property_address FROM deal_compliance c JOIN deals d ON d.id = c.deal_id AND d.company_id = c.company_id WHERE c.company_id = ? AND c.status = 'pending_review'${mine}`,
    ...params,
  );
  return { documents: documents.map(present), deals };
}
