import { userOnJob } from "./assignees";
import { canDispatch, type Role } from "@serviceprolink/shared";
import { many, one, type DB } from "../db";
import { ApiError } from "./errors";
import type { JobRow, SessionUser } from "./types";

type UserRow = {
  id: string;
  company_id: string;
  office_id: string | null;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  active: number;
  notes: string | null;
  must_change_password: number;
};

export function loadUser(db: DB, userId: string): SessionUser | null {
  const row = one<UserRow>(db, `SELECT id, company_id, office_id, name, email, phone, role, active, notes, must_change_password FROM users WHERE id = ?`, userId);
  if (!row || !row.active) return null;
  return toSession(db, row);
}

export function loadUserByEmail(db: DB, email: string): (SessionUser & { passwordHash: string }) | null {
  const row = one<UserRow & { password_hash: string }>(
    db,
    `SELECT id, company_id, office_id, name, email, phone, role, active, notes, must_change_password, password_hash FROM users WHERE lower(email) = lower(?)`,
    email.trim(),
  );
  if (!row || !row.active) return null;
  return { ...toSession(db, row), passwordHash: row.password_hash };
}

function toSession(db: DB, row: UserRow): SessionUser {
  const crews = many<{ crew_id: string }>(db, `SELECT crew_id FROM crew_members WHERE user_id = ?`, row.id);
  return {
    id: row.id,
    companyId: row.company_id,
    officeId: row.office_id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    role: row.role,
    notes: row.notes,
    crewIds: crews.map((crew) => crew.crew_id),
    mustChangePassword: row.must_change_password === 1,
  };
}

export function requireDispatch(user: SessionUser): void {
  if (!canDispatch(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "Only the office can do that.");
  }
}

export function getJob(db: DB, jobId: string): JobRow | undefined {
  return one<JobRow>(db, `SELECT * FROM jobs WHERE id = ?`, jobId);
}

function onAVisit(db: DB, user: SessionUser, jobId: string): boolean {
  const crews = user.crewIds.length ? ` OR crew_id IN (${user.crewIds.map(() => "?").join(",")})` : "";
  return Boolean(one(db, `SELECT id FROM job_visits WHERE job_id = ? AND (assignee_user_id = ?${crews}) LIMIT 1`, jobId, user.id, ...user.crewIds));
}

export function assertJobAccess(db: DB, user: SessionUser, jobId: string): JobRow {
  const job = getJob(db, jobId);
  if (!job || job.company_id !== user.companyId) throw new ApiError(404, "NOT_FOUND", "Job not found.");
  if (canDispatch(user.role)) return job;
  // The person the job is assigned to (same company, checked above) can open it even when it has no crew.
  if ((job as { assignee_user_id?: string | null }).assignee_user_id === user.id || userOnJob(db, user.id, jobId)) return job;
  if (!job.crew_id || !user.crewIds.includes(job.crew_id)) {
    // Multi-visit jobs: someone put on just one visit can open the job too.
    if (onAVisit(db, user, jobId)) return job;
    throw new ApiError(404, "NOT_FOUND", "Job not found.");
  }
  return job;
}

export function crewFilterIds(user: SessionUser, mine: boolean): string[] | null {
  if (mine || !canDispatch(user.role)) return user.crewIds;
  return null;
}
