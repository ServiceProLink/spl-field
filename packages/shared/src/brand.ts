export const PRODUCT_NAME = "ServiceProLink";
export const PILOT_COMPANY_NAME = "Fortress Floor Coatings";
export const WEB_HOST = "app.serviceprolink.io";

/** Fortress Floor Coatings sub-account. Tenant config, not a secret. */
export const FORTRESS_GHL = {
  locationId: "ozxZB5ggd8OVEMUDsG5r",
  pipelineId: "SGVSTRxbNr26MyqYdkg2",
  pipelineName: "Field Management",
  jobScheduledStageId: "b1efe1dd-7b72-441b-9515-1b61a2ab1b6a",
  jobScheduledStageName: "Job Scheduled",
  jobCompletedStageId: "ad029c37-f95f-4021-80f1-86dc47930139",
  jobCompletedStageName: "Job Completed",
  inProgressStageName: "In Progress",
  smsFromNumber: "+18508601181",
  smsFromDisplay: "(850) 860-1181",
  timezone: "America/Chicago",
  quietStartHour: 7,
  quietEndHour: 20,
} as const;

export const brandColors = {
  ink: "#1c1915",
  inkSoft: "#4a433a",
  paper: "#f3efe6",
  panel: "#fffdf8",
  line: "#e4dccf",
  accent: "#c45c26",
  accentDeep: "#6e2e10",
  scheduled: "#3d5a80",
  enRoute: "#8a5a00",
  inProgress: "#c45c26",
  complete: "#2f6f4e",
  needsAttention: "#9b2335",
} as const;
