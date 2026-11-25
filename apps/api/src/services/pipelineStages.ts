import { ApiError } from "./errors";

export const LEAD_STAGES = ["New Lead", "First Contact", "Second Contact", "Third Contact", "On Hold", "Won", "Lost"] as const;
export const ESTIMATE_STAGES = ["Unscheduled", "Scheduled", "In Progress", "Completed", "Sent", "Awaiting approval", "Customer approved", "Pro approved", "Won Job", "Lost"] as const;
export const JOB_STAGES = ["Unscheduled", "Scheduled", "On my way", "In Progress", "Completed", "Invoice Sent", "Paid", "On Hold", "Canceled"] as const;

/** Office columns with no crew status. A crew tap does not pull a card out of these. */
export const MANUAL_JOB_STAGES = ["On Hold", "Canceled", "Invoice Sent", "Paid"] as const;

const CREW_STATUS_STAGE: Record<string, string> = {
  en_route: "On my way",
  in_progress: "In Progress",
  complete: "Completed",
};

export function assertPipelineStage(kind: "leads" | "estimates" | "jobs", stage: string): string {
  const allowed = kind === "leads" ? LEAD_STAGES : kind === "estimates" ? ESTIMATE_STAGES : JOB_STAGES;
  if (!(allowed as readonly string[]).includes(stage)) {
    const label = kind === "jobs" ? "job" : kind === "estimates" ? "estimate" : "lead";
    throw new ApiError(400, "BAD_STAGE", `That isn't a ${label} stage.`);
  }
  return stage;
}

/**
 * Crew On my way / Start / Complete move the card to the matching column.
 * On Hold, Canceled, Invoice Sent, and Paid stay where the office put them.
 */
export function stageAfterCrewStatus(current: string | null | undefined, status: string): string | null {
  const next = CREW_STATUS_STAGE[status];
  if (!next) return current ?? null;
  if (current && (MANUAL_JOB_STAGES as readonly string[]).includes(current)) return current;
  return next;
}

/** Local drag testing only. Unset in production, so live requests are not delayed. */
export async function pausePipelineMove(): Promise<void> {
  if (process.env.NODE_ENV === "production") return;
  const ms = Number(process.env.PIPELINE_MOVE_DELAY_MS || "");
  if (!Number.isFinite(ms) || ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, Math.min(ms, 20_000)));
}
