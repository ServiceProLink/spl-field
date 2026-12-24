export type Role = "owner" | "dispatcher" | "crew_lead" | "crew_member";

export type JobStatus =
  | "scheduled"
  | "en_route"
  | "in_progress"
  | "complete"
  | "needs_attention";

export type AreaType = "garage" | "patio" | "pool_deck" | "other";

export type WorkType = "install" | "repair";

export type PhotoCategory = "before" | "prep" | "during" | "after" | "issue";
export type EstimatePhotoCategory = "site" | "measurement" | "issue";

/** Photo buttons shown on a job and on an estimate. */
export const JOB_PHOTO_CATEGORIES: { key: PhotoCategory; label: string }[] = [
  { key: "before", label: "Before" },
  { key: "prep", label: "Prep / Moisture Check" },
  { key: "during", label: "During" },
  { key: "after", label: "After" },
  { key: "issue", label: "Issue" },
];
export const ESTIMATE_PHOTO_CATEGORIES: { key: EstimatePhotoCategory; label: string }[] = [
  { key: "site", label: "Site" },
  { key: "measurement", label: "Measurement" },
  { key: "issue", label: "Issue" },
];
export const PHOTO_CATEGORY_LABEL: Record<string, string> = { before: "Before", prep: "Prep / Moisture Check", during: "During", after: "After", issue: "Issue", site: "Site", measurement: "Measurement" };
export const JOB_PHOTO_CATEGORY_KEYS = JOB_PHOTO_CATEGORIES.map((item) => item.key);

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  scheduled: "Scheduled",
  en_route: "En route",
  in_progress: "In progress",
  complete: "Complete",
  needs_attention: "Needs attention",
};

export const AREA_LABEL: Record<AreaType, string> = {
  garage: "Garage",
  patio: "Patio",
  pool_deck: "Pool deck",
  other: "Other",
};

export const CUSTOM_FIELD_KEYS = [
  "fieldAppJobId",
  "jobStatus",
  "installDate",
  "assignedCrew",
  "jobPhotosLink",
  "completionRecordLink",
  "totalCrewHours",
  "jobAreaType",
  "squareFootage",
  "jobCompletedAt",
] as const;

export type CustomFieldKey = (typeof CUSTOM_FIELD_KEYS)[number];

export type CustomFieldMap = Record<CustomFieldKey, string | number | null>;

export function canDispatch(role: Role): boolean {
  return role === "owner" || role === "dispatcher";
}

export function canManageWorkspace(role: Role): boolean {
  return role === "owner" || role === "dispatcher";
}

/** Oct 21 decision: every crew member may message customers through the business number. */
export function canMessageCustomers(_role: Role): boolean {
  return true;
}

export function isFieldRole(role: Role): boolean {
  return role === "crew_lead" || role === "crew_member";
}
