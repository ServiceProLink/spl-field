/**
 * Several people on one job (Dec 8, 2026).
 * job_assignees holds every person on a job, in order; jobs.assignee_user_id stays as the first one ("primary"), so old
 * clients, reports and data keep working. A job with no job_assignees rows falls back to its single assignee_user_id.
 * A crew (jobs.crew_id) can still be set alongside the people.
 */
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";

/** SQL: "this user is on the job" for jobs aliased `alias`. Takes the user id twice. */
export const assigneeMatchSql = (alias = "j") => `(${alias}.assignee_user_id = ? OR EXISTS (SELECT 1 FROM job_assignees ja WHERE ja.job_id = ${alias}.id AND ja.user_id = ?))`;

export function jobAssigneeIds(db: DB, jobId: string): string[] {
  const rows = many<{ user_id: string }>(db, `SELECT user_id FROM job_assignees WHERE job_id = ? ORDER BY position`, jobId).map((row) => row.user_id);
  if (rows.length) return rows;
  const legacy = one<{ assignee_user_id: string | null }>(db, `SELECT assignee_user_id FROM jobs WHERE id = ?`, jobId)?.assignee_user_id;
  return legacy ? [legacy] : [];
}

/** Everyone on every job in a company (one query), keyed by job id. */
export function assigneesByJob(db: DB, companyId: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const row of many<{ job_id: string; user_id: string }>(db, `SELECT a.job_id, a.user_id FROM job_assignees a JOIN jobs j ON j.id = a.job_id WHERE j.company_id = ? ORDER BY a.job_id, a.position`, companyId)) {
    const list = map.get(row.job_id) ?? [];
    list.push(row.user_id);
    map.set(row.job_id, list);
  }
  for (const row of many<{ id: string; assignee_user_id: string }>(db, `SELECT id, assignee_user_id FROM jobs WHERE company_id = ? AND assignee_user_id IS NOT NULL`, companyId)) {
    if (!map.has(row.id)) map.set(row.id, [row.assignee_user_id]);
  }
  return map;
}

export function userOnJob(db: DB, userId: string, jobId: string): boolean {
  return jobAssigneeIds(db, jobId).includes(userId);
}

/** Reads assigneeUserIds (array) or the old assigneeUserId (string / null). undefined = the request didn't touch assignees. */
export function readAssigneeInput(db: DB, companyId: string, input: Record<string, unknown>): string[] | undefined {
  let list: string[] | undefined;
  if (Array.isArray(input.assigneeUserIds)) list = input.assigneeUserIds.map((value) => String(value).trim()).filter(Boolean);
  else if (input.assigneeUserId !== undefined) list = input.assigneeUserId ? [String(input.assigneeUserId).trim()] : [];
  if (list === undefined) return undefined;
  list = [...new Set(list)].slice(0, 12);
  for (const userId of list) {
    if (!one(db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, userId, companyId)) throw new ApiError(400, "BAD_USER", "That team member isn't on this company.");
  }
  return list;
}

export function setJobAssignees(db: DB, jobId: string, userIds: string[]): void {
  run(db, `DELETE FROM job_assignees WHERE job_id = ?`, jobId);
  userIds.forEach((userId, index) => run(db, `INSERT INTO job_assignees (id, job_id, user_id, position) VALUES (?, ?, ?, ?)`, id("jas"), jobId, userId, index));
  run(db, `UPDATE jobs SET assignee_user_id = ? WHERE id = ?`, userIds[0] ?? null, jobId);
}

/** Moving a job on the board: swap one person (from) for another, or replace everyone with the new person. */
export function moveJobAssignee(db: DB, jobId: string, to: string | null, from?: string | null): string[] {
  const current = jobAssigneeIds(db, jobId);
  let next: string[];
  if (to === null) next = from ? current.filter((value) => value !== from) : [];
  else if (from && current.includes(from)) next = [...new Set(current.map((value) => (value === from ? to : value)))];
  else next = [to];
  setJobAssignees(db, jobId, next);
  return next;
}
