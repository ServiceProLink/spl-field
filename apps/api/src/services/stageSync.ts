import { randomBytes } from "node:crypto";
import { dateKeyInZone, type CustomFieldMap } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import type { GhlClient } from "../ghl/types";
import type { AppDeps, CustomerRow, GhlConnectionRow, JobRow } from "./types";
import { connectionFieldIds, stageIdReady } from "./types";
import { ghlFor } from "./ghlConnect";

export type SyncResult = {
  stageSynced: boolean;
  opportunityWritten: boolean;
  contactWritten: boolean;
  warning?: string;
};

export function logSync(
  db: DB,
  entry: { companyId: string; jobId?: string | null; direction: "in" | "out"; action: string; status: "ok" | "failed" | "skipped"; detail?: unknown; now: Date },
): void {
  run(
    db,
    `INSERT INTO sync_log (id, company_id, job_id, direction, action, status, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id("sync"),
    entry.companyId,
    entry.jobId ?? null,
    entry.direction,
    entry.action,
    entry.status,
    entry.detail === undefined ? null : JSON.stringify(entry.detail),
    entry.now.toISOString(),
  );
}

export function loadConnection(db: DB, companyId: string): GhlConnectionRow {
  const row = one<GhlConnectionRow>(db, `SELECT * FROM ghl_connections WHERE company_id = ?`, companyId);
  if (!row) throw new Error(`No GHL connection for ${companyId}`);
  return row;
}

export function ensureShareLink(db: DB, companyId: string, jobId: string, now: Date, publicApiUrl: string): string {
  const existing = one<{ token: string; expires_at: string }>(
    db,
    `SELECT token, expires_at FROM share_links WHERE job_id = ? ORDER BY created_at DESC LIMIT 1`,
    jobId,
  );
  if (existing && new Date(existing.expires_at).getTime() > now.getTime()) {
    return `${publicApiUrl}/public/jobs/${existing.token}`;
  }
  const token = randomBytes(24).toString("hex");
  const expires = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000).toISOString();
  run(
    db,
    `INSERT INTO share_links (id, company_id, job_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    id("share"),
    companyId,
    jobId,
    token,
    expires,
    now.toISOString(),
  );
  return `${publicApiUrl}/public/jobs/${token}`;
}

function crewHours(db: DB, jobId: string, now: Date): number | null {
  const entries = many<{ clock_in: string; clock_out: string | null }>(
    db,
    `SELECT clock_in, clock_out FROM time_entries WHERE job_id = ?`,
    jobId,
  );
  if (!entries.length) return null;
  let ms = 0;
  for (const entry of entries) {
    const end = entry.clock_out ? new Date(entry.clock_out).getTime() : now.getTime();
    ms += Math.max(0, end - new Date(entry.clock_in).getTime());
  }
  return Math.round((ms / 3_600_000) * 10) / 10;
}

export function buildFieldSnapshot(db: DB, job: JobRow, connection: GhlConnectionRow, now: Date, publicApiUrl: string, reason: "started" | "completed" | "fields"): CustomFieldMap {
  const photoCount = one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM photos WHERE job_id = ? AND category <> 'issue'`, job.id);
  const link = reason === "completed" || (photoCount?.n ?? 0) > 0 ? ensureShareLink(db, job.company_id, job.id, now, publicApiUrl) : null;
  const crew = job.crew_id ? one<{ name: string }>(db, `SELECT name FROM crews WHERE id = ?`, job.crew_id) : undefined;
  return {
    fieldAppJobId: job.number,
    jobStatus: job.status,
    installDate: job.scheduled_start ? dateKeyInZone(new Date(job.scheduled_start), connection.timezone) : null,
    assignedCrew: crew?.name ?? null,
    jobPhotosLink: link,
    completionRecordLink: reason === "completed" ? link : null,
    totalCrewHours: crewHours(db, job.id, now),
    jobAreaType: job.area_type,
    squareFootage: job.square_footage,
    jobCompletedAt: job.completed_at,
  };
}

function snapshotNote(job: JobRow, snapshot: CustomFieldMap, reason: string): string {
  return [
    `ServiceProLink ${job.number} ${reason}.`,
    `Status: ${snapshot.jobStatus}`,
    `Crew: ${snapshot.assignedCrew ?? "Unassigned"}`,
    `Install date: ${snapshot.installDate ?? "not set"}`,
    `Area: ${snapshot.jobAreaType ?? "n/a"} ${snapshot.squareFootage ?? ""}`.trim(),
    snapshot.jobPhotosLink ? `Photos: ${snapshot.jobPhotosLink}` : null,
    snapshot.completionRecordLink ? `Completion record: ${snapshot.completionRecordLink}` : null,
    snapshot.totalCrewHours != null ? `Crew hours: ${snapshot.totalCrewHours}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Writes job fields to the opportunity and the contact (latest job).
 * Starting moves the deal to the configured In Progress stage.
 * Completing moves it to Job Completed so the existing GHL invoice and review
 * workflows can run. This service does not send a review request and does not
 * create pipeline stages.
 */
export async function syncJobToGhl(deps: AppDeps, jobId: string, reason: "started" | "completed" | "fields"): Promise<SyncResult> {
  const job = one<JobRow>(deps.db, `SELECT * FROM jobs WHERE id = ?`, jobId);
  if (!job) return { stageSynced: false, opportunityWritten: false, contactWritten: false, warning: "Job missing" };
  const connection = loadConnection(deps.db, job.company_id);
  const customer = one<CustomerRow>(deps.db, `SELECT * FROM customers WHERE id = ?`, job.customer_id);
  const now = deps.now();

  if (deps.ghl.mode === "live" && job.source === "sample") {
    const warning = "Sample jobs are not written to live GoHighLevel.";
    logSync(deps.db, { companyId: job.company_id, jobId, direction: "out", action: "ghl_sync", status: "skipped", detail: { warning, reason }, now });
    return { stageSynced: false, opportunityWritten: false, contactWritten: false, warning };
  }

  const snapshot = buildFieldSnapshot(deps.db, job, connection, now, deps.publicApiUrl, reason);
  const customFieldIds = connectionFieldIds(connection);
  let stageId: string | undefined;
  let warning: string | undefined;
  if (reason === "completed") {
    stageId = connection.job_completed_stage_id;
  } else if (reason === "started") {
    if (stageIdReady(connection.in_progress_stage_id)) stageId = connection.in_progress_stage_id.trim();
    else {
      warning = "In Progress stage id is not configured. Add that stage in GoHighLevel between Job Scheduled and Job Completed, then save the id here. ServiceProLink will not create the stage.";
    }
  }

  const result: SyncResult = { stageSynced: Boolean(stageId), opportunityWritten: false, contactWritten: false, warning };

  if (!job.ghl_opportunity_id) {
    logSync(deps.db, {
      companyId: job.company_id,
      jobId,
      direction: "out",
      action: "ghl_opportunity",
      status: "skipped",
      detail: { reason, warning: "Job has no GoHighLevel opportunity id." },
      now,
    });
  } else {
    try {
      const written = await ghlFor(deps, job.company_id).updateOpportunity({
        locationId: connection.location_id,
        opportunityId: job.ghl_opportunity_id,
        pipelineId: connection.pipeline_id,
        pipelineStageId: stageId,
        customFields: snapshot,
        customFieldIds: customFieldIds.opportunity,
      });
      result.opportunityWritten = true;
      logSync(deps.db, {
        companyId: job.company_id,
        jobId,
        direction: "out",
        action: "ghl_opportunity",
        status: stageId ? "ok" : "skipped",
        detail: { reason, pipelineStageId: stageId ?? null, missingFieldIds: written.missingFieldIds, warning: warning ?? null },
        now,
      });
    } catch (error) {
      result.stageSynced = false;
      logSync(deps.db, {
        companyId: job.company_id,
        jobId,
        direction: "out",
        action: "ghl_opportunity",
        status: "failed",
        detail: { reason, message: error instanceof Error ? error.message : "Opportunity update failed" },
        now,
      });
    }
  }

  if (customer?.ghl_contact_id) {
    try {
      const written = await ghlFor(deps, job.company_id).updateContact({
        locationId: connection.location_id,
        contactId: customer.ghl_contact_id,
        customFields: snapshot,
        customFieldIds: customFieldIds.contact,
      });
      result.contactWritten = true;
      await ghlFor(deps, job.company_id).addNote({
        locationId: connection.location_id,
        contactId: customer.ghl_contact_id,
        body: snapshotNote(job, snapshot, reason === "completed" ? "completed" : reason === "started" ? "started" : "updated"),
      });
      if (reason === "completed") {
        await ghlFor(deps, job.company_id).addTags({
          locationId: connection.location_id,
          contactId: customer.ghl_contact_id,
          tags: ["job-complete"],
        });
      }
      logSync(deps.db, {
        companyId: job.company_id,
        jobId,
        direction: "out",
        action: "ghl_contact",
        status: "ok",
        detail: { reason, missingFieldIds: written.missingFieldIds, tagged: reason === "completed" ? "job-complete" : null },
        now,
      });
    } catch (error) {
      logSync(deps.db, {
        companyId: job.company_id,
        jobId,
        direction: "out",
        action: "ghl_contact",
        status: "failed",
        detail: { reason, message: error instanceof Error ? error.message : "Contact update failed" },
        now,
      });
    }
  }

  return result;
}

export async function pushAppointment(deps: AppDeps, job: JobRow): Promise<void> {
  const now = deps.now();
  if (!job.ghl_appointment_id || !job.scheduled_start) {
    logSync(deps.db, {
      companyId: job.company_id,
      jobId: job.id,
      direction: "out",
      action: "ghl_appointment",
      status: "skipped",
      detail: { warning: "No GoHighLevel appointment id. The dispatch board is holding this schedule." },
      now,
    });
    return;
  }
  if (deps.ghl.mode === "live" && job.source === "sample") {
    logSync(deps.db, {
      companyId: job.company_id,
      jobId: job.id,
      direction: "out",
      action: "ghl_appointment",
      status: "skipped",
      detail: { warning: "Sample jobs are not written to live GoHighLevel." },
      now,
    });
    return;
  }
  const connection = loadConnection(deps.db, job.company_id);
  try {
    await ghlFor(deps, job.company_id).updateAppointment({
      locationId: connection.location_id,
      appointmentId: job.ghl_appointment_id,
      startTime: job.scheduled_start,
      endTime: job.scheduled_end,
    });
    logSync(deps.db, { companyId: job.company_id, jobId: job.id, direction: "out", action: "ghl_appointment", status: "ok", now });
  } catch (error) {
    logSync(deps.db, {
      companyId: job.company_id,
      jobId: job.id,
      direction: "out",
      action: "ghl_appointment",
      status: "failed",
      detail: { message: error instanceof Error ? error.message : "Appointment update failed" },
      now,
    });
  }
}

export type GhlWriter = GhlClient;
