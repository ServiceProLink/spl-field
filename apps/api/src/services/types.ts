import { emptyGhlFieldIds, GHL_CUSTOM_FIELDS, type GhlFieldIdMap, type GhlFieldKey, type Role } from "@serviceprolink/shared";
import type { DB } from "../db";
import type { GhlClient } from "../ghl/types";

export type AppDeps = {
  db: DB;
  ghl: GhlClient;
  now: () => Date;
  uploadDir: string;
  authSecret: string;
  publicApiUrl: string;
  /** Web origin for customer links such as /pay/:token. Falls back to PUBLIC_WEB_URL, then the first CORS origin. */
  publicWebUrl?: string;
  /** Allowed browser origins. Empty means the local wildcard used outside production. */
  corsOrigins?: string[];
};

export type SessionUser = {
  id: string;
  companyId: string;
  officeId: string | null;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  notes: string | null;
  crewIds: string[];
  mustChangePassword: boolean;
};

export type JobRow = {
  id: string;
  company_id: string;
  number: string;
  customer_id: string;
  office_id: string | null;
  crew_id: string | null;
  ghl_opportunity_id: string | null;
  ghl_appointment_id: string | null;
  title: string;
  status: string;
  work_type: string;
  area_type: string | null;
  square_footage: number | null;
  color: string | null;
  sales_notes: string | null;
  gate_code: string | null;
  monetary_value: number | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  scheduled_start: string | null;
  scheduled_end: string | null;
  started_at: string | null;
  completed_at: string | null;
  source: string;
  needs_attention_reason: string | null;
  pipeline_stage: string | null;
  created_at: string;
  updated_at: string;
};

export type CustomerRow = {
  id: string;
  company_id: string;
  ghl_contact_id: string | null;
  first_name: string;
  last_name: string;
  phone: string | null;
  email: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  sms_opted_out: number;
  updates_enabled?: number | null;
  updated_at: string;
};

export type GhlConnectionRow = {
  company_id: string;
  location_id: string;
  pipeline_id: string;
  pipeline_name: string;
  job_scheduled_stage_id: string;
  job_scheduled_stage_name: string;
  in_progress_stage_id: string;
  in_progress_stage_name: string;
  job_completed_stage_id: string;
  job_completed_stage_name: string;
  sms_from_number: string;
  timezone: string;
  quiet_start_hour: number;
  quiet_end_hour: number;
  webhook_secret: string;
  custom_field_ids_json: string;
  updated_at: string;
};

export function connectionFieldIds(connection: GhlConnectionRow): GhlFieldIdMap {
  return parseGhlFieldIds(connection.custom_field_ids_json);
}

export function parseGhlFieldIds(raw: string | unknown): GhlFieldIdMap {
  const result = emptyGhlFieldIds();
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return result;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return result;
  const record = parsed as Record<string, unknown>;
  const nested = record.contact || record.opportunity;
  if (nested && typeof nested === "object") {
    for (const model of ["contact", "opportunity"] as const) {
      copyFieldBlock(result[model], record[model]);
    }
    return result;
  }
  for (const model of ["contact", "opportunity"] as const) copyFieldBlock(result[model], record);
  return result;
}

function copyFieldBlock(target: Partial<Record<GhlFieldKey, string>>, source: unknown): void {
  if (!source || typeof source !== "object" || Array.isArray(source)) return;
  const record = source as Record<string, unknown>;
  for (const field of GHL_CUSTOM_FIELDS) {
    const value = record[field.key] ?? record[field.appKey];
    if (typeof value === "string" && value.trim()) target[field.key] = value.trim();
  }
}

export function stageIdReady(stageId: string | null | undefined): stageId is string {
  if (!stageId) return false;
  const trimmed = stageId.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("REPLACE_WITH")) return false;
  return true;
}
