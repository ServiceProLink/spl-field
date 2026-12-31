import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { esignInvite, ESIGN_CONSENT } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal } from "./access";
import { emitDealStewardEvent } from "./integrations";
import { renderApprovedPdf } from "./pdf";
import { syncPlaybookChecklist } from "./playbooks";
import { generateContractPdf } from "./service";

type RequestRow = {
  id: string;
  company_id: string;
  deal_id: string;
  draft_id: string | null;
  document_id: string | null;
  title: string;
  document_sha256: string;
  storage_path: string;
  status: string;
  created_by: string;
  created_at: string;
  completed_at: string | null;
  certificate_path: string | null;
};

type SignerRow = {
  id: string;
  request_id: string;
  company_id: string;
  role: string;
  name: string;
  email: string | null;
  token: string;
  status: string;
  viewed_at: string | null;
  signed_at: string | null;
  declined_at: string | null;
  ip: string | null;
  user_agent: string | null;
  esign_consent_at: string | null;
  esign_consent_text: string | null;
  signature_type: string | null;
  signature_data: string | null;
  signed_document_sha256: string | null;
};

const ROLES = new Set(["buyer", "seller", "co_op_agent"]);

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function token(): string {
  return randomBytes(32).toString("base64url");
}

function audit(db: DB, companyId: string, requestId: string, signerId: string | null, action: string, detail: unknown, ip: string | null, userAgent: string | null, now: string) {
  run(
    db,
    `INSERT INTO signature_audit (id, company_id, request_id, signer_id, action, ip, user_agent, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id("saud"),
    companyId,
    requestId,
    signerId,
    action,
    ip,
    userAgent,
    JSON.stringify(detail),
    now,
  );
}

function presentSigner(row: SignerRow, includeToken: boolean) {
  return {
    id: row.id,
    role: row.role,
    name: row.name,
    email: row.email,
    status: row.status,
    viewedAt: row.viewed_at,
    signedAt: row.signed_at,
    declinedAt: row.declined_at,
    ip: row.ip,
    userAgent: row.user_agent,
    esignConsentAt: row.esign_consent_at,
    signatureType: row.signature_type,
    ...(includeToken ? { token: row.token, signPath: `/sign/${row.token}` } : {}),
  };
}

function presentRequest(db: DB, row: RequestRow, includeTokens: boolean) {
  const signers = many<SignerRow>(db, `SELECT * FROM signature_signers WHERE request_id = ? AND company_id = ? ORDER BY name`, row.id, row.company_id);
  const trail = many<Record<string, unknown>>(db, `SELECT action, ip, user_agent, detail_json, created_at, signer_id FROM signature_audit WHERE request_id = ? AND company_id = ? ORDER BY created_at`, row.id, row.company_id);
  return {
    id: row.id,
    companyId: row.company_id,
    dealId: row.deal_id,
    draftId: row.draft_id,
    documentId: row.document_id,
    title: row.title,
    documentSha256: row.document_sha256,
    status: row.status,
    createdAt: row.created_at,
    completedAt: row.completed_at,
    certificateReady: Boolean(row.certificate_path),
    signers: signers.map((signer) => presentSigner(signer, includeTokens)),
    audit: trail.map((item) => ({ action: item.action, signerId: item.signer_id, ip: item.ip, userAgent: item.user_agent, at: item.created_at, detail: JSON.parse(String(item.detail_json)) })),
  };
}

export function createSignatureRequest(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  const deal = assertDeal(deps.db, user, dealId);
  const signers = Array.isArray(body.signers) ? body.signers : [];
  if (signers.length === 0) throw new ApiError(400, "BAD_REQUEST", "Add at least one signer.");
  const draftId = text(body.draftId) || null;
  const documentId = text(body.documentId) || null;
  if (!draftId && !documentId) throw new ApiError(400, "BAD_REQUEST", "Choose an approved contract or a vault document.");
  let bytes: Buffer;
  let title = text(body.title);
  if (draftId) {
    const draft = one<{ id: string; approval_status: string; storage_path: string | null; deal_id: string }>(deps.db, `SELECT id, approval_status, storage_path, deal_id FROM contract_drafts WHERE id = ? AND company_id = ?`, draftId, user.companyId);
    if (!draft || draft.deal_id !== dealId) throw new ApiError(404, "NOT_FOUND", "Contract draft not found.");
    if (draft.approval_status !== "approved" && draft.approval_status !== "exported") {
      throw new ApiError(409, "APPROVAL_REQUIRED", "Approve the contract before sending it for signature.");
    }
    if (!draft.storage_path) generateContractPdf(deps, user, draftId);
    const fresh = one<{ storage_path: string }>(deps.db, `SELECT storage_path FROM contract_drafts WHERE id = ? AND company_id = ?`, draftId, user.companyId);
    if (!fresh?.storage_path) throw new ApiError(409, "APPROVAL_REQUIRED", "The approved PDF is not ready.");
    bytes = readFileSync(fresh.storage_path);
    title = title || `Contract for ${deal.property_address}`;
  } else {
    const doc = one<{ storage_path: string; name: string; deal_id: string }>(deps.db, `SELECT storage_path, name, deal_id FROM deal_documents WHERE id = ? AND company_id = ?`, documentId, user.companyId);
    if (!doc || doc.deal_id !== dealId) throw new ApiError(404, "NOT_FOUND", "Document not found.");
    bytes = readFileSync(doc.storage_path);
    title = title || doc.name;
  }
  const hash = sha256(bytes);
  const requestId = id("sig");
  const folder = path.join(deps.uploadDir, "dealsteward", user.companyId, "signatures");
  mkdirSync(folder, { recursive: true });
  const storage = path.join(folder, `${requestId}.pdf`);
  writeFileSync(storage, bytes);
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO signature_requests (id, company_id, deal_id, draft_id, document_id, title, document_sha256, storage_path, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    requestId,
    user.companyId,
    dealId,
    draftId,
    documentId,
    title,
    hash,
    storage,
    user.id,
    now,
  );
  const created: { name: string; role: string; token: string }[] = [];
  for (const raw of signers) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    const role = text(record.role);
    const name = text(record.name);
    if (!ROLES.has(role) || !name) throw new ApiError(400, "BAD_REQUEST", "Each signer needs a name and a role of buyer, seller, or co_op_agent.");
    const signerToken = token();
    run(
      deps.db,
      `INSERT INTO signature_signers (id, request_id, company_id, role, name, email, token, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
      id("ssgn"),
      requestId,
      user.companyId,
      role,
      name,
      text(record.email) || null,
      signerToken,
    );
    created.push({ name, role, token: signerToken });
  }
  if (created.length === 0) throw new ApiError(400, "BAD_REQUEST", "Add at least one signer.");
  audit(deps.db, user.companyId, requestId, null, "created", { hash, signers: created.map((item) => item.role) }, null, null, now);
  const row = one<RequestRow>(deps.db, `SELECT * FROM signature_requests WHERE id = ? AND company_id = ?`, requestId, user.companyId)!;
  const brokerage = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, user.companyId)?.name || "the brokerage";
  return {
    request: presentRequest(deps.db, row, true),
    invites: created.map((item) => ({
      name: item.name,
      role: item.role,
      needsApproval: true,
      draft: esignInvite({ signerName: item.name, agentName: user.name, brokerageName: brokerage, documentTitle: title }),
    })),
  };
}

export function listSignatureRequests(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  const rows = many<RequestRow>(deps.db, `SELECT * FROM signature_requests WHERE deal_id = ? AND company_id = ? ORDER BY created_at DESC`, dealId, user.companyId);
  return { requests: rows.map((row) => presentRequest(deps.db, row, true)) };
}

export function getSignatureRequest(deps: AppDeps, user: SessionUser, requestId: string) {
  const row = one<RequestRow>(deps.db, `SELECT * FROM signature_requests WHERE id = ? AND company_id = ?`, requestId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Signature request not found.");
  assertDeal(deps.db, user, row.deal_id);
  return { request: presentRequest(deps.db, row, true) };
}

function signerByToken(db: DB, rawToken: string): { request: RequestRow; signer: SignerRow } {
  const signer = one<SignerRow>(db, `SELECT * FROM signature_signers WHERE token = ?`, rawToken);
  if (!signer) throw new ApiError(404, "NOT_FOUND", "This signing link is not valid.");
  const request = one<RequestRow>(db, `SELECT * FROM signature_requests WHERE id = ? AND company_id = ?`, signer.request_id, signer.company_id);
  if (!request) throw new ApiError(404, "NOT_FOUND", "This signing link is not valid.");
  return { request, signer };
}

export function publicSignature(deps: AppDeps, rawToken: string, meta: { ip: string | null; userAgent: string | null }) {
  const { request, signer } = signerByToken(deps.db, rawToken);
  const now = deps.now().toISOString();
  if (signer.status === "pending") {
    run(deps.db, `UPDATE signature_signers SET status = 'viewed', viewed_at = ? WHERE id = ? AND company_id = ?`, now, signer.id, signer.company_id);
    audit(deps.db, request.company_id, request.id, signer.id, "viewed", {}, meta.ip, meta.userAgent, now);
  }
  const fresh = signerByToken(deps.db, rawToken);
  return {
    title: fresh.request.title,
    documentSha256: fresh.request.document_sha256,
    status: fresh.signer.status,
    signerName: fresh.signer.name,
    role: fresh.signer.role,
    esignConsent: ESIGN_CONSENT,
    requestStatus: fresh.request.status,
    certificateReady: Boolean(fresh.request.certificate_path),
  };
}

export function publicSignaturePdf(deps: AppDeps, rawToken: string): { bytes: Buffer; filename: string } {
  const { request } = signerByToken(deps.db, rawToken);
  return { bytes: readFileSync(request.storage_path), filename: "document.pdf" };
}

function finishIfComplete(deps: AppDeps, request: RequestRow, now: string) {
  const signers = many<SignerRow>(deps.db, `SELECT * FROM signature_signers WHERE request_id = ?`, request.id);
  if (signers.some((signer) => signer.status === "declined")) {
    run(deps.db, `UPDATE signature_requests SET status = 'declined' WHERE id = ? AND company_id = ?`, request.id, request.company_id);
    return;
  }
  if (!signers.every((signer) => signer.status === "signed")) return;
  const lines = [
    "DealSteward electronic signature record",
    request.title,
    `Document SHA-256: ${request.document_sha256}`,
    `Completed: ${now}`,
    "",
    ...signers.map((signer) => `${signer.name} (${signer.role}) signed ${signer.signed_at} from ${signer.ip ?? "unknown ip"} using a ${signer.signature_type} signature.`),
    "",
    "Each signer checked the E-SIGN consent before signing.",
  ];
  const certificate = renderApprovedPdf("Signature record", lines);
  const storage = path.join(path.dirname(request.storage_path), `${request.id}-certificate.pdf`);
  writeFileSync(storage, certificate);
  run(deps.db, `UPDATE signature_requests SET status = 'completed', completed_at = ?, certificate_path = ? WHERE id = ? AND company_id = ?`, now, storage, request.id, request.company_id);
  audit(deps.db, request.company_id, request.id, null, "completed", { hash: request.document_sha256 }, null, null, now);
  emitDealStewardEvent(deps.db, request.company_id, "signature.completed", { requestId: request.id, dealId: request.deal_id, documentSha256: request.document_sha256 }, new Date(now));
  syncPlaybookChecklist(deps.db, request.company_id, request.deal_id, new Date(now));
}

export function signDocument(deps: AppDeps, rawToken: string, body: Record<string, unknown>, meta: { ip: string | null; userAgent: string | null }) {
  const { request, signer } = signerByToken(deps.db, rawToken);
  if (signer.status === "signed" || signer.status === "declined") throw new ApiError(409, "ALREADY_DONE", "This signer already responded.");
  if (body.decline === true) {
    const now = deps.now().toISOString();
    run(deps.db, `UPDATE signature_signers SET status = 'declined', declined_at = ?, ip = ?, user_agent = ? WHERE id = ? AND company_id = ?`, now, meta.ip, meta.userAgent, signer.id, signer.company_id);
    audit(deps.db, request.company_id, request.id, signer.id, "declined", {}, meta.ip, meta.userAgent, now);
    finishIfComplete(deps, request, now);
    return { status: "declined" };
  }
  if (body.esignConsent !== true || text(body.consentText) !== ESIGN_CONSENT) {
    throw new ApiError(400, "ESIGN_REQUIRED", "Check the E-SIGN consent before signing.");
  }
  const signatureType = text(body.signatureType);
  const signatureData = text(body.signatureData);
  if ((signatureType !== "typed" && signatureType !== "drawn") || signatureData.length < 2) {
    throw new ApiError(400, "BAD_REQUEST", "Add a typed or drawn signature.");
  }
  if (signatureData.length > 200_000) throw new ApiError(400, "BAD_REQUEST", "That signature image is too large.");
  const now = deps.now().toISOString();
  run(
    deps.db,
    `UPDATE signature_signers SET status = 'signed', signed_at = ?, ip = ?, user_agent = ?, esign_consent_at = ?, esign_consent_text = ?, signature_type = ?, signature_data = ?, signed_document_sha256 = ? WHERE id = ? AND company_id = ?`,
    now,
    meta.ip,
    meta.userAgent,
    now,
    ESIGN_CONSENT,
    signatureType,
    signatureData,
    request.document_sha256,
    signer.id, signer.company_id,
  );
  audit(deps.db, request.company_id, request.id, signer.id, "signed", { hash: request.document_sha256, signatureType }, meta.ip, meta.userAgent, now);
  finishIfComplete(deps, request, now);
  const fresh = one<RequestRow>(deps.db, `SELECT * FROM signature_requests WHERE id = ?`, request.id)!;
  return { status: "signed", requestStatus: fresh.status };
}

export function readCertificate(deps: AppDeps, user: SessionUser, requestId: string): { bytes: Buffer; filename: string } {
  const row = one<RequestRow>(deps.db, `SELECT * FROM signature_requests WHERE id = ? AND company_id = ?`, requestId, user.companyId);
  if (!row?.certificate_path) throw new ApiError(404, "NOT_FOUND", "The signature record is not ready.");
  assertDeal(deps.db, user, row.deal_id);
  return { bytes: readFileSync(row.certificate_path), filename: "signature-record.pdf" };
}

export function publicCertificate(deps: AppDeps, rawToken: string): { bytes: Buffer; filename: string } {
  const { request } = signerByToken(deps.db, rawToken);
  if (!request.certificate_path) throw new ApiError(404, "NOT_FOUND", "The signature record is not ready.");
  return { bytes: readFileSync(request.certificate_path), filename: "signature-record.pdf" };
}
