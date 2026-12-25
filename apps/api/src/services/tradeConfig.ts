import {
  COATING_SERVICE_TYPES,
  MISC_JOB_TYPE_KEY,
  OTHER_SERVICE_TYPE,
  classifyServiceType,
  matchServiceType,
  TRADE_PRESETS,
  cleanJobTypeOptions,
  cleanServiceTypeList,
  isTradeKey,
  tradePreset,
  type ChecklistStepSeed,
  type JobTypeOption,
} from "@serviceprolink/shared";
import { id, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { assertPermission } from "./office";
import type { AppDeps, SessionUser } from "./types";
import { syncFloorVisualizerForTrade } from "./features";

/**
 * Per-company trade settings (Dec 12, 2026). companies.trade picks the preset; companies.job_types_json and
 * companies.service_types_json hold the company's own lists. NULL lists follow the trade preset, so every company
 * made before trades existed (trade = concrete_coatings) keeps the exact coating lists it always had.
 */
type TradeRow = { trade: string | null; job_types_json: string | null; service_types_json: string | null };

function loadTradeRow(db: DB, companyId: string): TradeRow {
  return one<TradeRow>(db, "SELECT trade, job_types_json, service_types_json FROM companies WHERE id = ?", companyId) ?? { trade: null, job_types_json: null, service_types_json: null };
}

function parseList(raw: string | null): unknown[] | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function companyTrade(db: DB, companyId: string): string {
  return tradePreset(loadTradeRow(db, companyId).trade).key;
}

export function companyJobTypes(db: DB, companyId: string): JobTypeOption[] {
  const row = loadTradeRow(db, companyId);
  const custom = parseList(row.job_types_json);
  return custom ? cleanJobTypeOptions(custom) : tradePreset(row.trade).jobTypes.map((type) => ({ ...type }));
}

export function companyServiceTypes(db: DB, companyId: string): string[] {
  const row = loadTradeRow(db, companyId);
  const custom = parseList(row.service_types_json);
  return custom ? cleanServiceTypeList(custom) : [...tradePreset(row.trade).serviceTypes];
}

/**
 * Service type for a lead / job at a company. Coating companies on the original list get the coating guess as is
 * (exactly the old behavior). Other companies get the exact type named, else a guess from the text with their list.
 */
export function serviceTypeForCompany(db: DB, companyId: string, guessed: string | null, text: string | null | undefined): string | null {
  const list = companyServiceTypes(db, companyId);
  if (list.length === COATING_SERVICE_TYPES.length && list.every((type, index) => type === COATING_SERVICE_TYPES[index])) return guessed;
  const exact = matchServiceType(guessed, list);
  if (exact) return exact;
  const fromText = text ? classifyServiceType(text, list) : null;
  if (fromText && fromText !== OTHER_SERVICE_TYPE) return fromText;
  return guessed ? (list.find((type) => type === OTHER_SERVICE_TYPE) ?? OTHER_SERVICE_TYPE) : null;
}

export function presentTradeSettings(db: DB, companyId: string) {
  const row = loadTradeRow(db, companyId);
  const preset = tradePreset(row.trade);
  return {
    trade: preset.key,
    tradeLabel: preset.label,
    jobTypes: companyJobTypes(db, companyId),
    serviceTypes: companyServiceTypes(db, companyId),
    customJobTypes: Boolean(parseList(row.job_types_json)),
    customServiceTypes: Boolean(parseList(row.service_types_json)),
    presets: TRADE_PRESETS.map((item) => ({
      key: item.key,
      label: item.label,
      jobTypes: item.jobTypes,
      serviceTypes: item.serviceTypes,
      checklist: item.checklist.map((step) => step.label),
    })),
  };
}

/**
 * Saves the trade and / or the company's job and service type lists. Changing the trade without sending lists
 * switches both lists to the new preset. Checklists are never touched here (see addPresetChecklist).
 */
export function updateTradeSettings(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  assertPermission(user, deps.db, "update_company");
  const db = deps.db;
  const current = loadTradeRow(db, user.companyId);
  let trade = tradePreset(current.trade).key;
  let jobJson = current.job_types_json;
  let serviceJson = current.service_types_json;
  if (input.trade !== undefined) {
    if (!isTradeKey(input.trade)) throw new ApiError(400, "BAD_TRADE", "Pick a trade from the list.");
    if (input.trade !== trade) {
      trade = input.trade;
      if (input.jobTypes === undefined) jobJson = null;
      if (input.serviceTypes === undefined) serviceJson = null;
    }
  }
  if (input.resetToPreset === true) {
    jobJson = null;
    serviceJson = null;
  }
  if (input.jobTypes !== undefined) {
    if (input.jobTypes === null) jobJson = null;
    else {
      if (!Array.isArray(input.jobTypes)) throw new ApiError(400, "BAD_JOB_TYPES", "Send the job types as a list.");
      const list = cleanJobTypeOptions(input.jobTypes);
      if (list.length < 2) throw new ApiError(400, "BAD_JOB_TYPES", "Add at least one job type.");
      jobJson = JSON.stringify(list);
    }
  }
  if (input.serviceTypes !== undefined) {
    if (input.serviceTypes === null) serviceJson = null;
    else {
      if (!Array.isArray(input.serviceTypes)) throw new ApiError(400, "BAD_SERVICE_TYPES", "Send the service types as a list.");
      const list = cleanServiceTypeList(input.serviceTypes);
      if (list.length < 2) throw new ApiError(400, "BAD_SERVICE_TYPES", "Add at least one service type.");
      serviceJson = JSON.stringify(list);
    }
  }
  run(db, "UPDATE companies SET trade = ?, job_types_json = ?, service_types_json = ? WHERE id = ?", trade, jobJson, serviceJson, user.companyId);
  syncFloorVisualizerForTrade(db, user.companyId, trade);
  run(
    db,
    "INSERT INTO platform_audit (id, company_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, 'trade_settings', ?, ?)",
    id("pa"),
    user.companyId,
    user.id,
    JSON.stringify({ trade, customJobTypes: Boolean(jobJson), customServiceTypes: Boolean(serviceJson) }),
    deps.now().toISOString(),
  );
  return presentTradeSettings(db, user.companyId);
}

/** Inserts a checklist template with the given steps. Returns the new template id. */
export function insertChecklistTemplate(db: DB, companyId: string, name: string, steps: ChecklistStepSeed[], isDefault: boolean, stamp: string): string {
  const templateId = id("tpl");
  run(db, "INSERT INTO checklist_templates (id, company_id, name, job_type, is_default, updated_at) VALUES (?, ?, ?, NULL, ?, ?)", templateId, companyId, name, isDefault ? 1 : 0, stamp);
  steps.forEach((step, index) => {
    run(
      db,
      "INSERT INTO checklist_template_items (id, template_id, company_id, position, step_key, label, instructions, require_photo, require_reading, reading_label, reading_unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id("titem"),
      templateId,
      companyId,
      index + 1,
      step.key,
      step.label,
      step.instructions,
      step.requirePhoto ? 1 : 0,
      step.requireReading ? 1 : 0,
      step.readingLabel ?? null,
      step.readingUnit ?? null,
    );
  });
  return templateId;
}

/** Adds a trade's starter checklist as a NEW, non-default template. Existing checklists are never changed. */
export function addPresetChecklist(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  assertPermission(user, deps.db, "update_company");
  const key = input.trade === undefined ? companyTrade(deps.db, user.companyId) : input.trade;
  if (!isTradeKey(key)) throw new ApiError(400, "BAD_TRADE", "Pick a trade from the list.");
  const preset = tradePreset(key);
  const templateId = insertChecklistTemplate(deps.db, user.companyId, (preset.label + " starter checklist").slice(0, 80), preset.checklist, false, deps.now().toISOString());
  return { templateId, name: preset.label + " starter checklist", steps: preset.checklist.length };
}

export { MISC_JOB_TYPE_KEY };
