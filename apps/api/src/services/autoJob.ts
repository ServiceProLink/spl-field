import { id, one, run, type DB } from "../db";
import { markEstimateWon } from "./won";
import type { AppDeps, SessionUser } from "./types";

/**
 * Company setting "Create the job automatically when a customer approves / pays the deposit" (off by default).
 * Runs the same action as the office "Mark as won job" button, credited to the company owner, so the job lands
 * in Needs scheduling. Nothing is texted or emailed to the customer.
 */
export function autoJobEnabled(db: DB, companyId: string): boolean {
  return Boolean(one<{ v: number | null }>(db, `SELECT auto_job_on_approval AS v FROM companies WHERE id = ?`, companyId)?.v);
}

function ownerFor(db: DB, companyId: string): SessionUser | null {
  const row = one<{ id: string; name: string; email: string; phone: string | null; role: string; office_id: string | null }>(
    db,
    `SELECT id, name, email, phone, role, office_id FROM users WHERE company_id = ? AND role = 'owner' ORDER BY created_at LIMIT 1`,
    companyId,
  ) ?? one<{ id: string; name: string; email: string; phone: string | null; role: string; office_id: string | null }>(
    db,
    `SELECT id, name, email, phone, role, office_id FROM users WHERE company_id = ? AND role = 'dispatcher' ORDER BY created_at LIMIT 1`,
    companyId,
  );
  if (!row) return null;
  return { id: row.id, companyId, officeId: row.office_id, name: row.name, email: row.email, phone: row.phone, role: "owner", notes: null, crewIds: [], mustChangePassword: false };
}

export function autoCreateJobIfEnabled(deps: AppDeps, companyId: string, estimateId: string, reason: "approved" | "deposit"): { jobId: string | null } {
  try {
    if (!autoJobEnabled(deps.db, companyId)) return { jobId: null };
    const estimate = one<{ job_id: string | null; status: string }>(deps.db, `SELECT job_id, status FROM estimates WHERE id = ? AND company_id = ?`, estimateId, companyId);
    if (!estimate || estimate.job_id || estimate.status === "declined") return { jobId: estimate?.job_id ?? null };
    const owner = ownerFor(deps.db, companyId);
    if (!owner) return { jobId: null };
    const result = markEstimateWon(deps, owner, estimateId);
    run(
      deps.db,
      `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, NULL, 'auto_job', ?, ?)`,
      id("eact"),
      companyId,
      estimateId,
      reason === "approved" ? "Job created automatically: the customer approved the estimate." : "Job created automatically: the deposit was paid.",
      deps.now().toISOString(),
    );
    return { jobId: result.jobId };
  } catch {
    // Never break the customer's approval or payment because the automatic job failed; the office can still tap Mark won.
    return { jobId: null };
  }
}
