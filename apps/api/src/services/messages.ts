import { phoneOptedOut, syncCustomerSmsOptOut } from "../smsOptOut";
import { assigneeMatchSql, userOnJob } from "./assignees";
import {
  canDispatch,
  formatDateInZone,
  formatTimeInZone,
  isWithinSendWindow,
  nextSendWindow,
  renderTemplate,
  type MessageTemplateKey,
} from "@serviceprolink/shared";
import { ghlDelivery, withStopFooter } from "./compliance";
import { withFirstSmsNotice } from "./smsNotice";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { logSync } from "./stageSync";
import type { AppDeps, CustomerRow, GhlConnectionRow, JobRow, SessionUser } from "./types";
import { loadConnection } from "./stageSync";
import { ghlFor, resolveTextContact } from "./ghlConnect";

export type SendResult = {
  id: string;
  status: "sent" | "queued" | "blocked" | "failed" | "skipped";
  quietHoursWarning: boolean;
  scheduledFor: string | null;
  body: string;
  error?: string;
};

type TemplateRow = {
  key: string;
  name: string;
  body: string;
  automated: number;
  send_local_time: string | null;
};

export function listTemplates(db: DB, companyId: string): TemplateRow[] {
  return db
    .prepare(`SELECT key, name, body, automated, send_local_time FROM message_templates WHERE company_id = ? ORDER BY key`)
    .all(companyId) as TemplateRow[];
}

function varsFor(db: DB, job: JobRow, customer: CustomerRow, connection: GhlConnectionRow, eta?: string) {
  const company = one<{ name: string; shop_phone: string | null }>(db, `SELECT name, shop_phone FROM companies WHERE id = ?`, job.company_id);
  let crewLead = "your crew";
  if (job.crew_id) {
    const lead = one<{ name: string }>(
      db,
      `SELECT u.name AS name FROM crews c JOIN users u ON u.id = c.lead_user_id WHERE c.id = ?`,
      job.crew_id,
    );
    if (lead?.name) crewLead = lead.name;
  }
  const when = job.scheduled_start ? new Date(job.scheduled_start) : null;
  return {
    first_name: customer.first_name || "there",
    last_name: customer.last_name || "",
    crew_lead: crewLead,
    company_name: company?.name ?? "your contractor",
    company_phone: company?.shop_phone ?? "",
    job_date: when ? formatDateInZone(when, connection.timezone) : "the scheduled day",
    job_time: when ? formatTimeInZone(when, connection.timezone) : "the scheduled time",
    eta: eta?.trim() || "soon",
    area: job.area_type?.replace(/_/g, " ") || "floor",
  };
}

export async function sendJobMessage(
  deps: AppDeps,
  input: {
    user: SessionUser | null;
    job: JobRow;
    templateKey?: MessageTemplateKey | string;
    body?: string;
    eta?: string;
    automated: boolean;
    dedupeKey?: string;
  },
): Promise<SendResult> {
  const customer = one<CustomerRow>(deps.db, `SELECT * FROM customers WHERE id = ? AND company_id = ?`, input.job.customer_id, input.job.company_id);
  if (!customer) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
  const connection = loadConnection(deps.db, input.job.company_id);
  const now = deps.now();
  const template = input.templateKey
    ? one<TemplateRow>(deps.db, `SELECT key, name, body, automated, send_local_time FROM message_templates WHERE company_id = ? AND key = ?`, input.job.company_id, input.templateKey)
    : undefined;
  const raw = (input.body?.trim() || template?.body || "").trim();
  if (!raw) throw new ApiError(400, "EMPTY_MESSAGE", "Write a message or pick a template.");
  const body = withFirstSmsNotice(deps.db, input.job.company_id, customer.phone, withStopFooter(renderTemplate(raw, varsFor(deps.db, input.job, customer, connection, input.eta))));

  const insert = (status: SendResult["status"], extra: { scheduledFor?: string | null; error?: string; warning?: boolean; ghlMessageId?: string; ghlConversationId?: string; sentAt?: string | null }) => {
    const messageId = id("sms");
    run(
      deps.db,
      `INSERT INTO messages (
        id, company_id, job_id, customer_id, ghl_conversation_id, ghl_message_id, direction, body, template_key,
        automated, sender_user_id, status, quiet_hours_warning, scheduled_for, dedupe_key, attempts, error, created_at, sent_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'outbound', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      messageId,
      input.job.company_id,
      input.job.id,
      customer.id,
      extra.ghlConversationId ?? null,
      extra.ghlMessageId ?? null,
      body,
      input.templateKey ?? null,
      input.automated ? 1 : 0,
      input.user?.id ?? null,
      status,
      extra.warning ? 1 : 0,
      extra.scheduledFor ?? null,
      input.dedupeKey ?? null,
      status === "failed" ? 1 : 0,
      extra.error ?? null,
      now.toISOString(),
      extra.sentAt ?? null,
    );
    return messageId;
  };

  if (input.dedupeKey) {
    const existing = one<{ id: string; status: SendResult["status"]; quietHoursWarning: number; scheduledFor: string | null; body: string; error: string | null }>(
      deps.db,
      `SELECT id, status, quiet_hours_warning AS quietHoursWarning, scheduled_for AS scheduledFor, body, error FROM messages WHERE company_id = ? AND dedupe_key = ?`,
      input.job.company_id,
      input.dedupeKey,
    );
    if (existing && existing.status !== "failed") {
      return {
        id: existing.id,
        status: existing.status,
        quietHoursWarning: Boolean(existing.quietHoursWarning),
        scheduledFor: existing.scheduledFor,
        body: existing.body,
        error: existing.error ?? undefined,
      };
    }
    if (existing?.status === "failed") run(deps.db, `DELETE FROM messages WHERE id = ? AND company_id = ?`, existing.id, input.job.company_id);
  }

  const phoneType = one<{ phone_type: string | null }>(deps.db, `SELECT phone_type FROM customers WHERE id = ?`, customer.id)?.phone_type ?? "mobile";
  if (phoneType !== "mobile") {
    const messageId = insert("blocked", { error: "Not a mobile number" });
    return { id: messageId, status: "blocked", quietHoursWarning: false, scheduledFor: null, body, error: "Text is only sent to mobile numbers." };
  }

  const loggedOptOut = syncCustomerSmsOptOut(deps.db, input.job.company_id, customer.id) || phoneOptedOut(deps.db, input.job.company_id, customer.phone);
  if (customer.sms_opted_out || loggedOptOut || customer.updates_enabled === 0) {
    const messageId = insert("blocked", { error: customer.sms_opted_out || loggedOptOut ? "Customer opted out" : "Updates turned off" });
    logSync(deps.db, {
      companyId: input.job.company_id,
      jobId: input.job.id,
      direction: "out",
      action: "sms",
      status: "skipped",
      detail: { reason: "Customer opted out – call instead." },
      now,
    });
    return { id: messageId, status: "blocked", quietHoursWarning: false, scheduledFor: null, body, error: "Customer opted out – call instead." };
  }

  if (!customer.phone) {
    const messageId = insert("skipped", { error: "No phone on this job" });
    return { id: messageId, status: "skipped", quietHoursWarning: false, scheduledFor: null, body, error: "This job has no phone number to text." };
  }

  if (deps.ghl.mode === "live" && input.job.source === "sample") {
    const messageId = insert("skipped", { error: "Sample job" });
    return { id: messageId, status: "skipped", quietHoursWarning: false, scheduledFor: null, body, error: "Sample jobs are not texted when GoHighLevel is live." };
  }

  // Live GoHighLevel posts only when the env flag and the company direct-send setting are both on.
  // Otherwise this stays a local draft or a blocked record. Mock mode remains the test double.
  // Contact lookup happens after this gate so a blocked send never creates a GoHighLevel contact.
  if (deps.ghl.mode === "live" && ghlDelivery(deps.db, input.job.company_id) !== "direct") {
    const messageId = insert("skipped", { error: "Outbound disabled" });
    logSync(deps.db, {
      companyId: input.job.company_id,
      jobId: input.job.id,
      direction: "out",
      action: "sms",
      status: "skipped",
      detail: { reason: "Outbound SMS, email, and calls are disabled." },
      now,
    });
    return {
      id: messageId,
      status: "skipped",
      quietHoursWarning: false,
      scheduledFor: null,
      body,
      error: "Outbound SMS, email, and calls are disabled.",
    };
  }

  let contactId = customer.ghl_contact_id;
  if (!contactId) {
    const linked = await resolveTextContact(deps, { companyId: input.job.company_id, customerId: customer.id });
    if (!linked.ok) {
      const messageId = insert("skipped", { error: linked.reason });
      return { id: messageId, status: "skipped", quietHoursWarning: false, scheduledFor: null, body, error: linked.reason };
    }
    contactId = linked.contactId;
  }

  const allowed = isWithinSendWindow(now, connection.timezone, connection.quiet_start_hour, connection.quiet_end_hour);
  if (input.automated && !allowed) {
    const scheduledFor = nextSendWindow(now, connection.timezone, connection.quiet_start_hour, connection.quiet_end_hour).toISOString();
    const messageId = insert("queued", { scheduledFor });
    logSync(deps.db, {
      companyId: input.job.company_id,
      jobId: input.job.id,
      direction: "out",
      action: "sms",
      status: "skipped",
      detail: { queuedUntil: scheduledFor, template: input.templateKey ?? null },
      now,
    });
    return { id: messageId, status: "queued", quietHoursWarning: false, scheduledFor, body };
  }

  if (syncCustomerSmsOptOut(deps.db, input.job.company_id, customer.id)) {
    const messageId = insert("blocked", { error: "Customer opted out" });
    return { id: messageId, status: "blocked", quietHoursWarning: false, scheduledFor: null, body, error: "Customer opted out – call instead." };
  }

  try {
    const sent = await ghlFor(deps, input.job.company_id).sendSms({
      locationId: connection.location_id,
      contactId: contactId!,
      message: body,
      fromNumber: connection.sms_from_number,
    });
    const messageId = insert("sent", {
      warning: !input.automated && !allowed,
      ghlMessageId: sent.messageId,
      ghlConversationId: sent.conversationId,
      sentAt: now.toISOString(),
    });
    logSync(deps.db, {
      companyId: input.job.company_id,
      jobId: input.job.id,
      direction: "out",
      action: "sms",
      status: "ok",
      detail: { template: input.templateKey ?? null, fromNumber: connection.sms_from_number, automated: input.automated },
      now,
    });
    return { id: messageId, status: "sent", quietHoursWarning: !input.automated && !allowed, scheduledFor: null, body };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Text failed";
    const messageId = insert("failed", { error: message, warning: !input.automated && !allowed });
    logSync(deps.db, {
      companyId: input.job.company_id,
      jobId: input.job.id,
      direction: "out",
      action: "sms",
      status: "failed",
      detail: { message },
      now,
    });
    return { id: messageId, status: "failed", quietHoursWarning: !input.automated && !allowed, scheduledFor: null, body, error: message };
  }
}

export async function releaseQueuedMessages(deps: AppDeps, companyId?: string): Promise<number> {
  const now = deps.now();
  const queued = deps.db
    .prepare(
      `SELECT m.id, m.company_id, m.job_id, m.customer_id, m.body, m.attempts, c.ghl_contact_id, c.sms_opted_out, g.location_id, g.sms_from_number, g.timezone, g.quiet_start_hour, g.quiet_end_hour, j.source
       FROM messages m
       JOIN customers c ON c.id = m.customer_id AND c.company_id = m.company_id
       JOIN jobs j ON j.id = m.job_id
       JOIN ghl_connections g ON g.company_id = m.company_id
       WHERE m.status = 'queued' AND m.scheduled_for IS NOT NULL AND m.scheduled_for <= ? AND (? IS NULL OR m.company_id = ?)`,
    )
    .all(now.toISOString(), companyId ?? null, companyId ?? null) as {
    id: string;
    company_id: string;
    job_id: string;
    customer_id: string;
    body: string;
    attempts: number;
    ghl_contact_id: string | null;
    sms_opted_out: number;
    location_id: string;
    sms_from_number: string;
    timezone: string;
    quiet_start_hour: number;
    quiet_end_hour: number;
    source: string;
  }[];

  let released = 0;
  if (deps.ghl.mode === "live" && process.env.GHL_ALLOW_OUTBOUND !== "1") return 0;
  for (const message of queued) {
    if (!isWithinSendWindow(now, message.timezone, message.quiet_start_hour, message.quiet_end_hour)) continue;
    if (deps.ghl.mode === "live" && ghlDelivery(deps.db, message.company_id) !== "direct") continue;
    if (message.sms_opted_out || syncCustomerSmsOptOut(deps.db, message.company_id, message.customer_id) || (deps.ghl.mode === "live" && message.source === "sample")) {
      run(deps.db, `UPDATE messages SET status = 'blocked', error = ?, attempts = attempts + 1 WHERE id = ? AND company_id = ?`, "Not sendable", message.id, message.company_id);
      continue;
    }
    let contactId = message.ghl_contact_id;
    if (!contactId) {
      const linked = await resolveTextContact(deps, { companyId: message.company_id, customerId: message.customer_id });
      if (!linked.ok) {
        run(deps.db, `UPDATE messages SET status = 'blocked', error = ?, attempts = attempts + 1 WHERE id = ? AND company_id = ?`, linked.reason, message.id, message.company_id);
        continue;
      }
      contactId = linked.contactId;
    }
    if (syncCustomerSmsOptOut(deps.db, message.company_id, message.customer_id)) {
      run(deps.db, `UPDATE messages SET status = 'blocked', error = ?, attempts = attempts + 1 WHERE id = ? AND company_id = ?`, "Not sendable", message.id, message.company_id);
      continue;
    }
    try {
      const sent = await ghlFor(deps, message.company_id).sendSms({
        locationId: message.location_id,
        contactId,
        message: message.body,
        fromNumber: message.sms_from_number,
      });
      run(
        deps.db,
        `UPDATE messages SET status = 'sent', ghl_message_id = ?, ghl_conversation_id = ?, sent_at = ?, error = NULL WHERE id = ? AND company_id = ?`,
        sent.messageId,
        sent.conversationId,
        now.toISOString(),
        message.id, message.company_id,
      );
      released += 1;
    } catch (error) {
      run(
        deps.db,
        `UPDATE messages SET status = 'failed', attempts = attempts + 1, error = ? WHERE id = ? AND company_id = ?`,
        error instanceof Error ? error.message : "Text failed",
        message.id, message.company_id,
      );
    }
  }
  return released;
}


export function isInboundMessage(direction: string): boolean {
  return direction === "inbound" || direction === "in";
}

export type InboxFilter = "all" | "unread" | "waiting";
export type InboxCategory = "chats" | "calls";

export type InboxConversation = {
  jobId: string;
  jobNumber: string;
  jobStatus: string;
  customer: { firstName: string; lastName: string; phone: string | null };
  lastMessage: { body: string; direction: string; createdAt: string; status: string };
  unread: number;
  waitingOnUs: boolean;
};

function fieldJobSql(user: SessionUser): { sql: string; params: (string | number | null)[] } {
  if (canDispatch(user.role)) return { sql: "", params: [] };
  if (user.crewIds.length) {
    return {
      sql: ` AND (j.crew_id IN (${user.crewIds.map(() => "?").join(",")}) OR ${assigneeMatchSql("j")})`,
      params: [...user.crewIds, user.id, user.id],
    };
  }
  return { sql: ` AND ${assigneeMatchSql("j")}`, params: [user.id, user.id] };
}

/** Job text threads with a last-message preview and a per-user unread count. */
export function listInbox(db: DB, user: SessionUser, input: { category?: string; filter?: string } = {}): {
  category: InboxCategory;
  filter: InboxFilter;
  conversations: InboxConversation[];
  unreadTotal: number;
  note: string | null;
} {
  const category: InboxCategory = input.category === "calls" ? "calls" : "chats";
  const filter: InboxFilter = input.filter === "unread" || input.filter === "waiting" ? input.filter : "all";
  if (category === "calls") {
    const unreadTotal = unreadInboxCount(db, user);
    return {
      category,
      filter,
      conversations: [],
      unreadTotal,
      note: "Call history isn't in SPL Field yet. Use the customer's number on the job, or Call support from More.",
    };
  }
  const scope = fieldJobSql(user);
  const rows = many<{
    job_id: string;
    job_number: string;
    job_status: string;
    first_name: string;
    last_name: string;
    phone: string | null;
    last_body: string;
    last_direction: string;
    last_created_at: string;
    last_status: string;
    unread: number;
  }>(
    db,
    `SELECT j.id AS job_id, j.number AS job_number, j.status AS job_status,
            c.first_name, c.last_name, c.phone,
            last.body AS last_body, last.direction AS last_direction, last.created_at AS last_created_at, last.status AS last_status,
            (SELECT COUNT(*) FROM messages u
              WHERE u.job_id = j.id AND u.direction IN ('inbound', 'in')
                AND (r.last_read_at IS NULL OR u.created_at > r.last_read_at)) AS unread
     FROM jobs j
     JOIN customers c ON c.id = j.customer_id
     JOIN messages last ON last.id = (
       SELECT m.id FROM messages m WHERE m.job_id = j.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1
     )
     LEFT JOIN inbox_reads r ON r.user_id = ? AND r.job_id = j.id
     WHERE j.company_id = ?${scope.sql}
     ORDER BY last.created_at DESC
     LIMIT 200`,
    user.id,
    user.companyId,
    ...scope.params,
  );
  const conversations: InboxConversation[] = rows.map((row) => ({
    jobId: row.job_id,
    jobNumber: row.job_number,
    jobStatus: row.job_status,
    customer: { firstName: row.first_name, lastName: row.last_name, phone: row.phone },
    lastMessage: { body: row.last_body, direction: row.last_direction, createdAt: row.last_created_at, status: row.last_status },
    unread: Number(row.unread) || 0,
    waitingOnUs: isInboundMessage(row.last_direction),
  }));
  const unreadTotal = conversations.reduce((sum, item) => sum + item.unread, 0);
  const shown = filter === "unread" ? conversations.filter((item) => item.unread > 0) : filter === "waiting" ? conversations.filter((item) => item.waitingOnUs) : conversations;
  return { category, filter, conversations: shown, unreadTotal, note: null };
}

export function unreadInboxCount(db: DB, user: SessionUser): number {
  return listInbox(db, user, { category: "chats", filter: "all" }).unreadTotal;
}

function assertVisibleJob(db: DB, user: SessionUser, jobId: string): JobRow {
  const job = one<JobRow & { assignee_user_id?: string | null }>(db, `SELECT * FROM jobs WHERE id = ? AND company_id = ?`, jobId, user.companyId);
  if (!job) throw new ApiError(404, "NOT_FOUND", "Job not found.");
  if (canDispatch(user.role)) return job;
  if (job.assignee_user_id === user.id || userOnJob(db, user.id, jobId)) return job;
  if (job.crew_id && user.crewIds.includes(job.crew_id)) return job;
  throw new ApiError(404, "NOT_FOUND", "Job not found.");
}

/** Mark a job thread as read for this user (opening the thread). Watermark is the later of now and the latest message so clock skew or backdated inbound doesn't leave a phantom unread. */
export function markInboxRead(db: DB, user: SessionUser, jobId: string, now: Date): void {
  assertVisibleJob(db, user, jobId);
  const latest = one<{ t: string }>(db, `SELECT created_at AS t FROM messages WHERE job_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`, jobId)?.t;
  const stamp = [now.toISOString(), latest].filter((value): value is string => Boolean(value)).sort().at(-1)!;
  run(
    db,
    `INSERT INTO inbox_reads (user_id, job_id, last_read_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id, job_id) DO UPDATE SET last_read_at = excluded.last_read_at`,
    user.id,
    jobId,
    stamp,
  );
}

/**
 * HCP-style "Notify customer / Don't notify" after scheduling or rescheduling a job.
 * Preview shows the exact "Scheduled" text (company template job_scheduled). Sending uses the normal job-message rules:
 * opted-out and non-mobile numbers are blocked, and on the demo GoHighLevel is mocked, so the text is only recorded, never delivered.
 */
export function scheduledMessagePreview(deps: AppDeps, user: SessionUser, jobId: string) {
  requireDispatchRole(user);
  const job = one<JobRow>(deps.db, `SELECT * FROM jobs WHERE id = ? AND company_id = ?`, jobId, user.companyId);
  if (!job) throw new ApiError(404, "NOT_FOUND", "Job not found.");
  const customer = one<CustomerRow>(deps.db, `SELECT * FROM customers WHERE id = ?`, job.customer_id);
  const connection = loadConnection(deps.db, job.company_id);
  const template = one<{ body: string }>(deps.db, `SELECT body FROM message_templates WHERE company_id = ? AND key = 'job_scheduled'`, job.company_id);
  const raw = (template?.body || "Hi {Customer First Name}, {Technician First Name} from {Company Name} is scheduled to arrive {Job Date} {Job Time}.").trim();
  const body = customer ? withStopFooter(renderTemplate(raw, varsFor(deps.db, job, customer, connection))) : raw;
  let blocked: string | null = null;
  if (!job.scheduled_start) blocked = "This job isn't scheduled yet.";
  else if (!customer?.phone) blocked = "No phone number on file for this customer.";
  else if (customer.sms_opted_out) blocked = "This customer opted out of texts.";
  else if (customer.updates_enabled === 0) blocked = "Updates by text and email are turned off for this customer.";
  else if ((one<{ phone_type: string | null }>(deps.db, `SELECT phone_type FROM customers WHERE id = ?`, customer.id)?.phone_type ?? "mobile") !== "mobile") blocked = "Text is only sent to mobile numbers.";
  const demo = deps.ghl.mode === "mock";
  return {
    body,
    to: customer?.phone ?? null,
    customerName: customer ? `${customer.first_name} ${customer.last_name}`.trim() : "",
    blocked,
    demo,
    note: demo ? "Demo: this text is only logged, it isn't delivered." : null,
  };
}

function requireDispatchRole(user: SessionUser) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can do that.");
}
