import { randomBytes } from "node:crypto";
import { canDispatch } from "@serviceprolink/shared";
import { id, one, run, type DB } from "../db";
import { userOnJob } from "./assignees";
import { ApiError } from "./errors";
import { publicWebUrl } from "./payments";
import type { AppDeps, SessionUser } from "./types";

export type TrackKind = "job" | "estimate";
export type TrackStatus = "on_the_way" | "arrived" | "in_progress" | "complete";

type SessionRow = {
  id: string;
  company_id: string;
  token: string;
  kind: TrackKind;
  ref_id: string;
  tech_user_id: string;
  status: TrackStatus;
  eta_minutes: number | null;
  eta_at: string | null;
  lat: number | null;
  lng: number | null;
  location_at: string | null;
  expires_at: string;
  revoked_at: string | null;
  revoke_reason: string | null;
  created_at: string;
  updated_at: string;
};

const LIVE_TTL_MS = 12 * 60 * 60 * 1000;

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || "Your tech";
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "T";
}

function trackingUrl(deps: AppDeps, token: string): string {
  return `${publicWebUrl(deps).replace(/\/$/, "")}/track/${token}`;
}

function loadAppointment(db: DB, kind: TrackKind, refId: string) {
  if (kind === "job") {
    return one<{ id: string; company_id: string; status: string; assignee_user_id: string | null; crew_id: string | null }>(
      db,
      `SELECT id, company_id, status, assignee_user_id, crew_id FROM jobs WHERE id = ?`,
      refId,
    );
  }
  return one<{ id: string; company_id: string; status: string; assignee_user_id: string | null; crew_id: string | null }>(
    db,
    `SELECT id, company_id, status, assignee_user_id, NULL AS crew_id FROM estimates WHERE id = ?`,
    refId,
  );
}

function assertCanTrack(db: DB, user: SessionUser, kind: TrackKind, appt: { company_id: string; assignee_user_id: string | null; crew_id: string | null; id: string }): void {
  if (appt.company_id !== user.companyId) throw new ApiError(404, "NOT_FOUND", kind === "estimate" ? "Estimate not found." : "Job not found.");
  if (canDispatch(user.role)) return;
  if (appt.assignee_user_id === user.id) return;
  if (kind === "job" && userOnJob(db, user.id, appt.id)) return;
  if (kind === "job" && appt.crew_id && user.crewIds.includes(appt.crew_id)) return;
  throw new ApiError(403, "FORBIDDEN", "Only the assigned estimator, crew, or the office can share live tracking.");
}

function activeSession(db: DB, companyId: string, kind: TrackKind, refId: string): SessionRow | undefined {
  return one<SessionRow>(
    db,
    `SELECT * FROM tracking_sessions WHERE company_id = ? AND kind = ? AND ref_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`,
    companyId,
    kind,
    refId,
  );
}

function presentStaff(deps: AppDeps, row: SessionRow) {
  const tech = one<{ name: string }>(deps.db, `SELECT name FROM users WHERE id = ?`, row.tech_user_id);
  return {
    id: row.id,
    token: row.token,
    url: trackingUrl(deps, row.token),
    kind: row.kind,
    refId: row.ref_id,
    status: row.status,
    etaMinutes: row.eta_minutes,
    etaAt: row.eta_at,
    lat: row.lat,
    lng: row.lng,
    locationAt: row.location_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    techFirstName: firstName(tech?.name ?? ""),
    techInitials: initials(tech?.name ?? ""),
  };
}

export function trackingStatus(deps: AppDeps, user: SessionUser, kind: TrackKind, refId: string) {
  const appt = loadAppointment(deps.db, kind, refId);
  if (!appt || appt.company_id !== user.companyId) throw new ApiError(404, "NOT_FOUND", kind === "estimate" ? "Estimate not found." : "Job not found.");
  assertCanTrack(deps.db, user, kind, appt);
  const row = activeSession(deps.db, user.companyId, kind, refId);
  return { tracking: row ? presentStaff(deps, row) : null };
}

export function startTracking(deps: AppDeps, user: SessionUser, kind: TrackKind, refId: string, input: Record<string, unknown> = {}) {
  const appt = loadAppointment(deps.db, kind, refId);
  if (!appt || appt.company_id !== user.companyId) throw new ApiError(404, "NOT_FOUND", kind === "estimate" ? "Estimate not found." : "Job not found.");
  assertCanTrack(deps.db, user, kind, appt);
  if (kind === "job" && (appt.status === "complete" || appt.status === "canceled")) throw new ApiError(409, "JOB_CLOSED", "This job is already finished.");
  if (kind === "estimate" && ["finished", "canceled", "declined", "lost"].includes(appt.status)) throw new ApiError(409, "VISIT_CLOSED", "This visit is already finished.");
  const now = deps.now();
  const existing = activeSession(deps.db, user.companyId, kind, refId);
  const etaMinutes = input.etaMinutes === undefined || input.etaMinutes === null || input.etaMinutes === "" ? existing?.eta_minutes ?? 20 : Math.max(1, Math.min(240, Math.round(Number(input.etaMinutes) || 20)));
  const etaAt = new Date(now.getTime() + etaMinutes * 60_000).toISOString();
  const lat = coord(input.lat, 90);
  const lng = coord(input.lng, 180);
  if (existing) {
    run(
      deps.db,
      `UPDATE tracking_sessions SET status = 'on_the_way', eta_minutes = ?, eta_at = ?, lat = COALESCE(?, lat), lng = COALESCE(?, lng), location_at = CASE WHEN ? IS NOT NULL THEN ? ELSE location_at END, tech_user_id = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
      etaMinutes,
      etaAt,
      lat,
      lng,
      lat,
      now.toISOString(),
      user.id,
      now.toISOString(),
      existing.id, user.companyId,
    );
    return { tracking: presentStaff(deps, one<SessionRow>(deps.db, `SELECT * FROM tracking_sessions WHERE id = ?`, existing.id)!) };
  }
  const token = randomBytes(24).toString("base64url");
  const sessionId = id("trk");
  run(
    deps.db,
    `INSERT INTO tracking_sessions (id, company_id, token, kind, ref_id, tech_user_id, status, eta_minutes, eta_at, lat, lng, location_at, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'on_the_way', ?, ?, ?, ?, ?, ?, ?, ?)`,
    sessionId,
    user.companyId,
    token,
    kind,
    refId,
    user.id,
    etaMinutes,
    etaAt,
    lat,
    lng,
    lat != null ? now.toISOString() : null,
    new Date(now.getTime() + LIVE_TTL_MS).toISOString(),
    now.toISOString(),
    now.toISOString(),
  );
  return { tracking: presentStaff(deps, one<SessionRow>(deps.db, `SELECT * FROM tracking_sessions WHERE id = ?`, sessionId)!) };
}

function coord(value: unknown, max: number): number | null {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || Math.abs(number) > max) throw new ApiError(400, "BAD_LOCATION", "That location isn't valid.");
  return Math.round(number * 1e6) / 1e6;
}

export function updateTracking(deps: AppDeps, user: SessionUser, kind: TrackKind, refId: string, input: Record<string, unknown>) {
  const appt = loadAppointment(deps.db, kind, refId);
  if (!appt || appt.company_id !== user.companyId) throw new ApiError(404, "NOT_FOUND", kind === "estimate" ? "Estimate not found." : "Job not found.");
  assertCanTrack(deps.db, user, kind, appt);
  const row = activeSession(deps.db, user.companyId, kind, refId);
  if (!row) throw new ApiError(409, "NO_TRACKING", "Start On my way tracking first.");
  const now = deps.now();
  const etaMinutes = input.etaMinutes === undefined ? row.eta_minutes : Math.max(1, Math.min(240, Math.round(Number(input.etaMinutes) || row.eta_minutes || 20)));
  const lat = input.lat === undefined ? row.lat : coord(input.lat, 90);
  const lng = input.lng === undefined ? row.lng : coord(input.lng, 180);
  run(
    deps.db,
    `UPDATE tracking_sessions SET eta_minutes = ?, eta_at = ?, lat = ?, lng = ?, location_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    etaMinutes,
    etaMinutes ? new Date(now.getTime() + etaMinutes * 60_000).toISOString() : row.eta_at,
    lat,
    lng,
    lat != null && lng != null ? now.toISOString() : row.location_at,
    now.toISOString(),
    row.id, user.companyId,
  );
  return { tracking: presentStaff(deps, one<SessionRow>(deps.db, `SELECT * FROM tracking_sessions WHERE id = ?`, row.id)!) };
}

export function setTrackingStatus(deps: AppDeps, user: SessionUser, kind: TrackKind, refId: string, status: TrackStatus) {
  const appt = loadAppointment(deps.db, kind, refId);
  if (!appt || appt.company_id !== user.companyId) throw new ApiError(404, "NOT_FOUND", kind === "estimate" ? "Estimate not found." : "Job not found.");
  assertCanTrack(deps.db, user, kind, appt);
  if (status === "on_the_way") return startTracking(deps, user, kind, refId);
  const row = activeSession(deps.db, user.companyId, kind, refId) ?? one<SessionRow>(deps.db, `SELECT * FROM tracking_sessions WHERE company_id = ? AND kind = ? AND ref_id = ? ORDER BY created_at DESC LIMIT 1`, user.companyId, kind, refId);
  if (!row) throw new ApiError(409, "NO_TRACKING", "Start On my way tracking first.");
  if (status === "in_progress") {
    const now = deps.now().toISOString();
    run(deps.db, `UPDATE tracking_sessions SET status = 'in_progress', lat = NULL, lng = NULL, updated_at = ? WHERE id = ? AND company_id = ?`, now, row.id, user.companyId);
    revokeTrackingFor(deps.db, user.companyId, kind, refId, "arrived", deps.now());
    return { tracking: presentStaff(deps, one<SessionRow>(deps.db, `SELECT * FROM tracking_sessions WHERE id = ?`, row.id)!) };
  }
  revokeTrackingFor(deps.db, user.companyId, kind, refId, status === "complete" ? "complete" : "arrived", deps.now());
  const fresh = one<SessionRow>(deps.db, `SELECT * FROM tracking_sessions WHERE id = ?`, row.id)!;
  return { tracking: presentStaff(deps, fresh) };
}

/** Drop live location and expire the public link. Safe to call when no session exists. */
export function revokeTrackingFor(db: DB, companyId: string, kind: TrackKind, refId: string, reason: string, now: Date): void {
  const stamp = now.toISOString();
  const status = reason === "complete" ? "complete" : reason === "arrived" ? "arrived" : reason;
  run(
    db,
    `UPDATE tracking_sessions SET status = ?, lat = NULL, lng = NULL, revoked_at = COALESCE(revoked_at, ?), revoke_reason = COALESCE(revoke_reason, ?), updated_at = ? WHERE company_id = ? AND kind = ? AND ref_id = ? AND revoked_at IS NULL`,
    status,
    stamp,
    reason,
    stamp,
    companyId,
    kind,
    refId,
  );
}

export function publicTracking(deps: AppDeps, token: string) {
  const clean = String(token ?? "").trim();
  if (!clean || clean.length > 80) throw new ApiError(404, "NOT_FOUND", "This tracking link isn't valid.");
  const row = one<SessionRow>(deps.db, `SELECT * FROM tracking_sessions WHERE token = ?`, clean);
  if (!row) throw new ApiError(404, "NOT_FOUND", "This tracking link isn't valid.");
  const now = deps.now();
  const expired = Boolean(row.revoked_at) || new Date(row.expires_at).getTime() <= now.getTime() || row.status === "arrived" || row.status === "complete";
  if (!expired && new Date(row.expires_at).getTime() <= now.getTime()) {
    revokeTrackingFor(deps.db, row.company_id, row.kind, row.ref_id, "expired", now);
  }
  const company = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, row.company_id);
  const tech = one<{ name: string }>(deps.db, `SELECT name FROM users WHERE id = ?`, row.tech_user_id);
  const live = !expired && row.status === "on_the_way";
  return {
    expired,
    companyName: company?.name ?? "SPL Field",
    techFirstName: firstName(tech?.name ?? ""),
    techInitials: initials(tech?.name ?? ""),
    status: expired ? (row.status === "complete" ? "complete" : row.status === "arrived" || row.status === "in_progress" ? "arrived" : "expired") : row.status,
    etaMinutes: live ? row.eta_minutes : null,
    etaAt: live ? row.eta_at : null,
    location: live && row.lat != null && row.lng != null ? { lat: row.lat, lng: row.lng, at: row.location_at } : null,
  };
}

export function trackingLinkForMessage(deps: AppDeps, user: SessionUser, kind: TrackKind, refId: string): string | null {
  try {
    const started = startTracking(deps, user, kind, refId);
    return started.tracking.url;
  } catch {
    return null;
  }
}
