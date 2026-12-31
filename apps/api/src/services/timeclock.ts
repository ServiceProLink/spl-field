import { assigneeMatchSql } from "./assignees";
import { canDispatch, dateKeyInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { assertJobAccess } from "./access";
import { ApiError } from "./errors";
import { loadCompany } from "./office";
import { canSeeCosts } from "./priceBook";
import type { AppDeps, SessionUser } from "./types";

/**
 * GB-9 time clock (Housecall Pro "Time & Attendance" style).
 *
 * - Anyone clocks themselves in and out, optionally on a job, with breaks and an optional GPS stamp.
 * - A clocked-out shift waits for a manager (owner/dispatcher) to approve it.
 * - Team members can't edit their own time. They send a change request; a manager approves or rejects it.
 *   Managers can edit directly. Every change is written to time_audit.
 * - Hourly rate is per member and owner-only (see_margins). The rate is copied onto the shift when approved.
 * - Approved hours on a job become that job's labor cost (job profit panel, /profit). Approved hours with no
 *   job count as overhead labor in /profit on the day worked.
 * - Not payroll: overtime is flagged over 40 h/week, nothing is paid or filed.
 */

type ShiftRow = {
  id: string;
  company_id: string;
  user_id: string;
  job_id: string | null;
  clock_in: string;
  clock_out: string | null;
  in_lat: number | null;
  in_lng: number | null;
  in_accuracy: number | null;
  out_lat: number | null;
  out_lng: number | null;
  out_accuracy: number | null;
  note: string | null;
  origin: string;
  status: "open" | "closed" | "approved";
  hourly_rate: number | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
  user_name?: string;
  job_number?: string | null;
  job_title?: string | null;
  approver_name?: string | null;
};

type BreakRow = { id: string; shift_id: string; started_at: string; ended_at: string | null; paid: number };

const round2 = (value: number) => Math.round(value * 100) / 100;
const MAX_SHIFT_HOURS = 16;

export function isManager(user: SessionUser): boolean {
  return canDispatch(user.role);
}

function requireManager(user: SessionUser): void {
  if (!isManager(user)) throw new ApiError(403, "FORBIDDEN", "Only a manager (owner or dispatcher) can do that.");
}

function zone(db: DB, companyId: string): string {
  return loadCompany(db, companyId).timezone || "America/Chicago";
}

function coord(value: unknown, limit: number): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

function iso(value: unknown, label: string): string {
  const date = typeof value === "string" || typeof value === "number" ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) throw new ApiError(400, "BAD_TIME", `Enter a valid ${label}.`);
  return date.toISOString();
}

function audit(db: DB, companyId: string, shiftId: string, actorId: string | null, action: string, detail: string | null, at: string) {
  run(db, `INSERT INTO time_audit (id, company_id, shift_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("tau"), companyId, shiftId, actorId, action, detail, at);
}

function breaksFor(db: DB, shiftIds: string[]): Map<string, BreakRow[]> {
  const map = new Map<string, BreakRow[]>();
  if (!shiftIds.length) return map;
  const rows = many<BreakRow>(db, `SELECT * FROM time_breaks WHERE shift_id IN (${shiftIds.map(() => "?").join(",")}) ORDER BY started_at`, ...shiftIds);
  for (const row of rows) map.set(row.shift_id, [...(map.get(row.shift_id) ?? []), row]);
  return map;
}

/** Paid hours: clock span minus unpaid breaks. Open shifts count up to `now`. */
export function shiftHours(shift: Pick<ShiftRow, "clock_in" | "clock_out">, breaks: BreakRow[], now: Date): { hours: number; breakMinutes: number } {
  const end = shift.clock_out ? new Date(shift.clock_out).getTime() : now.getTime();
  const start = new Date(shift.clock_in).getTime();
  let breakMs = 0;
  for (const item of breaks) {
    if (item.paid) continue;
    const b0 = new Date(item.started_at).getTime();
    const b1 = item.ended_at ? new Date(item.ended_at).getTime() : end;
    breakMs += Math.max(0, Math.min(b1, end) - Math.max(b0, start));
  }
  const ms = Math.max(0, end - start - breakMs);
  return { hours: round2(ms / 3_600_000), breakMinutes: Math.round(breakMs / 60_000) };
}

function loadShift(db: DB, companyId: string, shiftId: string): ShiftRow {
  const row = one<ShiftRow>(db, `SELECT * FROM time_shifts WHERE id = ? AND company_id = ?`, shiftId, companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Time entry not found.");
  return row;
}

function openShift(db: DB, user: SessionUser): ShiftRow | undefined {
  return one<ShiftRow>(db, `SELECT * FROM time_shifts WHERE company_id = ? AND user_id = ? AND status = 'open' ORDER BY clock_in DESC LIMIT 1`, user.companyId, user.id);
}

function checkJob(db: DB, user: SessionUser, jobId: unknown): string | null {
  if (jobId === undefined || jobId === null || jobId === "") return null;
  const job = assertJobAccess(db, user, String(jobId));
  if (job.status === "canceled") throw new ApiError(400, "BAD_JOB", "That job is canceled.");
  return job.id;
}

function presentShift(row: ShiftRow, breaks: BreakRow[], now: Date, opts: { finance: boolean; showLocation: boolean }) {
  const { hours, breakMinutes } = shiftHours(row, breaks, now);
  const rate = row.hourly_rate;
  const onBreak = breaks.some((item) => !item.ended_at) && row.status === "open";
  return {
    id: row.id,
    userId: row.user_id,
    userName: row.user_name ?? null,
    job: row.job_id ? { id: row.job_id, number: row.job_number ?? null, title: row.job_title ?? null } : null,
    clockIn: row.clock_in,
    clockOut: row.clock_out,
    status: row.status,
    origin: row.origin,
    note: row.note,
    hours,
    breakMinutes,
    onBreak,
    breaks: breaks.map((item) => ({ id: item.id, startedAt: item.started_at, endedAt: item.ended_at, paid: Boolean(item.paid) })),
    location: opts.showLocation
      ? {
          in: row.in_lat != null && row.in_lng != null ? { lat: row.in_lat, lng: row.in_lng, accuracy: row.in_accuracy } : null,
          out: row.out_lat != null && row.out_lng != null ? { lat: row.out_lat, lng: row.out_lng, accuracy: row.out_accuracy } : null,
        }
      : null,
    approvedAt: row.approved_at,
    approvedBy: row.approver_name ?? null,
    ...(opts.finance ? { hourlyRate: rate, laborCost: rate != null && row.status === "approved" ? round2(hours * rate) : null } : {}),
  };
}

const SHIFT_SELECT = `SELECT s.*, u.name AS user_name, j.number AS job_number, j.title AS job_title, a.name AS approver_name
  FROM time_shifts s JOIN users u ON u.id = s.user_id LEFT JOIN jobs j ON j.id = s.job_id LEFT JOIN users a ON a.id = s.approved_by`;

/* ---------------- my clock ---------------- */

export function clockStatus(deps: AppDeps, user: SessionUser) {
  const now = deps.now();
  const tz = zone(deps.db, user.companyId);
  const current = one<ShiftRow>(deps.db, `${SHIFT_SELECT} WHERE s.company_id = ? AND s.user_id = ? AND s.status = 'open' ORDER BY s.clock_in DESC LIMIT 1`, user.companyId, user.id);
  const week = weekRange(deps.db, user.companyId, null, now);
  const mine = many<ShiftRow>(deps.db, `${SHIFT_SELECT} WHERE s.company_id = ? AND s.user_id = ? AND s.clock_in >= ? AND s.clock_in < ? ORDER BY s.clock_in`, user.companyId, user.id, week.from, week.to);
  const breaks = breaksFor(deps.db, [...mine.map((row) => row.id), ...(current ? [current.id] : [])]);
  const today = dateKeyInZone(now, tz);
  let todayHours = 0;
  let weekHours = 0;
  for (const row of mine) {
    const { hours } = shiftHours(row, breaks.get(row.id) ?? [], now);
    weekHours += hours;
    if (dateKeyInZone(new Date(row.clock_in), tz) === today) todayHours += hours;
  }
  const jobs = jobChoices(deps.db, user, now, tz);
  return {
    timezone: tz,
    current: current ? presentShift(current, breaks.get(current.id) ?? [], now, { finance: false, showLocation: true }) : null,
    todayHours: round2(todayHours),
    weekHours: round2(weekHours),
    week: { start: week.startKey, label: week.label },
    jobs,
    canManage: isManager(user),
    // Office / owner: who is on the clock right now (HCP "who's clocked in").
    clockedInNow: isManager(user) ? clockedInNow(deps.db, user.companyId, now) : [],
  };
}

function clockedInNow(db: DB, companyId: string, now: Date) {
  const rows = many<ShiftRow>(db, `${SHIFT_SELECT} WHERE s.company_id = ? AND s.status = 'open' ORDER BY s.clock_in`, companyId);
  const breaks = breaksFor(db, rows.map((row) => row.id));
  return rows.map((row) => {
    const list = breaks.get(row.id) ?? [];
    return {
      shiftId: row.id,
      userId: row.user_id,
      name: row.user_name ?? "",
      clockIn: row.clock_in,
      job: row.job_id ? { id: row.job_id, number: row.job_number ?? null, title: row.job_title ?? null } : null,
      onBreak: list.some((item) => !item.ended_at),
      minutes: Math.max(0, Math.round((now.getTime() - new Date(row.clock_in).getTime()) / 60_000)),
    };
  });
}

function jobChoices(db: DB, user: SessionUser, now: Date, tz: string) {
  const crewClause = isManager(user) ? "" : ` AND (${user.crewIds.length ? `j.crew_id IN (${user.crewIds.map(() => "?").join(",")}) OR ` : ""}${assigneeMatchSql("j")})`;
  const rows = many<{ id: string; number: string; title: string; scheduled_start: string | null; scheduled_end: string | null; status: string; first_name: string; last_name: string; address1: string | null; city: string | null }>(
    db,
    `SELECT j.id, j.number, j.title, j.scheduled_start, j.scheduled_end, j.status, c.first_name, c.last_name, COALESCE(j.address1, c.address1) AS address1, COALESCE(j.city, c.city) AS city FROM jobs j JOIN customers c ON c.id = j.customer_id
     WHERE j.company_id = ? AND j.status NOT IN ('complete', 'canceled')${crewClause} ORDER BY COALESCE(j.scheduled_start, '9999') LIMIT 60`,
    user.companyId,
    ...(isManager(user) ? [] : [...user.crewIds, user.id, user.id]),
  );
  const today = dateKeyInZone(now, tz);
  return rows.map((row) => ({
    id: row.id,
    number: row.number,
    label: `${row.number} · ${row.first_name} ${row.last_name}`.trim(),
    today: row.scheduled_start ? dateKeyInZone(new Date(row.scheduled_start), tz) === today : false,
    status: row.status,
    customerName: `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim(),
    address: [row.address1, row.city].filter(Boolean).join(", ") || null,
    scheduledStart: row.scheduled_start,
    scheduledEnd: row.scheduled_end,
  }));
}

export function clockIn(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  const now = deps.now().toISOString();
  const jobId = checkJob(deps.db, user, input.jobId);
  const open = openShift(deps.db, user);
  if (open) {
    if ((open.job_id ?? null) === jobId) return clockStatus(deps, user);
    // Switching jobs: close the current shift and start a new one, like HCP.
    closeShift(deps, user, open, input, now, "Switched job");
  }
  const shiftId = id("shf");
  run(
    deps.db,
    `INSERT INTO time_shifts (id, company_id, user_id, job_id, clock_in, in_lat, in_lng, in_accuracy, note, origin, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'clock', 'open', ?, ?)`,
    shiftId,
    user.companyId,
    user.id,
    jobId,
    now,
    coord(input.lat, 90),
    coord(input.lng, 180),
    coord(input.accuracy, 100000),
    typeof input.note === "string" ? input.note.slice(0, 300) : null,
    now,
    now,
  );
  audit(deps.db, user.companyId, shiftId, user.id, "clock_in", jobId ? `On job ${jobId}` : null, now);
  return clockStatus(deps, user);
}

function closeShift(deps: AppDeps, user: SessionUser, shift: ShiftRow, input: Record<string, unknown>, at: string, why: string | null) {
  run(deps.db, `UPDATE time_breaks SET ended_at = ? WHERE shift_id = ? AND ended_at IS NULL AND company_id = ?`, at, shift.id, user.companyId);
  run(
    deps.db,
    `UPDATE time_shifts SET clock_out = ?, out_lat = ?, out_lng = ?, out_accuracy = ?, status = 'closed', note = COALESCE(?, note), updated_at = ? WHERE id = ? AND company_id = ?`,
    at,
    coord(input.lat, 90),
    coord(input.lng, 180),
    coord(input.accuracy, 100000),
    typeof input.note === "string" && input.note.trim() ? input.note.slice(0, 300) : null,
    at,
    shift.id, user.companyId,
  );
  audit(deps.db, user.companyId, shift.id, user.id, "clock_out", why, at);
}

export function clockOut(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  const open = openShift(deps.db, user);
  if (!open) throw new ApiError(409, "NOT_CLOCKED_IN", "You're not clocked in.");
  closeShift(deps, user, open, input, deps.now().toISOString(), null);
  return clockStatus(deps, user);
}

export function startBreak(deps: AppDeps, user: SessionUser) {
  const open = openShift(deps.db, user);
  if (!open) throw new ApiError(409, "NOT_CLOCKED_IN", "Clock in before taking a break.");
  if (one(deps.db, `SELECT id FROM time_breaks WHERE shift_id = ? AND ended_at IS NULL`, open.id)) return clockStatus(deps, user);
  const now = deps.now().toISOString();
  run(deps.db, `INSERT INTO time_breaks (id, shift_id, started_at, paid) VALUES (?, ?, ?, 0)`, id("brk"), open.id, now);
  audit(deps.db, user.companyId, open.id, user.id, "break_start", null, now);
  return clockStatus(deps, user);
}

export function endBreak(deps: AppDeps, user: SessionUser) {
  const open = openShift(deps.db, user);
  if (!open) throw new ApiError(409, "NOT_CLOCKED_IN", "You're not clocked in.");
  const now = deps.now().toISOString();
  run(deps.db, `UPDATE time_breaks SET ended_at = ? WHERE shift_id = ? AND ended_at IS NULL AND company_id = ?`, now, open.id, user.companyId);
  audit(deps.db, user.companyId, open.id, user.id, "break_end", null, now);
  return clockStatus(deps, user);
}

/** The job page's "Clock in / out" buttons feed the same time clock. */
export function mirrorJobClock(deps: AppDeps, user: SessionUser, jobId: string, direction: "in" | "out", lat?: number | null, lng?: number | null) {
  if (direction === "in") {
    clockIn(deps, user, { jobId, lat, lng });
    return;
  }
  const open = openShift(deps.db, user);
  if (open && open.job_id === jobId) closeShift(deps, user, open, { lat, lng }, deps.now().toISOString(), null);
}

/* ---------------- timesheets ---------------- */

function weekRange(db: DB, companyId: string, startKey: string | null, now: Date) {
  const tz = zone(db, companyId);
  let [y, m, d] = (startKey && /^\d{4}-\d{2}-\d{2}$/.test(startKey) ? startKey : dateKeyInZone(now, tz)).split("-").map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const offset = (weekday + 6) % 7; // Monday start
  const monday = new Date(Date.UTC(y, m - 1, d - offset));
  [y, m, d] = [monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate()];
  const at = (day: number) => zonedTimeToUtc({ year: y, month: m, day, hour: 0, minute: 0, second: 0 }, tz).toISOString();
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.UTC(y, m - 1, d + index));
    return { key: date.toISOString().slice(0, 10), label: new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(date) };
  });
  const fmt = (date: Date) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(date);
  return {
    tz,
    startKey: days[0].key,
    from: at(d),
    to: at(d + 7),
    days,
    label: `${fmt(monday)} – ${fmt(new Date(Date.UTC(y, m - 1, d + 6)))}`,
    prevKey: new Date(Date.UTC(y, m - 1, d - 7)).toISOString().slice(0, 10),
    nextKey: new Date(Date.UTC(y, m - 1, d + 7)).toISOString().slice(0, 10),
  };
}

/**
 * Week timesheet. Managers see everyone (or one person); others only see themselves.
 * Rates and labor cost are only in the payload for see_margins (owner).
 */
export function timesheet(deps: AppDeps, user: SessionUser, query: { week?: string | null; userId?: string | null }) {
  const now = deps.now();
  const manager = isManager(user);
  const finance = canSeeCosts(deps.db, user);
  const week = weekRange(deps.db, user.companyId, query.week ?? null, now);
  const target = manager ? query.userId || null : user.id;
  if (target && !one(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ?`, target, user.companyId)) {
    throw new ApiError(404, "NOT_FOUND", "Team member not found.");
  }
  const rows = many<ShiftRow>(
    deps.db,
    `${SHIFT_SELECT} WHERE s.company_id = ? AND s.clock_in >= ? AND s.clock_in < ?${target ? " AND s.user_id = ?" : ""} ORDER BY u.name, s.clock_in`,
    user.companyId,
    week.from,
    week.to,
    ...(target ? [target] : []),
  );
  const breaks = breaksFor(deps.db, rows.map((row) => row.id));
  const entries = rows.map((row) => ({
    ...presentShift(row, breaks.get(row.id) ?? [], now, { finance, showLocation: manager || row.user_id === user.id }),
    day: dateKeyInZone(new Date(row.clock_in), week.tz),
  }));

  const people = many<{ id: string; name: string; role: string; hourly_rate: number | null; pay_type: string | null; active: number; burden_percent: number | null }>(
    deps.db,
    `SELECT id, name, role, hourly_rate, pay_type, active, burden_percent FROM users WHERE company_id = ?${target ? " AND id = ?" : ""} ORDER BY name`,
    user.companyId,
    ...(target ? [target] : []),
  ).filter((person) => person.active || entries.some((entry) => entry.userId === person.id));

  const summary = people
    .map((person) => {
      const mine = entries.filter((entry) => entry.userId === person.id);
      const byDay = Object.fromEntries(week.days.map((day) => [day.key, round2(mine.filter((entry) => entry.day === day.key).reduce((sum, entry) => sum + entry.hours, 0))]));
      const total = round2(mine.reduce((sum, entry) => sum + entry.hours, 0));
      const approvedHours = round2(mine.filter((entry) => entry.status === "approved").reduce((sum, entry) => sum + entry.hours, 0));
      const rate = person.hourly_rate;
      return {
        userId: person.id,
        name: person.name,
        role: person.role,
        payType: person.pay_type ?? (person.role === "crew_member" || person.role === "crew_lead" ? "hourly" : null),
        byDay,
        total,
        approvedHours,
        pendingCount: mine.filter((entry) => entry.status === "closed").length,
        openCount: mine.filter((entry) => entry.status === "open").length,
        overtime: round2(Math.max(0, total - 40)),
        ...(finance
          ? {
              hourlyRate: rate,
              burdenPercent: person.burden_percent ?? null,
              loadedRate: rate === null ? null : round2(rate * (1 + Number(person.burden_percent ?? 0) / 100)),
              laborCost: round2(mine.filter((entry) => entry.status === "approved").reduce((sum, entry) => sum + ((entry as { laborCost?: number | null }).laborCost ?? (rate ?? 0) * entry.hours), 0)),
            }
          : {}),
      };
    })
    .filter((person) => person.total > 0 || person.payType === "hourly" || (target && person.userId === target));

  const requests = listEditRequests(deps, user, { status: "pending", from: null });
  return {
    week: { start: week.startKey, label: week.label, days: week.days, prev: week.prevKey, next: week.nextKey, timezone: week.tz },
    canManage: manager,
    canSeePay: finance,
    viewer: { id: user.id, canApproveOwn: user.role === "owner" },
    userId: target,
    summary,
    entries,
    totals: {
      hours: round2(summary.reduce((sum, person) => sum + person.total, 0)),
      approvedHours: round2(summary.reduce((sum, person) => sum + person.approvedHours, 0)),
      pending: entries.filter((entry) => entry.status === "closed").length,
      ...(finance ? { laborCost: round2(summary.reduce((sum, person) => sum + ((person as { laborCost?: number }).laborCost ?? 0), 0)) } : {}),
    },
    pendingRequests: requests.requests.length,
  };
}

/** Manager approves shifts: by id list, or everything closed for one person (or everyone) in a week. */
export function approveShifts(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireManager(user);
  const now = deps.now().toISOString();
  let ids: string[] = [];
  if (Array.isArray(input.shiftIds)) ids = input.shiftIds.map(String);
  else {
    const week = weekRange(deps.db, user.companyId, typeof input.week === "string" ? input.week : null, deps.now());
    ids = many<{ id: string }>(
      deps.db,
      `SELECT id FROM time_shifts WHERE company_id = ? AND status = 'closed' AND clock_in >= ? AND clock_in < ?${input.userId ? " AND user_id = ?" : ""}`,
      user.companyId,
      week.from,
      week.to,
      ...(input.userId ? [String(input.userId)] : []),
    ).map((row) => row.id);
  }
  let approved = 0;
  const skipped: string[] = [];
  for (const shiftId of ids) {
    const shift = loadShift(deps.db, user.companyId, shiftId);
    if (shift.status === "open") {
      skipped.push(`${shiftId}: still clocked in`);
      continue;
    }
    if (shift.user_id === user.id && user.role !== "owner") {
      skipped.push(`${shiftId}: you can't approve your own time`);
      continue;
    }
    if (shift.status === "approved") continue;
    const rate = one<{ hourly_rate: number | null }>(deps.db, `SELECT hourly_rate FROM users WHERE id = ?`, shift.user_id)?.hourly_rate ?? null;
    run(deps.db, `UPDATE time_shifts SET status = 'approved', approved_by = ?, approved_at = ?, hourly_rate = ?, updated_at = ? WHERE id = ? AND company_id = ?`, user.id, now, rate, now, shift.id, user.companyId);
    audit(deps.db, user.companyId, shift.id, user.id, "approved", null, now);
    approved += 1;
  }
  return { approved, skipped };
}

export function unapproveShift(deps: AppDeps, user: SessionUser, shiftId: string) {
  requireManager(user);
  const shift = loadShift(deps.db, user.companyId, shiftId);
  if (shift.status !== "approved") return { ok: true };
  const now = deps.now().toISOString();
  run(deps.db, `UPDATE time_shifts SET status = 'closed', approved_by = NULL, approved_at = NULL, updated_at = ? WHERE id = ? AND company_id = ?`, now, shift.id, user.companyId);
  audit(deps.db, user.companyId, shift.id, user.id, "unapproved", null, now);
  return { ok: true };
}

function applyChange(deps: AppDeps, actor: SessionUser, shift: ShiftRow, change: { clockIn?: string; clockOut?: string | null; jobId?: string | null; breakMinutes?: number | null; note?: string | null }, why: string) {
  const now = deps.now().toISOString();
  const clockInAt = change.clockIn ?? shift.clock_in;
  const clockOutAt = change.clockOut === undefined ? shift.clock_out : change.clockOut;
  validateSpan(clockInAt, clockOutAt);
  checkEntry(deps, shift.company_id, shift.user_id, clockInAt, clockOutAt, change.breakMinutes ?? null, shift.id);
  const before = `${shift.clock_in} → ${shift.clock_out ?? "open"}${shift.job_id ? ` on ${shift.job_id}` : ""}`;
  run(
    deps.db,
    `UPDATE time_shifts SET clock_in = ?, clock_out = ?, job_id = ?, note = COALESCE(?, note), status = CASE WHEN ? IS NULL THEN status WHEN status = 'open' THEN 'closed' ELSE status END, updated_at = ? WHERE id = ? AND company_id = ?`,
    clockInAt,
    clockOutAt,
    change.jobId === undefined ? shift.job_id : change.jobId,
    change.note ?? null,
    clockOutAt,
    now,
    shift.id, shift.company_id,
  );
  if (change.breakMinutes != null) replaceBreak(deps.db, shift.id, clockInAt, change.breakMinutes);
  audit(deps.db, actor.companyId, shift.id, actor.id, "edited", `${why}. Before: ${before}. After: ${clockInAt} → ${clockOutAt ?? "open"}${change.breakMinutes != null ? `, ${change.breakMinutes} min break` : ""}.`, now);
}

function replaceBreak(db: DB, shiftId: string, clockInAt: string, minutes: number) {
  run(db, `DELETE FROM time_breaks WHERE shift_id = ?`, shiftId);
  if (minutes > 0) {
    // Placed 4 hours into the shift; only the length matters for hours.
    const start = new Date(new Date(clockInAt).getTime() + 4 * 3_600_000);
    run(db, `INSERT INTO time_breaks (id, shift_id, started_at, ended_at, paid) VALUES (?, ?, ?, ?, 0)`, id("brk"), shiftId, start.toISOString(), new Date(start.getTime() + minutes * 60_000).toISOString());
  }
}

function validateSpan(clockInAt: string, clockOutAt: string | null) {
  if (!clockOutAt) return;
  const span = (new Date(clockOutAt).getTime() - new Date(clockInAt).getTime()) / 3_600_000;
  if (span <= 0) throw new ApiError(400, "BAD_TIME", "Clock out has to be after clock in.");
  if (span > MAX_SHIFT_HOURS) throw new ApiError(400, "BAD_TIME", `A single entry can't be longer than ${MAX_SHIFT_HOURS} hours.`);
}

/** Entries can't be in the future, can't overlap the person's other entries, and a break must fit inside the entry. */
function checkEntry(deps: AppDeps, companyId: string, userId: string, clockInAt: string, clockOutAt: string | null, minutes: number | null, excludeShiftId: string | null) {
  const now = deps.now();
  const slack = 15 * 60_000;
  if (new Date(clockInAt).getTime() > now.getTime() + slack || (clockOutAt && new Date(clockOutAt).getTime() > now.getTime() + slack)) {
    throw new ApiError(400, "FUTURE_TIME", "Time can't be added for later than now.");
  }
  if (minutes && clockOutAt && minutes >= (new Date(clockOutAt).getTime() - new Date(clockInAt).getTime()) / 60_000) {
    throw new ApiError(400, "BAD_BREAK", "The break is as long as the whole entry.");
  }
  const end = clockOutAt ?? now.toISOString();
  const clash = one<{ id: string; clock_in: string; clock_out: string | null }>(
    deps.db,
    `SELECT id, clock_in, clock_out FROM time_shifts WHERE company_id = ? AND user_id = ? AND id != ? AND clock_in < ? AND COALESCE(clock_out, ?) > ? LIMIT 1`,
    companyId,
    userId,
    excludeShiftId ?? "",
    end,
    now.toISOString(),
    clockInAt,
  );
  if (clash) throw new ApiError(409, "OVERLAP", "That overlaps another time entry for this person. Change or delete that entry first.");
}

function breakMinutes(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 0 || n > 240) throw new ApiError(400, "BAD_BREAK", "Break must be 0–240 minutes.");
  return n;
}

/** Manager edits an entry directly (audited). Editing keeps the approval state; approved entries pick up the new hours. */
export function managerEditShift(deps: AppDeps, user: SessionUser, shiftId: string, input: Record<string, unknown>) {
  requireManager(user);
  const shift = loadShift(deps.db, user.companyId, shiftId);
  const reason = String(input.reason ?? "").trim();
  if (!reason) throw new ApiError(400, "REASON_REQUIRED", "Add a reason for the change.");
  applyChange(
    deps,
    user,
    shift,
    {
      clockIn: input.clockIn !== undefined ? iso(input.clockIn, "clock-in time") : undefined,
      clockOut: input.clockOut !== undefined ? (input.clockOut ? iso(input.clockOut, "clock-out time") : null) : undefined,
      jobId: input.jobId !== undefined ? checkJob(deps.db, user, input.jobId) : undefined,
      breakMinutes: breakMinutes(input.breakMinutes),
    },
    `Edited by manager: ${reason}`,
  );
  // Office staff editing their own approved time sends it back for an owner to approve.
  if (shift.user_id === user.id && user.role !== "owner" && shift.status === "approved") {
    run(deps.db, `UPDATE time_shifts SET status = 'closed', approved_by = NULL, approved_at = NULL, hourly_rate = NULL WHERE id = ? AND company_id = ?`, shift.id, user.companyId);
    audit(deps.db, user.companyId, shift.id, user.id, "unapproved", "Edited own time; needs an owner to approve", deps.now().toISOString());
  }
  return { ok: true };
}

/** Manager adds time for someone (forgot to clock in). Approved right away, except office staff adding their own time (an owner approves that). */
export function managerAddShift(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireManager(user);
  const member = one<{ id: string; hourly_rate: number | null }>(deps.db, `SELECT id, hourly_rate FROM users WHERE id = ? AND company_id = ?`, String(input.userId ?? ""), user.companyId);
  if (!member) throw new ApiError(404, "NOT_FOUND", "Team member not found.");
  const reason = String(input.reason ?? "").trim();
  if (!reason) throw new ApiError(400, "REASON_REQUIRED", "Add a reason for the added time.");
  const clockInAt = iso(input.clockIn, "clock-in time");
  const clockOutAt = iso(input.clockOut, "clock-out time");
  validateSpan(clockInAt, clockOutAt);
  checkEntry(deps, user.companyId, member.id, clockInAt, clockOutAt, breakMinutes(input.breakMinutes), null);
  const jobId = checkJob(deps.db, user, input.jobId);
  const self = member.id === user.id && user.role !== "owner";
  const shiftId = insertManualShift(deps, user.companyId, member.id, { clockInAt, clockOutAt, jobId, note: reason, approvedBy: self ? null : user.id, rate: self ? null : member.hourly_rate });
  const minutes = breakMinutes(input.breakMinutes);
  if (minutes) replaceBreak(deps.db, shiftId, clockInAt, minutes);
  audit(deps.db, user.companyId, shiftId, user.id, "added", `Added by manager: ${reason}`, deps.now().toISOString());
  return { ok: true, shiftId };
}

function insertManualShift(deps: AppDeps, companyId: string, userId: string, input: { clockInAt: string; clockOutAt: string; jobId: string | null; note: string; approvedBy: string | null; rate: number | null }) {
  const now = deps.now().toISOString();
  const shiftId = id("shf");
  run(
    deps.db,
    `INSERT INTO time_shifts (id, company_id, user_id, job_id, clock_in, clock_out, note, origin, status, hourly_rate, approved_by, approved_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?)`,
    shiftId,
    companyId,
    userId,
    input.jobId,
    input.clockInAt,
    input.clockOutAt,
    input.note,
    input.approvedBy ? "approved" : "closed",
    input.approvedBy ? input.rate : null,
    input.approvedBy,
    input.approvedBy ? now : null,
    now,
    now,
  );
  return shiftId;
}

/* ---------------- edit requests ---------------- */

export function requestEdit(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  const kind = input.kind === "add" || input.kind === "delete" ? input.kind : "change";
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ApiError(400, "REASON_REQUIRED", "Tell your manager why.");
  let shiftId: string | null = null;
  if (kind !== "add") {
    const shift = loadShift(deps.db, user.companyId, String(input.shiftId ?? ""));
    if (shift.user_id !== user.id) throw new ApiError(403, "FORBIDDEN", "You can only ask to change your own time.");
    shiftId = shift.id;
    if (one(deps.db, `SELECT id FROM time_edit_requests WHERE shift_id = ? AND status = 'pending'`, shift.id)) throw new ApiError(409, "PENDING", "There's already a change request waiting on this entry.");
  }
  const clockInAt = input.clockIn ? iso(input.clockIn, "clock-in time") : null;
  const clockOutAt = input.clockOut ? iso(input.clockOut, "clock-out time") : null;
  if (kind === "add" && (!clockInAt || !clockOutAt)) throw new ApiError(400, "BAD_TIME", "Enter the start and end time.");
  if (kind === "change" && !clockInAt && !clockOutAt && input.breakMinutes == null && input.jobId === undefined) throw new ApiError(400, "NO_CHANGE", "Enter the correct time.");
  if (clockInAt && clockOutAt) validateSpan(clockInAt, clockOutAt);
  if (kind === "add" && clockInAt && clockOutAt) checkEntry(deps, user.companyId, user.id, clockInAt, clockOutAt, breakMinutes(input.breakMinutes), null);
  if (kind === "change" && shiftId) {
    const shift = loadShift(deps.db, user.companyId, shiftId);
    checkEntry(deps, user.companyId, user.id, clockInAt ?? shift.clock_in, clockOutAt ?? shift.clock_out, breakMinutes(input.breakMinutes), shift.id);
  }
  const jobId = input.jobId !== undefined ? checkJob(deps.db, user, input.jobId) : null;
  const requestId = id("ter");
  run(
    deps.db,
    `INSERT INTO time_edit_requests (id, company_id, shift_id, user_id, requested_by, kind, proposed_clock_in, proposed_clock_out, proposed_job_id, proposed_break_minutes, reason, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    requestId,
    user.companyId,
    shiftId,
    user.id,
    user.id,
    kind,
    clockInAt,
    clockOutAt,
    jobId,
    breakMinutes(input.breakMinutes),
    reason,
    deps.now().toISOString(),
  );
  return { request: listEditRequests(deps, user, { status: null, from: null }).requests.find((item) => item.id === requestId) };
}

export function listEditRequests(deps: AppDeps, user: SessionUser, query: { status: string | null; from: string | null }) {
  const manager = isManager(user);
  const rows = many<Record<string, unknown>>(
    deps.db,
    `SELECT r.*, u.name AS user_name, s.clock_in AS current_in, s.clock_out AS current_out, s.job_id AS current_job, j.number AS job_number, pj.number AS proposed_job_number, rv.name AS reviewer_name
     FROM time_edit_requests r JOIN users u ON u.id = r.user_id LEFT JOIN time_shifts s ON s.id = r.shift_id LEFT JOIN jobs j ON j.id = s.job_id
     LEFT JOIN jobs pj ON pj.id = r.proposed_job_id LEFT JOIN users rv ON rv.id = r.reviewed_by
     WHERE r.company_id = ?${manager ? "" : " AND r.user_id = ?"}${query.status ? " AND r.status = ?" : ""} ORDER BY r.created_at DESC LIMIT 100`,
    user.companyId,
    ...(manager ? [] : [user.id]),
    ...(query.status ? [query.status] : []),
  );
  return {
    canReview: manager,
    requests: rows.map((row) => ({
      id: String(row.id),
      kind: String(row.kind),
      status: String(row.status),
      userId: String(row.user_id),
      userName: String(row.user_name),
      shiftId: row.shift_id ? String(row.shift_id) : null,
      current: row.shift_id ? { clockIn: row.current_in ? String(row.current_in) : null, clockOut: row.current_out ? String(row.current_out) : null, jobNumber: row.job_number ? String(row.job_number) : null } : null,
      proposed: {
        clockIn: row.proposed_clock_in ? String(row.proposed_clock_in) : null,
        clockOut: row.proposed_clock_out ? String(row.proposed_clock_out) : null,
        jobNumber: row.proposed_job_number ? String(row.proposed_job_number) : null,
        breakMinutes: row.proposed_break_minutes == null ? null : Number(row.proposed_break_minutes),
      },
      reason: String(row.reason),
      reviewedBy: row.reviewer_name ? String(row.reviewer_name) : null,
      reviewNote: row.review_note ? String(row.review_note) : null,
      createdAt: String(row.created_at),
    })),
  };
}

export function reviewEditRequest(deps: AppDeps, user: SessionUser, requestId: string, input: Record<string, unknown>) {
  requireManager(user);
  const request = one<{ id: string; shift_id: string | null; user_id: string; kind: string; proposed_clock_in: string | null; proposed_clock_out: string | null; proposed_job_id: string | null; proposed_break_minutes: number | null; reason: string; status: string }>(
    deps.db,
    `SELECT * FROM time_edit_requests WHERE id = ? AND company_id = ?`,
    requestId,
    user.companyId,
  );
  if (!request) throw new ApiError(404, "NOT_FOUND", "Request not found.");
  if (request.status !== "pending") throw new ApiError(409, "ALREADY_REVIEWED", "This request was already reviewed.");
  if (request.user_id === user.id && user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Another manager has to review your own request.");
  const approve = input.decision === "approve";
  const now = deps.now().toISOString();
  if (approve) {
    if (request.kind === "add") {
      checkEntry(deps, user.companyId, request.user_id, request.proposed_clock_in as string, request.proposed_clock_out as string, null, null);
      const rate = one<{ hourly_rate: number | null }>(deps.db, `SELECT hourly_rate FROM users WHERE id = ?`, request.user_id)?.hourly_rate ?? null;
      const shiftId = insertManualShift(deps, user.companyId, request.user_id, {
        clockInAt: request.proposed_clock_in as string,
        clockOutAt: request.proposed_clock_out as string,
        jobId: request.proposed_job_id,
        note: request.reason,
        approvedBy: user.id,
        rate,
      });
      if (request.proposed_break_minutes) replaceBreak(deps.db, shiftId, request.proposed_clock_in as string, request.proposed_break_minutes);
      audit(deps.db, user.companyId, shiftId, user.id, "added", `Missed time approved: ${request.reason}`, now);
    } else if (request.shift_id) {
      const shift = loadShift(deps.db, user.companyId, request.shift_id);
      if (request.kind === "delete") {
        run(deps.db, `DELETE FROM time_shifts WHERE id = ? AND company_id = ?`, shift.id, user.companyId);
        audit(deps.db, user.companyId, shift.id, user.id, "deleted", `Delete approved: ${request.reason}`, now);
      } else {
        applyChange(
          deps,
          user,
          shift,
          {
            clockIn: request.proposed_clock_in ?? undefined,
            clockOut: request.proposed_clock_out ?? undefined,
            jobId: request.proposed_job_id ?? undefined,
            breakMinutes: request.proposed_break_minutes,
          },
          `Change request approved: ${request.reason}`,
        );
      }
    }
  }
  run(
    deps.db,
    `UPDATE time_edit_requests SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ? AND company_id = ?`,
    approve ? "approved" : "rejected",
    user.id,
    now,
    typeof input.note === "string" ? input.note.slice(0, 300) : null,
    request.id, user.companyId,
  );
  return { ok: true, status: approve ? "approved" : "rejected" };
}

export function shiftHistory(deps: AppDeps, user: SessionUser, shiftId: string) {
  const shift = loadShift(deps.db, user.companyId, shiftId);
  if (!isManager(user) && shift.user_id !== user.id) throw new ApiError(404, "NOT_FOUND", "Time entry not found.");
  return {
    history: many<{ action: string; detail: string | null; created_at: string; actor: string | null }>(
      deps.db,
      `SELECT a.action, a.detail, a.created_at, u.name AS actor FROM time_audit a LEFT JOIN users u ON u.id = a.actor_id WHERE a.shift_id = ? AND a.company_id = ? ORDER BY a.created_at`,
      shift.id,
      user.companyId,
    ).map((row) => ({ action: row.action, detail: row.detail, at: row.created_at, by: row.actor })),
  };
}

/* ---------------- pay (owner only) ---------------- */

export function setMemberPay(deps: AppDeps, user: SessionUser, memberId: string, input: Record<string, unknown>) {
  if (!canSeeCosts(deps.db, user)) throw new ApiError(403, "FORBIDDEN", "Pay rates are owner/admin only.");
  const member = one<{ id: string }>(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ?`, memberId, user.companyId);
  if (!member) throw new ApiError(404, "NOT_FOUND", "Team member not found.");
  let rate: number | null = null;
  if (input.hourlyRate !== null && input.hourlyRate !== "" && input.hourlyRate !== undefined) {
    rate = Number(input.hourlyRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 500) throw new ApiError(400, "BAD_RATE", "Enter an hourly rate between $0 and $500.");
    rate = round2(rate);
  }
  const payType = input.payType === "hourly" || input.payType === "salary" || input.payType === "none" ? input.payType : null;
  // Saving only the burden % must not wipe the hourly rate.
  if (input.hourlyRate !== undefined) run(deps.db, `UPDATE users SET hourly_rate = ?, pay_type = COALESCE(?, pay_type) WHERE id = ? AND company_id = ?`, rate, payType, member.id, user.companyId);
  else {
    rate = one<{ hourly_rate: number | null }>(deps.db, `SELECT hourly_rate FROM users WHERE id = ?`, member.id)?.hourly_rate ?? null;
    if (payType) run(deps.db, `UPDATE users SET pay_type = ? WHERE id = ? AND company_id = ?`, payType, member.id, user.companyId);
  }
  let burden: number | null | undefined;
  if (input.burdenPercent !== undefined) {
    burden = input.burdenPercent === null || input.burdenPercent === "" ? null : Number(input.burdenPercent);
    if (burden !== null && (!Number.isFinite(burden) || burden < 0 || burden > 200)) throw new ApiError(400, "BAD_BURDEN", "Employer costs must be between 0% and 200%.");
    run(deps.db, `UPDATE users SET burden_percent = ? WHERE id = ? AND company_id = ?`, burden === null ? null : round2(burden), member.id, user.companyId);
  }
  const saved = one<{ burden_percent: number | null }>(deps.db, `SELECT burden_percent FROM users WHERE id = ?`, member.id);
  return { ok: true, hourlyRate: rate, burdenPercent: saved?.burden_percent ?? null, loadedRate: rate === null ? null : round2(rate * (1 + Number(saved?.burden_percent ?? 0) / 100)) };
}

/* ---------------- labor cost (used by profit + reports) ---------------- */

export type LaborLine = { userId: string; userName: string; hours: number; rate: number | null; amount: number };

/** Approved hours x rate, grouped by job. Rate is the one copied at approval (falls back to the member's current rate). */
export function approvedLabor(db: DB, companyId: string, now: Date) {
  const rows = many<ShiftRow & { current_rate: number | null; burden_percent: number | null }>(
    db,
    `SELECT s.*, u.name AS user_name, u.hourly_rate AS current_rate, u.burden_percent AS burden_percent FROM time_shifts s JOIN users u ON u.id = s.user_id WHERE s.company_id = ? AND s.status = 'approved'`,
    companyId,
  );
  const breaks = breaksFor(db, rows.map((row) => row.id));
  const byJob = new Map<string, { hours: number; amount: number; lines: LaborLine[] }>();
  const unassigned: { day: string; hours: number; amount: number }[] = [];
  const byUser = new Map<string, { name: string; hours: number }>();
  for (const row of rows) {
    const { hours } = shiftHours(row, breaks.get(row.id) ?? [], now);
    // Fully loaded rate (HCP): base hourly rate plus employer costs (burden %), when the owner set one.
    const base = row.hourly_rate ?? row.current_rate ?? null;
    const rate = base === null ? null : round2(base * (1 + Math.max(0, Number(row.burden_percent ?? 0)) / 100));
    const amount = round2(hours * (rate ?? 0));
    const user = byUser.get(row.user_id) ?? { name: row.user_name ?? "", hours: 0 };
    user.hours = round2(user.hours + hours);
    byUser.set(row.user_id, user);
    if (!row.job_id) {
      unassigned.push({ day: row.clock_in, hours, amount });
      continue;
    }
    const job = byJob.get(row.job_id) ?? { hours: 0, amount: 0, lines: [] };
    job.hours = round2(job.hours + hours);
    job.amount = round2(job.amount + amount);
    const line = job.lines.find((item) => item.userId === row.user_id && item.rate === rate);
    if (line) {
      line.hours = round2(line.hours + hours);
      line.amount = round2(line.amount + amount);
    } else job.lines.push({ userId: row.user_id, userName: row.user_name ?? "", hours, rate, amount });
    byJob.set(row.job_id, job);
  }
  return { byJob, unassigned, byUser };
}

/** Hours (any status except open) per user in a time window, for the reports page. */
export function hoursByUser(db: DB, companyId: string, from: string | null, to: string | null, now: Date) {
  const rows = many<ShiftRow>(
    db,
    `SELECT s.*, u.name AS user_name FROM time_shifts s JOIN users u ON u.id = s.user_id WHERE s.company_id = ?${from ? " AND s.clock_in >= ?" : ""}${to ? " AND s.clock_in < ?" : ""}`,
    companyId,
    ...(from ? [from] : []),
    ...(to ? [to] : []),
  );
  const breaks = breaksFor(db, rows.map((row) => row.id));
  const map = new Map<string, { name: string; hours: number; approved: number; jobHours: number }>();
  for (const row of rows) {
    const { hours } = shiftHours(row, breaks.get(row.id) ?? [], now);
    const item = map.get(row.user_id) ?? { name: row.user_name ?? "", hours: 0, approved: 0, jobHours: 0 };
    item.hours = round2(item.hours + hours);
    if (row.status === "approved") item.approved = round2(item.approved + hours);
    if (row.job_id) item.jobHours = round2(item.jobHours + hours);
    map.set(row.user_id, item);
  }
  return map;
}

/** Payroll hours export (CSV) for one week: regular, overtime, approved, rate, fully loaded rate. Managers only. */
export function payrollCsv(deps: AppDeps, user: SessionUser, week: string | null): { filename: string; csv: string } {
  if (!isManager(user)) throw new ApiError(403, "FORBIDDEN", "Only managers can export payroll hours.");
  const sheet = timesheet(deps, user, { week, userId: null }) as unknown as { week: { start: string; label: string }; summary: { name: string; role: string; payType: string | null; total: number; approvedHours: number; overtime: number; hourlyRate?: number | null; loadedRate?: number | null; laborCost?: number }[] };
  const esc = (value: unknown) => {
    const text = value === null || value === undefined ? "" : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const rows = [["Week of", "Name", "Role", "Pay type", "Total hours", "Regular hours", "Overtime hours", "Approved hours", "Hourly rate", "Loaded rate", "Approved labor cost"]];
  for (const person of sheet.summary) {
    rows.push([sheet.week.start, person.name, person.role, person.payType ?? "", String(person.total), String(round2(person.total - person.overtime)), String(person.overtime), String(person.approvedHours), person.hourlyRate == null ? "" : String(person.hourlyRate), person.loadedRate == null ? "" : String(person.loadedRate), person.laborCost == null ? "" : String(person.laborCost)]);
  }
  return { filename: `payroll-hours-${sheet.week.start}.csv`, csv: rows.map((row) => row.map(esc).join(",")).join("\n") + "\n" };
}
