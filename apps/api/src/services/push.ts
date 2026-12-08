import { jobAssigneeIds } from "./assignees";
/**
 * HCP gap 7: push notifications to the team (never to customers).
 * The 60-second sweep watches for changes and writes one row per person per event in push_log
 * (that row is also the phone's "Alerts" list). Real device delivery through Expo only happens when
 * PUSH_MODE=expo on a non-demo install; otherwise rows are "logged" and nothing leaves the server.
 */
import { canDispatch, formatDateInZone, formatTimeInZone } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import type { AppDeps, SessionUser } from "./types";

export type PushKind = "job_assigned" | "job_rescheduled" | "job_soon" | "estimate_approved" | "payment_received" | "customer_message";
const HOUR = 3_600_000;

function zoneOf(db: DB, companyId: string): string {
  const row = one<{ timezone: string | null }>(db, `SELECT timezone FROM companies WHERE id = ?`, companyId);
  const conn = one<{ timezone: string | null }>(db, `SELECT timezone FROM ghl_connections WHERE company_id = ?`, companyId);
  return conn?.timezone || row?.timezone || "America/Chicago";
}

export function pushDeliveryMode(): "expo" | "log" {
  if (process.env.NODE_ENV === "test" || process.env.PUSH_MODE !== "expo") return "log";
  // Demo: only when PUSH_DEMO_INTERNAL=1 too (TestFlight "SPL Internal" phones signed in to the demo). Never customers: alerts go to team users only.
  if (process.env.DEMO_MODE === "1") return process.env.PUSH_DEMO_INTERNAL === "1" ? "expo" : "log";
  return "expo";
}

/* ---------------- device tokens ---------------- */

const TOKEN_RE = /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,200}\]$/;

export function registerPushToken(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!TOKEN_RE.test(token)) throw new ApiError(400, "BAD_TOKEN", "That isn't an Expo push token.");
  const platform = input.platform === "ios" || input.platform === "android" ? input.platform : null;
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO push_tokens (token, company_id, user_id, platform, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET company_id = excluded.company_id, user_id = excluded.user_id, platform = excluded.platform, updated_at = excluded.updated_at`,
    token,
    user.companyId,
    user.id,
    platform,
    now,
    now,
  );
  return { ok: true };
}

export function unregisterPushToken(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (token) run(deps.db, `DELETE FROM push_tokens WHERE token = ? AND user_id = ?`, token, user.id);
  else run(deps.db, `DELETE FROM push_tokens WHERE user_id = ?`, user.id);
  return { ok: true };
}

/* ---------------- alerts list ---------------- */

export function myAlerts(db: DB, user: SessionUser) {
  const rows = many<{ id: string; kind: PushKind; ref_id: string | null; title: string; body: string; status: string; created_at: string; read_at: string | null }>(
    db,
    `SELECT id, kind, ref_id, title, body, status, created_at, read_at FROM push_log WHERE user_id = ? AND company_id = ? AND kind != 'customer_message' ORDER BY created_at DESC LIMIT 60`,
    user.id,
    user.companyId,
  );
  // Customer texts have their own Inbox badge, so they don't also count as Alerts.
  return {
    alerts: rows.map((row) => ({ id: row.id, kind: row.kind, refId: row.ref_id?.split("@")[0] ?? null, title: row.title, body: row.body, createdAt: row.created_at, read: Boolean(row.read_at) })),
    unread: rows.filter((row) => !row.read_at).length,
    devices: one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM push_tokens WHERE user_id = ?`, user.id)?.n ?? 0,
    delivery: pushDeliveryMode(),
  };
}

export function markAlertsRead(deps: AppDeps, user: SessionUser) {
  run(deps.db, `UPDATE push_log SET read_at = ? WHERE user_id = ? AND read_at IS NULL`, deps.now().toISOString(), user.id);
  return { ok: true };
}

/* ---------------- sending ---------------- */

async function deliver(deps: AppDeps, logId: string, userId: string, title: string, body: string, data: Record<string, string>) {
  const tokens = many<{ token: string }>(deps.db, `SELECT token FROM push_tokens WHERE user_id = ?`, userId).map((row) => row.token);
  if (pushDeliveryMode() !== "expo" || !tokens.length) {
    run(deps.db, `UPDATE push_log SET status = ?, detail = ? WHERE id = ?`, "logged", tokens.length ? "Delivery is off on this install." : "No device registered.", logId);
    return;
  }
  try {
    const response = await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(tokens.map((to) => ({ to, title, body, data, sound: "default" }))),
    });
    run(deps.db, `UPDATE push_log SET status = ?, detail = ? WHERE id = ?`, response.ok ? "sent" : "failed", response.ok ? null : `Expo ${response.status}`, logId);
  } catch (error) {
    run(deps.db, `UPDATE push_log SET status = 'failed', detail = ? WHERE id = ?`, error instanceof Error ? error.message.slice(0, 200) : "send failed", logId);
  }
}

/** One alert per person per event (the unique index makes repeats a no-op). */
export async function notifyUsers(deps: AppDeps, input: { companyId: string; userIds: string[]; kind: PushKind; refId: string; title: string; body: string; data?: Record<string, string> }): Promise<number> {
  let made = 0;
  for (const userId of [...new Set(input.userIds)]) {
    const logId = id("psh");
    const before = one<{ id: string }>(deps.db, `SELECT id FROM push_log WHERE user_id = ? AND kind = ? AND ref_id = ?`, userId, input.kind, input.refId);
    if (before) continue;
    run(
      deps.db,
      `INSERT INTO push_log (id, company_id, user_id, kind, ref_id, title, body, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?)`,
      logId,
      input.companyId,
      userId,
      input.kind,
      input.refId,
      input.title,
      input.body,
      deps.now().toISOString(),
    );
    made += 1;
    await deliver(deps, logId, userId, input.title, input.body, { kind: input.kind, refId: input.refId.split("@")[0], ...(input.data ?? {}) });
  }
  return made;
}

/* ---------------- the watcher ---------------- */

type JobRow = { id: string; number: string; title: string | null; status: string; scheduled_start: string | null; assignee_user_id: string | null; crew_id: string | null; first_name: string | null; last_name: string | null };

function recipients(db: DB, job: JobRow): string[] {
  const ids = new Set<string>();
  if (job.assignee_user_id) ids.add(job.assignee_user_id);
  for (const personId of jobAssigneeIds(db, job.id)) ids.add(personId);
  if (job.crew_id) for (const row of many<{ user_id: string }>(db, `SELECT m.user_id FROM crew_members m JOIN users u ON u.id = m.user_id WHERE m.crew_id = ? AND u.active = 1`, job.crew_id)) ids.add(row.user_id);
  return [...ids].sort();
}

function officeUsers(db: DB, companyId: string): { id: string; role: string }[] {
  return many<{ id: string; role: string }>(db, `SELECT id, role FROM users WHERE company_id = ? AND active = 1`, companyId).filter((row) => canDispatch(row.role as never));
}

export async function runPushWatch(deps: AppDeps, companyId: string): Promise<number> {
  const db = deps.db;
  const now = deps.now();
  const tz = zoneOf(db, companyId);
  const watch = one<{ since: string }>(db, `SELECT since FROM push_watch WHERE company_id = ?`, companyId);
  const first = !watch;
  if (first) run(db, `INSERT INTO push_watch (company_id, since) VALUES (?, ?)`, companyId, now.toISOString());
  const since = watch?.since ?? now.toISOString();
  let made = 0;

  const jobs = many<JobRow>(
    db,
    `SELECT j.id, j.number, j.title, j.status, j.scheduled_start, j.assignee_user_id, j.crew_id, c.first_name, c.last_name
       FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.company_id = ? AND j.status NOT IN ('complete', 'canceled', 'cancelled')`,
    companyId,
  );
  for (const job of jobs) {
    const people = recipients(db, job);
    const state = one<{ recipients: string; start: string | null }>(db, `SELECT recipients, start FROM push_job_state WHERE job_id = ?`, job.id);
    const who = `${job.first_name ?? ""} ${job.last_name ?? ""}`.trim() || job.title || "Customer";
    const when = job.scheduled_start ? `${formatDateInZone(new Date(job.scheduled_start), tz)} ${formatTimeInZone(new Date(job.scheduled_start), tz)}` : "not scheduled yet";
    if (!first && state) {
      const before = new Set(JSON.parse(state.recipients) as string[]);
      const added = people.filter((userId) => !before.has(userId));
      if (added.length) made += await notifyUsers(deps, { companyId, userIds: added, kind: "job_assigned", refId: `${job.id}@${now.toISOString()}`, title: `New job: ${job.number}`, body: `${who} · ${when}` });
      const kept = people.filter((userId) => before.has(userId));
      if (kept.length && (state.start ?? null) !== (job.scheduled_start ?? null) && job.scheduled_start) {
        made += await notifyUsers(deps, { companyId, userIds: kept, kind: "job_rescheduled", refId: `${job.id}@${job.scheduled_start}`, title: `Job moved: ${job.number}`, body: `${who} · now ${when}` });
      }
    } else if (!first && !state && people.length) {
      made += await notifyUsers(deps, { companyId, userIds: people, kind: "job_assigned", refId: `${job.id}@${now.toISOString()}`, title: `New job: ${job.number}`, body: `${who} · ${when}` });
    }
    run(
      db,
      `INSERT INTO push_job_state (job_id, company_id, recipients, start) VALUES (?, ?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET recipients = excluded.recipients, start = excluded.start`,
      job.id,
      companyId,
      JSON.stringify(people),
      job.scheduled_start,
    );
    // An hour before the start (once per start time).
    if (job.scheduled_start && people.length) {
      const until = new Date(job.scheduled_start).getTime() - now.getTime();
      if (until > 0 && until <= HOUR) {
        made += await notifyUsers(deps, { companyId, userIds: people, kind: "job_soon", refId: `${job.id}@${job.scheduled_start}`, title: `Starts at ${formatTimeInZone(new Date(job.scheduled_start), tz)}: ${job.number}`, body: `${who}. Tap for the address and notes.` });
      }
    }
  }

  if (!first) {
    const office = officeUsers(db, companyId);
    const approved = many<{ id: string; number: string; assignee_user_id: string | null; first_name: string | null; last_name: string | null }>(
      db,
      `SELECT e.id, e.number, e.assignee_user_id, c.first_name, c.last_name FROM estimates e JOIN customers c ON c.id = e.customer_id
        WHERE e.company_id = ? AND e.status = 'customer_approved' AND e.updated_at > ?`,
      companyId,
      since,
    );
    for (const estimate of approved) {
      const who = `${estimate.first_name ?? ""} ${estimate.last_name ?? ""}`.trim() || "The customer";
      made += await notifyUsers(deps, {
        companyId,
        userIds: [...office.map((row) => row.id), ...(estimate.assignee_user_id ? [estimate.assignee_user_id] : [])],
        kind: "estimate_approved",
        refId: estimate.id,
        title: `Estimate approved: ${estimate.number}`,
        body: `${who} approved the estimate. Time to get it on the schedule.`,
      });
    }
    const payments = many<{ id: string; amount: number; recorded_by: string | null; purpose: string; payer_name: string | null }>(
      db,
      `SELECT id, amount, recorded_by, purpose, payer_name FROM payments WHERE company_id = ? AND status = 'succeeded' AND created_at > ?`,
      companyId,
      since,
    );
    for (const payment of payments) {
      const people = office.filter((row) => row.id !== payment.recorded_by);
      for (const person of people) {
        const amount = person.role === "owner" ? ` $${payment.amount.toFixed(2)}` : "";
        made += await notifyUsers(deps, {
          companyId,
          userIds: [person.id],
          kind: "payment_received",
          refId: payment.id,
          title: `Payment received${amount}`,
          body: `${payment.payer_name || "A customer"} paid ${payment.purpose === "deposit" ? "a deposit" : "an invoice"}.`,
        });
      }
    }
  }
  return made;
}
