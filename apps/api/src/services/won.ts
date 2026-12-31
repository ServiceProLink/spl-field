import { canDispatch } from "@serviceprolink/shared";
import { id, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { revertLeadWon, syncLeadToWon, type WonLeadSync } from "./leads";
import { copyEstimateToJob, getEstimate } from "./office";
import { trashRecord } from "./trash";
import type { AppDeps, SessionUser } from "./types";
import { emitWebhookEvent } from "./outboundWebhooks";

// "Mark as won job": one server action used by the estimate page, the customer page and the pipeline board
// (button, card menu, or dragging into the Won Job column). It reuses the existing copy-to-job flow, so the
// estimate is approved, a job is created, and both pipeline boards move. Nothing is texted or emailed.
export const WON_STAGE = "Won Job";
const UNDO_KEYS = ["status", "pipelineStage", "jobId", "leadId", "leadPreviousStatus"] as const;

function leadFromEstimate(db: DB, user: SessionUser, estimateId: string, now: string): WonLeadSync {
  const estimate = getEstimate(db, user, estimateId);
  const customer = estimate.customer;
  return syncLeadToWon(db, {
    companyId: user.companyId,
    customerId: customer?.id ?? null,
    firstName: customer?.firstName ?? "Customer",
    lastName: customer?.lastName ?? "",
    phone: customer?.phone,
    email: customer?.email,
    address1: customer?.address1,
    city: customer?.city,
    state: customer?.state,
    postalCode: customer?.postalCode,
    source: estimate.leadSource,
    value: estimate.total,
    assigneeUserId: estimate.assignee?.id ?? null,
    note: `Won from estimate ${estimate.number}.`,
    now,
  });
}



type Row = { id: string; number: string; status: string; pipeline_stage: string | null; job_id: string | null; won_undo_json: string | null; addon_job_id: string | null };

function load(db: DB, user: SessionUser, estimateId: string): Row {
  const row = one<Row>(db, `SELECT id, number, status, pipeline_stage, job_id, won_undo_json, addon_job_id FROM estimates WHERE id = ? AND company_id = ?`, estimateId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  return row;
}

function jobNumber(db: DB, jobId: string | null) {
  if (!jobId) return null;
  return one<{ number: string }>(db, `SELECT number FROM jobs WHERE id = ?`, jobId)?.number ?? null;
}

function activity(db: DB, user: SessionUser, estimateId: string, type: string, detail: string, now: string) {
  run(db, `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("eact"), user.companyId, estimateId, user.id, type, detail, now);
}

export function markEstimateWon(deps: AppDeps, user: SessionUser, estimateId: string) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can mark an estimate as a won job.");
  const before = load(deps.db, user, estimateId);
  if (before.pipeline_stage === WON_STAGE && before.job_id && one(deps.db, `SELECT id FROM jobs WHERE id = ?`, before.job_id)) {
    leadFromEstimate(deps.db, user, before.id, deps.now().toISOString());
    return { estimate: getEstimate(deps.db, user, before.id), jobId: before.job_id, jobNumber: jobNumber(deps.db, before.job_id), created: false, alreadyWon: true };
  }
  // The existing approve-and-convert flow: creates the job (or returns the one already linked) and approves the estimate.
  const copied = copyEstimateToJob(deps, user, before.id);
  // An add-on estimate (gap 12) joins the job it was written for; undo must never delete that job.
  const created = !before.job_id && !before.addon_job_id;
  const now = deps.now().toISOString();
  // Office marked it won, so it's a pro approval unless the customer already approved online.
  const status = before.status === "customer_approved" ? "customer_approved" : "pro_approved";
  const lead = copied.lead ?? leadFromEstimate(deps.db, user, before.id, now);
  const undo = before.won_undo_json ?? JSON.stringify({ status: before.status, pipelineStage: before.pipeline_stage, jobId: created ? copied.jobId : null, leadId: lead.leadId, leadCreated: lead.created, leadPreviousStatus: lead.previousStatus });
  run(deps.db, `UPDATE estimates SET status = ?, pipeline_stage = ?, won_at = ?, won_by = ?, won_undo_json = ?, updated_at = ? WHERE id = ? AND company_id = ?`, status, WON_STAGE, now, user.id, undo, now, before.id, user.companyId);
  const number = jobNumber(deps.db, copied.jobId);
  if (before.job_id && before.status !== "customer_approved" && before.status !== "pro_approved") emitWebhookEvent(deps.db, user.companyId, "estimate.approved", { kind: "estimate", id: before.id });
  activity(deps.db, user, before.id, "won", `Marked as a won job by ${user.name}${created ? `. Job ${number} created` : ""}. No message was sent.`, now);
  return { estimate: getEstimate(deps.db, user, before.id), jobId: copied.jobId, jobNumber: number, created, alreadyWon: false };
}

export function undoEstimateWon(deps: AppDeps, user: SessionUser, estimateId: string) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can move an estimate back.");
  const row = load(deps.db, user, estimateId);
  if (!row.won_undo_json) {
    const number = jobNumber(deps.db, row.job_id);
    throw new ApiError(409, "NOT_WON", number ? `This estimate was turned into job ${number} with Copy to job. Cancel or delete that job from its page to move the estimate back.` : "This estimate wasn't marked as a won job, so there's nothing to undo.");
  }
  const undo = JSON.parse(row.won_undo_json) as Partial<Record<(typeof UNDO_KEYS)[number], string | null>>;
  let removedJob: string | null = null;
  if (undo.jobId && row.job_id === undo.jobId) {
    const job = one<{ id: string; number: string; status: string; started_at: string | null }>(deps.db, `SELECT id, number, status, started_at FROM jobs WHERE id = ?`, undo.jobId);
    if (job) {
      if (job.started_at || !["scheduled", "unscheduled", "needs_scheduling"].includes(job.status)) {
        throw new ApiError(409, "JOB_STARTED", `Job ${job.number} is already under way, so it can't be undone from here. Open the job to change or delete it.`);
      }
      // The job made by "Mark as won" goes to Recently deleted (restorable). Payments block this, same as any delete.
      trashRecord(deps.db, user, "job", job.id);
      removedJob = job.number;
    }
  }
  const now = deps.now().toISOString();
  run(
    deps.db,
    `UPDATE estimates SET status = ?, pipeline_stage = ?, job_id = CASE WHEN ? THEN NULL ELSE job_id END, won_at = NULL, won_by = NULL, won_undo_json = NULL, updated_at = ? WHERE id = ? AND company_id = ?`,
    undo.status ?? row.status,
    undo.pipelineStage ?? null,
    removedJob ? 1 : 0,
    now,
    row.id, user.companyId,
  );
  const undoLead = undo as { leadId?: string | null; leadCreated?: boolean; leadPreviousStatus?: string | null };
  if (undoLead.leadId) revertLeadWon(deps.db, user.companyId, undoLead.leadId, undoLead.leadPreviousStatus ?? null, Boolean(undoLead.leadCreated), now);
  activity(deps.db, user, row.id, "won_undone", `Moved back from won job by ${user.name}${removedJob ? `. Job ${removedJob} moved to Recently deleted` : ""}.`, now);
  return { estimate: getEstimate(deps.db, user, row.id), removedJob };
}
