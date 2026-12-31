/**
 * HCP parity (Dec 9 2026): recurring jobs, duplicate job, arrival windows, job templates, tasks,
 * adding a checklist to a job, in-person estimate approval with a finger signature, auto-invoice on Finish.
 */
import { canDispatch, cleanRecurrence, recurrenceDates, recurrenceLabel, zonedTimeToUtc } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB } from "../db";
import { nextNumber } from "../seed";
import { assertJobAccess, loadUser, requireDispatch } from "./access";
import { jobAssigneeIds, setJobAssignees } from "./assignees";
import { cleanSignature } from "./fieldPay";
import { ApiError } from "./errors";
import { featureOn, requireFeature } from "./features";
import { getJobDetail } from "./jobs";
import { approvePublicEstimate } from "./office";
import { createInvoiceForJob, invoiceForJob, sendInvoice } from "./payments";
import { notifyUsers } from "./push";
import { trashRecord } from "./trash";
import type { AppDeps, SessionUser } from "./types";
import { emitWebhookEvent } from "./outboundWebhooks";

type JobFull = Record<string, string | number | null> & { id: string; company_id: string; customer_id: string; scheduled_start: string | null; scheduled_end: string | null; status: string };

function str(value: unknown, max = 400): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

function timezoneOf(db: DB, companyId: string): string {
  return one<{ timezone: string | null }>(db, `SELECT timezone FROM companies WHERE id = ?`, companyId)?.timezone || "America/Chicago";
}

function shiftIso(iso: string | null, deltaMs: number): string | null {
  return iso ? new Date(new Date(iso).getTime() + deltaMs).toISOString() : null;
}

/** Copies a job (customer, address, lines, tags, assignees, checklist) to a new scheduled job. */
export function copyJob(db: DB, user: SessionUser, source: JobFull, opts: { start?: string | null; seriesId?: string | null; seriesIndex?: number | null; now: Date }): string {
  const jobId = id("job");
  const delta = opts.start && source.scheduled_start ? new Date(opts.start).getTime() - new Date(source.scheduled_start).getTime() : 0;
  const start = opts.start === undefined ? source.scheduled_start : opts.start;
  const end = source.scheduled_end && start ? shiftIso(source.scheduled_end, delta) : null;
  const copyColumns = ["office_id", "crew_id", "title", "work_type", "area_type", "square_footage", "color", "sales_notes", "gate_code", "address1", "city", "state", "postal_code", "monetary_value", "lead_source", "service_type", "tags_json", "template_id", "plan_id"];
  const existing = new Set((db.prepare(`PRAGMA table_info(jobs)`).all() as { name: string }[]).map((c) => c.name));
  const cols = copyColumns.filter((c) => existing.has(c));
  const nowIso = opts.now.toISOString();
  tx(db, () => {
    const number = nextNumber(db, source.company_id);
    run(
      db,
      `INSERT INTO jobs (id, company_id, number, customer_id, status, scheduled_start, scheduled_end, source, created_at, updated_at, ${cols.join(", ")})
       VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ${cols.map(() => "?").join(", ")})`,
      jobId,
      source.company_id,
      number,
      source.customer_id,
      "scheduled",
      start ?? null,
      end,
      nowIso,
      nowIso,
      ...cols.map((c) => source[c] ?? null),
    );
    if (existing.has("pipeline_stage")) run(db, `UPDATE jobs SET pipeline_stage = 'Job Scheduled' WHERE id = ? AND company_id = ?`, jobId, user.companyId);
    run(db, `UPDATE jobs SET arrival_start = ?, arrival_end = ?, series_id = ?, series_index = ? WHERE id = ? AND company_id = ?`, shiftIso(source.arrival_start as string | null, delta), shiftIso(source.arrival_end as string | null, delta), opts.seriesId ?? null, opts.seriesIndex ?? null, jobId, user.companyId);
    for (const line of many<Record<string, string | number | null>>(db, `SELECT * FROM job_lines WHERE job_id = ? ORDER BY position`, source.id)) {
      run(
        db,
        `INSERT INTO job_lines (id, company_id, job_id, position, kind, name, description, color, notes, unit, qty, unit_price, item_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id("jline"), source.company_id, jobId, line.position, line.kind, line.name, line.description, line.color, line.notes, line.unit, line.qty, line.unit_price, line.item_id,
      );
    }
    for (const item of many<Record<string, string | number | null>>(db, `SELECT * FROM job_checklist_items WHERE job_id = ? ORDER BY position`, source.id)) {
      run(
        db,
        `INSERT INTO job_checklist_items (id, job_id, position, step_key, label, instructions, require_photo, require_reading, reading_label, reading_unit, completed, item_type, required, options_json, section)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
        id("chk"), jobId, item.position, item.step_key, item.label, item.instructions, item.require_photo, item.require_reading, item.reading_label, item.reading_unit, item.item_type ?? "check", item.required ?? 1, item.options_json, item.section,
      );
    }
    const people = jobAssigneeIds(db, source.id);
    if (people.length) setJobAssignees(db, jobId, people);
    else if (source.assignee_user_id) setJobAssignees(db, jobId, [String(source.assignee_user_id)]);
  });
  void user;
  if (opts.start ?? source.scheduled_start) emitWebhookEvent(db, source.company_id, "job.scheduled", { kind: "job", id: jobId, extra: { rescheduled: false } });
  return jobId;
}

function loadJob(db: DB, user: SessionUser, jobId: string): JobFull {
  assertJobAccess(db, user, jobId);
  return one<JobFull>(db, `SELECT * FROM jobs WHERE id = ? AND company_id = ?`, jobId, user.companyId)!;
}

export function duplicateJob(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  requireDispatch(user);
  const source = loadJob(deps.db, user, jobId);
  const start = input.scheduledStart === null ? null : str(input.scheduledStart, 40);
  if (start && Number.isNaN(Date.parse(start))) throw new ApiError(400, "BAD_DATE", "That date and time isn't valid.");
  const newId = copyJob(deps.db, user, source, { start: input.scheduledStart === undefined ? null : start, now: deps.now() });
  return { job: getJobDetail(deps.db, user, newId) };
}

/* ---------------- recurring jobs ---------------- */

export function seriesFor(db: DB, user: SessionUser, jobId: string) {
  const job = loadJob(db, user, jobId);
  if (!job.series_id) return { series: null, jobs: [] };
  const series = one<{ id: string; label: string; frequency: string; created_at: string; ended_at: string | null }>(db, `SELECT id, label, frequency, created_at, ended_at FROM job_series WHERE id = ? AND company_id = ?`, String(job.series_id), user.companyId);
  const jobs = many<{ id: string; number: string; scheduled_start: string | null; status: string; series_index: number }>(db, `SELECT id, number, scheduled_start, status, series_index FROM jobs WHERE series_id = ? AND company_id = ? ORDER BY scheduled_start`, String(job.series_id), user.companyId);
  return { series: series ? { id: series.id, label: series.label, endedAt: series.ended_at } : null, jobs: jobs.map((j) => ({ id: j.id, number: j.number, scheduledStart: j.scheduled_start, status: j.status, index: j.series_index })) };
}

export function createSeries(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  requireDispatch(user);
  requireFeature(deps.db, user.companyId, "recurring_jobs");
  const job = loadJob(deps.db, user, jobId);
  if (job.series_id) throw new ApiError(409, "ALREADY_RECURRING", "This job already repeats. Edit the series instead.");
  if (!job.scheduled_start) throw new ApiError(400, "SCHEDULE_FIRST", "Schedule the first visit before making it repeat.");
  const rule = cleanRecurrence(input.rule ?? input);
  if (!rule) throw new ApiError(400, "BAD_RULE", "Choose how often the job repeats.");
  const dates = recurrenceDates(job.scheduled_start, rule, timezoneOf(deps.db, user.companyId));
  if (dates.length < 2) throw new ApiError(400, "BAD_RULE", "That repeat ends before a second visit.");
  const seriesId = id("ser");
  const now = deps.now();
  run(
    deps.db,
    `INSERT INTO job_series (id, company_id, source_job_id, frequency, interval_n, weekdays, occurrences, until_date, label, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    seriesId, user.companyId, job.id, rule.frequency, rule.interval, (rule.weekdays ?? []).join(","), rule.occurrences ?? null, rule.until ?? null, recurrenceLabel(rule), user.id, now.toISOString(),
  );
  run(deps.db, `UPDATE jobs SET series_id = ?, series_index = 0, recurrence = ? WHERE id = ? AND company_id = ?`, seriesId, recurrenceLabel(rule), job.id, user.companyId);
  const created: string[] = [];
  dates.slice(1).forEach((start, index) => {
    created.push(copyJob(deps.db, user, job, { start, seriesId, seriesIndex: index + 1, now }));
  });
  run(deps.db, `UPDATE jobs SET recurrence = ? WHERE series_id = ? AND company_id = ?`, recurrenceLabel(rule), seriesId, user.companyId);
  return { label: recurrenceLabel(rule), created: created.length, ...seriesFor(deps.db, user, job.id) };
}

/**
 * Edit the series from this visit on (HCP "this and following"): new start time, assignees, or end the series.
 * Visits already started or finished are never changed.
 */
export function updateSeries(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  requireDispatch(user);
  const job = loadJob(deps.db, user, jobId);
  if (!job.series_id) throw new ApiError(400, "NOT_RECURRING", "This job doesn't repeat.");
  const targets = many<JobFull>(
    deps.db,
    `SELECT * FROM jobs WHERE series_id = ? AND company_id = ? AND status IN ('scheduled', 'unscheduled') AND COALESCE(scheduled_start, '') >= ? ORDER BY scheduled_start`,
    String(job.series_id), user.companyId, job.scheduled_start ?? "",
  );
  if (input.action === "end") {
    let removed = 0;
    for (const target of targets) {
      if (target.id === job.id && input.includeThis !== true) continue;
      trashRecord(deps.db, user, "job", target.id);
      removed += 1;
    }
    run(deps.db, `UPDATE job_series SET ended_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), String(job.series_id), user.companyId);
    return { removed, ...(input.includeThis === true ? { series: null, jobs: [] } : seriesFor(deps.db, user, job.id)) };
  }
  const timeZone = timezoneOf(deps.db, user.companyId);
  const time = str(input.startTime, 5);
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new ApiError(400, "BAD_TIME", "Use a time like 09:30.");
  const people = Array.isArray(input.assigneeUserIds) ? input.assigneeUserIds.map(String).filter((pid) => one(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, pid, user.companyId)) : null;
  const durationMin = input.durationMinutes == null ? null : Math.round(Number(input.durationMinutes));
  if (durationMin !== null && (!Number.isFinite(durationMin) || durationMin < 15 || durationMin > 24 * 60 * 14)) throw new ApiError(400, "BAD_DURATION", "Duration must be between 15 minutes and 14 days.");
  let changed = 0;
  for (const target of targets) {
    if (time && target.scheduled_start) {
      const [h, m] = time.split(":").map(Number);
      const startDate = new Date(target.scheduled_start);
      const local = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(startDate);
      const [y, mo, d] = local.split("-").map(Number);
      const newStart = zonedTimeToUtc({ year: y, month: mo, day: d, hour: h, minute: m, second: 0 }, timeZone).toISOString();
      const length = target.scheduled_end ? new Date(target.scheduled_end).getTime() - startDate.getTime() : null;
      const newEnd = durationMin ? new Date(new Date(newStart).getTime() + durationMin * 60_000).toISOString() : length !== null ? new Date(new Date(newStart).getTime() + length).toISOString() : null;
      run(deps.db, `UPDATE jobs SET scheduled_start = ?, scheduled_end = ?, updated_at = ? WHERE id = ? AND company_id = ?`, newStart, newEnd, deps.now().toISOString(), target.id, user.companyId);
    } else if (durationMin && target.scheduled_start) {
      run(deps.db, `UPDATE jobs SET scheduled_end = ?, updated_at = ? WHERE id = ? AND company_id = ?`, new Date(new Date(target.scheduled_start).getTime() + durationMin * 60_000).toISOString(), deps.now().toISOString(), target.id, user.companyId);
    }
    if (people) setJobAssignees(deps.db, target.id, people);
    if (typeof input.title === "string" && input.title.trim()) run(deps.db, `UPDATE jobs SET title = ? WHERE id = ? AND company_id = ?`, input.title.trim().slice(0, 200), target.id, user.companyId);
    changed += 1;
  }
  return { changed, ...seriesFor(deps.db, user, job.id) };
}

/* ---------------- arrival windows ---------------- */

export function setArrivalWindow(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  requireDispatch(user);
  requireFeature(deps.db, user.companyId, "arrival_windows");
  const job = loadJob(deps.db, user, jobId);
  if (input.start === null || input.clear === true) {
    run(deps.db, `UPDATE jobs SET arrival_start = NULL, arrival_end = NULL WHERE id = ? AND company_id = ?`, job.id, user.companyId);
    return { job: getJobDetail(deps.db, user, job.id) };
  }
  const start = str(input.start, 40);
  const end = str(input.end, 40);
  if (!start || !end || Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) throw new ApiError(400, "BAD_WINDOW", "Pick the start and end of the arrival window.");
  if (Date.parse(end) <= Date.parse(start)) throw new ApiError(400, "BAD_WINDOW", "The window has to end after it starts.");
  if (Date.parse(end) - Date.parse(start) > 12 * 3600_000) throw new ApiError(400, "BAD_WINDOW", "Arrival windows can be up to 12 hours.");
  run(deps.db, `UPDATE jobs SET arrival_start = ?, arrival_end = ?, updated_at = ? WHERE id = ? AND company_id = ?`, start, end, deps.now().toISOString(), job.id, user.companyId);
  // The window's start is when the visit is on the calendar, if the job had no time yet.
  if (!job.scheduled_start) run(deps.db, `UPDATE jobs SET scheduled_start = ?, status = CASE WHEN status = 'unscheduled' THEN 'scheduled' ELSE status END WHERE id = ? AND company_id = ?`, start, job.id, user.companyId);
  return { job: getJobDetail(deps.db, user, job.id) };
}

/* ---------------- job templates ---------------- */

type TemplateRow = { id: string; company_id: string; name: string; title: string | null; lines_json: string; checklist_template_id: string | null; tags_json: string; duration_minutes: number | null; notes: string | null; service_type: string | null; archived: number; updated_at: string };

function presentTemplate(db: DB, row: TemplateRow) {
  const checklist = row.checklist_template_id ? one<{ name: string }>(db, `SELECT name FROM checklist_templates WHERE id = ?`, row.checklist_template_id) : null;
  let lines: unknown[] = [];
  let tags: string[] = [];
  try { lines = JSON.parse(row.lines_json) as unknown[]; } catch { lines = []; }
  try { tags = JSON.parse(row.tags_json) as string[]; } catch { tags = []; }
  return { id: row.id, name: row.name, title: row.title, lines, checklistTemplateId: row.checklist_template_id, checklistName: checklist?.name ?? null, tags, durationMinutes: row.duration_minutes, notes: row.notes, serviceType: row.service_type, updatedAt: row.updated_at };
}

function cleanLines(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).map((raw) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const name = String(item.name ?? "").trim().slice(0, 120);
    if (!name) throw new ApiError(400, "NAME_REQUIRED", "Each line item needs a name.");
    return { name, description: str(item.description), kind: item.kind === "material" ? "material" : "service", unit: str(item.unit, 40), qty: Number(item.qty) || 0, unitPrice: Number(item.unitPrice) || 0, itemId: str(item.itemId, 60) };
  });
}

export function listJobTemplates(db: DB, user: SessionUser) {
  requireFeature(db, user.companyId, "job_templates");
  return { templates: many<TemplateRow>(db, `SELECT * FROM job_templates WHERE company_id = ? AND archived = 0 ORDER BY name`, user.companyId).map((row) => presentTemplate(db, row)) };
}

export function saveJobTemplate(deps: AppDeps, user: SessionUser, templateId: string | null, input: Record<string, unknown>) {
  requireDispatch(user);
  requireFeature(deps.db, user.companyId, "job_templates");
  const name = str(input.name, 80);
  if (!name) throw new ApiError(400, "NAME_REQUIRED", "Give the template a name.");
  const checklistId = str(input.checklistTemplateId, 60);
  if (checklistId && !one(deps.db, `SELECT id FROM checklist_templates WHERE id = ? AND company_id = ?`, checklistId, user.companyId)) throw new ApiError(400, "BAD_CHECKLIST", "That checklist isn't on this company.");
  const duration = input.durationMinutes == null || input.durationMinutes === "" ? null : Math.round(Number(input.durationMinutes));
  if (duration !== null && (!Number.isFinite(duration) || duration < 15 || duration > 24 * 60 * 14)) throw new ApiError(400, "BAD_DURATION", "Duration must be between 15 minutes and 14 days.");
  const tags = Array.isArray(input.tags) ? input.tags.map((t) => String(t).trim().slice(0, 30)).filter(Boolean).slice(0, 12) : [];
  const now = deps.now().toISOString();
  const values = [name, str(input.title, 200), JSON.stringify(cleanLines(input.lines)), checklistId, JSON.stringify(tags), duration, str(input.notes, 2000), str(input.serviceType, 60)];
  if (templateId) {
    const row = one(deps.db, `SELECT id FROM job_templates WHERE id = ? AND company_id = ?`, templateId, user.companyId);
    if (!row) throw new ApiError(404, "NOT_FOUND", "Template not found.");
    run(deps.db, `UPDATE job_templates SET name = ?, title = ?, lines_json = ?, checklist_template_id = ?, tags_json = ?, duration_minutes = ?, notes = ?, service_type = ?, updated_at = ? WHERE id = ? AND company_id = ?`, ...values, now, templateId, user.companyId);
  } else {
    templateId = id("jtpl");
    run(deps.db, `INSERT INTO job_templates (id, company_id, name, title, lines_json, checklist_template_id, tags_json, duration_minutes, notes, service_type, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, templateId, user.companyId, ...values, user.id, now, now);
  }
  return { template: presentTemplate(deps.db, one<TemplateRow>(deps.db, `SELECT * FROM job_templates WHERE id = ?`, templateId)!) };
}

export function deleteJobTemplate(deps: AppDeps, user: SessionUser, templateId: string) {
  requireDispatch(user);
  const row = one(deps.db, `SELECT id FROM job_templates WHERE id = ? AND company_id = ?`, templateId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Template not found.");
  run(deps.db, `UPDATE job_templates SET archived = 1, updated_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), templateId, user.companyId);
  return listJobTemplates(deps.db, user);
}

/** "Save as template" on a job: its lines, tags, checklist template (by job type) and length. */
export function templateFromJob(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  const job = loadJob(deps.db, user, jobId);
  const lines = many<{ kind: string; name: string; description: string | null; unit: string | null; qty: number; unit_price: number; item_id: string | null }>(deps.db, `SELECT kind, name, description, unit, qty, unit_price, item_id FROM job_lines WHERE job_id = ? ORDER BY position`, job.id);
  let tags: string[] = [];
  try { tags = JSON.parse(String(job.tags_json ?? "[]")) as string[]; } catch { tags = []; }
  const checklist = job.area_type ? one<{ id: string }>(deps.db, `SELECT id FROM checklist_templates WHERE company_id = ? AND job_type = ? LIMIT 1`, user.companyId, String(job.area_type)) : undefined;
  const duration = job.scheduled_start && job.scheduled_end ? Math.round((Date.parse(job.scheduled_end) - Date.parse(job.scheduled_start)) / 60_000) : null;
  return saveJobTemplate(deps, user, null, {
    name: input.name ?? job.title,
    title: job.title,
    lines: lines.map((l) => ({ kind: l.kind, name: l.name, description: l.description, unit: l.unit, qty: l.qty, unitPrice: l.unit_price, itemId: l.item_id })),
    tags,
    checklistTemplateId: checklist?.id ?? null,
    durationMinutes: duration && duration >= 15 ? duration : null,
    notes: job.sales_notes,
    serviceType: job.service_type,
  });
}

/** Applies a template to a job just created: lines, tags, checklist, notes, length. */
export function applyTemplateToJob(deps: AppDeps, user: SessionUser, jobId: string, templateId: string) {
  requireFeature(deps.db, user.companyId, "job_templates");
  const job = loadJob(deps.db, user, jobId);
  const tpl = one<TemplateRow>(deps.db, `SELECT * FROM job_templates WHERE id = ? AND company_id = ? AND archived = 0`, templateId, user.companyId);
  if (!tpl) throw new ApiError(404, "NOT_FOUND", "Template not found.");
  const present = presentTemplate(deps.db, tpl);
  tx(deps.db, () => {
    if (present.lines.length) {
      run(deps.db, `DELETE FROM job_lines WHERE job_id = ? AND company_id = ?`, job.id, user.companyId);
      let total = 0;
      (present.lines as Record<string, unknown>[]).forEach((line, index) => {
        total += (Number(line.qty) || 0) * (Number(line.unitPrice) || 0);
        run(
          deps.db,
          `INSERT INTO job_lines (id, company_id, job_id, position, kind, name, description, color, notes, unit, qty, unit_price, item_id) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
          id("jline"), user.companyId, job.id, index + 1, line.kind === "material" ? "material" : "service", String(line.name), (line.description as string | null) ?? null, (line.unit as string | null) ?? null, Number(line.qty) || 0, Number(line.unitPrice) || 0,
          line.itemId && one(deps.db, `SELECT id FROM price_book_items WHERE id = ? AND company_id = ?`, String(line.itemId), user.companyId) ? String(line.itemId) : null,
        );
      });
      run(deps.db, `UPDATE jobs SET monetary_value = ? WHERE id = ? AND company_id = ?`, Math.round(total * 100) / 100, job.id, user.companyId);
    }
    if (present.tags.length) run(deps.db, `UPDATE jobs SET tags_json = ? WHERE id = ? AND company_id = ?`, JSON.stringify(present.tags), job.id, user.companyId);
    if (present.notes && !job.sales_notes) run(deps.db, `UPDATE jobs SET sales_notes = ? WHERE id = ? AND company_id = ?`, present.notes, job.id, user.companyId);
    if (present.title) run(deps.db, `UPDATE jobs SET title = ? WHERE id = ? AND company_id = ?`, present.title, job.id, user.companyId);
    if (present.serviceType) run(deps.db, `UPDATE jobs SET service_type = ? WHERE id = ? AND company_id = ?`, present.serviceType, job.id, user.companyId);
    if (present.durationMinutes && job.scheduled_start) run(deps.db, `UPDATE jobs SET scheduled_end = ? WHERE id = ? AND company_id = ?`, new Date(Date.parse(job.scheduled_start) + present.durationMinutes * 60_000).toISOString(), job.id, user.companyId);
    if (present.checklistTemplateId) {
      run(deps.db, `DELETE FROM job_checklist_items WHERE job_id = ? AND completed = 0 AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.checklist_item_id = job_checklist_items.id) AND company_id = ?`, job.id, user.companyId);
      insertChecklist(deps.db, job.id, present.checklistTemplateId);
    }
    run(deps.db, `UPDATE jobs SET template_id = ?, updated_at = ? WHERE id = ? AND company_id = ?`, tpl.id, deps.now().toISOString(), job.id, user.companyId);
  });
  return { job: getJobDetail(deps.db, user, job.id) };
}

function insertChecklist(db: DB, jobId: string, templateId: string) {
  const start = one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) AS n FROM job_checklist_items WHERE job_id = ?`, jobId)?.n ?? 0;
  const items = many<Record<string, string | number | null>>(db, `SELECT * FROM checklist_template_items WHERE template_id = ? ORDER BY position`, templateId);
  items.forEach((item, index) => {
    run(
      db,
      `INSERT INTO job_checklist_items (id, job_id, position, step_key, label, instructions, require_photo, require_reading, reading_label, reading_unit, completed, item_type, required, options_json, section)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      id("chk"), jobId, start + index + 1, item.step_key, item.label, item.instructions ?? "", item.require_photo ?? 0, item.require_reading ?? 0, item.reading_label, item.reading_unit, item.item_type ?? "check", item.required ?? 1, item.options_json, item.section,
    );
  });
  return items.length;
}

/** HCP "Checklists +" on a job: add another checklist template's items. */
export function addChecklistToJob(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  requireDispatch(user);
  const job = loadJob(deps.db, user, jobId);
  if (job.status === "complete") throw new ApiError(409, "ALREADY_COMPLETE", "This job is already complete.");
  const templateId = str(input.templateId, 60);
  if (!templateId || !one(deps.db, `SELECT id FROM checklist_templates WHERE id = ? AND company_id = ?`, templateId, user.companyId)) throw new ApiError(404, "NOT_FOUND", "Checklist not found.");
  const added = insertChecklist(deps.db, job.id, templateId);
  return { added, job: getJobDetail(deps.db, user, job.id) };
}

/** New checklist template from the phone. */
export function createChecklistTemplate(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireDispatch(user);
  const name = str(input.name, 80);
  if (!name) throw new ApiError(400, "NAME_REQUIRED", "Give the checklist a name.");
  const templateId = id("ctpl");
  const now = deps.now().toISOString();
  const cols = new Set((deps.db.prepare(`PRAGMA table_info(checklist_templates)`).all() as { name: string }[]).map((c) => c.name));
  run(deps.db, `INSERT INTO checklist_templates (id, company_id, name, job_type, is_default, updated_at) VALUES (?, ?, ?, ?, 0, ?)`, templateId, user.companyId, name, str(input.jobType, 60), now);
  void cols;
  return { id: templateId };
}

/* ---------------- tasks ---------------- */

type TaskRow = { id: string; company_id: string; title: string; description: string | null; assignee_user_id: string | null; due_date: string | null; customer_id: string | null; job_id: string | null; plan_id: string | null; source: string; completed_at: string | null; completed_by: string | null; created_by: string | null; created_at: string; updated_at: string };

function presentTask(db: DB, row: TaskRow) {
  const name = (userId: string | null) => (userId ? one<{ name: string }>(db, `SELECT name FROM users WHERE id = ?`, userId)?.name ?? null : null);
  const customer = row.customer_id ? one<{ first_name: string; last_name: string }>(db, `SELECT first_name, last_name FROM customers WHERE id = ?`, row.customer_id) : null;
  const job = row.job_id ? one<{ number: string }>(db, `SELECT number FROM jobs WHERE id = ?`, row.job_id) : null;
  return {
    id: row.id, title: row.title, description: row.description, assigneeUserId: row.assignee_user_id, assigneeName: name(row.assignee_user_id), dueDate: row.due_date,
    customerId: row.customer_id, customerName: customer ? `${customer.first_name} ${customer.last_name}`.trim() : null, jobId: row.job_id, jobNumber: job?.number ?? null,
    planId: row.plan_id, source: row.source, completed: Boolean(row.completed_at), completedAt: row.completed_at, completedByName: name(row.completed_by), createdByName: name(row.created_by), createdAt: row.created_at,
  };
}

export function listTasks(db: DB, user: SessionUser, query: { scope?: string; status?: string }) {
  requireFeature(db, user.companyId, "tasks");
  const all = canDispatch(user.role) && query.scope !== "mine";
  const status = query.status === "done" ? "done" : query.status === "all" ? "all" : "open";
  const rows = many<TaskRow>(
    db,
    `SELECT * FROM tasks WHERE company_id = ? AND deleted_at IS NULL ${all ? "" : "AND assignee_user_id = ?"} ${status === "open" ? "AND completed_at IS NULL" : status === "done" ? "AND completed_at IS NOT NULL" : ""}
     ORDER BY completed_at IS NOT NULL, COALESCE(due_date, '9999') , created_at DESC LIMIT 300`,
    ...(all ? [user.companyId] : [user.companyId, user.id]),
  );
  return { tasks: rows.map((row) => presentTask(db, row)), scope: all ? "all" : "mine", openCount: one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM tasks WHERE company_id = ? AND deleted_at IS NULL AND completed_at IS NULL AND assignee_user_id = ?`, user.companyId, user.id)?.n ?? 0 };
}

function loadTask(db: DB, user: SessionUser, taskId: string): TaskRow {
  const row = one<TaskRow>(db, `SELECT * FROM tasks WHERE id = ? AND company_id = ? AND deleted_at IS NULL`, taskId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Task not found.");
  // Field techs see and change only their own tasks (HCP: non-admins see their own).
  if (!canDispatch(user.role) && row.assignee_user_id !== user.id && row.created_by !== user.id) throw new ApiError(404, "NOT_FOUND", "Task not found.");
  return row;
}

function cleanDue(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new ApiError(400, "BAD_DATE", "Use a due date like 2026-12-31.");
  return text;
}

async function pushTaskAssigned(deps: AppDeps, user: SessionUser, task: TaskRow) {
  if (!task.assignee_user_id || task.assignee_user_id === user.id) return;
  await notifyUsers(deps, { companyId: task.company_id, userIds: [task.assignee_user_id], kind: "task_assigned", refId: `${task.id}@${task.assignee_user_id}`, title: "New task", body: `${user.name} gave you a task: ${task.title}${task.due_date ? ` (due ${task.due_date})` : ""}`, data: { taskId: task.id } });
}

export async function createTask(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "tasks");
  const title = str(input.title, 200);
  if (!title) throw new ApiError(400, "TITLE_REQUIRED", "What needs to be done?");
  let assignee = str(input.assigneeUserId, 60) ?? user.id;
  if (!canDispatch(user.role)) assignee = user.id; // field techs make tasks for themselves
  if (!one(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, assignee, user.companyId)) throw new ApiError(400, "BAD_ASSIGNEE", "That person isn't on this company.");
  const customerId = str(input.customerId, 60);
  if (customerId && !one(deps.db, `SELECT id FROM customers WHERE id = ? AND company_id = ?`, customerId, user.companyId)) throw new ApiError(400, "BAD_CUSTOMER", "Customer not found.");
  const jobId = str(input.jobId, 60);
  if (jobId) assertJobAccess(deps.db, user, jobId);
  const now = deps.now().toISOString();
  const taskId = id("task");
  run(deps.db, `INSERT INTO tasks (id, company_id, title, description, assignee_user_id, due_date, customer_id, job_id, source, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?)`,
    taskId, user.companyId, title, str(input.description, 2000), assignee, cleanDue(input.dueDate), customerId, jobId, user.id, now, now);
  const row = loadTask(deps.db, user, taskId);
  await pushTaskAssigned(deps, user, row);
  return { task: presentTask(deps.db, row) };
}

export async function updateTask(deps: AppDeps, user: SessionUser, taskId: string, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "tasks");
  const row = loadTask(deps.db, user, taskId);
  const now = deps.now().toISOString();
  if (input.completed !== undefined) {
    run(deps.db, `UPDATE tasks SET completed_at = ?, completed_by = ?, updated_at = ? WHERE id = ? AND company_id = ?`, input.completed ? now : null, input.completed ? user.id : null, now, row.id, user.companyId);
  }
  if (input.title !== undefined) {
    const title = str(input.title, 200);
    if (!title) throw new ApiError(400, "TITLE_REQUIRED", "What needs to be done?");
    run(deps.db, `UPDATE tasks SET title = ?, updated_at = ? WHERE id = ? AND company_id = ?`, title, now, row.id, user.companyId);
  }
  if (input.description !== undefined) run(deps.db, `UPDATE tasks SET description = ?, updated_at = ? WHERE id = ? AND company_id = ?`, str(input.description, 2000), now, row.id, user.companyId);
  if (input.dueDate !== undefined) run(deps.db, `UPDATE tasks SET due_date = ?, updated_at = ? WHERE id = ? AND company_id = ?`, cleanDue(input.dueDate), now, row.id, user.companyId);
  let reassigned = false;
  if (input.assigneeUserId !== undefined && canDispatch(user.role)) {
    const next = str(input.assigneeUserId, 60);
    if (next && !one(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, next, user.companyId)) throw new ApiError(400, "BAD_ASSIGNEE", "That person isn't on this company.");
    reassigned = next !== row.assignee_user_id;
    run(deps.db, `UPDATE tasks SET assignee_user_id = ?, updated_at = ? WHERE id = ? AND company_id = ?`, next, now, row.id, user.companyId);
  }
  const fresh = one<TaskRow>(deps.db, `SELECT * FROM tasks WHERE id = ?`, row.id)!;
  if (reassigned) await pushTaskAssigned(deps, user, fresh);
  return { task: presentTask(deps.db, fresh) };
}

export function deleteTask(deps: AppDeps, user: SessionUser, taskId: string) {
  const row = loadTask(deps.db, user, taskId);
  run(deps.db, `UPDATE tasks SET deleted_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), row.id, user.companyId);
  return { deleted: true };
}

/** Daily "Task due" push: from 5 AM company time on the due date, once per task. */
export async function runTaskReminders(deps: AppDeps, companyId: string): Promise<number> {
  if (!featureOn(deps.db, companyId, "tasks")) return 0;
  const tz = timezoneOf(deps.db, companyId);
  const now = deps.now();
  const local = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const bag = Object.fromEntries(local.map((p) => [p.type, p.value]));
  if (Number(bag.hour) < 5) return 0;
  const today = `${bag.year}-${bag.month}-${bag.day}`;
  let sent = 0;
  for (const task of many<TaskRow>(deps.db, `SELECT * FROM tasks WHERE company_id = ? AND deleted_at IS NULL AND completed_at IS NULL AND due_date = ? AND assignee_user_id IS NOT NULL`, companyId, today)) {
    sent += await notifyUsers(deps, { companyId, userIds: [task.assignee_user_id!], kind: "task_due", refId: `${task.id}@${today}`, title: "Task due today", body: task.title, data: { taskId: task.id } });
  }
  return sent;
}

/* ---------------- estimate approval in person ---------------- */

export function approveEstimateInPerson(deps: AppDeps, user: SessionUser, estimateId: string, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "estimate_signature");
  const row = one<{ id: string; public_token: string; status: string; assignee_user_id?: string | null }>(deps.db, `SELECT * FROM estimates WHERE id = ? AND company_id = ?`, estimateId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  if (!canDispatch(user.role) && row.assignee_user_id !== user.id) throw new ApiError(403, "FORBIDDEN", "You can only collect approvals on your own estimates.");
  const signature = cleanSignature(input.signature);
  if (featureOn(deps.db, user.companyId, "require_estimate_signature") && !signature) throw new ApiError(400, "SIGNATURE_REQUIRED", "Ask the customer to sign with a finger before approving.");
  const signer = str(input.signerName, 120);
  if (!signer) throw new ApiError(400, "NAME_REQUIRED", "Type the customer's name.");
  approvePublicEstimate(deps, row.public_token, { optionId: input.optionId, optionIds: input.optionIds, signerName: signer, signatureData: signature }, { ip: "in person", userAgent: `SPL Field app (collected by ${user.name})` });
  run(deps.db, `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, ?, 'approved_in_person', ?, ?)`,
    id("eact"), user.companyId, row.id, user.id, `${signer} approved in person on ${user.name}'s phone${signature ? " and signed with a finger" : ""}.`, deps.now().toISOString());
  return { ok: true, signed: Boolean(signature) };
}

/* ---------------- auto-invoice on Finish ---------------- */

/** Settings > Features "Auto-send invoice on Finish": create the invoice (if none) and send it. Sends go through the normal outbox rules. */
export async function autoInvoiceOnFinish(deps: AppDeps, companyId: string, jobId: string): Promise<{ invoiceId: string | null; sent: boolean; reason?: string }> {
  if (!featureOn(deps.db, companyId, "auto_invoice")) return { invoiceId: null, sent: false, reason: "off" };
  const ownerRow = one<{ id: string }>(deps.db, `SELECT id FROM users WHERE company_id = ? AND role = 'owner' AND active = 1 ORDER BY created_at LIMIT 1`, companyId);
  const owner = ownerRow ? loadUser(deps.db, ownerRow.id) : null;
  if (!owner) return { invoiceId: null, sent: false, reason: "no owner" };
  try {
    const existing = invoiceForJob(deps.db, owner, jobId) as { invoice?: { id: string; sentAt: string | null; balance: number } | null };
    let invoice = existing.invoice ?? null;
    if (!invoice) {
      invoice = createInvoiceForJob(deps, owner, jobId) as unknown as { id: string; sentAt: string | null; balance: number };
    }
    if (!invoice) return { invoiceId: null, sent: false, reason: "no invoice" };
    if (invoice.sentAt || invoice.balance <= 0) return { invoiceId: invoice.id, sent: false, reason: invoice.balance <= 0 ? "paid" : "already sent" };
    await sendInvoice(deps, owner, invoice.id, {});
    return { invoiceId: invoice.id, sent: true };
  } catch (error) {
    return { invoiceId: null, sent: false, reason: error instanceof Error ? error.message : "failed" };
  }
}
