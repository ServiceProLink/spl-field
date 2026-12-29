/**
 * Notification settings (Dec 9 2026): each person chooses which team alerts reach their phone, and optional quiet hours.
 * The push sender (push.ts) checks these before it delivers. The alert is still written to the person's Alerts list, so
 * turning a type off only stops the phone notification.
 */
import { canDispatch, zonedParts } from "@serviceprolink/shared";
import { many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import type { SessionUser } from "./types";

export type AlertTypeKey =
  | "customer_message"
  | "new_lead"
  | "lead_ready"
  | "customer_email"
  | "job_assigned"
  | "job_rescheduled"
  | "job_canceled"
  | "job_soon"
  | "estimate_approved"
  | "estimate_declined"
  | "payment_received"
  | "crew_clock"
  | "daily_summary"
  | "task_assigned"
  | "task_due"
  | "team_message"
  | "delivery_failed"
  | "lightning_stop_work"
  | "lightning_all_clear";

type Audience = "all" | "office";
export const ALERT_TYPES: { key: AlertTypeKey; label: string; sub: string; audience: Audience }[] = [
  { key: "customer_message", label: "New customer text", sub: "A customer texts back in the Inbox", audience: "all" },
  { key: "new_lead", label: "New lead", sub: "A new lead lands in the pipeline", audience: "office" },
  { key: "lead_ready", label: "Lead ready to book", sub: "A lead that was missing info now has everything", audience: "office" },
  { key: "customer_email", label: "Customer email", sub: "An existing customer emails in (no new lead is made)", audience: "office" },
  { key: "job_assigned", label: "Job assigned to me", sub: "You're put on a job", audience: "all" },
  { key: "job_rescheduled", label: "Job rescheduled", sub: "A job you're on moves to a new time", audience: "all" },
  { key: "job_canceled", label: "Job canceled", sub: "A job you're on is deleted from the schedule", audience: "all" },
  { key: "job_soon", label: "Job starts within the hour", sub: "A reminder before a job you're on", audience: "all" },
  { key: "estimate_approved", label: "Estimate approved", sub: "A customer approves an estimate", audience: "office" },
  { key: "estimate_declined", label: "Estimate declined", sub: "A customer declines an estimate", audience: "office" },
  { key: "payment_received", label: "Payment received", sub: "A customer pays a deposit or invoice", audience: "office" },
  { key: "crew_clock", label: "Crew clock in and out", sub: "Someone on the crew clocks in or out", audience: "office" },
  { key: "daily_summary", label: "Daily schedule summary", sub: "One morning summary of today's jobs and estimates", audience: "office" },
  { key: "task_assigned", label: "Task assigned to me", sub: "Someone gives you a task", audience: "all" },
  { key: "task_due", label: "Task due today", sub: "A morning reminder for tasks due today", audience: "all" },
  { key: "team_message", label: "Team chat", sub: "A new message in team chat", audience: "all" },
  { key: "delivery_failed", label: "Text or email didn't go through", sub: "A customer text or email couldn't be delivered", audience: "office" },
  { key: "lightning_stop_work", label: "Lightning Stop Work", sub: "Lightning is within the safety radius of a job you're on", audience: "all" },
  { key: "lightning_all_clear", label: "Lightning all-clear", sub: "The all-clear countdown finished for a job you're on", audience: "all" },
];

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export type PushPrefs = {
  types: Record<AlertTypeKey, boolean>;
  quiet: { enabled: boolean; start: string; end: string };
};

function isOffice(user: { role: string }): boolean {
  return canDispatch(user.role as never);
}

export function alertTypesFor(user: { role: string }) {
  return ALERT_TYPES.filter((item) => item.audience === "all" || isOffice(user));
}

type Row = { prefs_json: string; quiet_enabled: number; quiet_start: string; quiet_end: string };

function rowFor(db: DB, userId: string): Row | undefined {
  return one<Row>(db, `SELECT prefs_json, quiet_enabled, quiet_start, quiet_end FROM push_prefs WHERE user_id = ?`, userId);
}

export function loadPrefs(db: DB, userId: string): PushPrefs {
  const row = rowFor(db, userId);
  let saved: Record<string, unknown> = {};
  try {
    saved = row ? (JSON.parse(row.prefs_json) as Record<string, unknown>) : {};
  } catch {
    saved = {};
  }
  const types = Object.fromEntries(ALERT_TYPES.map((item) => [item.key, saved[item.key] !== false])) as Record<AlertTypeKey, boolean>;
  return {
    types,
    quiet: { enabled: Boolean(row?.quiet_enabled), start: row?.quiet_start ?? "21:00", end: row?.quiet_end ?? "07:00" },
  };
}

export function savePrefs(db: DB, user: SessionUser, input: Record<string, unknown>, now: Date) {
  const current = loadPrefs(db, user.id);
  const allowed = new Set(alertTypesFor(user).map((item) => item.key));
  const types = { ...current.types };
  if (input.types && typeof input.types === "object") {
    for (const [key, value] of Object.entries(input.types as Record<string, unknown>)) {
      if (!allowed.has(key as AlertTypeKey)) continue;
      if (typeof value === "boolean") types[key as AlertTypeKey] = value;
    }
  }
  const quiet = { ...current.quiet };
  if (input.quiet && typeof input.quiet === "object") {
    const q = input.quiet as Record<string, unknown>;
    if (typeof q.enabled === "boolean") quiet.enabled = q.enabled;
    for (const field of ["start", "end"] as const) {
      if (q[field] !== undefined) {
        if (typeof q[field] !== "string" || !TIME_RE.test(q[field] as string)) throw new ApiError(400, "BAD_TIME", "Use a time like 21:00.");
        quiet[field] = q[field] as string;
      }
    }
  }
  run(
    db,
    `INSERT INTO push_prefs (user_id, company_id, prefs_json, quiet_enabled, quiet_start, quiet_end, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET prefs_json = excluded.prefs_json, quiet_enabled = excluded.quiet_enabled, quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, updated_at = excluded.updated_at`,
    user.id,
    user.companyId,
    JSON.stringify(types),
    quiet.enabled ? 1 : 0,
    quiet.start,
    quiet.end,
    now.toISOString(),
  );
  return loadPrefs(db, user.id);
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

/** Is `now` inside the quiet window in the company's time zone? A window like 21:00–07:00 crosses midnight. */
export function inQuietHours(quiet: PushPrefs["quiet"], now: Date, timeZone: string): boolean {
  if (!quiet.enabled) return false;
  const parts = zonedParts(now, timeZone);
  const at = parts.hour * 60 + parts.minute;
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  if (start === end) return false;
  return start < end ? at >= start && at < end : at >= start || at < end;
}

export function companyZone(db: DB, companyId: string): string {
  const row = one<{ timezone: string | null }>(db, `SELECT timezone FROM companies WHERE id = ?`, companyId);
  return row?.timezone || "America/Chicago";
}

const LIGHTNING_SAFETY_KINDS = new Set(["lightning_stop_work", "lightning_all_clear"]);

/** Should this alert be pushed to this person's phone? (Test alerts always go.) */
export function pushAllowed(db: DB, userId: string, companyId: string, kind: string, now: Date): { ok: boolean; why: string | null } {
  if (kind === "test") return { ok: true, why: null };
  const prefs = loadPrefs(db, userId);
  if (ALERT_TYPES.some((item) => item.key === kind) && prefs.types[kind as AlertTypeKey] === false) return { ok: false, why: "Turned off in notification settings." };
  // Lightning Stop Work / all-clear still reach a closed phone during quiet hours. The type switch can still mute them.
  if (!LIGHTNING_SAFETY_KINDS.has(kind) && inQuietHours(prefs.quiet, now, companyZone(db, companyId))) return { ok: false, why: "Quiet hours." };
  return { ok: true, why: null };
}

export function deviceTokens(db: DB, userId: string): string[] {
  return many<{ token: string }>(db, `SELECT token FROM push_tokens WHERE user_id = ? AND enabled = 1`, userId).map((row) => row.token);
}
