import { canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB } from "../db";
import { ApiError } from "./errors";
import type { SessionUser } from "./types";

/**
 * Crews (Settings > Team > Crews). Everything is scoped to the signed-in user's company:
 * another company's crew or person answers 404 / 400, and only the office (owner / office staff) can change crews.
 */

type CrewRow = { id: string; company_id: string; name: string; office_id: string | null; lead_user_id: string | null };

const OPEN_JOB = `status NOT IN ('complete', 'canceled') AND completed_at IS NULL`;

function requireOffice(user: SessionUser): void {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can change crews.");
}

function cleanName(value: unknown): string {
  const name = String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) throw new ApiError(400, "NAME_REQUIRED", "Give the crew a name.");
  return name;
}

function loadCrew(db: DB, user: SessionUser, crewId: string): CrewRow {
  const crew = one<CrewRow>(db, `SELECT id, company_id, name, office_id, lead_user_id FROM crews WHERE id = ? AND company_id = ?`, crewId, user.companyId);
  if (!crew) throw new ApiError(404, "NOT_FOUND", "Crew not found.");
  return crew;
}

function assertSameCompanyPerson(db: DB, user: SessionUser, userId: unknown): string {
  const wanted = String(userId ?? "").trim();
  const person = wanted ? one<{ id: string; active: number }>(db, `SELECT id, active FROM users WHERE id = ? AND company_id = ?`, wanted, user.companyId) : undefined;
  if (!person) throw new ApiError(400, "BAD_MEMBER", "That team member isn't on this company.");
  if (!person.active) throw new ApiError(400, "INACTIVE_MEMBER", "That team member is turned off. Turn them back on first.");
  return person.id;
}

function assertOffice(db: DB, user: SessionUser, officeId: unknown): string | null {
  if (officeId === null || officeId === undefined || officeId === "") return null;
  const office = one<{ id: string }>(db, `SELECT id FROM offices WHERE id = ? AND company_id = ?`, String(officeId), user.companyId);
  if (!office) throw new ApiError(400, "BAD_OFFICE", "That office isn't on this company.");
  return office.id;
}

function assertUniqueName(db: DB, user: SessionUser, name: string, exceptId: string | null): void {
  const clash = one<{ id: string }>(db, `SELECT id FROM crews WHERE company_id = ? AND lower(name) = lower(?) AND id != ?`, user.companyId, name, exceptId ?? "");
  if (clash) throw new ApiError(409, "CREW_EXISTS", "There's already a crew with that name.");
}

export function listCrews(db: DB, user: SessionUser) {
  const crews = many<{ id: string; name: string; office_id: string | null; lead_user_id: string | null; lead_name: string | null; office_name: string | null; open_jobs: number }>(
    db,
    `SELECT c.id, c.name, c.office_id, c.lead_user_id, u.name AS lead_name, o.name AS office_name,
            (SELECT COUNT(*) FROM jobs j WHERE j.crew_id = c.id AND j.company_id = c.company_id AND j.${OPEN_JOB}) AS open_jobs
     FROM crews c
     LEFT JOIN users u ON u.id = c.lead_user_id AND u.company_id = c.company_id
     LEFT JOIN offices o ON o.id = c.office_id AND o.company_id = c.company_id
     WHERE c.company_id = ? ORDER BY c.name COLLATE NOCASE`,
    user.companyId,
  );
  const members = many<{ crew_id: string; user_id: string; name: string; role: string; active: number }>(
    db,
    `SELECT cm.crew_id, cm.user_id, u.name, u.role, u.active
     FROM crew_members cm JOIN users u ON u.id = cm.user_id JOIN crews c ON c.id = cm.crew_id
     WHERE u.company_id = ? AND c.company_id = ? ORDER BY u.name COLLATE NOCASE`,
    user.companyId,
    user.companyId,
  );
  return crews.map((crew) => ({
    id: crew.id,
    name: crew.name,
    officeId: crew.office_id,
    officeName: crew.office_name,
    leadUserId: crew.lead_user_id,
    leadName: crew.lead_name,
    openJobs: Number(crew.open_jobs ?? 0),
    members: members
      .filter((member) => member.crew_id === crew.id)
      .map((member) => ({ id: member.user_id, name: member.name, role: member.role, active: Boolean(member.active), lead: member.user_id === crew.lead_user_id })),
  }));
}

function present(db: DB, user: SessionUser, crewId: string) {
  return listCrews(db, user).find((crew) => crew.id === crewId) ?? null;
}

export function createCrew(db: DB, user: SessionUser, input: Record<string, unknown>) {
  requireOffice(user);
  const name = cleanName(input.name);
  assertUniqueName(db, user, name, null);
  const officeId = assertOffice(db, user, input.officeId);
  const memberIds = Array.isArray(input.memberIds) ? [...new Set(input.memberIds.map((item) => assertSameCompanyPerson(db, user, item)))] : [];
  const leadUserId = input.leadUserId ? assertSameCompanyPerson(db, user, input.leadUserId) : null;
  if (leadUserId && !memberIds.includes(leadUserId)) memberIds.push(leadUserId);
  const crewId = id("crew");
  tx(db, () => {
    run(db, `INSERT INTO crews (id, company_id, office_id, name, lead_user_id) VALUES (?, ?, ?, ?, ?)`, crewId, user.companyId, officeId, name, leadUserId);
    for (const memberId of memberIds) run(db, `INSERT OR IGNORE INTO crew_members (crew_id, user_id) VALUES (?, ?)`, crewId, memberId);
  });
  return present(db, user, crewId);
}

/** Rename, move office, or pick / clear the lead. The lead must be (and is made) a member. */
export function updateCrew(db: DB, user: SessionUser, crewId: string, input: Record<string, unknown>) {
  requireOffice(user);
  const crew = loadCrew(db, user, crewId);
  const name = input.name === undefined ? crew.name : cleanName(input.name);
  if (name !== crew.name) assertUniqueName(db, user, name, crew.id);
  const officeId = input.officeId === undefined ? crew.office_id : assertOffice(db, user, input.officeId);
  let leadUserId = crew.lead_user_id;
  if (input.leadUserId !== undefined) leadUserId = input.leadUserId === null || input.leadUserId === "" ? null : assertSameCompanyPerson(db, user, input.leadUserId);
  tx(db, () => {
    run(db, `UPDATE crews SET name = ?, office_id = ?, lead_user_id = ? WHERE id = ? AND company_id = ?`, name, officeId, leadUserId, crew.id, user.companyId);
    if (leadUserId) run(db, `INSERT OR IGNORE INTO crew_members (crew_id, user_id) VALUES (?, ?)`, crew.id, leadUserId);
  });
  return present(db, user, crew.id);
}

export function addCrewMember(db: DB, user: SessionUser, crewId: string, input: Record<string, unknown>) {
  requireOffice(user);
  const crew = loadCrew(db, user, crewId);
  const memberId = assertSameCompanyPerson(db, user, input.userId);
  run(db, `INSERT OR IGNORE INTO crew_members (crew_id, user_id) VALUES (?, ?)`, crew.id, memberId);
  if (input.lead === true) run(db, `UPDATE crews SET lead_user_id = ? WHERE id = ? AND company_id = ?`, memberId, crew.id, user.companyId);
  return present(db, user, crew.id);
}

export function removeCrewMember(db: DB, user: SessionUser, crewId: string, memberId: string) {
  requireOffice(user);
  const crew = loadCrew(db, user, crewId);
  const member = one<{ user_id: string }>(db, `SELECT cm.user_id FROM crew_members cm JOIN users u ON u.id = cm.user_id WHERE cm.crew_id = ? AND cm.user_id = ? AND u.company_id = ?`, crew.id, memberId, user.companyId);
  if (!member) throw new ApiError(404, "NOT_FOUND", "That person isn't on this crew.");
  tx(db, () => {
    run(db, `DELETE FROM crew_members WHERE crew_id = ? AND user_id = ? AND company_id = ?`, crew.id, member.user_id, user.companyId);
    if (crew.lead_user_id === member.user_id) run(db, `UPDATE crews SET lead_user_id = NULL WHERE id = ? AND company_id = ?`, crew.id, user.companyId);
  });
  return present(db, user, crew.id);
}

/**
 * Delete a crew. Refused while it still has open (not complete) jobs so nothing silently loses its crew;
 * finished jobs keep their history (assignee, times) and just lose the crew link.
 */
export function deleteCrew(db: DB, user: SessionUser, crewId: string) {
  requireOffice(user);
  const crew = loadCrew(db, user, crewId);
  const open = one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM jobs WHERE crew_id = ? AND company_id = ? AND ${OPEN_JOB}`, crew.id, user.companyId)?.n ?? 0;
  if (open > 0) {
    throw new ApiError(409, "CREW_HAS_JOBS", `${crew.name} still has ${open} open job${open === 1 ? "" : "s"}. Move ${open === 1 ? "it" : "them"} to another crew or person first.`);
  }
  tx(db, () => {
    run(db, `UPDATE jobs SET crew_id = NULL WHERE crew_id = ? AND company_id = ?`, crew.id, user.companyId);
    run(db, `DELETE FROM crew_members WHERE crew_id = ? AND company_id = ?`, crew.id, user.companyId);
    run(db, `DELETE FROM crews WHERE id = ? AND company_id = ?`, crew.id, user.companyId);
  });
  return { deleted: true, id: crew.id, name: crew.name };
}
