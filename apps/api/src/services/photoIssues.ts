/**
 * Photo issues (Dec 9 2026): flag a problem on a job with up to 3 photos, a category, urgency and an optional assignee.
 * Anyone who can open the job can flag one (crew included). The office sees every issue, marks it resolved with a note.
 * Nothing is sent to the customer.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { assertJobAccess } from "./access";
import { ApiError } from "./errors";
import { IMAGE_TYPES } from "./jobs";
import type { AppDeps, SessionUser } from "./types";

export const ISSUE_CATEGORIES = [
  { key: "damage_before", label: "Damage before work" },
  { key: "prep_problem", label: "Prep problem" },
  { key: "coating_defect", label: "Coating defect" },
  { key: "safety", label: "Safety" },
  { key: "other", label: "Other" },
] as const;
export const ISSUE_URGENCY = [
  { key: "low", label: "Low" },
  { key: "normal", label: "Normal" },
  { key: "high", label: "Urgent" },
] as const;

const isOffice = (user: SessionUser) => canDispatch(user.role);
const labelOf = (list: readonly { key: string; label: string }[], key: string) => list.find((item) => item.key === key)?.label ?? key;

type IssueRow = {
  id: string;
  job_id: string;
  category: string;
  note: string;
  urgency: string;
  assigned_user_id: string | null;
  status: string;
  flagged_by: string | null;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  resolution_note: string | null;
  number: string;
  title: string | null;
  first_name: string | null;
  last_name: string | null;
  address1: string | null;
  flagged_by_name: string | null;
  assigned_name: string | null;
  resolved_by_name: string | null;
};

const SELECT = `SELECT i.*, j.number, j.title, c.first_name, c.last_name, COALESCE(j.address1, c.address1) AS address1,
    f.name AS flagged_by_name, a.name AS assigned_name, r.name AS resolved_by_name
  FROM photo_issues i JOIN jobs j ON j.id = i.job_id LEFT JOIN customers c ON c.id = j.customer_id
  LEFT JOIN users f ON f.id = i.flagged_by LEFT JOIN users a ON a.id = i.assigned_user_id LEFT JOIN users r ON r.id = i.resolved_by`;

function imagesFor(db: DB, issueId: string) {
  return many<{ id: string; source: string; source_photo_id: string | null }>(db, `SELECT id, source, source_photo_id FROM photo_issue_images WHERE issue_id = ? ORDER BY sort`, issueId).map((row) => ({
    id: row.id,
    // Job photos already have a content route; uploads and estimate photos are served by the issue image route.
    path: row.source === "job" && row.source_photo_id ? `/photos/${row.source_photo_id}/content` : `/photo-issue-images/${row.id}/content`,
  }));
}

function present(db: DB, row: IssueRow) {
  return {
    id: row.id,
    jobId: row.job_id,
    jobNumber: row.number,
    jobTitle: row.title,
    customerName: `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim() || null,
    address: row.address1,
    category: row.category,
    categoryLabel: labelOf(ISSUE_CATEGORIES, row.category),
    note: row.note,
    urgency: row.urgency,
    urgencyLabel: labelOf(ISSUE_URGENCY, row.urgency),
    assignedUserId: row.assigned_user_id,
    assignedName: row.assigned_name,
    status: row.status === "resolved" ? "resolved" : "open",
    flaggedBy: row.flagged_by,
    flaggedByName: row.flagged_by_name,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
    resolvedByName: row.resolved_by_name,
    resolutionNote: row.resolution_note,
    images: imagesFor(db, row.id),
  };
}

/** Older "issue" photos flagged from a job's or estimate's photo gallery become issue records once, so nothing is lost. */
function importLegacy(deps: AppDeps) {
  const db = deps.db;
  const legacyJobs = many<{ id: string; job_id: string; caption: string | null; taken_by: string | null; created_at: string; resolved_at: string | null; resolved_by: string | null }>(
    db,
    `SELECT p.id, p.job_id, p.caption, p.taken_by, p.created_at, p.resolved_at, p.resolved_by FROM photos p
      WHERE p.category = 'issue' AND NOT EXISTS (SELECT 1 FROM photo_issue_images x WHERE x.source = 'job' AND x.source_photo_id = p.id)`,
  );
  for (const photo of legacyJobs) addLegacy(deps, photo.job_id, "job", photo);
  const legacyEstimates = many<{ id: string; job_id: string | null; caption: string | null; taken_by: string | null; created_at: string; resolved_at: string | null; resolved_by: string | null }>(
    db,
    `SELECT p.id, e.job_id, p.caption, p.taken_by, p.created_at, p.resolved_at, p.resolved_by FROM estimate_photos p JOIN estimates e ON e.id = p.estimate_id
      WHERE p.category = 'issue' AND e.job_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM photo_issue_images x WHERE x.source = 'estimate' AND x.source_photo_id = p.id)`,
  );
  for (const photo of legacyEstimates) if (photo.job_id) addLegacy(deps, photo.job_id, "estimate", photo);
}

function addLegacy(deps: AppDeps, jobId: string, source: "job" | "estimate", photo: { id: string; caption: string | null; taken_by: string | null; created_at: string; resolved_at: string | null; resolved_by: string | null }) {
  const company = one<{ company_id: string }>(deps.db, `SELECT company_id FROM jobs WHERE id = ?`, jobId);
  if (!company) return;
  const issueId = id("pis");
  run(
    deps.db,
    `INSERT INTO photo_issues (id, company_id, job_id, category, note, urgency, status, flagged_by, created_at, resolved_at, resolved_by) VALUES (?, ?, ?, 'other', ?, 'normal', ?, ?, ?, ?, ?)`,
    issueId,
    company.company_id,
    jobId,
    photo.caption ?? "",
    photo.resolved_at ? "resolved" : "open",
    photo.taken_by,
    photo.created_at,
    photo.resolved_at,
    photo.resolved_by,
  );
  run(deps.db, `INSERT INTO photo_issue_images (id, issue_id, company_id, source, source_photo_id, sort) VALUES (?, ?, ?, ?, ?, 0)`, id("pii"), issueId, company.company_id, source, photo.id);
}

function visibleClause(user: SessionUser): { sql: string; params: string[] } {
  if (isOffice(user)) return { sql: "", params: [] };
  // Crew see issues they flagged or that are assigned to them.
  return { sql: " AND (i.flagged_by = ? OR i.assigned_user_id = ?)", params: [user.id, user.id] };
}

export function listPhotoIssueRecords(deps: AppDeps, user: SessionUser, status: string | null) {
  importLegacy(deps);
  const visible = visibleClause(user);
  const filter = status === "open" || status === "resolved" ? " AND i.status = ?" : "";
  const rows = many<IssueRow>(
    deps.db,
    `${SELECT} WHERE i.company_id = ?${visible.sql}${filter} ORDER BY CASE i.status WHEN 'open' THEN 0 ELSE 1 END, CASE i.urgency WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, i.created_at DESC LIMIT 200`,
    user.companyId,
    ...visible.params,
    ...(filter ? [status as string] : []),
  );
  const counts = many<{ status: string; n: number }>(deps.db, `SELECT i.status, COUNT(*) AS n FROM photo_issues i WHERE i.company_id = ?${visible.sql} GROUP BY i.status`, user.companyId, ...visible.params);
  const people = many<{ id: string; name: string }>(deps.db, `SELECT id, name FROM users WHERE company_id = ? AND active = 1 ORDER BY name`, user.companyId);
  return {
    issues: rows.map((row) => present(deps.db, row)),
    open: counts.find((row) => row.status === "open")?.n ?? 0,
    resolved: counts.find((row) => row.status === "resolved")?.n ?? 0,
    canResolve: isOffice(user),
    categories: ISSUE_CATEGORIES,
    urgencies: ISSUE_URGENCY,
    people,
  };
}

export function getPhotoIssue(deps: AppDeps, user: SessionUser, issueId: string) {
  const visible = visibleClause(user);
  const row = one<IssueRow>(deps.db, `${SELECT} WHERE i.id = ? AND i.company_id = ?${visible.sql}`, issueId, user.companyId, ...visible.params);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Issue not found.");
  return { issue: present(deps.db, row), canResolve: isOffice(user) };
}

type PhotoInput = { contentType?: unknown; dataBase64?: unknown; sourcePhotoId?: unknown; source?: unknown };

export function createPhotoIssue(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  const job = assertJobAccess(deps.db, user, String(input.jobId ?? ""));
  const note = String(input.note ?? "").replace(/\s+/g, " ").trim().slice(0, 1000);
  if (note.length < 3) throw new ApiError(400, "NOTE_REQUIRED", "Add a short note about the issue.");
  const category = ISSUE_CATEGORIES.some((item) => item.key === input.category) ? String(input.category) : "other";
  const urgency = ISSUE_URGENCY.some((item) => item.key === input.urgency) ? String(input.urgency) : "normal";
  let assigned: string | null = null;
  if (typeof input.assignedUserId === "string" && input.assignedUserId) {
    if (!one(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, input.assignedUserId, user.companyId)) throw new ApiError(400, "BAD_USER", "That team member isn't on this company.");
    assigned = input.assignedUserId;
  }
  const photos = Array.isArray(input.photos) ? (input.photos as PhotoInput[]).slice(0, 3) : [];
  if (Array.isArray(input.photos) && (input.photos as unknown[]).length > 3) throw new ApiError(400, "TOO_MANY", "Up to 3 photos per issue.");

  const issueId = id("pis");
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO photo_issues (id, company_id, job_id, category, note, urgency, assigned_user_id, status, flagged_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    issueId,
    user.companyId,
    job.id,
    category,
    note,
    urgency,
    assigned,
    user.id,
    now,
  );
  let sort = 0;
  for (const photo of photos) {
    if (typeof photo.sourcePhotoId === "string" && photo.sourcePhotoId) {
      const source = photo.source === "estimate" ? "estimate" : "job";
      const table = source === "job" ? "photos" : "estimate_photos";
      if (!one(deps.db, `SELECT id FROM ${table} WHERE id = ? AND company_id = ?`, photo.sourcePhotoId, user.companyId)) throw new ApiError(404, "NOT_FOUND", "That photo isn't on this company.");
      run(deps.db, `INSERT INTO photo_issue_images (id, issue_id, company_id, source, source_photo_id, sort) VALUES (?, ?, ?, ?, ?, ?)`, id("pii"), issueId, user.companyId, source, photo.sourcePhotoId, sort++);
      continue;
    }
    const contentType = String(photo.contentType ?? "").toLowerCase();
    const ext = IMAGE_TYPES[contentType];
    if (!ext) throw new ApiError(400, "BAD_FILE", "Use a JPEG, PNG, WebP, or HEIC photo.");
    const bytes = Buffer.from(String(photo.dataBase64 ?? "").replace(/^data:[^;]+;base64,/, ""), "base64");
    if (!bytes.length || bytes.length > 8_000_000) throw new ApiError(413, "FILE_TOO_LARGE", "Photos need to be under 8 MB.");
    const imageId = id("pii");
    const dir = path.join(deps.uploadDir, user.companyId, "photo-issues", issueId);
    mkdirSync(dir, { recursive: true });
    const storagePath = path.join(dir, `${imageId}.${ext}`);
    writeFileSync(storagePath, bytes);
    run(deps.db, `INSERT INTO photo_issue_images (id, issue_id, company_id, source, storage_path, content_type, sort) VALUES (?, ?, ?, 'upload', ?, ?, ?)`, imageId, issueId, user.companyId, storagePath, contentType, sort++);
  }
  return getPhotoIssue(deps, user, issueId);
}

export function resolvePhotoIssueRecord(deps: AppDeps, user: SessionUser, issueId: string, input: Record<string, unknown>) {
  if (!isOffice(user)) throw new ApiError(403, "FORBIDDEN", "Only the office can resolve an issue.");
  const row = one<{ id: string }>(deps.db, `SELECT id FROM photo_issues WHERE id = ? AND company_id = ?`, issueId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Issue not found.");
  const reopen = input.reopen === true;
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 500) || null : null;
  if (reopen) run(deps.db, `UPDATE photo_issues SET status = 'open', resolved_at = NULL, resolved_by = NULL, resolution_note = NULL WHERE id = ? AND company_id = ?`, issueId, user.companyId);
  else run(deps.db, `UPDATE photo_issues SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolution_note = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), user.id, note, issueId, user.companyId);
  return getPhotoIssue(deps, user, issueId);
}

/** Bytes for an uploaded issue image (or the estimate photo it points at). */
export function readPhotoIssueImage(db: DB, user: SessionUser, imageId: string): { path: string; contentType: string } {
  const row = one<{ issue_id: string; source: string; source_photo_id: string | null; storage_path: string | null; content_type: string; company_id: string }>(
    db,
    `SELECT issue_id, source, source_photo_id, storage_path, content_type, company_id FROM photo_issue_images WHERE id = ?`,
    imageId,
  );
  if (!row || row.company_id !== user.companyId) throw new ApiError(404, "NOT_FOUND", "Photo not found.");
  const visible = visibleClause(user);
  if (!one(db, `SELECT i.id FROM photo_issues i WHERE i.id = ?${visible.sql}`, row.issue_id, ...visible.params)) throw new ApiError(404, "NOT_FOUND", "Photo not found.");
  if (row.storage_path) return { path: row.storage_path, contentType: row.content_type };
  if (row.source === "estimate" && row.source_photo_id) {
    const photo = one<{ storage_path: string; content_type: string }>(db, `SELECT storage_path, content_type FROM estimate_photos WHERE id = ?`, row.source_photo_id);
    if (photo) return { path: photo.storage_path, contentType: photo.content_type };
  }
  throw new ApiError(404, "NOT_FOUND", "Photo not found.");
}
