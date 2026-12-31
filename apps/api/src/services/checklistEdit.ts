import { id, many, one, run, type DB } from "../db";
import { checklistType, parseOptions } from "./checklistTypes";
import { ApiError } from "./errors";
import { featureOn } from "./features";

/**
 * Owner/office checklist editing (Dec 10 2026).
 * - The company's checklist is a template stored in the DB (checklist_templates + checklist_template_items), seeded with the 10 coating steps.
 * - Saving a template replaces its steps. New jobs copy the template when they are created.
 * - Optionally the save also updates jobs that are open right now. That merge never wipes progress: a step that already has a
 *   check, reading, note, answer or photo is kept (and keeps its answer) even if the template dropped it.
 */

export type TemplateStepInput = {
  key: string;
  label: string;
  instructions: string;
  requirePhoto: boolean;
  requireReading: boolean;
  readingLabel: string | null;
  readingUnit: string | null;
  type: string;
  required: boolean;
  options: string[];
  section: string | null;
};

/** Cleans the posted steps and makes every step_key unique inside the template (open jobs are matched to the template by step_key). */
export function cleanSteps(raw: unknown[]): TemplateStepInput[] {
  const seen = new Set<string>();
  return raw.map((item) => {
    const record = (item ?? {}) as Record<string, unknown>;
    const label = String(record.label ?? "").trim().slice(0, 120);
    if (!label) throw new ApiError(400, "LABEL_REQUIRED", "Every step needs a label.");
    let key = String(record.key ?? "").trim().slice(0, 40) || label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32) || "step";
    if (seen.has(key)) {
      let n = 2;
      while (seen.has(`${key.slice(0, 34)}_${n}`)) n += 1;
      key = `${key.slice(0, 34)}_${n}`;
    }
    seen.add(key);
    return {
      key,
      label,
      instructions: String(record.instructions ?? "").slice(0, 600),
      requirePhoto: Boolean(record.requirePhoto),
      requireReading: Boolean(record.requireReading),
      readingLabel: record.readingLabel ? String(record.readingLabel).slice(0, 60) : null,
      readingUnit: record.readingUnit ? String(record.readingUnit).slice(0, 20) : null,
      type: checklistType(record.type),
      required: record.required === false || record.required === 0 ? false : true,
      options: parseOptions(record.options),
      section: record.section ? String(record.section).trim().slice(0, 80) || null : null,
    };
  });
}

export function replaceTemplateSteps(db: DB, templateId: string, steps: TemplateStepInput[]) {
  run(db, `DELETE FROM checklist_template_items WHERE template_id = ?`, templateId);
  steps.forEach((step, index) => {
    run(
      db,
      `INSERT INTO checklist_template_items (id, template_id, position, step_key, label, instructions, require_photo, require_reading, reading_label, reading_unit, item_type, required, options_json, section)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      `titem_${crypto.randomUUID().slice(0, 8)}`,
      templateId,
      index + 1,
      step.key,
      step.label,
      step.instructions,
      step.requirePhoto ? 1 : 0,
      step.requireReading ? 1 : 0,
      step.readingLabel,
      step.readingUnit,
      step.type,
      step.required ? 1 : 0,
      JSON.stringify(step.options),
      step.section,
    );
  });
}

type JobItem = { id: string; step_key: string; completed: number; reading_value: string | null; note: string | null; value_json: string | null };

/** Open jobs that would have been given this template when created (same rule as copyDefaultChecklist). */
export function openJobsForTemplate(db: DB, companyId: string, template: { id: string; job_type: string | null; is_default: number }): string[] {
  const open = `status NOT IN ('complete', 'cancelled', 'canceled')`;
  if (template.job_type) {
    return many<{ id: string }>(db, `SELECT id FROM jobs WHERE company_id = ? AND area_type = ? AND ${open}`, companyId, template.job_type).map((row) => row.id);
  }
  if (!template.is_default) return [];
  // The default template covers every open job whose job type has no checklist of its own.
  return many<{ id: string }>(
    db,
    `SELECT j.id FROM jobs j WHERE j.company_id = ? AND ${open.replaceAll("status", "j.status")}
       AND (j.area_type IS NULL OR j.area_type = '' OR NOT EXISTS (SELECT 1 FROM checklist_templates t WHERE t.company_id = j.company_id AND t.job_type = j.area_type))`,
    companyId,
  ).map((row) => row.id);
}

export function syncOpenJobs(db: DB, companyId: string, template: { id: string; job_type: string | null; is_default: number }, steps: TemplateStepInput[]) {
  const jobs = openJobsForTemplate(db, companyId, template);
  let updated = 0;
  let stepsAdded = 0;
  let stepsRemoved = 0;
  let stepsKept = 0;
  for (const jobId of jobs) {
    const existing = many<JobItem>(db, `SELECT id, step_key, completed, reading_value, note, value_json FROM job_checklist_items WHERE job_id = ?`, jobId);
    const byKey = new Map(existing.map((item) => [item.step_key, item]));
    const wanted = new Set(steps.map((step) => step.key));
    let touched = false;
    let position = 0;
    for (const step of steps) {
      position += 1;
      const have = byKey.get(step.key);
      if (have) {
        const progress = hasProgress(db, have);
        // Wording, photo/reading rules, order and required-ness always follow the template. The answer type only changes on a step nobody has touched.
        run(
          db,
          `UPDATE job_checklist_items SET position = ?, label = ?, instructions = ?, require_photo = ?, require_reading = ?, reading_label = ?, reading_unit = ?, required = ?, section = ?
           ${progress ? "" : ", item_type = ?, options_json = ?"} WHERE id = ? AND company_id = ?`,
          ...([position, step.label, step.instructions, step.requirePhoto ? 1 : 0, step.requireReading ? 1 : 0, step.readingLabel, step.readingUnit, step.required ? 1 : 0, step.section] as (string | number | null)[]),
          ...(progress ? [] : [step.type, JSON.stringify(step.options)]),
          have.id, companyId,
        );
        touched = true;
      } else {
        run(
          db,
          `INSERT INTO job_checklist_items (id, job_id, position, step_key, label, instructions, require_photo, require_reading, reading_label, reading_unit, completed, item_type, required, options_json, section)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
          id("chk"),
          jobId,
          position,
          step.key,
          step.label,
          step.instructions,
          step.requirePhoto ? 1 : 0,
          step.requireReading ? 1 : 0,
          step.readingLabel,
          step.readingUnit,
          step.type,
          step.required ? 1 : 0,
          JSON.stringify(step.options),
          step.section,
        );
        stepsAdded += 1;
        touched = true;
      }
    }
    // Steps the template no longer has: removed only when nothing was done on them. Anything with progress stays, after the template's steps.
    for (const item of existing) {
      if (wanted.has(item.step_key)) continue;
      if (hasProgress(db, item)) {
        position += 1;
        run(db, `UPDATE job_checklist_items SET position = ? WHERE id = ? AND company_id = ?`, position, item.id, companyId);
        stepsKept += 1;
      } else {
        run(db, `DELETE FROM job_checklist_items WHERE id = ? AND company_id = ?`, item.id, companyId);
        stepsRemoved += 1;
      }
      touched = true;
    }
    if (touched) updated += 1;
  }
  return { jobsUpdated: updated, stepsAdded, stepsRemoved, stepsKeptWithProgress: stepsKept };
}

function hasProgress(db: DB, item: JobItem): boolean {
  if (item.completed || item.reading_value || item.note) return true;
  if (item.value_json && item.value_json !== "null" && item.value_json !== "[]" && item.value_json !== '""') return true;
  return (one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM photos WHERE checklist_item_id = ?`, item.id)?.n ?? 0) > 0;
}

export function checklistRequired(db: DB, companyId: string): boolean {
  return featureOn(db, companyId, "required_checklists");
}
