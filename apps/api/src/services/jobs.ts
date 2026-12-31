import { visitsByJob } from "./visits";
import { assigneeMatchSql, assigneesByJob, jobAssigneeIds, readAssigneeInput, setJobAssignees } from "./assignees";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { canDispatch, coversDate, JOB_PHOTO_CATEGORY_KEYS, normalizePhone, photoCategoryForStep, photoCompleteness, type SignatureStroke } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB } from "../db";
import { copyDefaultChecklist, nextNumber } from "../seed";
import { assertJobAccess, requireDispatch } from "./access";
import { ApiError } from "./errors";
import { resolveSourceName } from "./leads";
import { stageAfterCrewStatus } from "./pipelineStages";
import { cleanServiceType } from "./serviceTypes";
import { companyServiceTypes } from "./tradeConfig";
import { mirrorJobClock } from "./timeclock";
import { sendJobMessage } from "./messages";
import { pushAppointment, syncJobToGhl } from "./stageSync";
import type { AppDeps, CustomerRow, JobRow, SessionUser } from "./types";
import { ghlFor } from "./ghlConnect";
import { checklistType, cleanAnswer, itemDone, parseOptions, parseValue } from "./checklistTypes";
import { featureOn, requireFeature } from "./features";
import { applyConsentCapture, parseConsentFields } from "./consentRecords";
import { missingRequiredJobFields } from "./round2";
import { emitWebhookEvent } from "./outboundWebhooks";
import { revokeTrackingFor, startTracking } from "./liveTrack";

export const IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
};

type ListFilters = {
  tag?: string;
  date?: string;
  status?: string;
  officeId?: string;
  crewId?: string;
  q?: string;
  unscheduled?: boolean;
  mine?: boolean;
};

export function listJobs(db: DB, user: SessionUser, filters: ListFilters) {
  const mine = filters.mine || (user.role !== "owner" && user.role !== "dispatcher");
  const params: (string | number | null)[] = [user.companyId];
  let crewSql = "";
  if (mine) {
    // My crew's jobs OR jobs assigned to me personally (a crew lead/member can be put on a job with no crew).
    // Or put on one visit of a multi-visit job.
    const crewList = user.crewIds.map(() => "?").join(",");
    const visitSql = ` OR EXISTS (SELECT 1 FROM job_visits v WHERE v.job_id = j.id AND (v.assignee_user_id = ?${user.crewIds.length ? ` OR v.crew_id IN (${crewList})` : ""}))`;
    crewSql = user.crewIds.length
      ? ` AND (j.crew_id IN (${crewList}) OR ${assigneeMatchSql("j")}${visitSql})`
      : ` AND (${assigneeMatchSql("j")}${visitSql})`;
    params.push(...user.crewIds, user.id, user.id, user.id, ...user.crewIds);
  }
  const rows = db
    .prepare(
      `SELECT j.*, c.first_name, c.last_name, c.phone, c.email, c.sms_opted_out, c.ghl_contact_id,
              (SELECT name FROM users WHERE id = j.assignee_user_id) AS assignee_name,
              cr.name AS crew_name, o.name AS office_name,
              COALESCE(chk.check_total, 0) AS check_total,
              COALESCE(chk.check_done, 0) AS check_done
       FROM jobs j
       JOIN customers c ON c.id = j.customer_id
       LEFT JOIN crews cr ON cr.id = j.crew_id
       LEFT JOIN offices o ON o.id = j.office_id
       LEFT JOIN (
         SELECT job_id, COUNT(*) AS check_total, SUM(CASE WHEN completed = 1 THEN 1 ELSE 0 END) AS check_done
         FROM job_checklist_items
         GROUP BY job_id
       ) chk ON chk.job_id = j.id
       WHERE j.company_id = ?${crewSql}
       ORDER BY j.scheduled_start IS NULL, j.scheduled_start, j.number`,
    )
    .all(...params) as Record<string, unknown>[];

  const company = one<{ timezone: string }>(db, `SELECT timezone FROM companies WHERE id = ?`, user.companyId);
  const timezone = company?.timezone ?? "America/Chicago";
  const visitMap = visitsByJob(db, user.companyId);
  const peopleByJob = assigneesByJob(db, user.companyId);
  const names = new Map(many<{ id: string; name: string }>(db, `SELECT id, name FROM users WHERE company_id = ?`, user.companyId).map((row) => [row.id, row.name]));
  return rows
    .map((row) => {
      const job = presentJob(row);
      const extra = visitMap.get(job.id) ?? [];
      const people = peopleByJob.get(job.id) ?? [];
      return { ...job, assigneeUserIds: people, assignees: people.map((personId) => ({ id: personId, name: names.get(personId) ?? "" })), visits: extra.map((visit) => ({ id: visit.id, scheduledStart: visit.scheduled_start, scheduledEnd: visit.scheduled_end, assigneeUserId: visit.assignee_user_id, crewId: visit.crew_id })) };
    })
    .filter((job) => {
      if (filters.officeId && job.office?.id !== filters.officeId) return false;
      if (filters.crewId && job.crew?.id !== filters.crewId) return false;
      if (filters.status && job.status !== filters.status) return false;
      if (filters.unscheduled && job.scheduledStart) return false;
      if (filters.tag && !job.tags.some((tag) => tag.toLowerCase() === filters.tag!.toLowerCase())) return false;
      if (filters.q) {
        const hay = `${job.number} ${job.title} ${job.customer.firstName} ${job.customer.lastName} ${job.address1 ?? ""} ${job.city ?? ""} ${job.tags.join(" ")}`.toLowerCase();
        if (!hay.includes(filters.q.toLowerCase())) return false;
      }
      if (filters.date) {
        const date = filters.date;
        if (!coversDate(job.scheduledStart, job.scheduledEnd, date, timezone) && !job.visits.some((visit) => coversDate(visit.scheduledStart, visit.scheduledEnd, date, timezone))) return false;
      }
      return true;
    });
}

function parseTagsJson(value: unknown): string[] {
  try {
    return typeof value === "string" && value ? (JSON.parse(value) as string[]) : [];
  } catch {
    return [];
  }
}

function presentJob(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    number: String(row.number),
    title: String(row.title),
    status: String(row.status),
    workType: String(row.work_type),
    areaType: row.area_type ? String(row.area_type) : null,
    squareFootage: row.square_footage == null ? null : Number(row.square_footage),
    color: row.color ? String(row.color) : null,
    salesNotes: row.sales_notes ? String(row.sales_notes) : null,
    gateCode: row.gate_code ? String(row.gate_code) : null,
    monetaryValue: row.monetary_value == null ? null : Number(row.monetary_value),
    arrivalStart: row.arrival_start ? String(row.arrival_start) : null,
    arrivalEnd: row.arrival_end ? String(row.arrival_end) : null,
    seriesId: row.series_id ? String(row.series_id) : null,
    seriesIndex: row.series_index == null ? null : Number(row.series_index),
    planId: row.plan_id ? String(row.plan_id) : null,
    address1: row.address1 ? String(row.address1) : null,
    city: row.city ? String(row.city) : null,
    state: row.state ? String(row.state) : null,
    postalCode: row.postal_code ? String(row.postal_code) : null,
    scheduledStart: row.scheduled_start ? String(row.scheduled_start) : null,
    scheduledEnd: row.scheduled_end ? String(row.scheduled_end) : null,
    startedAt: row.started_at ? String(row.started_at) : null,
    completedAt: row.completed_at ? String(row.completed_at) : null,
    source: String(row.source),
    leadSource: row.lead_source ? String(row.lead_source) : null,
    serviceType: row.service_type ? String(row.service_type) : null,
    needsAttentionReason: row.needs_attention_reason ? String(row.needs_attention_reason) : null,
    ghlOpportunityId: row.ghl_opportunity_id ? String(row.ghl_opportunity_id) : null,
    ghlAppointmentId: row.ghl_appointment_id ? String(row.ghl_appointment_id) : null,
    tags: parseTagsJson(row.tags_json),
    customer: {
      id: String(row.customer_id),
      firstName: String(row.first_name),
      lastName: String(row.last_name),
      phone: row.phone ? String(row.phone) : null,
      email: row.email ? String(row.email) : null,
      smsOptedOut: Boolean(row.sms_opted_out),
      ghlContactId: row.ghl_contact_id ? String(row.ghl_contact_id) : null,
    },
    crew: row.crew_id ? { id: String(row.crew_id), name: String(row.crew_name ?? "") } : null,
    office: row.office_id ? { id: String(row.office_id), name: String(row.office_name ?? "") } : null,
    checklist: { total: Number(row.check_total ?? 0), complete: Number(row.check_done ?? 0) },
    pipelineStage: row.pipeline_stage ? String(row.pipeline_stage) : null,
    assigneeName: row.assignee_name ? String(row.assignee_name) : null,
    assigneeUserId: row.assignee_user_id ? String(row.assignee_user_id) : null,
    updatedAt: String(row.updated_at),
  };
}

export type JobJson = ReturnType<typeof presentJob>;

function jobQuery(db: DB, jobId: string): Record<string, unknown> | undefined {
  return one<Record<string, unknown>>(
    db,
    `SELECT j.*, c.first_name, c.last_name, c.phone, c.email, c.sms_opted_out, c.ghl_contact_id,
            cr.name AS crew_name, o.name AS office_name,
            (SELECT COUNT(*) FROM job_checklist_items i WHERE i.job_id = j.id) AS check_total,
            (SELECT COUNT(*) FROM job_checklist_items i WHERE i.job_id = j.id AND i.completed = 1) AS check_done
     FROM jobs j
     JOIN customers c ON c.id = j.customer_id
     LEFT JOIN crews cr ON cr.id = j.crew_id
     LEFT JOIN offices o ON o.id = j.office_id
     WHERE j.id = ?`,
    jobId,
  );
}

export function getJobDetail(db: DB, user: SessionUser, jobId: string) {
  assertJobAccess(db, user, jobId);
  const row = jobQuery(db, jobId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Job not found.");
  const items = many<Record<string, unknown>>(
    db,
    `SELECT i.*, (SELECT COUNT(*) FROM photos p WHERE p.checklist_item_id = i.id) AS photo_count
     FROM job_checklist_items i WHERE i.job_id = ? ORDER BY i.position`,
    jobId,
  );
  const photos = many<Record<string, unknown>>(
    db,
    `SELECT p.id, p.checklist_item_id, p.category, p.content_type, p.taken_by, p.created_at, p.caption, p.resolved_at, p.origin_estimate_id, p.origin_category, u.name AS taken_by_name
     FROM photos p LEFT JOIN users u ON u.id = p.taken_by WHERE p.job_id = ? AND p.company_id = ? ORDER BY p.created_at`,
    jobId,
    String(row.company_id),
  );
  const notes = many<Record<string, unknown>>(
    db,
    `SELECT n.id, n.body, n.author_id, n.created_at, n.synced_to_ghl, u.name AS author_name
     FROM notes n LEFT JOIN users u ON u.id = n.author_id WHERE n.job_id = ? ORDER BY n.created_at`,
    jobId,
  );
  const events = many<Record<string, unknown>>(
    db,
    `SELECT e.type, e.from_status, e.to_status, e.detail, e.created_at, u.name AS actor_name
     FROM job_events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.job_id = ? ORDER BY e.created_at DESC LIMIT 20`,
    jobId,
  );
  const timeEntries = many<Record<string, unknown>>(db, `SELECT * FROM time_entries WHERE job_id = ? ORDER BY clock_in`, jobId);
  const signature = one<{ signer_name: string; created_at: string }>(db, `SELECT signer_name, created_at FROM signatures WHERE job_id = ? ORDER BY created_at DESC LIMIT 1`, jobId);
  const lastSync = one<Record<string, unknown>>(
    db,
    `SELECT action, status, detail_json, created_at FROM sync_log WHERE job_id = ? ORDER BY created_at DESC LIMIT 1`,
    jobId,
  );
  const assigneeIds = jobAssigneeIds(db, jobId);
  const assigneeNames = new Map(many<{ id: string; name: string }>(db, `SELECT id, name FROM users WHERE company_id = ?`, String(row.company_id)).map((person) => [person.id, person.name]));
  return {
    ...presentJob(row),
    // Owner switch (Settings > Features "Techs must finish the checklist"). Off = the checklist is optional and never blocks Finish.
    checklistRequired: featureOn(db, String(row.company_id), "required_checklists"),
    assigneeUserIds: assigneeIds,
    assignees: assigneeIds.map((personId) => ({ id: personId, name: assigneeNames.get(personId) ?? "" })),
    checklistItems: items.map((item) => ({
      id: String(item.id),
      position: Number(item.position),
      key: String(item.step_key),
      label: String(item.label),
      instructions: String(item.instructions),
      requirePhoto: Boolean(item.require_photo),
      requireReading: Boolean(item.require_reading),
      readingLabel: item.reading_label ? String(item.reading_label) : null,
      readingUnit: item.reading_unit ? String(item.reading_unit) : null,
      completed: Boolean(item.completed),
      completedAt: item.completed_at ? String(item.completed_at) : null,
      reading: item.reading_value ? String(item.reading_value) : null,
      note: item.note ? String(item.note) : null,
      photoCount: Number(item.photo_count ?? 0),
      type: checklistType(item.item_type),
      required: item.required === undefined || item.required === null ? true : Boolean(item.required),
      options: parseOptions(item.options_json ?? null),
      section: item.section ? String(item.section) : null,
      value: parseValue((item.value_json as string | null) ?? null),
      done: itemDone({ item_type: item.item_type as string, completed: Number(item.completed), value_json: item.value_json as string | null }, Number(item.photo_count ?? 0)),
    })),
    photos: photos.map((photo) => ({
      id: String(photo.id),
      checklistItemId: photo.checklist_item_id ? String(photo.checklist_item_id) : null,
      category: String(photo.category),
      contentType: String(photo.content_type),
      takenBy: photo.taken_by ? String(photo.taken_by) : null,
      takenByName: photo.taken_by_name ? String(photo.taken_by_name) : null,
      caption: photo.caption ? String(photo.caption) : null,
      resolvedAt: photo.resolved_at ? String(photo.resolved_at) : null,
      fromEstimate: Boolean(photo.origin_estimate_id),
      originCategory: photo.origin_category ? String(photo.origin_category) : null,
      createdAt: String(photo.created_at),
    })),
    photoChecklist: photoCompleteness(photos.map((photo) => String(photo.category))),
    notes: notes.map((note) => ({
      id: String(note.id),
      body: String(note.body),
      createdAt: String(note.created_at),
      authorName: note.author_name ? String(note.author_name) : null,
      authorId: note.author_id ? String(note.author_id) : null,
      syncedToGhl: Boolean(note.synced_to_ghl),
    })),
    events: events.map((event) => ({
      type: String(event.type),
      fromStatus: event.from_status ? String(event.from_status) : null,
      toStatus: event.to_status ? String(event.to_status) : null,
      detail: event.detail ? String(event.detail) : null,
      createdAt: String(event.created_at),
      actorName: event.actor_name ? String(event.actor_name) : null,
    })),
    timeEntries: timeEntries.map((entry) => ({
      id: String(entry.id),
      userId: String(entry.user_id),
      clockIn: String(entry.clock_in),
      clockOut: entry.clock_out ? String(entry.clock_out) : null,
    })),
    signature: signature ? { signerName: signature.signer_name, createdAt: signature.created_at } : null,
    lines: listJobLines(db, jobId),
    lastSync: lastSync
      ? { action: String(lastSync.action), status: String(lastSync.status), createdAt: String(lastSync.created_at), detail: lastSync.detail_json ? JSON.parse(String(lastSync.detail_json)) : null }
      : null,
  };
}

function event(db: DB, user: SessionUser, job: JobRow, type: string, from: string | null, to: string | null, detail: string | null, now: Date) {
  run(
    db,
    `INSERT INTO job_events (id, company_id, job_id, actor_id, type, from_status, to_status, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id("evt"),
    user.companyId,
    job.id,
    user.id,
    type,
    from,
    to,
    detail,
    now.toISOString(),
  );
}

export function listJobLines(db: DB, jobId: string) {
  return many<{ id: string; position: number; kind: string; name: string; description: string | null; color: string | null; notes: string | null; unit: string | null; qty: number; unit_price: number; item_id: string | null }>(
    db,
    `SELECT id, position, kind, name, description, color, notes, unit, qty, unit_price, item_id FROM job_lines WHERE job_id = ? ORDER BY position`,
    jobId,
  ).map((line) => ({
    id: line.id,
    position: line.position,
    kind: line.kind === "material" ? "material" : "service",
    name: line.name,
    description: line.description,
    color: line.color,
    notes: line.notes,
    unit: line.unit,
    qty: Number(line.qty) || 0,
    unitPrice: Number(line.unit_price) || 0,
    itemId: line.item_id,
    total: Math.round((Number(line.qty) || 0) * (Number(line.unit_price) || 0) * 100) / 100,
  }));
}

export function replaceJobLines(db: DB, user: SessionUser, jobId: string, lines: unknown) {
  requireDispatch(user);
  assertJobAccess(db, user, jobId);
  if (!Array.isArray(lines)) throw new ApiError(400, "BAD_LINES", "Send the line items as a list.");
  if (lines.length > 200) throw new ApiError(400, "BAD_LINES", "A job can have up to 200 line items.");
  const job = one<{ company_id: string }>(db, `SELECT company_id FROM jobs WHERE id = ?`, jobId);
  tx(db, () => {
    run(db, `DELETE FROM job_lines WHERE job_id = ? AND company_id = ?`, jobId, user.companyId);
    lines.forEach((raw, index) => {
      const item = raw as Record<string, unknown>;
      const name = String(item.name ?? "").trim();
      if (!name) throw new ApiError(400, "NAME_REQUIRED", "Each line item needs a name.");
      run(
        db,
        `INSERT INTO job_lines (id, company_id, job_id, position, kind, name, description, color, notes, unit, qty, unit_price, item_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id("jline"),
        job?.company_id ?? user.companyId,
        jobId,
        index + 1,
        item.kind === "material" ? "material" : "service",
        name.slice(0, 120),
        typeof item.description === "string" && item.description.trim() ? item.description.trim().slice(0, 400) : null,
        typeof item.color === "string" && item.color.trim() ? item.color.trim().slice(0, 100) : null,
        typeof item.notes === "string" && item.notes.trim() ? item.notes.trim().slice(0, 400) : null,
        typeof item.unit === "string" && item.unit.trim() ? item.unit.trim().slice(0, 40) : null,
        Number(item.qty) || 0,
        Number(item.unitPrice) || 0,
        typeof item.itemId === "string" && item.itemId && one(db, `SELECT id FROM price_book_items WHERE id = ? AND company_id = ?`, item.itemId, job?.company_id ?? user.companyId) ? item.itemId : null,
      );
    });
    // Keep the job's value in step with its line items, so lists and profit see the same total as the Line items card.
    if (lines.length) {
      const sum = lines.reduce((acc: number, raw) => {
        const item = raw as Record<string, unknown>;
        return acc + (Number(item.qty) || 0) * (Number(item.unitPrice) || 0);
      }, 0);
      run(db, `UPDATE jobs SET monetary_value = ? WHERE id = ? AND company_id = ?`, Math.round(sum * 100) / 100, jobId, user.companyId);
    }
  });
  return listJobLines(db, jobId);
}

export async function createManualJob(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireDispatch(user);
  checkJobRefs(deps.db, user.companyId, input);
  const assigneeIds = readAssigneeInput(deps.db, user.companyId, input) ?? [];
  const existingId = typeof input.customerId === "string" ? input.customerId.trim() : "";
  const existing = existingId
    ? one<{ id: string; first_name: string; last_name: string; phone: string | null; email: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null }>(
        deps.db,
        `SELECT id, first_name, last_name, phone, email, address1, city, state, postal_code FROM customers WHERE id = ? AND company_id = ?`,
        existingId,
        user.companyId,
      )
    : undefined;
  if (existingId && !existing) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
  const first = existing?.first_name || String(input.firstName ?? "").trim();
  const last = existing?.last_name || String(input.lastName ?? "").trim();
  if (!first) throw new ApiError(400, "NAME_REQUIRED", "Customer first name is required.");
  const now = deps.now();
  const customerId = existing?.id ?? id("cus");
  const jobId = id("job");
  const phone = existing?.phone ?? normalizePhone(typeof input.phone === "string" ? input.phone : null);
  // Blank city/state fall back to the company's own address, never a hardcoded town.
  const home = one<{ city: string | null; state: string | null }>(deps.db, `SELECT city, state FROM companies WHERE id = ?`, user.companyId);
  input = {
    ...input,
    address1: str(input.address1) ?? existing?.address1 ?? null,
    city: str(input.city) ?? existing?.city ?? home?.city ?? null,
    state: str(input.state) ?? existing?.state ?? home?.state ?? null,
    postalCode: str(input.postalCode) ?? existing?.postal_code ?? null,
  };
  tx(deps.db, () => {
    if (!existing) {
      run(
        deps.db,
        `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        customerId,
        user.companyId,
        typeof input.ghlContactId === "string" && input.ghlContactId.trim() ? input.ghlContactId.trim() : null,
        first,
        last,
        phone,
        typeof input.email === "string" ? input.email.trim() || null : null,
        str(input.address1),
        str(input.city),
        str(input.state),
        str(input.postalCode),
        now.toISOString(),
      );
    }
    const number = nextNumber(deps.db, user.companyId);
    run(
      deps.db,
      `INSERT INTO jobs (
        id, company_id, number, customer_id, office_id, crew_id, ghl_opportunity_id, title, status, work_type, area_type,
        square_footage, color, sales_notes, gate_code, address1, city, state, postal_code, scheduled_start, scheduled_end,
        source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
      jobId,
      user.companyId,
      number,
      customerId,
      str(input.officeId) ?? user.officeId,
      str(input.crewId),
      str(input.ghlOpportunityId),
      str(input.title) || `${first} ${last}`.trim(),
      str(input.workType) === "repair" ? "repair" : "install",
      str(input.areaType),
      num(input.squareFootage),
      str(input.color),
      str(input.salesNotes),
      str(input.gateCode),
      str(input.address1),
      str(input.city),
      str(input.state),
      str(input.postalCode),
      str(input.scheduledStart),
      str(input.scheduledEnd),
      now.toISOString(),
      now.toISOString(),
    );
    copyDefaultChecklist(deps.db, jobId, str(input.areaType));
    const photoRelease = one<{ estimate_photo_release: number | null }>(deps.db, `SELECT estimate_photo_release FROM companies WHERE id = ?`, user.companyId)?.estimate_photo_release ? 1 : 0;
    run(deps.db, `UPDATE jobs SET photo_marketing_consent = ? WHERE id = ? AND company_id = ?`, photoRelease, jobId, user.companyId);
    if (typeof input.recurrence === "string" && input.recurrence.trim()) {
      run(deps.db, `UPDATE jobs SET recurrence = ? WHERE id = ? AND company_id = ?`, input.recurrence.trim(), jobId, user.companyId);
    }
    if (assigneeIds.length) setJobAssignees(deps.db, jobId, assigneeIds);
    run(deps.db, `UPDATE jobs SET lead_source = ?, service_type = ? WHERE id = ? AND company_id = ?`, resolveSourceName(deps.db, user.companyId, input.leadSource), cleanServiceType(input.serviceType, companyServiceTypes(deps.db, user.companyId)), jobId, user.companyId);
  });
  const job = one<JobRow>(deps.db, `SELECT * FROM jobs WHERE id = ?`, jobId) as JobRow;
  event(deps.db, user, job, "created", null, "scheduled", "Created by the office.", now);
  if (job.scheduled_start) emitWebhookEvent(deps.db, user.companyId, "job.scheduled", { kind: "job", id: jobId, extra: { rescheduled: false } });
  applyConsentCapture(deps.db, user.companyId, parseConsentFields(input), {
    source: "office_job",
    actorId: user.id,
    customerId: job.customer_id,
    phone: phone,
    email: typeof input.email === "string" ? input.email : null,
  }, now.toISOString());
  return getJobDetail(deps.db, user, jobId);
}

/** Offices, crews and schedule times sent by the browser must belong to this company and be real times. */
function checkJobRefs(db: AppDeps["db"], companyId: string, input: Record<string, unknown>) {
  const officeId = str(input.officeId);
  if (officeId && !one(db, `SELECT id FROM offices WHERE id = ? AND company_id = ?`, officeId, companyId)) throw new ApiError(400, "BAD_OFFICE", "That office is not on this company.");
  const crewId = str(input.crewId);
  if (crewId && !one(db, `SELECT id FROM crews WHERE id = ? AND company_id = ?`, crewId, companyId)) throw new ApiError(400, "BAD_CREW", "That crew is not on this company.");
  for (const key of ["scheduledStart", "scheduledEnd"]) {
    const value = input[key];
    if (value !== undefined && value !== null && value !== "" && (typeof value !== "string" || Number.isNaN(Date.parse(value)))) throw new ApiError(400, "BAD_DATE", "That date and time isn't valid.");
  }
  const start = str(input.scheduledStart);
  const end = str(input.scheduledEnd);
  if (start && end && Date.parse(end) < Date.parse(start)) throw new ApiError(400, "BAD_TIME_RANGE", "The end time is before the start time.");
}

export async function updateJobPlan(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  requireDispatch(user);
  checkJobRefs(deps.db, user.companyId, input);
  const job = assertJobAccess(deps.db, user, jobId);
  const now = deps.now();
  const crewId = input.crewId === null ? null : str(input.crewId) ?? job.crew_id;
  if (crewId) {
    const crew = one<{ id: string }>(deps.db, `SELECT id FROM crews WHERE id = ? AND company_id = ?`, crewId, user.companyId);
    if (!crew) throw new ApiError(400, "BAD_CREW", "That crew is not on this company.");
  }
  run(
    deps.db,
    `UPDATE jobs SET crew_id = ?, office_id = ?, scheduled_start = ?, scheduled_end = ?, sales_notes = ?, gate_code = ?, color = ?, area_type = ?, square_footage = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    crewId,
    input.officeId === undefined ? job.office_id : str(input.officeId),
    input.scheduledStart === undefined ? job.scheduled_start : str(input.scheduledStart),
    input.scheduledEnd === undefined ? job.scheduled_end : str(input.scheduledEnd),
    input.salesNotes === undefined ? job.sales_notes : str(input.salesNotes),
    input.gateCode === undefined ? job.gate_code : str(input.gateCode),
    input.color === undefined ? job.color : str(input.color),
    input.areaType === undefined ? job.area_type : str(input.areaType),
    input.squareFootage === undefined ? job.square_footage : num(input.squareFootage),
    now.toISOString(),
    job.id, user.companyId,
  );
  if (input.leadSource !== undefined) run(deps.db, `UPDATE jobs SET lead_source = ? WHERE id = ? AND company_id = ?`, resolveSourceName(deps.db, user.companyId, input.leadSource), job.id, user.companyId);
  if (input.serviceType !== undefined) {
    // The company's list, plus the type already on this job (a type the company removed later can stay).
    const list = companyServiceTypes(deps.db, user.companyId);
    const saved = one<{ service_type: string | null }>(deps.db, "SELECT service_type FROM jobs WHERE id = ?", job.id)?.service_type ?? null;
    const keep = saved && !list.includes(saved) ? [saved] : [];
    run(deps.db, `UPDATE jobs SET service_type = ? WHERE id = ? AND company_id = ?`, cleanServiceType(input.serviceType, [...list, ...keep]), job.id, user.companyId);
  }
  const nextAssignees = readAssigneeInput(deps.db, user.companyId, input);
  if (nextAssignees !== undefined) setJobAssignees(deps.db, job.id, nextAssignees);
  // Office edits of the job itself: title, price and job-site address.
  const edits: [string, string | number | null][] = [];
  if (input.title !== undefined) {
    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (!title || title.length > 200) throw new ApiError(400, "BAD_TITLE", "Job title is required (under 200 characters).");
    edits.push(["title", title]);
  }
  if (input.monetaryValue !== undefined) {
    const value = input.monetaryValue === null || input.monetaryValue === "" ? null : Number(input.monetaryValue);
    if (value !== null && (!Number.isFinite(value) || value < 0 || value > 1_000_000)) throw new ApiError(400, "BAD_AMOUNT", "Job amount must be between $0 and $1,000,000.");
    edits.push(["monetary_value", value === null ? null : Math.round(value * 100) / 100]);
  }
  for (const [key, column, max] of [["address1", "address1", 200], ["city", "city", 80], ["state", "state", 40], ["postalCode", "postal_code", 20]] as const) {
    if (input[key] === undefined) continue;
    if (input[key] !== null && typeof input[key] !== "string") throw new ApiError(400, "BAD_INPUT", `${key} must be text.`);
    const value = String(input[key] ?? "").trim();
    if (value.length > max) throw new ApiError(400, "TOO_LONG", `${key} is too long.`);
    edits.push([column, value || null]);
  }
  if (edits.length) run(deps.db, `UPDATE jobs SET ${edits.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ? AND company_id = ?`, ...edits.map(([, value]) => value), job.id, user.companyId);
  event(deps.db, user, job, "scheduled", job.status, job.status, edits.length ? "Job details updated." : "Schedule or crew updated.", now);
  const updated = one<JobRow>(deps.db, `SELECT * FROM jobs WHERE id = ?`, job.id) as JobRow;
  if (updated.scheduled_start && updated.scheduled_start !== job.scheduled_start) emitWebhookEvent(deps.db, user.companyId, "job.scheduled", { kind: "job", id: job.id, extra: { rescheduled: Boolean(job.scheduled_start) } });
  if (input.scheduledStart !== undefined || input.scheduledEnd !== undefined) await pushAppointment(deps, updated);
  if (input.crewId !== undefined || input.scheduledStart !== undefined) await syncJobToGhl(deps, job.id, "fields");
  return getJobDetail(deps.db, user, job.id);
}

export async function startJob(deps: AppDeps, user: SessionUser, jobId: string) {
  const job = assertJobAccess(deps.db, user, jobId);
  if (job.status === "complete") throw new ApiError(409, "ALREADY_COMPLETE", "This job is already complete.");
  if (job.status === "in_progress") return { job: getJobDetail(deps.db, user, jobId), sync: null };
  const now = deps.now();
  const stage = stageAfterCrewStatus(job.pipeline_stage, "in_progress");
  run(
    deps.db,
    `UPDATE jobs SET status = 'in_progress', pipeline_stage = ?, started_at = COALESCE(started_at, ?), needs_attention_reason = NULL, updated_at = ? WHERE id = ? AND company_id = ?`,
    stage,
    now.toISOString(),
    now.toISOString(),
    job.id, user.companyId,
  );
  event(deps.db, user, job, "started", job.status, "in_progress", null, now);
  revokeTrackingFor(deps.db, job.company_id, "job", job.id, "arrived", now);
  const sync = await syncJobToGhl(deps, job.id, "started");
  return { job: getJobDetail(deps.db, user, jobId), sync };
}

export async function markEnRoute(deps: AppDeps, user: SessionUser, jobId: string) {
  const job = assertJobAccess(deps.db, user, jobId);
  if (job.status === "complete" || job.status === "in_progress") return getJobDetail(deps.db, user, jobId);
  const now = deps.now();
  const stage = stageAfterCrewStatus(job.pipeline_stage, "en_route");
  run(
    deps.db,
    `UPDATE jobs SET status = 'en_route', pipeline_stage = ?, needs_attention_reason = NULL, updated_at = ? WHERE id = ? AND company_id = ?`,
    stage,
    now.toISOString(),
    job.id, user.companyId,
  );
  event(deps.db, user, job, "en_route", job.status, "en_route", null, now);
  try {
    startTracking(deps, user, "job", job.id);
  } catch {
    /* tracking is optional if the visit is already closed */
  }
  return getJobDetail(deps.db, user, jobId);
}

function incompleteSteps(db: DB, jobId: string): string[] {
  // Settings > Features: "Required checklist items block Finish" off means nothing blocks.
  const company = one<{ company_id: string }>(db, `SELECT company_id FROM jobs WHERE id = ?`, jobId);
  // Round 2: required custom job fields also block Finish (when custom job fields are on).
  const fieldsMissing = company && featureOn(db, company.company_id, "job_fields") ? missingRequiredJobFields(db, jobId) : [];
  if (company && !featureOn(db, company.company_id, "required_checklists")) return fieldsMissing;
  const items = many<{ label: string; completed: number; require_photo: number; require_reading: number; reading_value: string | null; id: string; item_type: string | null; required: number | null; value_json: string | null }>(
    db,
    `SELECT id, label, completed, require_photo, require_reading, reading_value, item_type, required, value_json FROM job_checklist_items WHERE job_id = ? ORDER BY position`,
    jobId,
  );
  const missing: string[] = [];
  for (const item of items) {
    if (item.required === 0) continue;
    const photos = one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM photos WHERE checklist_item_id = ?`, item.id);
    const count = photos?.n ?? 0;
    if (!itemDone(item, count)) missing.push(item.label);
    else if (item.require_photo && count === 0) missing.push(`${item.label} photo`);
    else if (item.require_reading && !item.reading_value) missing.push(`${item.label} reading`);
  }
  return [...missing, ...fieldsMissing];
}

function skippedChecklistSteps(db: DB, jobId: string): string[] {
  const items = many<{ id: string; label: string; completed: number; item_type: string | null; value_json: string | null }>(db, `SELECT id, label, completed, item_type, value_json FROM job_checklist_items WHERE job_id = ? ORDER BY position`, jobId);
  return items.filter((item) => !itemDone(item, (one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM photos WHERE checklist_item_id = ?`, item.id)?.n ?? 0))).map((item) => item.label);
}

export async function completeJob(deps: AppDeps, user: SessionUser, jobId: string, override = false, notifyCustomer = true) {
  const job = assertJobAccess(deps.db, user, jobId);
  if (job.status === "complete") {
    const detail = getJobDetail(deps.db, user, jobId);
    return { job: detail, sync: null, sms: null, photoWarning: detail.photoChecklist.warning };
  }
  if (job.status !== "in_progress" && !(override && (user.role === "owner" || user.role === "dispatcher"))) {
    throw new ApiError(409, "NOT_STARTED", "Start the job before completing it.");
  }
  const missing = incompleteSteps(deps.db, job.id);
  if (missing.length && !override) {
    throw new ApiError(400, "CHECKLIST_INCOMPLETE", `Finish these steps before completing the job: ${missing.join(", ")}.`, { steps: missing });
  }
  if (missing.length && override) requireDispatch(user);
  // Checklist switched to optional: finishing with steps left is allowed; remember which ones were left so the office can see it.
  const skipped = !featureOn(deps.db, job.company_id, "required_checklists") ? skippedChecklistSteps(deps.db, job.id) : [];
  const now = deps.now();
  const stage = stageAfterCrewStatus(job.pipeline_stage, "complete");
  run(
    deps.db,
    `UPDATE jobs SET status = 'complete', pipeline_stage = ?, completed_at = ?, started_at = COALESCE(started_at, ?), needs_attention_reason = NULL, updated_at = ? WHERE id = ? AND company_id = ?`,
    stage,
    now.toISOString(),
    now.toISOString(),
    now.toISOString(),
    job.id, user.companyId,
  );
  emitWebhookEvent(deps.db, job.company_id, "job.completed", { kind: "job", id: job.id });
  revokeTrackingFor(deps.db, job.company_id, "job", job.id, "complete", now);
  event(deps.db, user, job, "completed", job.status, "complete", override && missing.length ? `Office override. Open steps: ${missing.join(", ")}` : skipped.length ? `Finished with the optional checklist not done: ${skipped.join(", ")}` : null, now);
  const sync = await syncJobToGhl(deps, job.id, "completed");
  const fresh = one<JobRow>(deps.db, `SELECT * FROM jobs WHERE id = ?`, job.id) as JobRow;
  // Gap 20: "Notify customer" on Finish (HCP has the same checkbox). Off = no "job complete" text at all.
  const sms = !notifyCustomer ? { status: "skipped", reason: "Notify customer was off." } : await sendJobMessage(deps, {
    user,
    job: fresh,
    templateKey: "job_complete",
    automated: true,
    dedupeKey: `job_complete:${job.id}`,
  });
  const detail = getJobDetail(deps.db, user, jobId);
  return { job: detail, sync, sms, photoWarning: detail.photoChecklist.warning };
}

export function updateChecklistItem(deps: AppDeps, user: SessionUser, jobId: string, itemId: string, input: { completed?: boolean; reading?: string | null; note?: string | null; value?: unknown }) {
  const job = assertJobAccess(deps.db, user, jobId);
  if (job.status === "complete") throw new ApiError(409, "ALREADY_COMPLETE", "This job is already complete.");
  const item = one<{ id: string; require_photo: number; require_reading: number; reading_value: string | null; step_key: string; item_type: string | null; options_json: string | null; value_json: string | null }>(
    deps.db,
    `SELECT * FROM job_checklist_items WHERE id = ? AND job_id = ?`,
    itemId,
    job.id,
  );
  if (!item) throw new ApiError(404, "NOT_FOUND", "Checklist step not found.");
  const type = checklistType(item.item_type);
  if (input.value !== undefined && type !== "check" && type !== "photo") {
    let answer: string | null;
    try {
      answer = cleanAnswer(type, parseOptions(item.options_json), input.value);
    } catch (error) {
      throw new ApiError(400, "BAD_ANSWER", error instanceof Error ? error.message : "That answer isn't valid.");
    }
    const at = deps.now().toISOString();
    run(
      deps.db,
      `UPDATE job_checklist_items SET value_json = ?, completed = ?, completed_by = ?, completed_at = ?, note = COALESCE(?, note) WHERE id = ? AND company_id = ?`,
      answer,
      answer ? 1 : 0,
      answer ? user.id : null,
      answer ? at : null,
      input.note === undefined ? null : input.note,
      item.id, user.companyId,
    );
    run(deps.db, `UPDATE jobs SET updated_at = ? WHERE id = ? AND company_id = ?`, at, job.id, user.companyId);
    return getJobDetail(deps.db, user, job.id);
  }
  const reading = input.reading === undefined ? item.reading_value : input.reading?.trim() || null;
  const completed = input.completed ?? false;
  if (completed && item.require_reading && !reading) {
    throw new ApiError(400, "READING_REQUIRED", "Enter the reading before completing this step.");
  }
  if (completed && item.require_photo) {
    const photos = one<{ n: number }>(deps.db, `SELECT COUNT(*) AS n FROM photos WHERE checklist_item_id = ?`, item.id);
    if ((photos?.n ?? 0) === 0) throw new ApiError(400, "PHOTO_REQUIRED", "Add a photo before completing this step.");
  }
  const now = deps.now();
  run(
    deps.db,
    `UPDATE job_checklist_items SET completed = ?, completed_by = ?, completed_at = ?, reading_value = ?, note = COALESCE(?, note) WHERE id = ? AND company_id = ?`,
    completed ? 1 : 0,
    completed ? user.id : null,
    completed ? now.toISOString() : null,
    reading,
    input.note === undefined ? null : input.note,
    item.id, user.companyId,
  );
  run(deps.db, `UPDATE jobs SET updated_at = ? WHERE id = ? AND company_id = ?`, now.toISOString(), job.id, user.companyId);
  return getJobDetail(deps.db, user, job.id);
}

export function savePhoto(
  deps: AppDeps,
  user: SessionUser,
  jobId: string,
  input: { contentType: string; dataBase64: string; checklistItemId?: string | null; category?: string | null; caption?: string | null },
) {
  const job = assertJobAccess(deps.db, user, jobId);
  const contentType = input.contentType.toLowerCase();
  const ext = IMAGE_TYPES[contentType];
  if (!ext) throw new ApiError(400, "BAD_FILE", "Use a JPEG, PNG, WebP, or HEIC photo.");
  const cleaned = input.dataBase64.replace(/^data:[^;]+;base64,/, "");
  const bytes = Buffer.from(cleaned, "base64");
  if (!bytes.length || bytes.length > 8_000_000) throw new ApiError(413, "FILE_TOO_LARGE", "Photos need to be under 8 MB.");
  let category = input.category ?? "during";
  if (input.checklistItemId) {
    const item = one<{ id: string; step_key: string }>(deps.db, `SELECT id, step_key FROM job_checklist_items WHERE id = ? AND job_id = ?`, input.checklistItemId, job.id);
    if (!item) throw new ApiError(404, "NOT_FOUND", "Checklist step not found.");
    category = photoCategoryForStep(item.step_key);
  }
  if (!(JOB_PHOTO_CATEGORY_KEYS as readonly string[]).includes(category)) category = "during";
  const caption = (input.caption ?? "").toString().replace(/\s+/g, " ").trim().slice(0, 300);
  if (category === "issue" && caption.length < 3) throw new ApiError(400, "NOTE_REQUIRED", "Add a short note about the issue so the office knows what to look at.");
  const photoId = id("photo");
  const dir = path.join(deps.uploadDir, job.company_id, job.id);
  mkdirSync(dir, { recursive: true });
  const storagePath = path.join(dir, `${photoId}.${ext}`);
  writeFileSync(storagePath, bytes);
  const now = deps.now();
  run(
    deps.db,
    `INSERT INTO photos (id, company_id, job_id, checklist_item_id, category, storage_path, content_type, taken_by, created_at, caption) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    photoId,
    job.company_id,
    job.id,
    input.checklistItemId ?? null,
    category,
    storagePath,
    contentType,
    user.id,
    now.toISOString(),
    caption || null,
  );
  run(deps.db, `UPDATE jobs SET updated_at = ? WHERE id = ? AND company_id = ?`, now.toISOString(), job.id, user.companyId);
  return { id: photoId, category, caption: caption || null, checklistItemId: input.checklistItemId ?? null };
}

export function strokesToSvg(strokes: SignatureStroke[]): string {
  const polylines = strokes
    .map((stroke) => {
      const points = stroke.points
        .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
        .slice(0, 2000)
        .map((point) => `${clamp(point.x)},${clamp(point.y)}`)
        .join(" ");
      if (!points) return "";
      return `<polyline points="${points}" fill="none" stroke="#1c1915" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`;
    })
    .join("");
  if (!polylines) throw new ApiError(400, "EMPTY_SIGNATURE", "Have the customer sign before saving.");
  return `<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="360" height="160" viewBox="0 0 360 160" style="background:#fff">${polylines}</svg>`;
}

function clamp(value: number): string {
  return Math.max(-20, Math.min(400, value)).toFixed(1);
}

export function saveSignature(deps: AppDeps, user: SessionUser, jobId: string, signerName: string, strokes: SignatureStroke[]) {
  const job = assertJobAccess(deps.db, user, jobId);
  const name = signerName.trim();
  if (name.length < 2) throw new ApiError(400, "NAME_REQUIRED", "Enter the customer's name next to the signature.");
  const svg = strokesToSvg(strokes);
  const signatureId = id("sig");
  const dir = path.join(deps.uploadDir, job.company_id, job.id);
  mkdirSync(dir, { recursive: true });
  const storagePath = path.join(dir, `${signatureId}.svg`);
  writeFileSync(storagePath, svg, "utf8");
  const now = deps.now();
  run(
    deps.db,
    `INSERT INTO signatures (id, company_id, job_id, signer_name, storage_path, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    signatureId,
    job.company_id,
    job.id,
    name,
    storagePath,
    user.id,
    now.toISOString(),
  );
  event(deps.db, user, job, "signature", job.status, job.status, `Signed by ${name}.`, now);
  return { id: signatureId, signerName: name };
}

export async function addNote(deps: AppDeps, user: SessionUser, jobId: string, body: string) {
  const job = assertJobAccess(deps.db, user, jobId);
  const text = body.trim();
  if (!text) throw new ApiError(400, "EMPTY_NOTE", "Write a note first.");
  const now = deps.now();
  const noteId = id("note");
  run(
    deps.db,
    `INSERT INTO notes (id, company_id, job_id, author_id, body, synced_to_ghl, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)`,
    noteId,
    job.company_id,
    job.id,
    user.id,
    text,
    now.toISOString(),
  );
  const customer = one<CustomerRow>(deps.db, `SELECT * FROM customers WHERE id = ?`, job.customer_id);
  if (customer?.ghl_contact_id && !(deps.ghl.mode === "live" && job.source === "sample")) {
    try {
      const connection = one<{ location_id: string }>(deps.db, `SELECT location_id FROM ghl_connections WHERE company_id = ?`, job.company_id);
      if (connection) {
        await ghlFor(deps, job.company_id).addNote({ locationId: connection.location_id, contactId: customer.ghl_contact_id, body: `${user.name}: ${text}` });
        run(deps.db, `UPDATE notes SET synced_to_ghl = 1 WHERE id = ? AND company_id = ?`, noteId, user.companyId);
      }
    } catch {
      /* The note stays on the job. Sync log is enough if GHL is down. */
    }
  }
  return getJobDetail(deps.db, user, job.id);
}

export function clock(deps: AppDeps, user: SessionUser, jobId: string, direction: "in" | "out", lat?: number | null, lng?: number | null) {
  const job = assertJobAccess(deps.db, user, jobId);
  const now = deps.now();
  const open = one<{ id: string }>(deps.db, `SELECT id FROM time_entries WHERE job_id = ? AND user_id = ? AND clock_out IS NULL`, job.id, user.id);
  // GB-9: the job clock also runs the company time clock (timesheets, approval, labor cost).
  mirrorJobClock(deps, user, job.id, direction, lat ?? null, lng ?? null);
  if (direction === "in") {
    if (open) return getJobDetail(deps.db, user, job.id);
    run(
      deps.db,
      `INSERT INTO time_entries (id, company_id, job_id, user_id, clock_in, lat, lng) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id("time"),
      job.company_id,
      job.id,
      user.id,
      now.toISOString(),
      lat ?? null,
      lng ?? null,
    );
    return getJobDetail(deps.db, user, job.id);
  }
  if (!open) throw new ApiError(409, "NOT_CLOCKED_IN", "Clock in before clocking out.");
  run(deps.db, `UPDATE time_entries SET clock_out = ? WHERE id = ? AND company_id = ?`, now.toISOString(), open.id, user.companyId);
  return getJobDetail(deps.db, user, job.id);
}

function str(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

export function readPhoto(db: DB, user: SessionUser, photoId: string): { path: string; contentType: string } {
  const photo = one<{ storage_path: string; content_type: string; job_id: string }>(db, `SELECT storage_path, content_type, job_id FROM photos WHERE id = ? AND company_id = ?`, photoId, user.companyId);
  if (!photo) throw new ApiError(404, "NOT_FOUND", "Photo not found.");
  assertJobAccess(db, user, photo.job_id);
  return { path: photo.storage_path, contentType: photo.content_type };
}

export function retagPhoto(deps: AppDeps, user: SessionUser, photoId: string, category: unknown) {
  requireFeature(deps.db, user.companyId, "beforeAfterMarketing");
  const photo = one<{ id: string; job_id: string; category: string }>(deps.db, `SELECT id, job_id, category FROM photos WHERE id = ? AND company_id = ?`, photoId, user.companyId);
  if (!photo) throw new ApiError(404, "NOT_FOUND", "Photo not found.");
  assertJobAccess(deps.db, user, photo.job_id);
  const next = String(category ?? "");
  if (!(JOB_PHOTO_CATEGORY_KEYS as readonly string[]).includes(next)) throw new ApiError(400, "BAD_CATEGORY", "Tag the photo as Before, Prep / Moisture Check, During, After, or Issue.");
  if (next === "issue" && photo.category !== "issue") throw new ApiError(400, "NOTE_REQUIRED", "Flag an issue from the photo so the office gets a note.");
  run(deps.db, `UPDATE photos SET category = ? WHERE id = ? AND company_id = ?`, next, photo.id, user.companyId);
  run(deps.db, `UPDATE jobs SET updated_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), photo.job_id, user.companyId);
  return { id: photo.id, category: next, job: getJobDetail(deps.db, user, photo.job_id) };
}

/** Edit a job note: the author, or the office. */
export function editNote(db: DB, user: SessionUser, noteId: string, input: Record<string, unknown>) {
  const note = one<{ id: string; job_id: string; author_id: string | null }>(db, `SELECT id, job_id, author_id FROM notes WHERE id = ? AND company_id = ?`, noteId, user.companyId);
  if (!note) throw new ApiError(404, "NOT_FOUND", "Note not found.");
  assertJobAccess(db, user, note.job_id);
  if (!canDispatch(user.role) && note.author_id !== user.id) throw new ApiError(403, "FORBIDDEN", "You can edit your own notes. The office can edit any note.");
  const text = typeof input.body === "string" ? input.body.trim() : "";
  if (!text) throw new ApiError(400, "EMPTY_NOTE", "Write a note first.");
  if (text.length > 5000) throw new ApiError(400, "TOO_LONG", "Notes are limited to 5,000 characters.");
  run(db, `UPDATE notes SET body = ? WHERE id = ? AND company_id = ?`, text, note.id, user.companyId);
  return { id: note.id, body: text };
}
