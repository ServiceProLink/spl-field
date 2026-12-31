import { phoneOptedOut, syncCustomerSmsOptOut } from "../smsOptOut";
import { userOnJob } from "./assignees";
import { companyAccess } from "./platform";
import { addDaysKey, canDispatch, dateKeyInZone, formatDateInZone, formatTimeInZone, isWithinSendWindow, SMS_OPT_OUT_FOOTER, zonedParts, zonedTimeToUtc } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { isDemoMode } from "../demo";
import { ghlDelivery, withStopFooter } from "./compliance";
import { withFirstSmsNotice } from "./smsNotice";
import { ApiError } from "./errors";
import { ghlFor } from "./ghlConnect";
import { markEnRoute } from "./jobs";
import { sendJobMessage } from "./messages";
import { recordCustomerSend } from "./office";
import { logSync } from "./stageSync";
import type { AppDeps, JobRow, SessionUser } from "./types";
import { featureOn } from "./features";
import { startTracking, trackingLinkForMessage } from "./liveTrack";

/**
 * Appointment reminders (automatic) and "On my way" (button).
 * - estimate_reminder: the day before an estimate visit (default 5:00 PM, company time).
 * - job_reminder: the day before a job (default 5:00 PM).
 * - job_day_of: the morning of a job (default 7:00 AM).
 * Texts go through the app's existing GoHighLevel path (same checks as every other customer text:
 * opt-out, mobile only, GHL contact, outbound switch, per-company direct send). Each reminder is
 * claimed once per appointment day and channel in appointment_reminders, so a reminder is never sent twice.
 */
export const REMINDER_KEYS = ["estimate_reminder", "job_reminder", "job_day_of"] as const;
export type ReminderKey = (typeof REMINDER_KEYS)[number];
type Kind = "estimate" | "job";

export const REMINDER_META: Record<ReminderKey, { kind: Kind; daysBefore: number; defaultTime: string; label: string }> = {
  estimate_reminder: { kind: "estimate", daysBefore: 1, defaultTime: "17:00", label: "Estimate, day before" },
  job_reminder: { kind: "job", daysBefore: 1, defaultTime: "17:00", label: "Job, day before" },
  job_day_of: { kind: "job", daysBefore: 0, defaultTime: "07:00", label: "Job, morning of" },
};

type NotificationRow = { key: string; channel: string; enabled: number; subject: string | null; body: string; config_json: string | null };

type Appointment = {
  kind: Kind;
  id: string;
  number: string;
  companyId: string;
  customerId: string;
  start: string;
  end: string | null;
  address: string;
  status: string;
  assigneeUserId: string | null;
  crewId: string | null;
};

type CustomerInfo = { id: string; first_name: string; last_name: string; phone: string | null; email: string | null; ghl_contact_id: string | null; sms_opted_out: number; phone_type: string | null; updates_enabled?: number | null };

export type ReminderSweep = { sent: number; skipped: number; checked: number };

function companyTimezone(db: DB, companyId: string): string {
  const row = one<{ timezone: string | null }>(db, `SELECT timezone FROM companies WHERE id = ?`, companyId);
  const conn = one<{ timezone: string | null }>(db, `SELECT timezone FROM ghl_connections WHERE company_id = ?`, companyId);
  return conn?.timezone || row?.timezone || "America/Chicago";
}

function quietHours(db: DB, companyId: string): { start: number; end: number } {
  const conn = one<{ quiet_start_hour: number; quiet_end_hour: number }>(db, `SELECT quiet_start_hour, quiet_end_hour FROM ghl_connections WHERE company_id = ?`, companyId);
  return { start: conn?.quiet_start_hour ?? 7, end: conn?.quiet_end_hour ?? 20 };
}

function notification(db: DB, companyId: string, key: string, channel: "text" | "email"): NotificationRow | undefined {
  return one<NotificationRow>(db, `SELECT key, channel, enabled, subject, body, config_json FROM notification_settings WHERE company_id = ? AND key = ? AND channel = ?`, companyId, key, channel);
}

/** The send time for a reminder (HH:mm, company time). Read from the text row, then the email row, then the default. */
export function reminderTime(db: DB, companyId: string, key: ReminderKey): string {
  for (const channel of ["text", "email"] as const) {
    const row = notification(db, companyId, key, channel);
    if (!row?.config_json) continue;
    try {
      const value = (JSON.parse(row.config_json) as { sendLocalTime?: unknown }).sendLocalTime;
      if (typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return value;
    } catch {
      /* fall through */
    }
  }
  return REMINDER_META[key].defaultTime;
}

export type DueDecision = "due" | "waiting" | "missed" | "not_today";

/**
 * Pure timing rule. targetDay = appointment day minus daysBefore (company time).
 * Due from the send time until the end of the text window (quiet hours), and for a same-day
 * reminder only until the appointment starts.
 */
export function reminderDue(input: { now: Date; start: Date; timeZone: string; daysBefore: number; sendLocalTime: string; quietStartHour: number; quietEndHour: number }): DueDecision {
  const appointmentDay = dateKeyInZone(input.start, input.timeZone);
  const targetDay = addDaysKey(appointmentDay, -input.daysBefore);
  const today = dateKeyInZone(input.now, input.timeZone);
  if (today !== targetDay) return today < targetDay ? "not_today" : "missed";
  const [hour, minute] = input.sendLocalTime.split(":").map(Number);
  const parts = zonedParts(input.now, input.timeZone);
  const minutesNow = parts.hour * 60 + parts.minute;
  if (minutesNow < hour * 60 + minute) return "waiting";
  if (input.daysBefore === 0 && input.now.getTime() >= input.start.getTime()) return "missed";
  if (parts.hour < input.quietStartHour) return "waiting";
  if (!isWithinSendWindow(input.now, input.timeZone, input.quietStartHour, input.quietEndHour)) return "missed";
  return "due";
}

/** When a reminder for this appointment is planned to go (for the office preview). */
export function plannedSendAt(start: Date, timeZone: string, daysBefore: number, sendLocalTime: string, quietStartHour: number): Date {
  const day = addDaysKey(dateKeyInZone(start, timeZone), -daysBefore);
  const [year, month, date] = day.split("-").map(Number);
  const [hour, minute] = sendLocalTime.split(":").map(Number);
  const at = hour < quietStartHour ? { hour: quietStartHour, minute: 0 } : { hour, minute };
  return zonedTimeToUtc({ year, month, day: date, hour: at.hour, minute: at.minute, second: 0 }, timeZone);
}

function joinAddress(parts: (string | null | undefined)[]): string {
  const [street, city, state, zip] = parts.map((part) => (part ?? "").trim());
  const tail = [city, [state, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [street, tail].filter(Boolean).join(", ");
}

function loadAppointment(db: DB, kind: Kind, refId: string): Appointment | undefined {
  if (kind === "estimate") {
    const row = one<{ id: string; number: string; company_id: string; customer_id: string; scheduled_start: string | null; scheduled_end: string | null; status: string; assignee_user_id: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null }>(
      db,
      `SELECT e.id, e.number, e.company_id, e.customer_id, e.scheduled_start, e.scheduled_end, e.status, e.assignee_user_id, c.address1, c.city, c.state, c.postal_code
       FROM estimates e JOIN customers c ON c.id = e.customer_id WHERE e.id = ?`,
      refId,
    );
    if (!row) return undefined;
    return { kind, id: row.id, number: row.number, companyId: row.company_id, customerId: row.customer_id, start: row.scheduled_start ?? "", end: row.scheduled_end, address: joinAddress([row.address1, row.city, row.state, row.postal_code]), status: row.status, assigneeUserId: row.assignee_user_id, crewId: null };
  }
  const row = one<{ id: string; number: string; company_id: string; customer_id: string; scheduled_start: string | null; scheduled_end: string | null; status: string; assignee_user_id: string | null; crew_id: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null; c_address1: string | null; c_city: string | null; c_state: string | null; c_postal: string | null }>(
    db,
    `SELECT j.id, j.number, j.company_id, j.customer_id, j.scheduled_start, j.scheduled_end, j.status, j.assignee_user_id, j.crew_id, j.address1, j.city, j.state, j.postal_code,
            c.address1 AS c_address1, c.city AS c_city, c.state AS c_state, c.postal_code AS c_postal
     FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.id = ?`,
    refId,
  );
  if (!row) return undefined;
  const address = row.address1 ? joinAddress([row.address1, row.city, row.state, row.postal_code]) : joinAddress([row.c_address1, row.c_city, row.c_state, row.c_postal]);
  return { kind, id: row.id, number: row.number, companyId: row.company_id, customerId: row.customer_id, start: row.scheduled_start ?? "", end: row.scheduled_end, address, status: row.status, assigneeUserId: row.assignee_user_id, crewId: row.crew_id };
}

function firstName(name: string | null | undefined): string {
  return (name ?? "").trim().split(/\s+/)[0] ?? "";
}

/** Window text: "between 9:00 AM and 11:00 AM", or "at 9:00 AM" when there's no end time. */
export function arrivalWindow(start: Date, end: Date | null, timeZone: string): string {
  const from = formatTimeInZone(start, timeZone);
  if (!end || end.getTime() <= start.getTime()) return `at ${from}`;
  return `between ${from} and ${formatTimeInZone(end, timeZone)}`;
}

function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([^{}]+)\}/g, (_, name: string) => vars[name.trim()] ?? "");
}

function messageVars(db: DB, appt: Appointment, customer: CustomerInfo, techFirst: string) {
  const company = one<{ name: string; shop_phone: string | null }>(db, `SELECT name, shop_phone FROM companies WHERE id = ?`, appt.companyId);
  const timeZone = companyTimezone(db, appt.companyId);
  const start = appt.start ? new Date(appt.start) : null;
  const end = appt.end ? new Date(appt.end) : null;
  // Settings > Features "Arrival windows": a job's own window (e.g. 8-10 AM) replaces start/end in the text.
  const window = appt.kind === "job" && featureOn(db, appt.companyId, "arrival_windows")
    ? one<{ arrival_start: string | null; arrival_end: string | null }>(db, `SELECT arrival_start, arrival_end FROM jobs WHERE id = ?`, appt.id)
    : undefined;
  const windowText = window?.arrival_start && window.arrival_end ? arrivalWindow(new Date(window.arrival_start), new Date(window.arrival_end), timeZone) : null;
  return {
    "Customer First Name": customer.first_name?.trim() || "there",
    "Customer Display Name": `${customer.first_name ?? ""} ${customer.last_name ?? ""}`.trim(),
    "Company Name": company?.name ?? "your contractor",
    "Company Phone": company?.shop_phone ?? "",
    "Appointment Type": appt.kind === "estimate" ? "estimate" : "job",
    "Appointment Date": start ? formatDateInZone(start, timeZone) : "the scheduled day",
    "Arrival Window": windowText ?? (start ? arrivalWindow(start, end, timeZone) : "at the scheduled time"),
    "Service Address": appt.address || "your address",
    "Technician First Name": techFirst,
    "Estimate Number": appt.kind === "estimate" ? appt.number : "",
    "Job Number": appt.kind === "job" ? appt.number : "",
    "Job Date": start ? formatDateInZone(start, timeZone) : "",
    "Job Time": start ? formatTimeInZone(start, timeZone) : "",
  };
}

/** Plain-text body, tidied (no doubled spaces or ", ," if a field is blank). */
function render(template: string, vars: Record<string, string>): string {
  return fill(template, vars).replace(/[ \t]{2,}/g, " ").replace(/\s+([,.])/g, "$1").replace(/,\s*,/g, ",").trim();
}

function loadCustomer(db: DB, customerId: string): CustomerInfo {
  const customer = one<CustomerInfo>(db, `SELECT id, first_name, last_name, phone, email, ghl_contact_id, sms_opted_out, phone_type, updates_enabled FROM customers WHERE id = ?`, customerId);
  if (!customer) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
  return customer;
}

/**
 * Demo only (DEMO_MODE=1, mock GoHighLevel): customers typed into the demo have no GoHighLevel contact,
 * so give them a mock one so testers can see the text. Live never does this; a live customer needs a real GHL contact.
 */
function demoContact(deps: AppDeps, customer: CustomerInfo): CustomerInfo {
  if (!isDemoMode() || deps.ghl.mode !== "mock" || customer.ghl_contact_id || !customer.phone) return customer;
  const mockId = `demo_contact_${customer.id}`;
  run(deps.db, `UPDATE customers SET ghl_contact_id = ? WHERE id = ?`, mockId, customer.id);
  return { ...customer, ghl_contact_id: mockId };
}

type TextResult = { status: "sent" | "queued" | "blocked" | "skipped" | "failed"; body: string; error: string | null; messageId: string | null };

/** Estimate text through the same GoHighLevel checks as job texts. Recorded in the Outbox and the estimate activity. */
async function sendEstimateText(deps: AppDeps, appt: Appointment, customerIn: CustomerInfo, rawBody: string, opts: { automated: boolean; actorId: string | null }): Promise<TextResult> {
  const customer = demoContact(deps, customerIn);
  const body = withFirstSmsNotice(deps.db, appt.companyId, customer.phone, withStopFooter(rawBody));
  const now = deps.now();
  const record = (status: TextResult["status"], error: string | null) => {
    const outId = id("out");
    run(
      deps.db,
      `INSERT INTO outbox_messages (id, company_id, estimate_id, channel, to_address, subject, body, html, attachment_name, status, reason, created_at)
       VALUES (?, ?, ?, 'text', ?, NULL, ?, NULL, NULL, ?, ?, ?)`,
      outId,
      appt.companyId,
      appt.id,
      customer.phone,
      body,
      status,
      error,
      now.toISOString(),
    );
    run(
      deps.db,
      `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id("eact"),
      appt.companyId,
      appt.id,
      opts.actorId,
      status === "sent" ? "sent" : "send_blocked",
      `Text ${status}${error ? ` (${error})` : ""}. ${body}`,
      now.toISOString(),
    );
    return outId;
  };
  const loggedOptOut = syncCustomerSmsOptOut(deps.db, appt.companyId, customer.id);
  if (customer.sms_opted_out || loggedOptOut) return { status: "blocked", body, error: "Customer opted out – call instead.", messageId: record("blocked", "Customer opted out") };
  if (customer.updates_enabled === 0) return { status: "blocked", body, error: "Updates by text and email are turned off for this customer.", messageId: record("blocked", "Updates turned off") };
  if ((customer.phone_type ?? "mobile") !== "mobile") return { status: "blocked", body, error: "Text is only sent to mobile numbers.", messageId: record("blocked", "Not a mobile number") };
  if (!customer.phone || !customer.ghl_contact_id) return { status: "skipped", body, error: "This customer has no GoHighLevel contact to text.", messageId: record("skipped", "No GoHighLevel contact phone") };
  if (deps.ghl.mode === "live" && ghlDelivery(deps.db, appt.companyId) !== "direct") {
    return { status: "skipped", body, error: "Outbound SMS, email, and calls are disabled.", messageId: record("skipped", "Outbound disabled") };
  }
  if (phoneOptedOut(deps.db, appt.companyId, customer.phone)) return { status: "blocked", body, error: "Customer opted out – call instead.", messageId: record("blocked", "Customer opted out") };
  const connection = one<{ location_id: string; sms_from_number: string }>(deps.db, `SELECT location_id, sms_from_number FROM ghl_connections WHERE company_id = ?`, appt.companyId);
  try {
    await ghlFor(deps, appt.companyId).sendSms({ locationId: connection?.location_id ?? "", contactId: customer.ghl_contact_id, message: body, fromNumber: connection?.sms_from_number ?? "" });
    logSync(deps.db, { companyId: appt.companyId, jobId: null, direction: "out", action: "sms", status: "ok", detail: { estimate: appt.number, automated: opts.automated }, now });
    return { status: "sent", body, error: null, messageId: record("sent", null) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Text failed";
    return { status: "failed", body, error: message, messageId: record("failed", message) };
  }
}

async function sendText(deps: AppDeps, appt: Appointment, customer: CustomerInfo, body: string, opts: { automated: boolean; actor: SessionUser | null; dedupeKey?: string; templateKey: string }): Promise<TextResult> {
  if (appt.kind === "estimate") return sendEstimateText(deps, appt, customer, body, { automated: opts.automated, actorId: opts.actor?.id ?? null });
  demoContact(deps, customer);
  const job = one<JobRow>(deps.db, `SELECT * FROM jobs WHERE id = ?`, appt.id);
  if (!job) throw new ApiError(404, "NOT_FOUND", "Job not found.");
  const result = await sendJobMessage(deps, { user: opts.actor, job, body, automated: opts.automated, dedupeKey: opts.dedupeKey, templateKey: opts.templateKey });
  return { status: result.status, body: result.body, error: result.error ?? null, messageId: result.id };
}

function claim(db: DB, row: { companyId: string; kind: Kind; refId: string; key: string; day: string | null; start: string; channel: string; now: string; senderId?: string | null }): string | null {
  const reminderId = id("arem");
  const result = db
    .prepare(
      `INSERT INTO appointment_reminders (id, company_id, kind, ref_id, reminder_key, appointment_day, appointment_start, channel, status, sender_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?, ?) ON CONFLICT DO NOTHING`,
    )
    .run(reminderId, row.companyId, row.kind, row.refId, row.key, row.day, row.start, row.channel, row.senderId ?? null, row.now) as { changes: number | bigint };
  return Number(result.changes) > 0 ? reminderId : null;
}

function finish(db: DB, reminderId: string, update: { status: string; body?: string | null; to?: string | null; error?: string | null; messageId?: string | null }) {
  run(db, `UPDATE appointment_reminders SET status = ?, body = ?, to_address = ?, error = ?, message_id = ? WHERE id = ?`, update.status, update.body ?? null, update.to ?? null, update.error ?? null, update.messageId ?? null, reminderId);
}

function candidates(db: DB, companyId: string, key: ReminderKey, fromIso: string, toIso: string): Appointment[] {
  if (REMINDER_META[key].kind === "estimate") {
    const ids = many<{ id: string }>(
      db,
      `SELECT id FROM estimates WHERE company_id = ? AND scheduled_start IS NOT NULL AND scheduled_start >= ? AND scheduled_start < ?
         AND status IN ('scheduled', 'needs_scheduling') AND COALESCE(booking_hold, '') != 'pending'
         -- Estimates brought over by the data importer (Housecall Pro etc.) never get automatic reminders.
         AND NOT EXISTS (SELECT 1 FROM import_links l WHERE l.company_id = estimates.company_id AND l.entity = 'estimate' AND l.app_id = estimates.id)`,
      companyId,
      fromIso,
      toIso,
    );
    return ids.map((row) => loadAppointment(db, "estimate", row.id)).filter((item): item is Appointment => Boolean(item));
  }
  const ids = many<{ id: string }>(
    db,
    `SELECT id FROM jobs WHERE company_id = ? AND scheduled_start IS NOT NULL AND scheduled_start >= ? AND scheduled_start < ?
       AND status = 'scheduled' AND COALESCE(auto_messages_off, 0) = 0`,
    companyId,
    fromIso,
    toIso,
  );
  return ids.map((row) => loadAppointment(db, "job", row.id)).filter((item): item is Appointment => Boolean(item));
}

/** One company's reminder pass. Safe to run every minute: each reminder is claimed once per appointment day and channel. */
export async function runAppointmentReminders(deps: AppDeps, companyId: string): Promise<ReminderSweep> {
  const now = deps.now();
  const timeZone = companyTimezone(deps.db, companyId);
  const quiet = quietHours(deps.db, companyId);
  const fromIso = new Date(now.getTime() - 86_400_000).toISOString();
  const toIso = new Date(now.getTime() + 3 * 86_400_000).toISOString();
  const totals: ReminderSweep = { sent: 0, skipped: 0, checked: 0 };
  for (const key of REMINDER_KEYS) {
    const text = notification(deps.db, companyId, key, "text");
    const email = notification(deps.db, companyId, key, "email");
    const channels = [text?.enabled ? text : null, email?.enabled ? email : null].filter((item): item is NotificationRow => Boolean(item));
    if (!channels.length) continue;
    const sendLocalTime = reminderTime(deps.db, companyId, key);
    for (const appt of candidates(deps.db, companyId, key, fromIso, toIso)) {
      totals.checked += 1;
      const start = new Date(appt.start);
      const decision = reminderDue({ now, start, timeZone, daysBefore: REMINDER_META[key].daysBefore, sendLocalTime, quietStartHour: quiet.start, quietEndHour: quiet.end });
      if (decision === "not_today" || decision === "waiting") continue;
      const day = dateKeyInZone(start, timeZone);
      const targetDay = addDaysKey(day, -REMINDER_META[key].daysBefore);
      // A missed window is only logged on its own day (e.g. booked after the evening cutoff), never for old history.
      if (decision === "missed" && dateKeyInZone(now, timeZone) !== targetDay) continue;
      // Morning-of after the job has started (or after 8 PM): nothing to say, so nothing is logged.
      if (decision === "missed" && REMINDER_META[key].daysBefore === 0) continue;
      const customer = loadCustomer(deps.db, appt.customerId);
      const vars = messageVars(deps.db, appt, customer, "");
      for (const row of channels) {
        const channel = row.channel as "text" | "email";
        const reminderId = claim(deps.db, { companyId, kind: appt.kind, refId: appt.id, key, day, start: appt.start, channel, now: now.toISOString() });
        if (!reminderId) continue;
        const body = render(row.body, vars);
        if (decision === "missed") {
          finish(deps.db, reminderId, { status: "skipped", body, error: "Booked after the evening text cutoff (8 PM), so no reminder went out." });
          totals.skipped += 1;
          continue;
        }
        if (channel === "text") {
          const result = await sendText(deps, appt, customer, body, { automated: true, actor: null, dedupeKey: `${key}:${appt.id}:${day}`, templateKey: key });
          finish(deps.db, reminderId, { status: result.status, body: result.body, to: customer.phone, error: result.error, messageId: result.messageId });
          if (result.status === "sent" || result.status === "queued") totals.sent += 1;
          else totals.skipped += 1;
        } else {
          if (!customer.email) {
            finish(deps.db, reminderId, { status: "skipped", body, error: "No email on the customer." });
            totals.skipped += 1;
            continue;
          }
          const out = await recordCustomerSend(deps, { companyId, estimateId: appt.kind === "estimate" ? appt.id : null, customerId: customer.id, channel: "email", to: customer.email, subject: render(row.subject ?? "Reminder from {Company Name}", vars), body, html: null, attachmentName: null, actorId: null, transactional: true });
          if (appt.kind === "job") run(deps.db, `UPDATE outbox_messages SET job_id = ? WHERE id = ? AND company_id = ?`, appt.id, out.id, companyId);
          finish(deps.db, reminderId, { status: out.status === "sent" ? "recorded" : out.status, body, to: customer.email, error: out.reason, messageId: out.id });
          totals.skipped += out.status === "sent" ? 0 : 1;
        }
      }
    }
  }
  return totals;
}

/** All active companies (the demo uses this on its own minute timer; live runs it inside runScheduledMessaging). */
export async function runAllAppointmentReminders(deps: AppDeps): Promise<ReminderSweep> {
  const total: ReminderSweep = { sent: 0, skipped: 0, checked: 0 };
  const now = deps.now();
  for (const company of many<{ id: string }>(deps.db, `SELECT id FROM companies WHERE status = 'active' ORDER BY id`)) {
    // Same rule as the live sweep: a read-only (expired / unpaid) or closed company sends nothing.
    if (companyAccess(deps.db, company.id, now).mode !== "full") continue;
    try {
      const result = await runAppointmentReminders(deps, company.id);
      total.sent += result.sent;
      total.skipped += result.skipped;
      total.checked += result.checked;
    } catch (error) {
      console.error(`Appointment reminders failed for ${company.id}`, error instanceof Error ? error.message : error);
    }
  }
  return total;
}

/** Office view: the reminder settings, what is planned for the next few days, and what already went out. */
export function reminderOverview(deps: AppDeps, user: SessionUser) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can see reminder settings.");
  const db = deps.db;
  const companyId = user.companyId;
  const timeZone = companyTimezone(db, companyId);
  const quiet = quietHours(db, companyId);
  const now = deps.now();
  const settings = REMINDER_KEYS.map((key) => {
    const text = notification(db, companyId, key, "text");
    const email = notification(db, companyId, key, "email");
    return {
      key,
      label: REMINDER_META[key].label,
      kind: REMINDER_META[key].kind,
      daysBefore: REMINDER_META[key].daysBefore,
      sendLocalTime: reminderTime(db, companyId, key),
      text: { enabled: Boolean(text?.enabled), body: text?.body ?? "" },
      email: { enabled: Boolean(email?.enabled), subject: email?.subject ?? "", body: email?.body ?? "" },
    };
  });
  const sentRows = many<{ kind: string; ref_id: string; reminder_key: string; appointment_day: string | null; channel: string; status: string }>(
    db,
    `SELECT kind, ref_id, reminder_key, appointment_day, channel, status FROM appointment_reminders WHERE company_id = ? AND appointment_day IS NOT NULL`,
    companyId,
  );
  const done = new Set(sentRows.map((row) => `${row.kind}:${row.ref_id}:${row.reminder_key}:${row.appointment_day}`));
  const upcoming: { kind: Kind; refId: string; number: string; customer: string; appointmentStart: string; reminderKey: ReminderKey; label: string; sendAt: string; channels: string[]; status: string }[] = [];
  const fromIso = new Date(now.getTime() - 86_400_000).toISOString();
  const toIso = new Date(now.getTime() + 4 * 86_400_000).toISOString();
  for (const setting of settings) {
    const channels = [setting.text.enabled ? "text" : null, setting.email.enabled ? "email" : null].filter(Boolean) as string[];
    for (const appt of candidates(db, companyId, setting.key, fromIso, toIso)) {
      const start = new Date(appt.start);
      const day = dateKeyInZone(start, timeZone);
      const sendAt = plannedSendAt(start, timeZone, setting.daysBefore, setting.sendLocalTime, quiet.start);
      const decision = reminderDue({ now, start, timeZone, daysBefore: setting.daysBefore, sendLocalTime: setting.sendLocalTime, quietStartHour: quiet.start, quietEndHour: quiet.end });
      if (done.has(`${appt.kind}:${appt.id}:${setting.key}:${day}`)) continue;
      if (decision === "missed") continue;
      const customer = loadCustomer(db, appt.customerId);
      upcoming.push({
        kind: appt.kind,
        refId: appt.id,
        number: appt.number,
        customer: `${customer.first_name ?? ""} ${customer.last_name ?? ""}`.trim(),
        appointmentStart: appt.start,
        reminderKey: setting.key,
        label: setting.label,
        sendAt: sendAt.toISOString(),
        channels,
        status: !channels.length ? "off" : decision === "due" ? "due now" : "planned",
      });
    }
  }
  upcoming.sort((a, b) => a.sendAt.localeCompare(b.sendAt));
  const recent = many<{ id: string; kind: string; ref_id: string; reminder_key: string; channel: string; status: string; body: string | null; to_address: string | null; error: string | null; created_at: string; appointment_start: string | null; sender_name: string | null }>(
    db,
    `SELECT r.id, r.kind, r.ref_id, r.reminder_key, r.channel, r.status, r.body, r.to_address, r.error, r.created_at, r.appointment_start, u.name AS sender_name
     FROM appointment_reminders r LEFT JOIN users u ON u.id = r.sender_user_id
     WHERE r.company_id = ? ORDER BY r.created_at DESC LIMIT 50`,
    companyId,
  ).map((row) => {
    const ref = row.kind === "estimate"
      ? one<{ number: string }>(db, `SELECT number FROM estimates WHERE id = ?`, row.ref_id)
      : one<{ number: string }>(db, `SELECT number FROM jobs WHERE id = ?`, row.ref_id);
    return {
      id: row.id,
      kind: row.kind,
      refId: row.ref_id,
      number: ref?.number ?? "",
      reminderKey: row.reminder_key,
      label: row.reminder_key === "on_my_way" ? "On my way" : REMINDER_META[row.reminder_key as ReminderKey]?.label ?? row.reminder_key,
      channel: row.channel,
      status: row.status,
      body: row.body,
      to: row.to_address,
      error: row.error,
      createdAt: row.created_at,
      appointmentStart: row.appointment_start,
      senderName: row.sender_name,
    };
  });
  return { timeZone, quietHours: quiet, settings, upcoming, recent, ghlMode: deps.ghl.mode, demo: isDemoMode() };
}

/* ------------------------------ On my way ------------------------------ */

function assertCanOnMyWay(db: DB, user: SessionUser, appt: Appointment) {
  if (appt.companyId !== user.companyId) throw new ApiError(404, "NOT_FOUND", appt.kind === "estimate" ? "Estimate not found." : "Job not found.");
  if (canDispatch(user.role)) return;
  if (appt.assigneeUserId === user.id) return;
  if (appt.kind === "job" && userOnJob(db, user.id, appt.id)) return;
  if (appt.kind === "job" && appt.crewId && user.crewIds.includes(appt.crewId)) return;
  throw new ApiError(403, "FORBIDDEN", appt.kind === "estimate" ? "Only the assigned estimator or the office can send On my way." : "Only the assigned crew or the office can send On my way.");
}

/** Whose first name goes in the text: the person pressing it if they are the assigned estimator / on the crew, else the assigned person or crew lead. */
function onMyWayName(db: DB, user: SessionUser, appt: Appointment): string {
  const self = appt.assigneeUserId === user.id || (appt.kind === "job" && userOnJob(db, user.id, appt.id)) || (appt.kind === "job" && appt.crewId && user.crewIds.includes(appt.crewId));
  if (self || (!appt.assigneeUserId && !appt.crewId && !canDispatch(user.role))) return firstName(user.name);
  if (appt.assigneeUserId) {
    const assignee = one<{ name: string }>(db, `SELECT name FROM users WHERE id = ?`, appt.assigneeUserId);
    if (assignee?.name) return firstName(assignee.name);
  }
  if (appt.crewId) {
    const lead = one<{ name: string }>(db, `SELECT u.name FROM crews c JOIN users u ON u.id = c.lead_user_id WHERE c.id = ?`, appt.crewId);
    if (lead?.name) return firstName(lead.name);
  }
  return "";
}

function omwTemplate(db: DB, appt: Appointment): string {
  const key = appt.kind === "estimate" ? "estimate_omw" : "job_omw";
  return notification(db, appt.companyId, key, "text")?.body ?? "";
}

function omwBody(db: DB, user: SessionUser, appt: Appointment, customer: CustomerInfo): string {
  const name = onMyWayName(db, user, appt);
  const vars = messageVars(db, appt, customer, name || (appt.kind === "estimate" ? "Your estimator" : "Your crew"));
  let body = render(omwTemplate(db, appt), vars);
  // "Your crew from X is on the way" reads fine; keep the sentence capitalized either way.
  body = body.replace(/^Hi there, /, "Hi, ");
  return body;
}

export function onMyWayStatus(deps: AppDeps, user: SessionUser, kind: Kind, refId: string) {
  const appt = loadAppointment(deps.db, kind, refId);
  if (!appt) throw new ApiError(404, "NOT_FOUND", kind === "estimate" ? "Estimate not found." : "Job not found.");
  assertCanOnMyWay(deps.db, user, appt);
  const customer = loadCustomer(deps.db, appt.customerId);
  const log = one<{ on_my_way_at: string | null; on_my_way_by: string | null }>(deps.db, `SELECT on_my_way_at, on_my_way_by FROM ${kind === "estimate" ? "estimates" : "jobs"} WHERE id = ?`, appt.id);
  const by = log?.on_my_way_by ? one<{ name: string }>(deps.db, `SELECT name FROM users WHERE id = ?`, log.on_my_way_by)?.name ?? null : null;
  const blocked = customer.sms_opted_out
    ? "This customer opted out of texts. Call instead."
    : customer.updates_enabled === 0
      ? "Updates by text and email are turned off for this customer."
    : !customer.phone
      ? "No phone number on the customer."
      : (customer.phone_type ?? "mobile") !== "mobile"
        ? "Text is only sent to mobile numbers."
        : null;
  return {
    kind,
    id: appt.id,
    to: customer.phone,
    customerName: `${customer.first_name ?? ""} ${customer.last_name ?? ""}`.trim(),
    body: withStopFooter(omwBody(deps.db, user, appt, customer)),
    // Editable on the phone: the suggested text without the opt-out line (that's always added on send).
    draft: omwBody(deps.db, user, appt, customer),
    footer: SMS_OPT_OUT_FOOTER,
    maxLength: OMW_MAX_LENGTH,
    blocked,
    lastSentAt: log?.on_my_way_at ?? null,
    lastSentBy: by,
  };
}

/** Longest edited On my way text (before the opt-out line): three SMS segments. */
export const OMW_MAX_LENGTH = 480;

/** The sender's edited text: trimmed, not empty, capped. The opt-out line is added on send, so a pasted copy is dropped. */
export function customOmwBody(value: unknown): string {
  if (typeof value !== "string") throw new ApiError(400, "BAD_MESSAGE", "The text must be words.");
  const text = value.split(SMS_OPT_OUT_FOOTER).join("").trim();
  if (!text) throw new ApiError(400, "EMPTY_MESSAGE", "Write the On my way text before sending.");
  if (text.length > OMW_MAX_LENGTH) throw new ApiError(400, "TOO_LONG", `Keep the text under ${OMW_MAX_LENGTH} characters.`);
  return text;
}

export async function sendOnMyWay(deps: AppDeps, user: SessionUser, kind: Kind, refId: string, input: Record<string, unknown>) {
  if (input.confirm !== true) throw new ApiError(400, "CONFIRM", "Confirm before sending On my way.");
  const appt = loadAppointment(deps.db, kind, refId);
  if (!appt) throw new ApiError(404, "NOT_FOUND", kind === "estimate" ? "Estimate not found." : "Job not found.");
  assertCanOnMyWay(deps.db, user, appt);
  if (kind === "job" && (appt.status === "complete" || appt.status === "canceled")) throw new ApiError(409, "JOB_CLOSED", "This job is already finished.");
  const customer = loadCustomer(deps.db, appt.customerId);
  const now = deps.now().toISOString();
  let body = input.body === undefined || input.body === null ? omwBody(deps.db, user, appt, customer) : customOmwBody(input.body);
  const trackingUrl = input.includeTrackingLink === true ? trackingLinkForMessage(deps, user, kind, appt.id) : null;
  if (trackingUrl && !body.includes(trackingUrl)) body = `${body} Track arrival: ${trackingUrl}`;
  const reminderId = claim(deps.db, { companyId: appt.companyId, kind, refId: appt.id, key: "on_my_way", day: null, start: appt.start, channel: "text", now, senderId: user.id })!;
  const result = await sendText(deps, appt, customer, body, { automated: false, actor: user, templateKey: kind === "estimate" ? "estimate_omw" : "on_my_way" });
  finish(deps.db, reminderId, { status: result.status, body: result.body, to: customer.phone, error: result.error, messageId: result.messageId });
  const ok = result.status === "sent" || result.status === "queued";
  if (ok) {
    if (kind === "estimate") {
      run(
        deps.db,
        `UPDATE estimates SET on_my_way_at = ?, on_my_way_by = ?, status = CASE WHEN status IN ('scheduled', 'needs_scheduling', 'unscheduled') THEN 'on_my_way' ELSE status END, updated_at = ? WHERE id = ? AND company_id = ?`,
        now,
        user.id,
        now,
        appt.id, user.companyId,
      );
      run(
        deps.db,
        `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, ?, 'on_my_way', ?, ?)`,
        id("eact"),
        appt.companyId,
        appt.id,
        user.id,
        `On my way text sent by ${user.name}.`,
        now,
      );
    } else {
      run(deps.db, `UPDATE jobs SET on_my_way_at = ?, on_my_way_by = ? WHERE id = ? AND company_id = ?`, now, user.id, appt.id, user.companyId);
      await markEnRoute(deps, user, appt.id);
    }
    try {
      startTracking(deps, user, kind, appt.id, input);
    } catch {
      /* tracking is extra; the On my way text still went out */
    }
  }
  let tracking = null;
  try {
    tracking = startTracking(deps, user, kind, appt.id, input).tracking;
  } catch {
    tracking = null;
  }
  return { message: { status: result.status, body: result.body, error: result.error }, onMyWay: onMyWayStatus(deps, user, kind, refId), tracking };
}

/** The crew app's older "On my way" text (with ETA) also stamps the job. */
export function stampJobOnMyWay(db: DB, user: SessionUser, jobId: string, now: string) {
  run(db, `UPDATE jobs SET on_my_way_at = ?, on_my_way_by = ? WHERE id = ? AND company_id = ?`, now, user.id, jobId, user.companyId);
}
