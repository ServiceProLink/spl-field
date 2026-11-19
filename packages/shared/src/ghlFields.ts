import type { CustomFieldKey } from "./types";

/** Field App folder in the Fortress sub-account. The same key exists on contact and opportunity. */
export const GHL_CUSTOM_FIELDS = [
  { key: "field_app_job_id", appKey: "fieldAppJobId", name: "Field App Job Id", dataType: "TEXT" },
  { key: "job_status", appKey: "jobStatus", name: "Job Status", dataType: "TEXT" },
  { key: "install_date", appKey: "installDate", name: "Install Date", dataType: "TEXT" },
  { key: "assigned_crew", appKey: "assignedCrew", name: "Assigned Crew", dataType: "TEXT" },
  { key: "job_photos_link", appKey: "jobPhotosLink", name: "Job Photos Link", dataType: "TEXT" },
  { key: "completion_record_link", appKey: "completionRecordLink", name: "Completion Record Link", dataType: "TEXT" },
  { key: "total_crew_hours", appKey: "totalCrewHours", name: "Total Crew Hours", dataType: "NUMERICAL" },
  { key: "job_area_type", appKey: "jobAreaType", name: "Job Area Type", dataType: "TEXT" },
  { key: "square_footage", appKey: "squareFootage", name: "Square Footage", dataType: "NUMERICAL" },
  { key: "job_completed_at", appKey: "jobCompletedAt", name: "Job Completed At", dataType: "TEXT" },
] as const satisfies readonly { key: string; appKey: CustomFieldKey; name: string; dataType: "TEXT" | "NUMERICAL" }[];

export type GhlFieldKey = (typeof GHL_CUSTOM_FIELDS)[number]["key"];

export const GHL_FIELD_KEYS: GhlFieldKey[] = GHL_CUSTOM_FIELDS.map((field) => field.key);

export const IN_PROGRESS_STAGE_NAME = "In Progress";

export type GhlFieldModel = "contact" | "opportunity";

export type GhlFieldIdMap = {
  contact: Partial<Record<GhlFieldKey, string>>;
  opportunity: Partial<Record<GhlFieldKey, string>>;
};

export function emptyGhlFieldIds(): GhlFieldIdMap {
  return { contact: {}, opportunity: {} };
}

/** `contact.field_app_job_id` and `opportunity.field_app_job_id` both match `field_app_job_id`. */
export function ghlFieldKeyMatches(fieldKey: string, key: string): boolean {
  const normalized = fieldKey.trim().toLowerCase();
  const target = key.trim().toLowerCase();
  return normalized === target || normalized.endsWith(`.${target}`);
}

export function ghlFieldForAppKey(appKey: CustomFieldKey): (typeof GHL_CUSTOM_FIELDS)[number] {
  const field = GHL_CUSTOM_FIELDS.find((item) => item.appKey === appKey);
  if (!field) throw new Error(`No GoHighLevel field for ${appKey}`);
  return field;
}
