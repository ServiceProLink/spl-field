import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { timingSafeEqual } from "node:crypto";
import { id, many, one, run, type DB } from "../db";
import { IMAGE_TYPES } from "./jobs";
import { ApiError } from "./errors";
import { isPlatformAdmin } from "./platform";
import type { AppDeps, SessionUser } from "./types";

/**
 * Feedback / change requests from anyone on the team (sent from Ask). Stored for the owner and SPL
 * admin to review; nothing is texted or emailed about it (no outbound at all, demo or live).
 */
export const FEEDBACK_CATEGORIES = ["bug", "idea", "question"] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];
export const FEEDBACK_STATUSES = ["new", "reviewed", "done"] as const;
const ROLE_LABEL: Record<string, string> = { owner: "Owner", dispatcher: "Office", crew_lead: "Field tech (lead)", crew_member: "Field tech" };

/** Text after a "Suggestion:"/"Feedback:" prefix, or the whole message when it reads like a change request. */
export function feedbackIntent(question: string): string | null {
  const text = question.trim();
  const prefixed = text.match(/^(?:suggestion|feedback|idea|feature request|change request|bug|bug report|request)\s*[:\-–]\s*(.+)$/is);
  if (prefixed) return prefixed[1].trim() || null;
  if (/^(?:send|leave|give|submit|log)\s+(?:some\s+|a\s+)?(?:feedback|suggestion)/i.test(text)) return text.replace(/^(?:send|leave|give|submit|log)\s+(?:some\s+|a\s+)?(?:feedback|suggestion)s?\s*(?:about|on|that|:)?\s*/i, "").trim() || null;
  if (/\b(it would be (nice|great|helpful)|would be nice if|can you (please )?add|please add|we need (a|an|to be able)|i wish (it|the app|we)|(is|it's) (broken|not working)|doesn'?t work|isn'?t working|should (have|let|show) )/i.test(text) && !/^(how|where)\b/i.test(text)) return text;
  return null;
}

/** "How do I give feedback?", "feedback", "report a bug"... : a question about sending feedback, not feedback itself. */
export function isFeedbackHelp(question: string): boolean {
  const q = question.trim().toLowerCase().replace(/[?.!\s]+$/, "");
  if (/^(feedback|send feedback|give feedback|leave feedback|add feedback|suggestions?|make a suggestion|suggest a change|suggest something|report a (bug|problem|issue)|bug report|feature request|request a (feature|change))$/.test(q)) return true;
  return /^(how|where|can i|can we|could i|is there a way|what's the way|whats the way|how's|who do i)\b/.test(q) && /\b(feedback|suggest(ion)?s?|suggest a change|report (a )?(bug|problem|issue)|request (a )?(feature|change)|feature request)\b/.test(q);
}

function canReadInbox(db: DB, user: SessionUser): { owner: boolean; platform: boolean } {
  return { owner: user.role === "owner", platform: isPlatformAdmin(db, user.id) };
}

export function createFeedback(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  const message = String(input.message ?? "").trim().slice(0, 2000);
  if (message.length < 3) throw new ApiError(400, "EMPTY", "Type your feedback first.");
  const page = typeof input.page === "string" ? input.page.trim().slice(0, 200) || null : null;
  const feedbackId = id("fb");
  const at = deps.now().toISOString();
  const category = FEEDBACK_CATEGORIES.includes(input.category as FeedbackCategory) ? (input.category as FeedbackCategory) : null;
  const text = (key: string, max = 200) => (typeof input[key] === "string" ? (input[key] as string).trim().slice(0, max) || null : null);
  const route = text("route");
  const appVersion = text("appVersion", 60);
  const updateId = text("updateId", 80);
  const deviceModel = text("deviceModel", 120);
  const os = text("os", 80);
  const source = text("source", 40);
  let screenshotPath: string | null = null;
  let screenshotType: string | null = null;
  const shot = input.screenshot as { contentType?: unknown; dataBase64?: unknown } | undefined;
  if (shot && typeof shot === "object" && typeof shot.dataBase64 === "string" && shot.dataBase64) {
    const contentType = String(shot.contentType ?? "").toLowerCase();
    const ext = IMAGE_TYPES[contentType];
    if (!ext) throw new ApiError(400, "BAD_FILE", "Use a JPEG, PNG, WebP, or HEIC screenshot.");
    const bytes = Buffer.from(shot.dataBase64.replace(/^data:[^;]+;base64,/, ""), "base64");
    if (!bytes.length || bytes.length > 8_000_000) throw new ApiError(413, "FILE_TOO_LARGE", "The screenshot needs to be under 8 MB.");
    const dir = path.join(deps.uploadDir, user.companyId, "feedback");
    mkdirSync(dir, { recursive: true });
    screenshotPath = path.join(dir, `${feedbackId}.${ext}`);
    writeFileSync(screenshotPath, bytes);
    screenshotType = contentType;
  }
  run(
    deps.db,
    `INSERT INTO feedback (id, company_id, user_id, user_name, role, page, message, status, created_at, category, route, app_version, update_id, device_model, os, source, screenshot_path, screenshot_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    feedbackId, user.companyId, user.id, user.name, user.role, page ?? route, message, at, category, route, appVersion, updateId, deviceModel, os, source, screenshotPath, screenshotType,
  );
  return {
    feedback: { id: feedbackId, message, page: page ?? route, category, from: user.name, role: ROLE_LABEL[user.role] ?? user.role, status: "new", createdAt: at, hasScreenshot: Boolean(screenshotPath) },
    confirmation: `Thanks, ${user.name.split(" ")[0]}. Your feedback was saved for the owner and the SPL team to review. Nothing was changed in the app, and no texts or emails were sent.`,
  };
}

type Row = { id: string; company_id: string; company_name: string; user_name: string; role: string; page: string | null; message: string; status: string; created_at: string; updated_at: string | null; category?: string | null; route?: string | null; app_version?: string | null; update_id?: string | null; device_model?: string | null; os?: string | null; source?: string | null; screenshot_path?: string | null };

export function listFeedback(db: DB, user: SessionUser, query: { scope?: string; status?: string }) {
  const access = canReadInbox(db, user);
  if (!access.owner && !access.platform) throw new ApiError(403, "FORBIDDEN", "Only the owner can see the feedback inbox.");
  const all = access.platform && query.scope === "all";
  const status = FEEDBACK_STATUSES.includes(query.status as (typeof FEEDBACK_STATUSES)[number]) ? query.status : null;
  const rows = many<Row>(
    db,
    `SELECT f.*, c.name AS company_name FROM feedback f JOIN companies c ON c.id = f.company_id WHERE ${all ? "1 = 1" : "f.company_id = ?"}${status ? " AND f.status = ?" : ""} ORDER BY f.created_at DESC LIMIT 200`,
    ...(all ? [] : [user.companyId]),
    ...(status ? [status] : []),
  );
  return {
    canSeeAll: access.platform,
    scope: all ? "all" : "company",
    items: rows.map((row) => ({
      id: row.id, company: row.company_name, from: row.user_name, role: ROLE_LABEL[row.role] ?? row.role, page: row.page, message: row.message, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
      category: row.category ?? null, route: row.route ?? null, appVersion: row.app_version ?? null, updateId: row.update_id ?? null, deviceModel: row.device_model ?? null, os: row.os ?? null, source: row.source ?? null,
      hasScreenshot: Boolean(row.screenshot_path),
    })),
  };
}

export function updateFeedback(deps: AppDeps, user: SessionUser, feedbackId: string, input: Record<string, unknown>) {
  const access = canReadInbox(deps.db, user);
  if (!access.owner && !access.platform) throw new ApiError(403, "FORBIDDEN", "Only the owner can update feedback.");
  const row = one<{ company_id: string }>(deps.db, `SELECT company_id FROM feedback WHERE id = ?`, feedbackId);
  if (!row || (!access.platform && row.company_id !== user.companyId)) throw new ApiError(404, "NOT_FOUND", "Feedback not found.");
  const status = String(input.status ?? "");
  if (!FEEDBACK_STATUSES.includes(status as (typeof FEEDBACK_STATUSES)[number])) throw new ApiError(400, "BAD_STATUS", "Status must be new, reviewed or done.");
  run(deps.db, `UPDATE feedback SET status = ?, updated_at = ?, updated_by = ? WHERE id = ? AND company_id = ?`, status, deps.now().toISOString(), user.id, feedbackId, row.company_id);
  return { ok: true, status };
}

export function feedbackCount(db: DB, user: SessionUser): number {
  if (user.role !== "owner") return 0;
  return one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM feedback WHERE company_id = ? AND status = 'new'`, user.companyId)?.n ?? 0;
}

/* ---------- SPL admin poll (Dec 9 2026) ---------- */

/** Service token for GET /admin/feedback. Fly secret FEEDBACK_ADMIN_TOKEN, or the existing DEMO_FEEDBACK_KEY. Never logged. */
export function checkAdminFeedbackToken(headers: { authorization?: string | null; key?: string | null }): void {
  const expected = [process.env.FEEDBACK_ADMIN_TOKEN, process.env.DEMO_FEEDBACK_KEY].filter((value): value is string => Boolean(value && value.length >= 16));
  const bearer = headers.authorization?.startsWith("Bearer ") ? headers.authorization.slice(7).trim() : "";
  const given = Buffer.from(bearer || String(headers.key ?? ""));
  const ok = expected.some((value) => {
    const want = Buffer.from(value);
    return want.length === given.length && timingSafeEqual(want, given);
  });
  if (!ok) throw new ApiError(401, "UNAUTHORIZED", "Admin token required.");
}

type AdminRow = {
  id: string; company_id: string; company_name: string; user_id: string; user_name: string; role: string; page: string | null; message: string; status: string; created_at: string;
  category: string | null; route: string | null; app_version: string | null; update_id: string | null; device_model: string | null; os: string | null; source: string | null; screenshot_path: string | null;
};

/** All companies' feedback, oldest first, created after `since` (ISO). For a routine that picks up new reports. */
export function adminListFeedback(db: DB, since: string | null, limit = 200) {
  const sinceIso = since && !Number.isNaN(new Date(since).getTime()) ? new Date(since).toISOString() : null;
  const rows = many<AdminRow>(
    db,
    `SELECT f.*, c.name AS company_name FROM feedback f JOIN companies c ON c.id = f.company_id ${sinceIso ? "WHERE f.created_at > ?" : ""} ORDER BY f.created_at ASC LIMIT ?`,
    ...(sinceIso ? [sinceIso] : []),
    Math.min(Math.max(limit, 1), 500),
  );
  return {
    items: rows.map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      category: row.category,
      message: row.message,
      status: row.status,
      screen: row.route ?? row.page,
      user: { id: row.user_id, name: row.user_name, role: ROLE_LABEL[row.role] ?? row.role },
      company: { id: row.company_id, name: row.company_name },
      appVersion: row.app_version,
      updateId: row.update_id,
      device: { model: row.device_model, os: row.os },
      source: row.source,
      screenshotUrl: row.screenshot_path ? `/admin/feedback/${row.id}/screenshot` : null,
    })),
    nextSince: rows.length ? rows[rows.length - 1]!.created_at : sinceIso,
  };
}

export function adminFeedbackScreenshot(db: DB, feedbackId: string): { path: string; contentType: string } {
  const row = one<{ screenshot_path: string | null; screenshot_type: string | null }>(db, `SELECT screenshot_path, screenshot_type FROM feedback WHERE id = ?`, feedbackId);
  if (!row?.screenshot_path) throw new ApiError(404, "NOT_FOUND", "No screenshot on this feedback.");
  return { path: row.screenshot_path, contentType: row.screenshot_type ?? "image/jpeg" };
}

/** Owner (own company) or SPL admin: the screenshot attached to a feedback item. */
export function feedbackScreenshotForUser(db: DB, user: SessionUser, feedbackId: string): { path: string; contentType: string } {
  const access = canReadInbox(db, user);
  if (!access.owner && !access.platform) throw new ApiError(403, "FORBIDDEN", "Only the owner can see feedback.");
  const row = one<{ company_id: string }>(db, `SELECT company_id FROM feedback WHERE id = ?`, feedbackId);
  if (!row || (!access.platform && row.company_id !== user.companyId)) throw new ApiError(404, "NOT_FOUND", "Feedback not found.");
  return adminFeedbackScreenshot(db, feedbackId);
}
