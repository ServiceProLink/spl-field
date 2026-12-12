import { isPublicDemoCompany } from "../publicDemoIds";
import { SMS_OPT_OUT_FOOTER } from "@serviceprolink/shared";
import { id, one, many, run, type DB } from "../db";

export type TermsVersion = { id: string; version: number; body: string; savedBy: string | null; savedAt: string };

/**
 * GoHighLevel delivery for estimate and notification sends.
 * A direct send requires both GHL_ALLOW_OUTBOUND=1 and the company's ghl_direct_send flag.
 * With the flag unset, nothing leaves the app (blocked). With the flag set and the company
 * still in test mode, the message is stored as a draft and is not posted to GoHighLevel.
 * The mock client is only called for a direct send.
 */
export function ghlDelivery(db: DB, companyId: string): "blocked" | "draft" | "direct" {
  // The demo never sends, even if someone sets GHL_ALLOW_OUTBOUND there by mistake (same rule as globalOutboundOn).
  if (process.env.GHL_ALLOW_OUTBOUND !== "1" || process.env.DEMO_MODE === "1") return "blocked";
  // The public demo company (GB-118) never sends: every customer message stays an Outbox preview.
  if (isPublicDemoCompany(companyId)) return "blocked";
  const row = one<{ ghl_direct_send: number }>(db, `SELECT ghl_direct_send FROM companies WHERE id = ?`, companyId);
  return row?.ghl_direct_send ? "direct" : "draft";
}

export function withStopFooter(body: string): string {
  if (body.includes(SMS_OPT_OUT_FOOTER)) return body;
  return `${body.trim()}\n\n${SMS_OPT_OUT_FOOTER}`;
}

export function listTermsVersions(db: DB, companyId: string): TermsVersion[] {
  return many<{ id: string; version: number; body: string; saved_by: string | null; saved_at: string }>(
    db,
    `SELECT id, version, body, saved_by, saved_at FROM terms_versions WHERE company_id = ? ORDER BY version`,
    companyId,
  ).map((row) => ({ id: row.id, version: row.version, body: row.body, savedBy: row.saved_by, savedAt: row.saved_at }));
}

/** Insert version 1 from the current company text when history is empty. Never rewrites an existing row. */
export function ensureTermsHistory(db: DB, companyId: string, savedBy: string | null, now: string): TermsVersion {
  const existing = listTermsVersions(db, companyId);
  if (existing.length) return existing[existing.length - 1];
  const company = one<{ terms_text: string | null }>(db, `SELECT terms_text FROM companies WHERE id = ?`, companyId);
  const body = company?.terms_text ?? "";
  const versionId = id("terms");
  run(
    db,
    `INSERT INTO terms_versions (id, company_id, version, body, saved_by, saved_at) VALUES (?, ?, 1, ?, ?, ?)`,
    versionId,
    companyId,
    body,
    savedBy,
    now,
  );
  return { id: versionId, version: 1, body, savedBy, savedAt: now };
}

/** A changed body becomes a new version. An unchanged body keeps the current version. */
export function saveTermsVersion(db: DB, companyId: string, body: string, savedBy: string | null, now: string): TermsVersion {
  const history = listTermsVersions(db, companyId);
  const latest = history[history.length - 1];
  if (latest && latest.body === body) return latest;
  const version = (latest?.version ?? 0) + 1;
  const versionId = id("terms");
  run(
    db,
    `INSERT INTO terms_versions (id, company_id, version, body, saved_by, saved_at) VALUES (?, ?, ?, ?, ?, ?)`,
    versionId,
    companyId,
    version,
    body,
    savedBy,
    now,
  );
  run(db, `UPDATE companies SET terms_text = ? WHERE id = ?`, body, companyId);
  return { id: versionId, version, body, savedBy, savedAt: now };
}

export function termsVersionByNumber(db: DB, companyId: string, version: number): TermsVersion | undefined {
  const row = one<{ id: string; version: number; body: string; saved_by: string | null; saved_at: string }>(
    db,
    `SELECT id, version, body, saved_by, saved_at FROM terms_versions WHERE company_id = ? AND version = ?`,
    companyId,
    version,
  );
  if (!row) return undefined;
  return { id: row.id, version: row.version, body: row.body, savedBy: row.saved_by, savedAt: row.saved_at };
}
