import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { IMAGE_TYPES } from "./jobs";
import { getEstimate } from "./office";
import type { AppDeps, SessionUser } from "./types";

/**
 * Photos on estimates, plus the office's "issue" list.
 * - Estimate photos (site / measurement / issue) can be added by anyone who can open the estimate (the office or the assigned estimator).
 * - They copy onto the job when the estimate is copied to a job (or straight away if the job already exists).
 * - Issue photos carry a note and show up in the office's issue list until someone marks them handled. Nothing is texted or emailed.
 */

export const ESTIMATE_PHOTO_CATEGORIES = ["site", "measurement", "issue"] as const;
const CARRY_CATEGORY: Record<string, string> = { site: "before", measurement: "before", issue: "issue" };

function cleanCaption(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
}

export function saveEstimatePhoto(deps: AppDeps, user: SessionUser, estimateId: string, input: { contentType?: unknown; dataBase64?: unknown; category?: unknown; caption?: unknown }) {
  const estimate = getEstimate(deps.db, user, estimateId); // 404 for other companies and for crew who aren't on it
  const contentType = String(input.contentType ?? "").toLowerCase();
  const ext = IMAGE_TYPES[contentType];
  if (!ext) throw new ApiError(400, "BAD_FILE", "Use a JPEG, PNG, WebP, or HEIC photo.");
  const bytes = Buffer.from(String(input.dataBase64 ?? "").replace(/^data:[^;]+;base64,/, ""), "base64");
  if (!bytes.length || bytes.length > 8_000_000) throw new ApiError(413, "FILE_TOO_LARGE", "Photos need to be under 8 MB.");
  let category = String(input.category ?? "site");
  if (!(ESTIMATE_PHOTO_CATEGORIES as readonly string[]).includes(category)) category = "site";
  const caption = cleanCaption(input.caption);
  if (category === "issue" && caption.length < 3) throw new ApiError(400, "NOTE_REQUIRED", "Add a short note about the issue so the office knows what to look at.");
  const photoId = id("ephoto");
  const dir = path.join(deps.uploadDir, user.companyId, "estimates", estimate.id);
  mkdirSync(dir, { recursive: true });
  const storagePath = path.join(dir, `${photoId}.${ext}`);
  writeFileSync(storagePath, bytes);
  const now = deps.now().toISOString();
  run(deps.db, `INSERT INTO estimate_photos (id, company_id, estimate_id, category, caption, storage_path, content_type, taken_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, photoId, user.companyId, estimate.id, category, caption || null, storagePath, contentType, user.id, now);
  run(deps.db, `UPDATE estimates SET updated_at = ? WHERE id = ? AND company_id = ?`, now, estimate.id, user.companyId);
  // If the estimate already became a job, the photo goes on the job too.
  const jobId = (estimate as { jobId?: string | null }).jobId ?? null;
  if (jobId) copyPhotoToJob(deps, estimate.id, jobId, photoId);
  return { id: photoId, category, caption: caption || null };
}

export function listEstimatePhotos(db: DB, user: SessionUser, estimateId: string) {
  const estimate = getEstimate(db, user, estimateId);
  return many<Record<string, unknown>>(
    db,
    `SELECT p.id, p.category, p.caption, p.content_type, p.created_at, p.resolved_at, p.taken_by, p.show_customer, u.name AS taken_by_name
     FROM estimate_photos p LEFT JOIN users u ON u.id = p.taken_by WHERE p.estimate_id = ? AND p.company_id = ? ORDER BY p.created_at`,
    estimate.id,
    user.companyId,
  ).map((row) => ({
    id: String(row.id),
    category: String(row.category),
    caption: row.caption ? String(row.caption) : null,
    contentType: String(row.content_type),
    takenBy: row.taken_by ? String(row.taken_by) : null,
    takenByName: row.taken_by_name ? String(row.taken_by_name) : null,
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
    showCustomer: Number(row.show_customer) === 1,
    createdAt: String(row.created_at),
  }));
}

export function readEstimatePhoto(db: DB, user: SessionUser, photoId: string): { path: string; contentType: string } {
  const photo = one<{ storage_path: string; content_type: string; estimate_id: string }>(db, `SELECT storage_path, content_type, estimate_id FROM estimate_photos WHERE id = ? AND company_id = ?`, photoId, user.companyId);
  if (!photo) throw new ApiError(404, "NOT_FOUND", "Photo not found.");
  getEstimate(db, user, photo.estimate_id);
  return { path: photo.storage_path, contentType: photo.content_type };
}

function copyPhotoToJob(deps: AppDeps, estimateId: string, jobId: string, estimatePhotoId: string) {
  const row = one<{ company_id: string; category: string; caption: string | null; storage_path: string; content_type: string; taken_by: string | null; created_at: string; resolved_at: string | null }>(
    deps.db,
    `SELECT company_id, category, caption, storage_path, content_type, taken_by, created_at, resolved_at FROM estimate_photos WHERE id = ? AND estimate_id = ?`,
    estimatePhotoId,
    estimateId,
  );
  if (!row) return;
  const already = one(deps.db, `SELECT 1 FROM photos WHERE job_id = ? AND origin_estimate_id = ? AND storage_path LIKE ?`, jobId, estimateId, `%${estimatePhotoId}%`);
  if (already) return;
  const photoId = id("photo");
  const ext = path.extname(row.storage_path) || ".jpg";
  const dir = path.join(deps.uploadDir, row.company_id, jobId);
  mkdirSync(dir, { recursive: true });
  // The file name keeps the estimate photo id so a second copy attempt is recognised.
  const storagePath = path.join(dir, `${photoId}_${estimatePhotoId}${ext}`);
  copyFileSync(row.storage_path, storagePath);
  run(
    deps.db,
    `INSERT INTO photos (id, company_id, job_id, checklist_item_id, category, storage_path, content_type, taken_by, created_at, caption, resolved_at, origin_estimate_id, origin_category)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    photoId,
    row.company_id,
    jobId,
    CARRY_CATEGORY[row.category] ?? "before",
    storagePath,
    row.content_type,
    row.taken_by,
    row.created_at,
    row.caption,
    row.resolved_at,
    estimateId,
    row.category,
  );
}

/** Called when an estimate is copied to a job: every estimate photo comes along. */
export function carryEstimatePhotosToJob(deps: AppDeps, estimateId: string, jobId: string) {
  for (const photo of many<{ id: string }>(deps.db, `SELECT id FROM estimate_photos WHERE estimate_id = ? ORDER BY created_at`, estimateId)) copyPhotoToJob(deps, estimateId, jobId, photo.id);
}

/* ---------------- issue list for the office ---------------- */

function assertOffice(user: SessionUser) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office sees the issue list.");
}

export function listPhotoIssues(db: DB, user: SessionUser) {
  assertOffice(user);
  const jobIssues = many<Record<string, unknown>>(
    db,
    `SELECT p.id, p.caption, p.created_at, u.name AS taken_by_name, j.id AS target_id, j.number, j.title, c.first_name, c.last_name
     FROM photos p JOIN jobs j ON j.id = p.job_id LEFT JOIN customers c ON c.id = j.customer_id LEFT JOIN users u ON u.id = p.taken_by
     WHERE p.company_id = ? AND p.category = 'issue' AND p.resolved_at IS NULL ORDER BY p.created_at DESC LIMIT 100`,
    user.companyId,
  ).map((row) => ({ kind: "job" as const, ...shape(row) }));
  // An estimate that already became a job shows its issue on the job copy, so it isn't counted twice.
  const estimateIssues = many<Record<string, unknown>>(
    db,
    `SELECT p.id, p.caption, p.created_at, u.name AS taken_by_name, e.id AS target_id, e.number, e.summary AS title, c.first_name, c.last_name
     FROM estimate_photos p JOIN estimates e ON e.id = p.estimate_id LEFT JOIN customers c ON c.id = e.customer_id LEFT JOIN users u ON u.id = p.taken_by
     WHERE p.company_id = ? AND p.category = 'issue' AND p.resolved_at IS NULL AND e.job_id IS NULL ORDER BY p.created_at DESC LIMIT 100`,
    user.companyId,
  ).map((row) => ({ kind: "estimate" as const, ...shape(row) }));
  const issues = [...jobIssues, ...estimateIssues].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100);
  return { count: issues.length, issues };
}

function shape(row: Record<string, unknown>) {
  const customer = `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim();
  return {
    photoId: String(row.id),
    targetId: String(row.target_id),
    number: String(row.number ?? ""),
    title: row.title ? String(row.title) : null,
    customerName: customer || null,
    note: row.caption ? String(row.caption) : "",
    takenByName: row.taken_by_name ? String(row.taken_by_name) : null,
    createdAt: String(row.created_at),
  };
}

export function resolvePhotoIssue(deps: AppDeps, user: SessionUser, kind: "job" | "estimate", photoId: string) {
  assertOffice(user);
  const table = kind === "job" ? "photos" : "estimate_photos";
  const row = one<{ id: string }>(deps.db, `SELECT id FROM ${table} WHERE id = ? AND company_id = ? AND category = 'issue'`, photoId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Issue not found.");
  run(deps.db, `UPDATE ${table} SET resolved_at = ?, resolved_by = ? WHERE id = ?`, deps.now().toISOString(), user.id, photoId);
  return listPhotoIssues(deps.db, user);
}
