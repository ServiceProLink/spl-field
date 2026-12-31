/**
 * HCP gap 3: multi-visit jobs. Visit 1 is the job's own scheduled time (jobs.scheduled_start/end), so every
 * existing screen keeps working. Extra visits live in job_visits and show on the calendar as their own tiles
 * (calendar id "<jobId>~<visitId>"), each with its own time, person and crew.
 */
import { canDispatch } from "@serviceprolink/shared";
import { hasPermission } from "./office";
import { id, many, one, run, type DB } from "../db";
import { assertJobAccess } from "./access";
import { ApiError } from "./errors";
import type { AppDeps, SessionUser } from "./types";

export const VISIT_SEP = "~";

type VisitRow = { id: string; job_id: string; scheduled_start: string; scheduled_end: string; assignee_user_id: string | null; crew_id: string | null; note: string | null; status: string; on_my_way_at: string | null; completed_at: string | null };

export function extraVisits(db: DB, jobId: string): VisitRow[] {
  return many<VisitRow>(db, `SELECT * FROM job_visits WHERE job_id = ? ORDER BY scheduled_start`, jobId);
}

export function visitsByJob(db: DB, companyId: string): Map<string, VisitRow[]> {
  const map = new Map<string, VisitRow[]>();
  for (const row of many<VisitRow>(db, `SELECT * FROM job_visits WHERE company_id = ? ORDER BY scheduled_start`, companyId)) {
    const list = map.get(row.job_id) ?? [];
    list.push(row);
    map.set(row.job_id, list);
  }
  return map;
}

function names(db: DB, companyId: string) {
  const people = new Map(many<{ id: string; name: string }>(db, `SELECT id, name FROM users WHERE company_id = ?`, companyId).map((row) => [row.id, row.name]));
  const crews = new Map(many<{ id: string; name: string }>(db, `SELECT id, name FROM crews WHERE company_id = ?`, companyId).map((row) => [row.id, row.name]));
  return { people, crews };
}

export function listVisits(db: DB, user: SessionUser, jobId: string) {
  const job = assertJobAccess(db, user, jobId) as unknown as { id: string; scheduled_start: string | null; scheduled_end: string | null; assignee_user_id: string | null; crew_id: string | null; status: string; company_id: string };
  const { people, crews } = names(db, user.companyId);
  const extra = extraVisits(db, jobId);
  const first = {
    id: null as string | null,
    calendarId: job.id,
    primary: true,
    scheduledStart: job.scheduled_start,
    scheduledEnd: job.scheduled_end,
    assigneeUserId: job.assignee_user_id,
    assigneeName: job.assignee_user_id ? people.get(job.assignee_user_id) ?? null : null,
    crewId: job.crew_id,
    crewName: job.crew_id ? crews.get(job.crew_id) ?? null : null,
    note: null as string | null,
    status: job.status,
  };
  const rest = extra.map((row) => ({
    id: row.id,
    calendarId: `${job.id}${VISIT_SEP}${row.id}`,
    primary: false,
    scheduledStart: row.scheduled_start as string | null,
    scheduledEnd: row.scheduled_end as string | null,
    assigneeUserId: row.assignee_user_id,
    assigneeName: row.assignee_user_id ? people.get(row.assignee_user_id) ?? null : null,
    crewId: row.crew_id,
    crewName: row.crew_id ? crews.get(row.crew_id) ?? null : null,
    note: row.note,
    status: row.status,
  }));
  const all = [first, ...rest].map((visit, index, list) => ({ ...visit, label: `Visit ${index + 1} of ${list.length}` }));
  // Visits are added/changed through endpoints that need "Add and edit jobs" (Dec 10 2026).
  return { visits: all, canEdit: canDispatch(user.role) && hasPermission(db, user, "add_edit_jobs") };
}

function times(input: Record<string, unknown>) {
  const start = typeof input.scheduledStart === "string" ? input.scheduledStart : "";
  const end = typeof input.scheduledEnd === "string" ? input.scheduledEnd : "";
  const s = Date.parse(start);
  const e = Date.parse(end);
  if (!Number.isFinite(s) || !Number.isFinite(e)) throw new ApiError(400, "BAD_TIME", "Pick a start and an end.");
  if (e <= s) throw new ApiError(400, "BAD_TIME", "The end has to be after the start.");
  if (e - s > 31 * 86_400_000) throw new ApiError(400, "BAD_TIME", "A visit can't run longer than 31 days.");
  return { start: new Date(s).toISOString(), end: new Date(e).toISOString() };
}

function refs(db: DB, companyId: string, input: Record<string, unknown>) {
  const assignee = typeof input.assigneeUserId === "string" && input.assigneeUserId ? input.assigneeUserId : null;
  const crew = typeof input.crewId === "string" && input.crewId ? input.crewId : null;
  if (assignee && !one(db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, assignee, companyId)) throw new ApiError(400, "BAD_ASSIGNEE", "That person is not on this company.");
  if (crew && !one(db, `SELECT id FROM crews WHERE id = ? AND company_id = ?`, crew, companyId)) throw new ApiError(400, "BAD_CREW", "That crew is not on this company.");
  return { assignee, crew };
}

function requireOffice(user: SessionUser) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can add or change visits.");
}

export function addVisit(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  requireOffice(user);
  const job = assertJobAccess(deps.db, user, jobId) as unknown as { assignee_user_id: string | null; crew_id: string | null; scheduled_start: string | null };
  if (!job.scheduled_start) throw new ApiError(409, "SCHEDULE_FIRST", "Schedule the first visit before adding more.");
  if (extraVisits(deps.db, jobId).length >= 30) throw new ApiError(409, "TOO_MANY", "A job can have up to 31 visits.");
  const { start, end } = times(input);
  const picked = refs(deps.db, user.companyId, input);
  const now = deps.now().toISOString();
  const visitId = id("vis");
  run(
    deps.db,
    `INSERT INTO job_visits (id, company_id, job_id, scheduled_start, scheduled_end, assignee_user_id, crew_id, note, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)`,
    visitId,
    user.companyId,
    jobId,
    start,
    end,
    input.assigneeUserId === undefined ? job.assignee_user_id : picked.assignee,
    input.crewId === undefined ? job.crew_id : picked.crew,
    typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, 500) : null,
    now,
    now,
  );
  run(deps.db, `INSERT INTO job_events (id, company_id, job_id, actor_id, type, from_status, to_status, detail, created_at) VALUES (?, ?, ?, ?, 'visit_added', NULL, NULL, ?, ?)`, id("evt"), user.companyId, jobId, user.id, `Visit added ${start}`, now);
  return listVisits(deps.db, user, jobId);
}

function loadVisit(db: DB, user: SessionUser, jobId: string, visitId: string): VisitRow {
  const row = one<VisitRow>(db, `SELECT * FROM job_visits WHERE id = ? AND job_id = ? AND company_id = ?`, visitId, jobId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Visit not found.");
  return row;
}

export function updateVisit(deps: AppDeps, user: SessionUser, jobId: string, visitId: string, input: Record<string, unknown>) {
  requireOffice(user);
  assertJobAccess(deps.db, user, jobId);
  const row = loadVisit(deps.db, user, jobId, visitId);
  const next = input.scheduledStart !== undefined || input.scheduledEnd !== undefined ? times({ scheduledStart: input.scheduledStart ?? row.scheduled_start, scheduledEnd: input.scheduledEnd ?? row.scheduled_end }) : { start: row.scheduled_start, end: row.scheduled_end };
  const picked = refs(deps.db, user.companyId, input);
  run(
    deps.db,
    `UPDATE job_visits SET scheduled_start = ?, scheduled_end = ?, assignee_user_id = ?, crew_id = ?, note = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    next.start,
    next.end,
    input.assigneeUserId === undefined ? row.assignee_user_id : picked.assignee,
    input.crewId === undefined ? row.crew_id : picked.crew,
    input.note === undefined ? row.note : typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, 500) : null,
    deps.now().toISOString(),
    row.id, user.companyId,
  );
  return listVisits(deps.db, user, jobId);
}

export function deleteVisit(deps: AppDeps, user: SessionUser, jobId: string, visitId: string) {
  requireOffice(user);
  assertJobAccess(deps.db, user, jobId);
  const row = loadVisit(deps.db, user, jobId, visitId);
  run(deps.db, `DELETE FROM job_visits WHERE id = ? AND company_id = ?`, row.id, user.companyId);
  return listVisits(deps.db, user, jobId);
}

/** Calendar move for a visit tile ("<jobId>~<visitId>"). */
export function moveVisit(db: DB, user: SessionUser, calendarId: string, start: string | null, end: string | null, assignee: string | null | undefined) {
  const [jobId, visitId] = calendarId.split(VISIT_SEP);
  const row = one<VisitRow>(db, `SELECT * FROM job_visits WHERE id = ? AND job_id = ? AND company_id = ?`, visitId, jobId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Visit not found.");
  run(
    db,
    `UPDATE job_visits SET scheduled_start = COALESCE(?, scheduled_start), scheduled_end = COALESCE(?, scheduled_end), assignee_user_id = CASE WHEN ? = 1 THEN ? ELSE assignee_user_id END, updated_at = ? WHERE id = ? AND company_id = ?`,
    start,
    end,
    assignee === undefined ? 0 : 1,
    assignee ?? null,
    new Date().toISOString(),
    row.id, user.companyId,
  );
}
