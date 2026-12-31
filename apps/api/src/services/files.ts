/**
 * HCP parity (Dec 9 2026): file attachments (PDFs, documents) on jobs, estimates and customers; GPS stamps and the
 * office's "where is everyone" list; material markup rules.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { assertJobAccess } from "./access";
import { ApiError } from "./errors";
import { featureOn, requireFeature } from "./features";
import { getEstimate } from "./office";
import { canSeeCosts } from "./priceBook";
import type { AppDeps, SessionUser } from "./types";

/* ---------------- attachments ---------------- */

export const ATTACHMENT_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "text/plain": "txt",
  "text/csv": "csv",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
};
const MAX_BYTES = 20_000_000;
type OwnerKind = "job" | "estimate" | "customer";

function assertOwner(db: DB, user: SessionUser, kind: string, ownerId: string): OwnerKind {
  if (kind === "job") {
    assertJobAccess(db, user, ownerId);
    return "job";
  }
  if (kind === "estimate") {
    getEstimate(db, user, ownerId);
    return "estimate";
  }
  if (kind === "customer") {
    if (!one(db, `SELECT id FROM customers WHERE id = ? AND company_id = ?`, ownerId, user.companyId)) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
    if (!canDispatch(user.role)) {
      const mine = one(db, `SELECT j.id FROM jobs j WHERE j.customer_id = ? AND (j.assignee_user_id = ? OR EXISTS (SELECT 1 FROM job_assignees ja WHERE ja.job_id = j.id AND ja.user_id = ?)) LIMIT 1`, ownerId, user.id, user.id);
      if (!mine) throw new ApiError(403, "FORBIDDEN", "You can only see files for customers on your jobs.");
    }
    return "customer";
  }
  throw new ApiError(400, "BAD_KIND", "Attach files to a job, estimate or customer.");
}

type AttachmentRow = { id: string; company_id: string; owner_kind: string; owner_id: string; filename: string; content_type: string; size: number; storage_path: string; uploaded_by: string | null; created_at: string };

function present(db: DB, row: AttachmentRow) {
  return { id: row.id, filename: row.filename, contentType: row.content_type, size: row.size, uploadedByName: row.uploaded_by ? one<{ name: string }>(db, `SELECT name FROM users WHERE id = ?`, row.uploaded_by)?.name ?? null : null, createdAt: row.created_at, isVideo: row.content_type.startsWith("video/") };
}

export function listAttachments(db: DB, user: SessionUser, kind: string, ownerId: string) {
  requireFeature(db, user.companyId, "attachments");
  const owner = assertOwner(db, user, kind, ownerId);
  return { attachments: many<AttachmentRow>(db, `SELECT * FROM attachments WHERE company_id = ? AND owner_kind = ? AND owner_id = ? AND deleted_at IS NULL ORDER BY created_at DESC`, user.companyId, owner, ownerId).map((row) => present(db, row)) };
}

function cleanName(value: unknown, ext: string): string {
  const base = String(value ?? "").replace(/[\\/\0<>:"|?*]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  return base || `file.${ext}`;
}

export function saveAttachment(deps: AppDeps, user: SessionUser, kind: string, ownerId: string, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "attachments");
  const owner = assertOwner(deps.db, user, kind, ownerId);
  const contentType = String(input.contentType ?? "").toLowerCase().split(";")[0]!.trim();
  const ext = ATTACHMENT_TYPES[contentType];
  if (!ext) throw new ApiError(400, "BAD_FILE", "Attach a PDF, photo, Word, Excel, text or MP4/MOV file.");
  const bytes = Buffer.from(String(input.dataBase64 ?? "").replace(/^data:[^;]+;base64,/, ""), "base64");
  if (!bytes.length) throw new ApiError(400, "EMPTY_FILE", "That file is empty.");
  if (bytes.length > MAX_BYTES) throw new ApiError(413, "FILE_TOO_LARGE", "Files need to be under 20 MB.");
  if (ext === "pdf" && bytes.subarray(0, 4).toString("latin1") !== "%PDF") throw new ApiError(400, "BAD_FILE", "That file isn't a real PDF.");
  const attachmentId = id("att");
  const dir = path.join(deps.uploadDir, user.companyId, "attachments", owner);
  mkdirSync(dir, { recursive: true });
  const storagePath = path.join(dir, `${attachmentId}.${ext}`);
  writeFileSync(storagePath, bytes);
  run(deps.db, `INSERT INTO attachments (id, company_id, owner_kind, owner_id, filename, content_type, size, storage_path, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    attachmentId, user.companyId, owner, ownerId, cleanName(input.filename, ext), contentType, bytes.length, storagePath, user.id, deps.now().toISOString());
  return { attachment: present(deps.db, one<AttachmentRow>(deps.db, `SELECT * FROM attachments WHERE id = ?`, attachmentId)!) };
}

function loadAttachment(db: DB, user: SessionUser, attachmentId: string): AttachmentRow {
  const row = one<AttachmentRow>(db, `SELECT * FROM attachments WHERE id = ? AND company_id = ? AND deleted_at IS NULL`, attachmentId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "File not found.");
  assertOwner(db, user, row.owner_kind, row.owner_id);
  return row;
}

export function deleteAttachment(deps: AppDeps, user: SessionUser, attachmentId: string) {
  const row = loadAttachment(deps.db, user, attachmentId);
  if (!canDispatch(user.role) && row.uploaded_by !== user.id) throw new ApiError(403, "FORBIDDEN", "Only the office can remove files someone else added.");
  run(deps.db, `UPDATE attachments SET deleted_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), row.id, user.companyId);
  return { deleted: true };
}

function sign(secret: string, value: string): string {
  return createHmac("sha256", secret).update(`att:${value}`).digest("base64url").slice(0, 32);
}

/** A 15-minute link the phone can open in the browser or share; no login token in the URL. */
export function attachmentLink(deps: AppDeps, user: SessionUser, attachmentId: string) {
  const row = loadAttachment(deps.db, user, attachmentId);
  const exp = Math.floor(deps.now().getTime() / 1000) + 15 * 60;
  const payload = `${row.id}.${exp}`;
  return { url: `${deps.publicApiUrl.replace(/\/$/, "")}/public/attachments/${payload}.${sign(deps.authSecret, payload)}`, expiresAt: new Date(exp * 1000).toISOString(), filename: row.filename, contentType: row.content_type };
}

export function readAttachmentByToken(deps: AppDeps, token: string): { path: string; contentType: string; filename: string } {
  const [attachmentId, expText, mac] = token.split(".");
  if (!attachmentId || !expText || !mac) throw new ApiError(404, "NOT_FOUND", "File not found.");
  const expected = sign(deps.authSecret, `${attachmentId}.${expText}`);
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ApiError(404, "NOT_FOUND", "File not found.");
  if (Number(expText) * 1000 < deps.now().getTime()) throw new ApiError(410, "LINK_EXPIRED", "This file link expired. Open it again from the app.");
  const row = one<AttachmentRow>(deps.db, `SELECT * FROM attachments WHERE id = ? AND deleted_at IS NULL`, attachmentId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "File not found.");
  return { path: row.storage_path, contentType: row.content_type, filename: row.filename };
}

/* ---------------- GPS stamps ---------------- */

const STAMP_KINDS = ["clock_in", "clock_out", "on_my_way", "job_start", "job_finish", "check_in"] as const;

function coord(value: unknown, max: number): number | null {
  const n = Number(value);
  return Number.isFinite(n) && Math.abs(n) <= max ? Math.round(n * 1e6) / 1e6 : null;
}

/** POST /location/stamp { kind, refId?, lat, lng, accuracy? }. Only when the company turned GPS stamps on. */
export function recordStamp(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "gps_stamps");
  const kind = String(input.kind ?? "");
  if (!(STAMP_KINDS as readonly string[]).includes(kind)) throw new ApiError(400, "BAD_KIND", "Unknown stamp.");
  const lat = coord(input.lat, 90);
  const lng = coord(input.lng, 180);
  if (lat === null || lng === null) throw new ApiError(400, "BAD_LOCATION", "That location isn't valid.");
  const refId = typeof input.refId === "string" ? input.refId.slice(0, 60) : null;
  if (refId && (kind === "on_my_way" || kind === "job_start" || kind === "job_finish")) assertJobAccess(deps.db, user, refId);
  const accuracy = input.accuracy == null ? null : Math.min(100_000, Math.max(0, Number(input.accuracy) || 0));
  const stampId = id("loc");
  run(deps.db, `INSERT INTO location_stamps (id, company_id, user_id, kind, ref_id, lat, lng, accuracy, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, stampId, user.companyId, user.id, kind, refId, lat, lng, accuracy, deps.now().toISOString());
  if (kind === "clock_in" || kind === "clock_out") {
    // Copy onto the open/last shift so the timesheet shows it.
    const shift = one<{ id: string }>(deps.db, `SELECT id FROM time_shifts WHERE user_id = ? AND company_id = ? ORDER BY clock_in DESC LIMIT 1`, user.id, user.companyId);
    if (shift) {
      if (kind === "clock_in") run(deps.db, `UPDATE time_shifts SET in_lat = COALESCE(in_lat, ?), in_lng = COALESCE(in_lng, ?), in_accuracy = COALESCE(in_accuracy, ?) WHERE id = ? AND company_id = ?`, lat, lng, accuracy, shift.id, user.companyId);
      else run(deps.db, `UPDATE time_shifts SET out_lat = COALESCE(out_lat, ?), out_lng = COALESCE(out_lng, ?), out_accuracy = COALESCE(out_accuracy, ?) WHERE id = ? AND company_id = ?`, lat, lng, accuracy, shift.id, user.companyId);
    }
  }
  return { id: stampId, ok: true };
}

const STAMP_LABEL: Record<string, string> = { clock_in: "Clocked in", clock_out: "Clocked out", on_my_way: "On my way", job_start: "Started a job", job_finish: "Finished a job", check_in: "Checked in" };

/** Office: last known stamp per person today (no background tracking). */
export function teamLocations(db: DB, user: SessionUser) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can see team locations.");
  requireFeature(db, user.companyId, "gps_stamps");
  const people = many<{ id: string; name: string; role: string }>(db, `SELECT id, name, role FROM users WHERE company_id = ? AND active = 1 ORDER BY name`, user.companyId);
  return {
    people: people.map((person) => {
      const last = one<{ kind: string; lat: number; lng: number; accuracy: number | null; created_at: string; ref_id: string | null }>(db, `SELECT kind, lat, lng, accuracy, created_at, ref_id FROM location_stamps WHERE company_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1`, user.companyId, person.id);
      const job = last?.ref_id ? one<{ number: string; title: string }>(db, `SELECT number, title FROM jobs WHERE id = ?`, last.ref_id) : null;
      return {
        userId: person.id, name: person.name, role: person.role,
        last: last ? { kind: last.kind, label: STAMP_LABEL[last.kind] ?? last.kind, lat: last.lat, lng: last.lng, accuracy: last.accuracy, at: last.created_at, jobNumber: job?.number ?? null, jobTitle: job?.title ?? null, mapsUrl: `https://www.google.com/maps/search/?api=1&query=${last.lat},${last.lng}` } : null,
      };
    }),
  };
}

export function jobStamps(db: DB, user: SessionUser, jobId: string) {
  assertJobAccess(db, user, jobId);
  if (!featureOn(db, user.companyId, "gps_stamps")) return { stamps: [] };
  return {
    stamps: many<{ kind: string; lat: number; lng: number; created_at: string; name: string }>(db, `SELECT s.kind, s.lat, s.lng, s.created_at, u.name FROM location_stamps s JOIN users u ON u.id = s.user_id WHERE s.company_id = ? AND s.ref_id = ? ORDER BY s.created_at`, user.companyId, jobId)
      .map((s) => ({ label: STAMP_LABEL[s.kind] ?? s.kind, name: s.name, at: s.created_at, mapsUrl: `https://www.google.com/maps/search/?api=1&query=${s.lat},${s.lng}` })),
  };
}

/* ---------------- material markup rules ---------------- */

export type MarkupRule = { upTo: number | null; percent: number };

export function markupRules(db: DB, user: SessionUser): { rules: MarkupRule[] } {
  if (!canSeeCosts(db, user)) throw new ApiError(403, "FORBIDDEN", "Markup rules are owner/admin only.");
  const row = one<{ markup_rules_json: string | null }>(db, `SELECT markup_rules_json FROM companies WHERE id = ?`, user.companyId);
  try {
    return { rules: row?.markup_rules_json ? (JSON.parse(row.markup_rules_json) as MarkupRule[]) : [] };
  } catch {
    return { rules: [] };
  }
}

export function saveMarkupRules(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  if (!canSeeCosts(deps.db, user)) throw new ApiError(403, "FORBIDDEN", "Markup rules are owner/admin only.");
  const raw = Array.isArray(input.rules) ? input.rules : [];
  const rules: MarkupRule[] = raw.slice(0, 10).map((item) => {
    const r = (item ?? {}) as Record<string, unknown>;
    const upTo = r.upTo === null || r.upTo === "" || r.upTo === undefined ? null : Number(r.upTo);
    const percent = Number(r.percent);
    if (upTo !== null && (!Number.isFinite(upTo) || upTo <= 0)) throw new ApiError(400, "BAD_RULE", "Each cost range needs an amount above $0, or blank for 'and up'.");
    if (!Number.isFinite(percent) || percent < 0 || percent > 1000) throw new ApiError(400, "BAD_RULE", "Markup must be between 0% and 1000%.");
    return { upTo, percent: Math.round(percent * 100) / 100 };
  }).sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
  if (rules.filter((r) => r.upTo === null).length > 1) throw new ApiError(400, "BAD_RULE", "Only one 'and up' range.");
  run(deps.db, `UPDATE companies SET markup_rules_json = ? WHERE id = ?`, JSON.stringify(rules), user.companyId);
  return { rules };
}

export function markupPrice(cost: number, rules: MarkupRule[]): number | null {
  if (!rules.length || !(cost > 0)) return null;
  const rule = rules.find((r) => r.upTo === null || cost <= r.upTo) ?? rules.at(-1)!;
  return Math.round(cost * (1 + rule.percent / 100) * 100) / 100;
}

/** Reprices every active material from its cost using the rules. Returns how many changed. */
export function applyMarkup(deps: AppDeps, user: SessionUser) {
  const { rules } = markupRules(deps.db, user);
  if (!rules.length) throw new ApiError(400, "NO_RULES", "Add at least one markup range first.");
  let changed = 0;
  for (const item of many<{ id: string; unit_cost: number; unit_price: number }>(deps.db, `SELECT id, unit_cost, unit_price FROM price_book_items WHERE company_id = ? AND kind = 'material' AND archived = 0`, user.companyId)) {
    const price = markupPrice(Number(item.unit_cost), rules);
    if (price !== null && price !== Number(item.unit_price)) {
      run(deps.db, `UPDATE price_book_items SET unit_price = ?, updated_at = ? WHERE id = ? AND company_id = ?`, price, deps.now().toISOString(), item.id, user.companyId);
      changed += 1;
    }
  }
  return { changed, rules };
}
