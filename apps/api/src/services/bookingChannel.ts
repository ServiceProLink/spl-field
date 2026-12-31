import { googleAiModePreference, isBlockedEstimateSource, normalizePhone } from "@serviceprolink/shared";
import { id, one, run, tx, type DB } from "../db";
import { copyDefaultChecklist, nextNumber } from "../seed";
import { requireDispatch } from "./access";
import { ApiError } from "./errors";
import type { SessionUser } from "./types";
import { companyJobTypes } from "./tradeConfig";

type PreferenceRow = { google_ai_mode_enabled: number; updated_at: string; updated_by: string | null };

export function ensureBookingPreference(db: DB, companyId: string, now: Date): PreferenceRow {
  const existing = one<PreferenceRow>(
    db,
    `SELECT google_ai_mode_enabled, updated_at, updated_by FROM booking_channel_preferences WHERE company_id = ?`,
    companyId,
  );
  if (existing) return existing;
  const stamp = now.toISOString();
  run(
    db,
    `INSERT INTO booking_channel_preferences (company_id, google_ai_mode_enabled, updated_at, updated_by) VALUES (?, 0, ?, NULL)`,
    companyId,
    stamp,
  );
  return { google_ai_mode_enabled: 0, updated_at: stamp, updated_by: null };
}

export function presentBookingChannel(db: DB, user: SessionUser, now: Date) {
  const row = ensureBookingPreference(db, user.companyId, now);
  return {
    channel: googleAiModePreference(row.google_ai_mode_enabled === 1),
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
    canEdit: user.role === "owner" || user.role === "dispatcher",
    effect: row.google_ai_mode_enabled === 1 ? "preference_only" : "off",
  };
}

export function setGoogleAiModePreference(db: DB, user: SessionUser, enabled: boolean, now: Date) {
  requireDispatch(user);
  ensureBookingPreference(db, user.companyId, now);
  run(
    db,
    `UPDATE booking_channel_preferences SET google_ai_mode_enabled = ?, updated_at = ?, updated_by = ? WHERE company_id = ?`,
    enabled ? 1 : 0,
    now.toISOString(),
    user.id,
    user.companyId,
  );
  return presentBookingChannel(db, user, now);
}

type EstimateRow = {
  id: string;
  company_id: string;
  customer_first_name: string;
  customer_last_name: string;
  phone: string | null;
  email: string | null;
  area_type: string | null;
  notes: string | null;
  requested_window: string | null;
  source: string;
  status: string;
  job_id: string | null;
  created_at: string;
  decided_at: string | null;
};

function presentEstimate(row: EstimateRow) {
  return {
    id: row.id,
    firstName: row.customer_first_name,
    lastName: row.customer_last_name,
    phone: row.phone,
    email: row.email,
    areaType: row.area_type,
    notes: row.notes,
    requestedWindow: row.requested_window,
    source: row.source,
    status: row.status,
    jobId: row.job_id,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    scheduled: false,
  };
}

export function listEstimateRequests(db: DB, user: SessionUser) {
  requireDispatch(user);
  const rows = db
    .prepare(
      `SELECT id, company_id, customer_first_name, customer_last_name, phone, email, area_type, notes, requested_window, source, status, job_id, created_at, decided_at
       FROM estimate_requests WHERE company_id = ? ORDER BY created_at DESC`,
    )
    .all(user.companyId) as EstimateRow[];
  return rows.map(presentEstimate);
}

export function createOfficeEstimate(db: DB, user: SessionUser, input: Record<string, unknown>, now: Date) {
  requireDispatch(user);
  const source = typeof input.source === "string" ? input.source.trim() : "office";
  if (isBlockedEstimateSource(source) || source.toLowerCase() !== "office") {
    throw new ApiError(422, "CHANNEL_UNAVAILABLE", "ServiceProLink only records estimate requests written by the office. Google and other outside sources are not connected.");
  }
  const first = String(input.firstName ?? "").trim();
  if (!first) throw new ApiError(400, "NAME_REQUIRED", "Customer first name is required.");
  const last = String(input.lastName ?? "").trim();
  const estimateId = id("est");
  const stamp = now.toISOString();
  run(
    db,
    `INSERT INTO estimate_requests (
      id, company_id, customer_first_name, customer_last_name, phone, email, area_type, notes, requested_window,
      source, status, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'office', 'pending', ?, ?)`,
    estimateId,
    user.companyId,
    first,
    last,
    normalizePhone(typeof input.phone === "string" ? input.phone : null),
    typeof input.email === "string" && input.email.trim() ? input.email.trim() : null,
    cleanArea(input.areaType, companyJobTypes(db, user.companyId).map((type) => type.key)),
    textOrNull(input.notes),
    textOrNull(input.requestedWindow),
    user.id,
    stamp,
  );
  const row = one<EstimateRow>(db, `SELECT * FROM estimate_requests WHERE id = ?`, estimateId);
  if (!row) throw new ApiError(500, "SERVER_ERROR", "Estimate request didn't save.");
  return presentEstimate(row);
}

export function decideEstimate(db: DB, user: SessionUser, estimateId: string, decision: "approve" | "decline", now: Date) {
  requireDispatch(user);
  const row = one<EstimateRow>(db, `SELECT * FROM estimate_requests WHERE id = ? AND company_id = ?`, estimateId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Estimate request not found.");
  if (row.status !== "pending") throw new ApiError(409, "ALREADY_DECIDED", "This estimate request is already decided.");
  const stamp = now.toISOString();
  if (decision === "decline") {
    run(db, `UPDATE estimate_requests SET status = 'declined', decided_by = ?, decided_at = ? WHERE id = ? AND company_id = ?`, user.id, stamp, row.id, user.companyId);
    const fresh = one<EstimateRow>(db, `SELECT * FROM estimate_requests WHERE id = ?`, row.id) as EstimateRow;
    return { estimate: presentEstimate(fresh), job: null };
  }

  const customerId = id("cus");
  const jobId = id("job");
  const note = [
    "Estimate request approved by the office.",
    "This is not a booked installation and has no appointment.",
    row.requested_window ? `Customer mentioned: ${row.requested_window}. That time was not put on the calendar.` : null,
    row.notes,
  ]
    .filter(Boolean)
    .join(" ");
  tx(db, () => {
    run(
      db,
      `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 0, ?)`,
      customerId,
      user.companyId,
      row.customer_first_name,
      row.customer_last_name,
      row.phone,
      row.email,
      stamp,
    );
    const number = nextNumber(db, user.companyId);
    run(
      db,
      `INSERT INTO jobs (
        id, company_id, number, customer_id, office_id, crew_id, title, status, work_type, area_type, sales_notes,
        source, scheduled_start, scheduled_end, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, 'scheduled', 'install', ?, ?, 'estimate', NULL, NULL, ?, ?)`,
      jobId,
      user.companyId,
      number,
      customerId,
      user.officeId,
      `Estimate: ${row.customer_first_name} ${row.customer_last_name}`.trim(),
      row.area_type,
      note,
      stamp,
      stamp,
    );
    copyDefaultChecklist(db, jobId, row.area_type);
    run(
      db,
      `INSERT INTO job_events (id, company_id, job_id, actor_id, type, from_status, to_status, detail, created_at)
       VALUES (?, ?, ?, ?, 'estimate_approved', NULL, 'scheduled', ?, ?)`,
      id("evt"),
      user.companyId,
      jobId,
      user.id,
      "Approved estimate. Left unscheduled.",
      stamp,
    );
    run(
      db,
      `UPDATE estimate_requests SET status = 'approved', job_id = ?, decided_by = ?, decided_at = ? WHERE id = ? AND company_id = ?`,
      jobId,
      user.id,
      stamp,
      row.id, user.companyId,
    );
  });
  const fresh = one<EstimateRow>(db, `SELECT * FROM estimate_requests WHERE id = ?`, row.id) as EstimateRow;
  const job = one<{ id: string; number: string; scheduled_start: string | null; scheduled_end: string | null; source: string; title: string }>(
    db,
    `SELECT id, number, scheduled_start, scheduled_end, source, title FROM jobs WHERE id = ?`,
    jobId,
  );
  return {
    estimate: presentEstimate(fresh),
    job: job
      ? {
          id: job.id,
          number: job.number,
          title: job.title,
          source: job.source,
          scheduledStart: job.scheduled_start,
          scheduledEnd: job.scheduled_end,
        }
      : null,
  };
}

function textOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function cleanArea(value: unknown, companyKeys: readonly string[] = []): string | null {
  const area = textOrNull(value);
  if (!area) return null;
  const normalized = area.toLowerCase().replace(/\s+/g, "_");
  if (normalized === "garage" || normalized === "patio" || normalized === "pool_deck" || normalized === "other") return normalized;
  // The company's own job types (trade preset or Settings > Company).
  if (companyKeys.includes(normalized)) return normalized;
  return "other";
}
