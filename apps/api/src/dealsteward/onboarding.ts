import { createHash, randomBytes } from "node:crypto";
import { canManageBrokerage } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "../services/errors";
import { isPlatformAdmin } from "../services/platform";
import type { AppDeps, SessionUser } from "../services/types";
const DEALSTEWARD_DEMO_COMPANY_ID = "co_ds_demo";

function isDealStewardDemoCompany(companyId: string): boolean {
  return companyId === DEALSTEWARD_DEMO_COMPANY_ID;
}

export const DEALSTEWARD_DEMO_ONBOARDING_TOKEN = "harbor-pine-onboarding-demo";

type LinkRow = {
  id: string;
  company_id: string | null;
  token_hash: string;
  label: string;
  created_by: string | null;
  created_at: string;
  expires_at: string | null;
  submitted_at: string | null;
  revoked_at: string | null;
  demo: number;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function hashToken(token: string): string {
  return createHash("sha256").update(`dealsteward-onboarding:${token}`).digest("hex");
}

function canManageOnboarding(db: DB, user: SessionUser): boolean {
  return canManageBrokerage(user.role) || isPlatformAdmin(db, user.id);
}

function requireOnboardingAdmin(db: DB, user: SessionUser): void {
  if (!canManageOnboarding(db, user)) throw new ApiError(403, "FORBIDDEN", "Only a managing broker or platform admin can manage onboarding links.");
}

function publicPath(token: string): string {
  return `/onboarding/${token}`;
}

function linkByToken(db: DB, token: string): LinkRow | undefined {
  if (!token || token.length < 8 || token.length > 80) return undefined;
  return one<LinkRow>(db, `SELECT * FROM dealsteward_onboarding_links WHERE token_hash = ?`, hashToken(token));
}

function assertOpen(row: LinkRow | undefined, now: Date): LinkRow {
  if (!row || row.revoked_at) throw new ApiError(404, "NOT_FOUND", "This onboarding link is not available.");
  if (row.expires_at && row.expires_at < now.toISOString()) throw new ApiError(410, "GONE", "This onboarding link has expired.");
  return row;
}

export function ensureDemoOnboardingLink(db: DB, now: Date): void {
  const hash = hashToken(DEALSTEWARD_DEMO_ONBOARDING_TOKEN);
  if (one(db, `SELECT id FROM dealsteward_onboarding_links WHERE token_hash = ?`, hash)) return;
  run(
    db,
    `INSERT INTO dealsteward_onboarding_links (id, company_id, token_hash, label, created_by, created_at, expires_at, demo)
     VALUES ('dsl_ds_onboard_demo', ?, ?, 'Harbor & Pine demo preview', 'usr_ds_maya', ?, NULL, 1)`,
    DEALSTEWARD_DEMO_COMPANY_ID,
    hash,
    now.toISOString(),
  );
}

export function listOnboardingLinks(deps: AppDeps, user: SessionUser) {
  requireOnboardingAdmin(deps.db, user);
  if (isDealStewardDemoCompany(user.companyId)) ensureDemoOnboardingLink(deps.db, deps.now());
  const rows = many<LinkRow>(
    deps.db,
    `SELECT * FROM dealsteward_onboarding_links WHERE company_id = ? ORDER BY created_at DESC`,
    user.companyId,
  );
  const submissions = many<{ id: string; link_id: string; payload_json: string; created_at: string }>(
    deps.db,
    `SELECT id, link_id, payload_json, created_at FROM dealsteward_onboarding_submissions WHERE company_id = ? ORDER BY created_at DESC`,
    user.companyId,
  );
  return {
    demoPreviewPath: isDealStewardDemoCompany(user.companyId) ? publicPath(DEALSTEWARD_DEMO_ONBOARDING_TOKEN) : null,
    links: rows.map((row) => ({
      id: row.id,
      label: row.label,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      submittedAt: row.submitted_at,
      revokedAt: row.revoked_at,
      demo: row.demo === 1,
      path: row.demo === 1 ? publicPath(DEALSTEWARD_DEMO_ONBOARDING_TOKEN) : null,
    })),
    submissions: submissions.map((row) => {
      const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
      return {
        id: row.id,
        linkId: row.link_id,
        createdAt: row.created_at,
        brokerageName: text(payload.brokerageName) || "Untitled brokerage",
        kind: text(payload.kind) || "brokerage",
        state: text(payload.state),
      };
    }),
  };
}

export function createOnboardingLink(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  requireOnboardingAdmin(deps.db, user);
  const now = deps.now();
  const token = randomBytes(24).toString("base64url");
  const linkId = id("dsl");
  const label = text(body.label) || "Brokerage onboarding";
  const days = typeof body.expiresInDays === "number" && body.expiresInDays > 0 ? Math.min(90, Math.floor(body.expiresInDays)) : 30;
  const expires = new Date(now.getTime() + days * 86_400_000).toISOString();
  run(
    deps.db,
    `INSERT INTO dealsteward_onboarding_links (id, company_id, token_hash, label, created_by, created_at, expires_at, demo)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
    linkId,
    user.companyId,
    hashToken(token),
    label,
    user.id,
    now.toISOString(),
    expires,
  );
  return { id: linkId, token, path: publicPath(token), label, expiresAt: expires };
}

export function revokeOnboardingLink(deps: AppDeps, user: SessionUser, linkId: string) {
  requireOnboardingAdmin(deps.db, user);
  const row = one<LinkRow>(deps.db, `SELECT * FROM dealsteward_onboarding_links WHERE id = ? AND company_id = ?`, linkId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Onboarding link not found.");
  if (row.demo === 1) throw new ApiError(409, "CONFLICT", "The sample preview link stays available for the demo.");
  run(deps.db, `UPDATE dealsteward_onboarding_links SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND company_id = ?`, deps.now().toISOString(), linkId, user.companyId);
  return { ok: true };
}

export function getOnboardingSubmission(deps: AppDeps, user: SessionUser, submissionId: string) {
  requireOnboardingAdmin(deps.db, user);
  const row = one<{ id: string; link_id: string; payload_json: string; created_at: string }>(
    deps.db,
    `SELECT id, link_id, payload_json, created_at FROM dealsteward_onboarding_submissions WHERE id = ? AND company_id = ?`,
    submissionId,
    user.companyId,
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "Onboarding submission not found.");
  return { id: row.id, linkId: row.link_id, createdAt: row.created_at, payload: JSON.parse(row.payload_json) as Record<string, unknown> };
}

export function publicOnboardingForm(deps: AppDeps, token: string) {
  const row = assertOpen(linkByToken(deps.db, token), deps.now());
  const company = row.company_id ? one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, row.company_id) : undefined;
  return {
    label: row.label,
    demo: row.demo === 1,
    submitted: Boolean(row.submitted_at) && row.demo !== 1,
    brokerageName: company?.name ?? "",
    product: "DealSteward",
  };
}

function cleanAgents(raw: unknown): { name: string; email: string; phone: string; license: string }[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 40).map((item) => {
    const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
    return { name: text(row.name), email: text(row.email), phone: text(row.phone), license: text(row.license) };
  }).filter((row) => row.name);
}

function cleanSources(raw: unknown): string[] {
  const allowed = new Set(["zillow", "realtor_com", "google_ppc", "meta", "zapier_ghl", "sphere", "other"]);
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((item) => text(item)).filter((item) => allowed.has(item)))];
}

export function submitOnboardingForm(deps: AppDeps, token: string, body: Record<string, unknown>) {
  const row = assertOpen(linkByToken(deps.db, token), deps.now());
  if (row.submitted_at && row.demo !== 1) throw new ApiError(409, "CONFLICT", "This onboarding link was already submitted.");
  const brokerageName = text(body.brokerageName);
  if (!brokerageName) throw new ApiError(400, "BAD_REQUEST", "Brokerage or team name is required.");
  const kind = text(body.kind) === "solo" ? "solo" : "brokerage";
  const esign = text(body.esignPreference);
  if (esign && !["built_in", "docusign", "dotloop"].includes(esign)) throw new ApiError(400, "BAD_REQUEST", "Choose built-in e-sign, DocuSign, or Dotloop.");
  const payload = {
    kind,
    brokerageName,
    state: text(body.state),
    brokerageLicense: text(body.brokerageLicense),
    mlsBoard: text(body.mlsBoard),
    mlsBoardId: text(body.mlsBoardId),
    managingBrokerName: text(body.managingBrokerName),
    managingBrokerEmail: text(body.managingBrokerEmail),
    managingBrokerPhone: text(body.managingBrokerPhone),
    tcName: text(body.tcName),
    tcEmail: text(body.tcEmail),
    tcPhone: text(body.tcPhone),
    agents: cleanAgents(body.agents),
    logoNote: text(body.logoNote),
    primaryColor: text(body.primaryColor),
    accentColor: text(body.accentColor),
    leadSources: cleanSources(body.leadSources),
    leadSourceNotes: text(body.leadSourceNotes),
    esignPreference: esign || "built_in",
    documentSetup: text(body.documentSetup),
    smsNotes: text(body.smsNotes),
    emailNotes: text(body.emailNotes),
  };
  const now = deps.now();
  const submissionId = id("dsub");
  run(
    deps.db,
    `INSERT INTO dealsteward_onboarding_submissions (id, link_id, company_id, payload_json, created_at) VALUES (?, ?, ?, ?, ?)`,
    submissionId,
    row.id,
    row.company_id,
    JSON.stringify(payload),
    now.toISOString(),
  );
  if (row.demo !== 1) {
    run(deps.db, `UPDATE dealsteward_onboarding_links SET submitted_at = ? WHERE id = ?`, now.toISOString(), row.id);
  }
  return { ok: true, submissionId, demo: row.demo === 1, sent: false as const };
}
