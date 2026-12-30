import { isPublicDemoCompany } from "../publicDemoIds";
import { jobAssigneeIds } from "./assignees";
/**
 * HCP gap 7: push notifications to the team (never to customers).
 * The 60-second sweep watches for changes and writes one row per person per event in push_log
 * (that row is also the phone's "Alerts" list). Real device delivery through Expo only happens when
 * PUSH_MODE=expo on a non-demo install; otherwise rows are "logged" and nothing leaves the server.
 */
import { canDispatch, coversDate, dateKeyInZone, formatDateInZone, formatTimeInZone, zonedParts } from "@serviceprolink/shared";
import { alertTypesFor, companyZone, deviceTokens, loadPrefs, pushAllowed, savePrefs } from "./pushPrefs";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import type { AppDeps, SessionUser } from "./types";

export type PushKind = "job_assigned" | "job_rescheduled" | "job_soon" | "estimate_approved" | "payment_received" | "customer_message" | "new_lead" | "lead_ready" | "customer_email" | "job_canceled" | "estimate_declined" | "crew_clock" | "daily_summary" | "task_assigned" | "task_due" | "team_message" | "delivery_failed" | "lightning_stop_work" | "lightning_all_clear" | "test";
const HOUR = 3_600_000;

function zoneOf(db: DB, companyId: string): string {
  const row = one<{ timezone: string | null }>(db, `SELECT timezone FROM companies WHERE id = ?`, companyId);
  const conn = one<{ timezone: string | null }>(db, `SELECT timezone FROM ghl_connections WHERE company_id = ?`, companyId);
  return conn?.timezone || row?.timezone || "America/Chicago";
}

type PushFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<Response>;
let testTransport: PushFetch | null = null;
/** Tests only: a fake Expo push service. With it set, tests follow the same PUSH_MODE / DEMO_MODE rules as a real install. */
export function setPushTestTransport(impl: PushFetch | null): void {
  testTransport = impl;
}

export function pushDeliveryMode(): "expo" | "log" {
  if ((process.env.NODE_ENV === "test" && !testTransport) || process.env.PUSH_MODE !== "expo") return "log";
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
  if (token) run(deps.db, `DELETE FROM push_tokens WHERE token = ? AND user_id = ? AND company_id = ?`, token, user.id, user.companyId);
  else run(deps.db, `DELETE FROM push_tokens WHERE user_id = ? AND company_id = ?`, user.id, user.companyId);
  return { ok: true };
}

/* ---------------- alerts list ---------------- */

export function myAlerts(db: DB, user: SessionUser) {
  const rows = many<{ id: string; kind: PushKind; ref_id: string | null; title: string; body: string; status: string; created_at: string; read_at: string | null }>(
    db,
    `SELECT id, kind, ref_id, title, body, status, created_at, read_at FROM push_log WHERE user_id = ? AND company_id = ? ORDER BY created_at DESC LIMIT 60`,
    user.id,
    user.companyId,
  );
  return {
    alerts: rows.map((row) => ({ id: row.id, kind: row.kind, refId: row.ref_id?.split("@")[0] ?? null, title: row.title, body: row.body, createdAt: row.created_at, read: Boolean(row.read_at), status: row.status })),
    unread: rows.filter((row) => !row.read_at).length,
    devices: one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM push_tokens WHERE user_id = ?`, user.id)?.n ?? 0,
    delivery: pushDeliveryMode(),
  };
}

export function markAlertsRead(deps: AppDeps, user: SessionUser) {
  run(deps.db, `UPDATE push_log SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND company_id = ?`, deps.now().toISOString(), user.id, user.companyId);
  return { ok: true };
}

/* ---------------- sending ---------------- */

async function deliver(deps: AppDeps, logId: string, userId: string, title: string, body: string, data: Record<string, string>, kind = "") {
  const tokens = deviceTokens(deps.db, userId);
  const owner = one<{ company_id: string }>(deps.db, `SELECT company_id FROM push_log WHERE id = ?`, logId);
  // Public demo company (GB-118): alerts show in the app's bell only; nothing goes to a phone.
  if (isPublicDemoCompany(owner?.company_id)) {
    run(deps.db, `UPDATE push_log SET status = ?, detail = ? WHERE id = ?`, "logged", "Public demo: push alerts are off.", logId);
    return;
  }
  const allowed = pushAllowed(deps.db, userId, owner?.company_id ?? "", kind, deps.now());
  if (!allowed.ok) {
    run(deps.db, `UPDATE push_log SET status = ?, detail = ? WHERE id = ?`, "muted", allowed.why, logId);
    return;
  }
  if (pushDeliveryMode() !== "expo" || !tokens.length) {
    run(deps.db, `UPDATE push_log SET status = ?, detail = ? WHERE id = ?`, "logged", tokens.length ? "Delivery is off on this install." : "No device registered.", logId);
    return;
  }
  try {
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
    // Only needed if "Enhanced push security" is turned on for the Expo project.
    const accessToken = process.env.EXPO_PUSH_ACCESS_TOKEN?.trim();
    if (accessToken) headers.authorization = `Bearer ${accessToken}`;
    const send = testTransport ?? ((url: string, init: Parameters<PushFetch>[1]) => fetch(url, init));
    const lightning = kind === "lightning_stop_work" || kind === "lightning_all_clear";
    const response = await send("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers,
      // High priority + sound so Expo / FCM / APNs can wake a closed phone. Lightning uses the high-importance Android channel.
      body: JSON.stringify(tokens.map((to) => ({
        to,
        title,
        body,
        data,
        sound: "default",
        priority: "high",
        channelId: lightning ? "spl-lightning" : "spl-field",
        ...(lightning ? { interruptionLevel: "time-sensitive" } : {}),
      }))),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      run(deps.db, `UPDATE push_log SET status = 'failed', detail = ? WHERE id = ?`, `Expo ${response.status}`, logId);
      return;
    }
    // Expo answers 200 even when every phone was refused; the real result is one ticket per token, in order.
    // (Missing FCM/APNs credentials show up here as InvalidCredentials, an uninstalled app as DeviceNotRegistered.)
    const payload = (await response.json().catch(() => ({}))) as { data?: { status?: string; message?: string; details?: { error?: string } }[] };
    const tickets = Array.isArray(payload.data) ? payload.data : [];
    const delivered = tickets.filter((ticket) => ticket?.status === "ok").length;
    tickets.forEach((ticket, index) => {
      if (ticket?.status === "error" && ticket.details?.error === "DeviceNotRegistered" && tokens[index]) run(deps.db, `DELETE FROM push_tokens WHERE token = ?`, tokens[index]);
    });
    const errors = [...new Set(tickets.filter((ticket) => ticket?.status === "error").map((ticket) => ticket.details?.error || ticket.message || "error"))];
    if (delivered > 0 || !tickets.length) run(deps.db, `UPDATE push_log SET status = 'sent', detail = ? WHERE id = ?`, errors.length ? `Some phones refused: ${errors.join(", ")}`.slice(0, 200) : null, logId);
    else run(deps.db, `UPDATE push_log SET status = 'failed', detail = ? WHERE id = ?`, `Expo refused: ${errors.join(", ")}`.slice(0, 200), logId);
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
    await deliver(deps, logId, userId, input.title, input.body, { kind: input.kind, refId: input.refId.split("@")[0], ...(input.data ?? {}) }, input.kind);
  }
  return made;
}

/* ---------------- the watcher ---------------- */

type JobRow = { id: string; number: string; title: string | null; status: string; scheduled_start: string | null; assignee_user_id: string | null; crew_id: string | null; source: string | null; imported: number; first_name: string | null; last_name: string | null };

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
  startLeadWatch(db, companyId, now.toISOString());
  const since = watch?.since ?? now.toISOString();
  let made = 0;

  const jobs = many<JobRow>(
    db,
    `SELECT j.id, j.number, j.title, j.status, j.scheduled_start, j.assignee_user_id, j.crew_id, j.source, c.first_name, c.last_name,
              EXISTS (SELECT 1 FROM import_links l WHERE l.company_id = j.company_id AND l.entity = 'job' AND l.app_id = j.id) AS imported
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
    // Jobs brought over by the data importer never get the "starts soon" alert.
    const importedJob = job.source === "hcp_import" || Boolean(job.imported);
    if (job.scheduled_start && people.length && !importedJob) {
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
        WHERE e.company_id = ? AND e.status = 'customer_approved' AND e.updated_at > ?
          AND NOT EXISTS (SELECT 1 FROM import_links l WHERE l.company_id = e.company_id AND l.entity = 'estimate' AND l.app_id = e.id)`,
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
      `SELECT id, amount, recorded_by, purpose, payer_name FROM payments WHERE company_id = ? AND status = 'succeeded' AND amount > 0 AND created_at > ? AND COALESCE(provider, '') != 'hcp_import'`,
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
  made += await watchNewLeads(deps, companyId);
  if (!first) {
    made += await watchDeclinedEstimates(deps, companyId, since);
    made += await watchCanceledJobs(deps, companyId, since);
    made += await watchCrewClock(deps, companyId, since);
  }
  made += await dailySummary(deps, companyId, tz, now);
  return made;
}

/* ---------------- Dec 9 2026: more alert types ---------------- */

type LeadCursor = { created_at: string; lead_id: string };
type WatchedLead = { id: string; number: string; first_name: string; last_name: string; source: string | null; created_at: string };
const leadWatchRuns = new WeakMap<DB, Map<string, Promise<number>>>();

/** Called before the server accepts requests. Existing cursors survive restarts; old leads are never backfilled. */
export function initializeLeadWatches(db: DB, now: Date): number {
  const companies = many<{ id: string }>(db, `SELECT c.id FROM companies c WHERE NOT EXISTS (SELECT 1 FROM push_lead_watch w WHERE w.company_id = c.id)`);
  for (const company of companies) startLeadWatch(db, company.id, now.toISOString());
  return companies.length;
}

function startLeadWatch(db: DB, companyId: string, now: string): void {
  if (one(db, `SELECT company_id FROM push_lead_watch WHERE company_id = ?`, companyId)) return;
  // If a lead already exists at or after this instant, start after that lead too.
  const latest = one<LeadCursor>(db, `SELECT created_at, id AS lead_id FROM leads WHERE company_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`, companyId);
  const cursor = latest && latest.created_at >= now ? latest : { created_at: now, lead_id: "" };
  run(db, `INSERT OR IGNORE INTO push_lead_watch (company_id, created_at, lead_id) VALUES (?, ?, ?)`, companyId, cursor.created_at, cursor.lead_id);
}

function watchNewLeads(deps: AppDeps, companyId: string): Promise<number> {
  let runs = leadWatchRuns.get(deps.db);
  if (!runs) {
    runs = new Map();
    leadWatchRuns.set(deps.db, runs);
  }
  const previous = runs.get(companyId);
  const task = (previous ? previous.catch(() => 0) : Promise.resolve(0)).then(() => processNewLeads(deps, companyId));
  runs.set(companyId, task);
  const current = runs;
  void task.finally(() => {
    if (current.get(companyId) === task) current.delete(companyId);
  }).catch(() => undefined);
  return task;
}

async function processNewLeads(deps: AppDeps, companyId: string): Promise<number> {
  const db = deps.db;
  let cursor = one<LeadCursor>(db, `SELECT created_at, lead_id FROM push_lead_watch WHERE company_id = ?`, companyId);
  if (!cursor) {
    startLeadWatch(db, companyId, deps.now().toISOString());
    return 0;
  }
  // Stop at the newest lead present now; anything arriving later is picked up by the next sweep.
  const end = one<LeadCursor>(db, `SELECT created_at, id AS lead_id FROM leads WHERE company_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`, companyId);
  if (!end) return 0;
  let made = 0;
  for (;;) {
    const leads: WatchedLead[] = many<WatchedLead>(
      db,
      `SELECT id, number, first_name, last_name, source, created_at FROM leads
       WHERE company_id = ?
         AND (created_at > ? OR (created_at = ? AND id > ?))
         AND (created_at < ? OR (created_at = ? AND id <= ?))
       ORDER BY created_at, id LIMIT 50`,
      companyId,
      cursor.created_at, cursor.created_at, cursor.lead_id,
      end.created_at, end.created_at, end.lead_id,
    );
    if (!leads.length) break;
    for (const lead of leads) {
      const office = officeUsers(db, companyId).map((row) => row.id);
      if (office.length) {
        const name = [lead.first_name ?? "", lead.last_name ?? ""].join(" ").trim() || "New lead";
        // Same ref id as direct intake alerts; notifyUsers and the unique index dedupe per person.
        made += await notifyUsers(deps, { companyId, userIds: office, kind: "new_lead", refId: lead.id, title: `New lead: ${name}`, body: `${lead.number}${lead.source ? " · from " + lead.source : ""}` });
      }
      cursor = { created_at: lead.created_at, lead_id: lead.id };
      run(db, `UPDATE push_lead_watch SET created_at = ?, lead_id = ? WHERE company_id = ?`, cursor.created_at, cursor.lead_id, companyId);
    }
  }
  return made;
}

async function watchDeclinedEstimates(deps: AppDeps, companyId: string, since: string): Promise<number> {
  const office = officeUsers(deps.db, companyId).map((row) => row.id);
  const declined = many<{ id: string; number: string; assignee_user_id: string | null; first_name: string | null; last_name: string | null; reason: string | null }>(
    deps.db,
    `SELECT e.id, e.number, e.assignee_user_id, c.first_name, c.last_name, d.reason
       FROM estimate_declines d JOIN estimates e ON e.id = d.estimate_id JOIN customers c ON c.id = e.customer_id
      WHERE e.company_id = ? AND d.declined_at > ?`,
    companyId,
    since,
  );
  let made = 0;
  for (const estimate of declined) {
    const who = `${estimate.first_name ?? ""} ${estimate.last_name ?? ""}`.trim() || "The customer";
    made += await notifyUsers(deps, {
      companyId,
      userIds: [...office, ...(estimate.assignee_user_id ? [estimate.assignee_user_id] : [])],
      kind: "estimate_declined",
      refId: estimate.id,
      title: `Estimate declined: ${estimate.number}`,
      body: `${who} declined the estimate.${estimate.reason ? ` Reason: ${estimate.reason.slice(0, 140)}` : ""}`,
    });
  }
  return made;
}

/** A job moved to Recently deleted counts as canceled. The people who were on it come from the saved copy. */
async function watchCanceledJobs(deps: AppDeps, companyId: string, since: string): Promise<number> {
  const rows = many<{ id: string; record_id: string; label: string; payload_json: string | null }>(
    deps.db,
    `SELECT id, record_id, label, payload_json FROM trash WHERE company_id = ? AND kind = 'job' AND deleted_at > ? AND restored_at IS NULL`,
    companyId,
    since,
  );
  let made = 0;
  for (const row of rows) {
    const people = new Set<string>();
    try {
      const payload = JSON.parse(row.payload_json ?? "{}") as { rows?: { table: string; row: Record<string, unknown> }[]; links?: { table: string; row: Record<string, unknown> }[] };
      for (const item of [...(payload.rows ?? []), ...(payload.links ?? [])]) {
        if (item.table === "job_assignees" && typeof item.row.user_id === "string") people.add(item.row.user_id);
        if (item.table === "jobs" && typeof item.row.assignee_user_id === "string") people.add(item.row.assignee_user_id);
      }
    } catch {
      // No saved copy: only the office hears about it.
    }
    for (const person of officeUsers(deps.db, companyId)) people.add(person.id);
    made += await notifyUsers(deps, { companyId, userIds: [...people], kind: "job_canceled", refId: row.record_id, title: "Job canceled", body: row.label });
  }
  return made;
}

/** Office hears when crew clock in or out (not their own clock). */
async function watchCrewClock(deps: AppDeps, companyId: string, since: string): Promise<number> {
  const office = officeUsers(deps.db, companyId).map((row) => row.id);
  if (!office.length) return 0;
  const shifts = many<{ id: string; user_id: string; name: string; clock_in: string; clock_out: string | null; job_number: string | null }>(
    deps.db,
    `SELECT s.id, s.user_id, u.name, s.clock_in, s.clock_out, j.number AS job_number
       FROM time_shifts s JOIN users u ON u.id = s.user_id LEFT JOIN jobs j ON j.id = s.job_id
      WHERE s.company_id = ? AND (s.clock_in > ? OR s.clock_out > ?)`,
    companyId,
    since,
    since,
  );
  let made = 0;
  for (const shift of shifts) {
    const to = office.filter((personId) => personId !== shift.user_id);
    const job = shift.job_number ? ` · ${shift.job_number}` : "";
    if (shift.clock_in > since) made += await notifyUsers(deps, { companyId, userIds: to, kind: "crew_clock", refId: `${shift.id}:in`, title: `${shift.name} clocked in`, body: `Clocked in${job}.` });
    if (shift.clock_out && shift.clock_out > since) made += await notifyUsers(deps, { companyId, userIds: to, kind: "crew_clock", refId: `${shift.id}:out`, title: `${shift.name} clocked out`, body: `Clocked out${job}.` });
  }
  return made;
}

const SUMMARY_HOUR = 7;

/** One summary a day for the office, from 7 AM in the company's time zone (once per person per day). */
async function dailySummary(deps: AppDeps, companyId: string, tz: string, now: Date): Promise<number> {
  const parts = zonedParts(now, tz);
  if (parts.hour < SUMMARY_HOUR || parts.hour >= SUMMARY_HOUR + 4) return 0;
  const today = dateKeyInZone(now, tz);
  const office = officeUsers(deps.db, companyId).map((row) => row.id);
  let made = 0;
  for (const personId of office) {
    const sent = one<{ summary_sent_on: string | null }>(deps.db, `SELECT summary_sent_on FROM push_prefs WHERE user_id = ?`, personId);
    if (sent?.summary_sent_on === today) continue;
    const jobs = many<{ id: string; scheduled_start: string | null; scheduled_end: string | null }>(deps.db, `SELECT id, scheduled_start, scheduled_end FROM jobs WHERE company_id = ? AND scheduled_start IS NOT NULL AND status NOT IN ('complete', 'canceled')`, companyId)
      .filter((job) => coversDate(job.scheduled_start, job.scheduled_end, today, tz));
    const estimates = many<{ id: string; scheduled_start: string | null }>(deps.db, `SELECT id, scheduled_start FROM estimates WHERE company_id = ? AND scheduled_start IS NOT NULL`, companyId)
      .filter((estimate) => coversDate(estimate.scheduled_start, null, today, tz));
    const first = jobs.map((job) => job.scheduled_start as string).sort()[0];
    const body = `${jobs.length} job${jobs.length === 1 ? "" : "s"} and ${estimates.length} estimate visit${estimates.length === 1 ? "" : "s"} today${first ? `. First job at ${formatTimeInZone(new Date(first), tz)}` : ""}.`;
    made += await notifyUsers(deps, { companyId, userIds: [personId], kind: "daily_summary", refId: today, title: "Today's schedule", body });
    deps.db.prepare(`INSERT INTO push_prefs (user_id, company_id, summary_sent_on, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET summary_sent_on = excluded.summary_sent_on`).run(personId, companyId, today, now.toISOString());
  }
  return made;
}

/* ---------------- notification settings (Dec 9 2026) ---------------- */

/** GET /push/settings: this person's alert types (role-aware), quiet hours, and their phones. */
export function pushSettings(db: DB, user: SessionUser) {
  const prefs = loadPrefs(db, user.id);
  const devices = many<{ token: string; platform: string | null; enabled: number }>(db, `SELECT token, platform, enabled FROM push_tokens WHERE user_id = ?`, user.id);
  return {
    types: alertTypesFor(user).map((item) => ({ key: item.key, label: item.label, sub: item.sub, enabled: prefs.types[item.key] !== false })),
    quiet: prefs.quiet,
    timezone: companyZone(db, user.companyId),
    devices: devices.map((row) => ({ platform: row.platform, enabled: row.enabled === 1 })),
    delivery: pushDeliveryMode(),
    demo: process.env.DEMO_MODE === "1",
  };
}

export function savePushSettings(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  savePrefs(deps.db, user, input, deps.now());
  return pushSettings(deps.db, user);
}

/** Per-phone "Push on this phone": turns delivery to this one device on or off without unregistering it. */
export function setDevicePush(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  const token = typeof input.token === "string" ? input.token.trim() : "";
  const enabled = input.enabled !== false;
  if (token) run(deps.db, `UPDATE push_tokens SET enabled = ?, updated_at = ? WHERE token = ? AND user_id = ? AND company_id = ?`, enabled ? 1 : 0, deps.now().toISOString(), token, user.id, user.companyId);
  else run(deps.db, `UPDATE push_tokens SET enabled = ?, updated_at = ? WHERE user_id = ? AND company_id = ?`, enabled ? 1 : 0, deps.now().toISOString(), user.id, user.companyId);
  return pushSettings(deps.db, user);
}

/** "Send test alert": one push to this person's phones (demo: real push only to the demo-internal phones when that switch is on). */
export async function sendTestPush(deps: AppDeps, user: SessionUser) {
  const tokens = deviceTokens(deps.db, user.id);
  const logId = id("psh");
  run(
    deps.db,
    `INSERT INTO push_log (id, company_id, user_id, kind, ref_id, title, body, status, created_at) VALUES (?, ?, ?, 'test', ?, ?, ?, 'queued', ?)`,
    logId,
    user.companyId,
    user.id,
    `test@${deps.now().toISOString()}@${logId}`, // unique per tap (two taps in the same millisecond used to 500 on the unique index)
    "SPL Field test",
    "Notifications are working on this phone.",
    deps.now().toISOString(),
  );
  await deliver(deps, logId, user.id, "SPL Field test", "Notifications are working on this phone.", { kind: "test" }, "test");
  const row = one<{ status: string; detail: string | null }>(deps.db, `SELECT status, detail FROM push_log WHERE id = ?`, logId);
  const demo = process.env.DEMO_MODE === "1";
  const message =
    !tokens.length ? "No phone is registered for notifications yet. Turn on Push on this phone first."
      : row?.status === "sent" ? "Test alert sent to this phone."
      : row?.status === "failed" ? `The test alert couldn't be delivered${row.detail ? ` (${row.detail})` : ""}.`
      : demo ? "Test alert saved in your alerts below. Phone delivery is off for this demo install." : "Test alert saved in your alerts below. Phone delivery is off on this install.";
  return { status: row?.status ?? "logged", message, devices: tokens.length };
}
