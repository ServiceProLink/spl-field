import { phoneOptedOut, syncCustomerSmsOptOut } from "../smsOptOut";
/**
 * Customer message center (Dec 8 2026, modeled on Housecall Pro's Inbox).
 * One text thread per customer. The thread shows every text with that customer in one place: manual texts typed in the
 * app, job texts (scheduled, on my way, finished, reminders), and the estimate / invoice / receipt texts recorded in the
 * Outbox. Customer replies come in through the GoHighLevel webhook (the same texting provider as every other SPL text).
 *
 * Who sees what: owner and office (dispatch roles) see every thread in their own company; field techs see only threads
 * for customers on jobs assigned to them (or their crew). Every query is scoped by company id.
 *
 * Demo safety: nothing leaves the server when DEMO_MODE=1, when the GoHighLevel client is the mock, or when the
 * company is one of the made-up demo companies (public Bayshore demo, Sample Coatings, Demo Floors). Those sends are
 * recorded as "sent (demo)". On the internal demo server a "simulate customer reply" exercises the inbound path and push.
 * A real contractor on a live install still needs a GoHighLevel contact and approved texting. co_fortress is Fortress
 * on that install, so it is not in the demo-company list; DEMO_MODE is what marks it as the renamed internal demo.
 */
import { PUBLIC_DEMO_COMPANY_ID, isPublicDemoCompany } from "../publicDemoIds";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { canDispatch, displayPhone, isHelpKeyword, isStartKeyword, isStopKeyword, normalizePhone, renderTemplate, SMS_OPT_OUT_FOOTER } from "@serviceprolink/shared";
import { handleInboundSmsKeywords } from "./smsCompliance";
import { withFirstSmsNotice } from "./smsNotice";
import { id, many, one, run, tx, type DB } from "../db";
import { assigneeMatchSql, jobAssigneeIds } from "./assignees";
import { ghlDelivery } from "./compliance";
import { createCustomer } from "./customerProfile";
import { ApiError } from "./errors";
import { ghlFor, resolveTextContact } from "./ghlConnect";
import { IMAGE_TYPES } from "./jobs";
import { estimateLink, hasPermission } from "./office";
import { payLink } from "./payments";
import { reviewUrlFor } from "./marketing";
import { notifyUsers } from "./push";
import { matchesCustomerSearch } from "./search";
import { logSync } from "./stageSync";
import type { AppDeps, SessionUser } from "./types";

export type ConversationFilter = "all" | "unread" | "archived";

export type MediaItem = { url: string; contentType: string | null };

type CustomerBits = {
  id: string;
  company_id: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  ghl_contact_id: string | null;
  sms_opted_out: number;
  phone_type: string | null;
  updates_enabled?: number | null;
};

export function isDemoTexting(deps: AppDeps): boolean {
  return process.env.DEMO_MODE === "1" || deps.ghl.mode === "mock";
}

/**
 * Made-up companies whose inbox must work with no GoHighLevel contact and must never text a real phone.
 * Sample Coatings and Demo Floors are seeded only off production (and on the DEMO_MODE server). The public
 * Bayshore company is seeded on the live install. Fortress (co_fortress) is intentionally absent.
 */
const SIMULATED_INBOX_COMPANY_IDS = new Set<string>([PUBLIC_DEMO_COMPANY_ID, "co_sample", "co_demo"]);

/** True when a thread reply is saved locally and is not handed to GoHighLevel, Twilio, or any other provider. */
export function isSimulatedInbox(deps: AppDeps, companyId: string): boolean {
  return isDemoTexting(deps) || SIMULATED_INBOX_COMPANY_IDS.has(companyId);
}

/** Customers a person may text with. Empty string = every customer in the company (owner / office). */
function customerScope(user: SessionUser): { sql: string; params: string[] } {
  if (canDispatch(user.role)) return { sql: "", params: [] };
  const crew = user.crewIds.length ? `j.crew_id IN (${user.crewIds.map(() => "?").join(",")}) OR ` : "";
  return {
    sql: ` AND c.id IN (SELECT j.customer_id FROM jobs j WHERE j.company_id = c.company_id AND (${crew}${assigneeMatchSql("j")}))`,
    params: [...user.crewIds, user.id, user.id],
  };
}

/** Throws 404 unless the customer is in the user's company and (for field techs) on one of their jobs. */
export function assertCustomerVisible(db: DB, user: SessionUser, customerId: string): CustomerBits {
  const scope = customerScope(user);
  const customer = one<CustomerBits>(
    db,
    `SELECT c.id, c.company_id, c.first_name, c.last_name, c.phone, c.ghl_contact_id, c.sms_opted_out, c.phone_type, c.updates_enabled
     FROM customers c WHERE c.id = ? AND c.company_id = ?${scope.sql}`,
    customerId,
    user.companyId,
    ...scope.params,
  );
  if (!customer) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
  return customer;
}

/**
 * Every text with a company's customers: SPL text messages plus estimate / invoice / receipt texts from the Outbox,
 * each matched to a customer (estimate, invoice, job, then phone number). Takes the company id twice.
 */
const ITEMS_CTE = `WITH raw_items AS (
  SELECT m.id, m.company_id, m.customer_id, m.job_id, m.estimate_id, m.direction, m.body, m.status, m.automated, m.template_key,
         m.sender_user_id, m.media_json, m.error, m.created_at, m.simulated, 'text' AS source
  FROM messages m WHERE m.company_id = ?
  UNION ALL
  SELECT o.id, o.company_id,
         COALESCE(
           (SELECT e.customer_id FROM estimates e WHERE e.id = o.estimate_id AND e.company_id = o.company_id),
           (SELECT i.customer_id FROM invoices i WHERE i.id = o.invoice_id AND i.company_id = o.company_id),
           (SELECT j.customer_id FROM jobs j WHERE j.id = o.job_id AND j.company_id = o.company_id),
           (SELECT c.id FROM customers c WHERE c.company_id = o.company_id AND c.phone IS NOT NULL AND c.phone = o.to_address LIMIT 1)
         ) AS customer_id,
         o.job_id, o.estimate_id, 'outbound', o.body, o.status, 1, NULL, NULL, NULL, o.reason, o.created_at, 0,
         CASE WHEN o.invoice_id IS NOT NULL THEN 'invoice' WHEN o.estimate_id IS NOT NULL THEN 'estimate' ELSE 'outbox' END
  FROM outbox_messages o WHERE o.company_id = ? AND o.channel = 'text'
),
items AS (
  SELECT r.* FROM raw_items r
  LEFT JOIN conversation_clears cc ON cc.company_id = r.company_id AND cc.customer_id = r.customer_id
  WHERE cc.cleared_at IS NULL OR r.created_at > cc.cleared_at
)`;

const isInbound = (direction: string) => direction === "inbound" || direction === "in";

function parseMedia(json: string | null): MediaItem[] {
  if (!json) return [];
  try {
    const list = JSON.parse(json) as unknown;
    if (!Array.isArray(list)) return [];
    return list
      .map((item) => (typeof item === "string" ? { url: item, contentType: null } : item && typeof item === "object" ? { url: String((item as MediaItem).url ?? ""), contentType: (item as MediaItem).contentType ? String((item as MediaItem).contentType) : null } : null))
      .filter((item): item is MediaItem => Boolean(item && /^https?:\/\//.test(item.url)));
  } catch {
    return [];
  }
}

export type ConversationSummary = {
  customerId: string;
  customer: { firstName: string; lastName: string; phone: string | null };
  lastMessage: { body: string; direction: string; createdAt: string; status: string; automated: boolean; hasMedia: boolean };
  unread: number;
  waitingOnUs: boolean;
  archived: boolean;
};

export type InboxCustomerMatch = {
  customerId: string;
  customer: { firstName: string; lastName: string; phone: string | null };
};

export type InboxStartNumber = { phone: string; display: string };

const phoneDigits = (value: string | null | undefined) => String(value ?? "").replace(/\D/g, "");

/** Last 10 digits for US numbers, so +1 / punctuation never hide a match. */
function phoneKey(value: string | null | undefined): string {
  const digits = phoneDigits(value);
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
  return digits;
}

function phonesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = phoneKey(a);
  const right = phoneKey(b);
  return left.length >= 10 && left === right;
}

function conversationMatchesQuery(item: ConversationSummary, q: string): boolean {
  if (matchesCustomerSearch({ firstName: item.customer.firstName, lastName: item.customer.lastName, phone: item.customer.phone }, q)) return true;
  return item.lastMessage.body.toLowerCase().includes(q.toLowerCase());
}

function canStartUnknownNumber(db: DB, user: SessionUser): boolean {
  return canDispatch(user.role) || hasPermission(db, user, "edit_customers");
}

/** Visible customers in this company (office: all; field techs: customers on their jobs). */
function listVisibleCustomers(db: DB, user: SessionUser): { id: string; first_name: string; last_name: string; phone: string | null }[] {
  const scope = customerScope(user);
  return many(
    db,
    `SELECT c.id, c.first_name, c.last_name, c.phone FROM customers c WHERE c.company_id = ?${scope.sql} ORDER BY c.last_name, c.first_name`,
    user.companyId,
    ...scope.params,
  );
}

/**
 * HCP-style Inbox: one row per customer, newest first, with a per-person unread count.
 * When `q` is set, also returns matching customers who have never been texted, and a start-new-number
 * offer when the query is a full phone that isn't already on a customer in this company.
 */
export function listConversations(db: DB, user: SessionUser, input: { filter?: string; q?: string } = {}) {
  const filter: ConversationFilter = input.filter === "unread" ? "unread" : input.filter === "archived" ? "archived" : "all";
  const scope = customerScope(user);
  const q = (input.q ?? "").trim().slice(0, 80);
  const rows = many<{
    customer_id: string;
    first_name: string;
    last_name: string;
    phone: string | null;
    body: string;
    direction: string;
    created_at: string;
    status: string;
    automated: number;
    media_json: string | null;
    unread: number;
    archived: number;
    force_unread: number;
  }>(
    db,
    `${ITEMS_CTE},
     latest AS (
       SELECT customer_id, MAX(created_at) AS t FROM items WHERE customer_id IS NOT NULL GROUP BY customer_id
     )
     SELECT c.id AS customer_id, c.first_name, c.last_name, c.phone,
            (SELECT i.body FROM items i WHERE i.customer_id = c.id ORDER BY i.created_at DESC, i.id DESC LIMIT 1) AS body,
            (SELECT i.direction FROM items i WHERE i.customer_id = c.id ORDER BY i.created_at DESC, i.id DESC LIMIT 1) AS direction,
            (SELECT i.status FROM items i WHERE i.customer_id = c.id ORDER BY i.created_at DESC, i.id DESC LIMIT 1) AS status,
            (SELECT i.automated FROM items i WHERE i.customer_id = c.id ORDER BY i.created_at DESC, i.id DESC LIMIT 1) AS automated,
            (SELECT i.media_json FROM items i WHERE i.customer_id = c.id ORDER BY i.created_at DESC, i.id DESC LIMIT 1) AS media_json,
            l.t AS created_at,
            (SELECT COUNT(*) FROM items u WHERE u.customer_id = c.id AND u.direction IN ('inbound', 'in')
               AND (r.last_read_at IS NULL OR u.created_at > r.last_read_at)) AS unread,
            CASE WHEN a.customer_id IS NULL THEN 0 ELSE 1 END AS archived,
            CASE WHEN f.customer_id IS NULL THEN 0 ELSE 1 END AS force_unread
     FROM latest l
     JOIN customers c ON c.id = l.customer_id AND c.company_id = ?
     LEFT JOIN customer_reads r ON r.user_id = ? AND r.customer_id = c.id
     LEFT JOIN conversation_archives a ON a.company_id = c.company_id AND a.customer_id = c.id
     LEFT JOIN conversation_force_unread f ON f.user_id = ? AND f.customer_id = c.id
     WHERE 1 = 1${scope.sql}
     ORDER BY l.t DESC
     LIMIT 300`,
    user.companyId,
    user.companyId,
    user.companyId,
    user.id,
    user.id,
    ...scope.params,
  );
  let conversations: ConversationSummary[] = rows.map((row) => {
    const inboundUnread = Number(row.unread) || 0;
    return {
      customerId: row.customer_id,
      customer: { firstName: row.first_name, lastName: row.last_name, phone: row.phone },
      lastMessage: {
        body: row.body ?? "",
        direction: isInbound(row.direction) ? "inbound" : "outbound",
        createdAt: row.created_at,
        status: row.status,
        automated: Boolean(row.automated),
        hasMedia: parseMedia(row.media_json).length > 0,
      },
      unread: inboundUnread || (row.force_unread ? 1 : 0),
      waitingOnUs: isInbound(row.direction),
      archived: Boolean(row.archived),
    };
  });
  mergeScheduledThreads(db, user, conversations);
  mergeNoteThreads(db, user, conversations);
  const active = conversations.filter((item) => !item.archived);
  const unreadTotal = active.reduce((sum, item) => sum + item.unread, 0);
  const unreadThreads = active.filter((item) => item.unread > 0).length;
  const threadedIds = new Set(conversations.map((item) => item.customerId));
  if (q) conversations = conversations.filter((item) => conversationMatchesQuery(item, q));
  if (filter === "archived") conversations = conversations.filter((item) => item.archived);
  else {
    conversations = conversations.filter((item) => !item.archived);
    if (filter === "unread") conversations = conversations.filter((item) => item.unread > 0);
  }

  let customers: InboxCustomerMatch[] = [];
  let startNumber: InboxStartNumber | null = null;
  if (q && filter === "all") {
    customers = listVisibleCustomers(db, user)
      .filter((row) => !threadedIds.has(row.id))
      .filter((row) => matchesCustomerSearch({ firstName: row.first_name, lastName: row.last_name, phone: row.phone }, q))
      .slice(0, 50)
      .map((row) => ({
        customerId: row.id,
        customer: { firstName: row.first_name, lastName: row.last_name, phone: row.phone },
      }));

    const normalized = normalizePhone(q);
    if (normalized && canStartUnknownNumber(db, user)) {
      const takenInCompany = Boolean(matchInboundCustomer(db, user.companyId, { phone: normalized }));
      const takenInResults =
        conversations.some((item) => phonesMatch(item.customer.phone, normalized)) ||
        customers.some((item) => phonesMatch(item.customer.phone, normalized));
      if (!takenInCompany && !takenInResults) startNumber = { phone: normalized, display: displayPhone(normalized) };
    }
  }

  return { filter, conversations, unreadTotal, unreadThreads, customers, startNumber };
}

/**
 * Open a thread for a phone number typed in Inbox search. Reuses the company's existing customer when the
 * digits match; otherwise creates a customer in this company only. Never looks at another company's rows.
 */
export function startConversationByPhone(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  if (!hasPermission(deps.db, user, "chat_customers")) throw new ApiError(403, "FORBIDDEN", "Your role does not include texting customers.");
  const phone = normalizePhone(typeof input.phone === "string" ? input.phone : "");
  if (!phone) throw new ApiError(400, "BAD_PHONE", "Enter a 10-digit phone number.");
  const existing = matchInboundCustomer(deps.db, user.companyId, { phone });
  if (existing) {
    const visible = assertCustomerVisible(deps.db, user, existing.id);
    return {
      customerId: visible.id,
      created: false,
      customer: { id: visible.id, firstName: visible.first_name, lastName: visible.last_name, phone: visible.phone },
    };
  }
  if (!canStartUnknownNumber(deps.db, user)) {
    throw new ApiError(403, "FORBIDDEN", "Ask the office to add this number as a customer before texting it.");
  }
  const created = createCustomer(deps, user, { firstName: displayPhone(phone), lastName: "", phone, phoneType: "mobile" });
  const customer = assertCustomerVisible(deps.db, user, created.id);
  return {
    customerId: customer.id,
    created: true,
    customer: { id: customer.id, firstName: customer.first_name, lastName: customer.last_name, phone: customer.phone },
  };
}

export function unreadConversationCount(db: DB, user: SessionUser): number {
  return listConversations(db, user).unreadTotal;
}

function providerIdWasDeleted(db: DB, companyId: string, providerMessageId: string): boolean {
  return Boolean(one<{ ghl_message_id: string }>(db, `SELECT ghl_message_id FROM conversation_deleted_provider_ids WHERE company_id = ? AND ghl_message_id = ?`, companyId, providerMessageId));
}

/**
 * Remove one customer's text thread from SPL Field only: SMS rows, photos, and unread marks.
 * The customer, estimates, jobs, and GoHighLevel stay as they are. Outbox send history is kept, but texts
 * from before the delete stay off the Inbox so a later SMS can open a fresh thread.
 */
export function deleteConversation(deps: AppDeps, user: SessionUser, customerId: string) {
  if (!hasPermission(deps.db, user, "chat_customers")) throw new ApiError(403, "FORBIDDEN", "Your role does not include texting customers.");
  const customer = assertCustomerVisible(deps.db, user, customerId);
  const media = many<{ storage_path: string }>(
    deps.db,
    `SELECT storage_path FROM message_media WHERE company_id = ? AND customer_id = ?`,
    user.companyId,
    customer.id,
  );
  const providerIds = many<{ ghl_message_id: string }>(
    deps.db,
    `SELECT ghl_message_id FROM messages WHERE company_id = ? AND customer_id = ? AND ghl_message_id IS NOT NULL AND ghl_message_id != ''`,
    user.companyId,
    customer.id,
  );
  const now = deps.now().toISOString();
  tx(deps.db, () => {
    for (const row of providerIds) {
      run(
        deps.db,
        `INSERT OR IGNORE INTO conversation_deleted_provider_ids (company_id, ghl_message_id, deleted_at) VALUES (?, ?, ?)`,
        user.companyId,
        row.ghl_message_id,
        now,
      );
    }
    run(deps.db, `DELETE FROM messages WHERE company_id = ? AND customer_id = ?`, user.companyId, customer.id);
    run(deps.db, `DELETE FROM message_media WHERE company_id = ? AND customer_id = ?`, user.companyId, customer.id);
    run(
      deps.db,
      `DELETE FROM customer_reads WHERE customer_id = ? AND user_id IN (SELECT id FROM users WHERE company_id = ?)`,
      customer.id,
      user.companyId,
    );
    run(
      deps.db,
      `DELETE FROM inbox_reads WHERE job_id IN (SELECT id FROM jobs WHERE company_id = ? AND customer_id = ?)`,
      user.companyId,
      customer.id,
    );
    run(
      deps.db,
      `INSERT INTO conversation_clears (company_id, customer_id, cleared_at) VALUES (?, ?, ?)
       ON CONFLICT(company_id, customer_id) DO UPDATE SET cleared_at = excluded.cleared_at`,
      user.companyId,
      customer.id,
      now,
    );
    run(deps.db, `DELETE FROM conversation_archives WHERE company_id = ? AND customer_id = ?`, user.companyId, customer.id);
    run(deps.db, `DELETE FROM conversation_force_unread WHERE customer_id = ? AND user_id IN (SELECT id FROM users WHERE company_id = ?)`, customer.id, user.companyId);
    run(deps.db, `DELETE FROM conversation_notes WHERE company_id = ? AND customer_id = ?`, user.companyId, customer.id);
    run(deps.db, `DELETE FROM scheduled_conversation_messages WHERE company_id = ? AND customer_id = ? AND status IN ('pending', 'sending')`, user.companyId, customer.id);
  });
  for (const item of media) {
    try {
      if (item.storage_path && existsSync(item.storage_path)) rmSync(item.storage_path, { force: true });
    } catch {
      /* leftover photo files are unused once the thread is gone */
    }
  }
  return { ok: true as const, customerId: customer.id, unreadTotal: unreadConversationCount(deps.db, user) };
}

/** Opening a thread marks it read for this person (never earlier than the newest message, so clock skew can't leave a phantom unread). */
export function markConversationRead(deps: AppDeps, user: SessionUser, customerId: string): void {
  assertCustomerVisible(deps.db, user, customerId);
  const latest = one<{ t: string | null }>(deps.db, `${ITEMS_CTE} SELECT MAX(created_at) AS t FROM items WHERE customer_id = ?`, user.companyId, user.companyId, customerId)?.t;
  const stamp = [deps.now().toISOString(), latest].filter((value): value is string => Boolean(value)).sort().at(-1)!;
  run(
    deps.db,
    `INSERT INTO customer_reads (user_id, customer_id, last_read_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id, customer_id) DO UPDATE SET last_read_at = excluded.last_read_at`,
    user.id,
    customerId,
    stamp,
  );
  run(deps.db, `DELETE FROM conversation_force_unread WHERE user_id = ? AND customer_id = ?`, user.id, customerId);
}

export function unarchiveConversation(db: DB, companyId: string, customerId: string): void {
  run(db, `DELETE FROM conversation_archives WHERE company_id = ? AND customer_id = ?`, companyId, customerId);
}

export function markConversationUnread(deps: AppDeps, user: SessionUser, customerId: string) {
  if (!hasPermission(deps.db, user, "chat_customers")) throw new ApiError(403, "FORBIDDEN", "Your role does not include texting customers.");
  const customer = assertCustomerVisible(deps.db, user, customerId);
  run(deps.db, `DELETE FROM customer_reads WHERE user_id = ? AND customer_id = ?`, user.id, customer.id);
  run(
    deps.db,
    `INSERT INTO conversation_force_unread (user_id, customer_id, marked_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id, customer_id) DO UPDATE SET marked_at = excluded.marked_at`,
    user.id,
    customer.id,
    deps.now().toISOString(),
  );
  return { ok: true as const, customerId: customer.id, unreadTotal: unreadConversationCount(deps.db, user) };
}

export function archiveConversation(deps: AppDeps, user: SessionUser, customerId: string, archived: boolean) {
  if (!hasPermission(deps.db, user, "chat_customers")) throw new ApiError(403, "FORBIDDEN", "Your role does not include texting customers.");
  const customer = assertCustomerVisible(deps.db, user, customerId);
  if (archived) {
    run(
      deps.db,
      `INSERT INTO conversation_archives (company_id, customer_id, archived_at, archived_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(company_id, customer_id) DO UPDATE SET archived_at = excluded.archived_at, archived_by = excluded.archived_by`,
      user.companyId,
      customer.id,
      deps.now().toISOString(),
      user.id,
    );
  } else {
    unarchiveConversation(deps.db, user.companyId, customer.id);
  }
  return { ok: true as const, customerId: customer.id, archived, unreadTotal: unreadConversationCount(deps.db, user) };
}

export function addConversationNote(deps: AppDeps, user: SessionUser, customerId: string, input: Record<string, unknown>) {
  if (!hasPermission(deps.db, user, "chat_customers")) throw new ApiError(403, "FORBIDDEN", "Your role does not include texting customers.");
  const customer = assertCustomerVisible(deps.db, user, customerId);
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (!body) throw new ApiError(400, "EMPTY_NOTE", "Write a note for the team.");
  if (body.length > 1500) throw new ApiError(400, "TOO_LONG", "Keep notes under 1,500 characters.");
  const noteId = id("cnote");
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO conversation_notes (id, company_id, customer_id, author_user_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    noteId,
    user.companyId,
    customer.id,
    user.id,
    body,
    now,
  );
  return { id: noteId, body, createdAt: now, authorName: user.name };
}

export function scheduleConversationMessage(deps: AppDeps, user: SessionUser, customerId: string, input: Record<string, unknown>) {
  if (!hasPermission(deps.db, user, "chat_customers")) throw new ApiError(403, "FORBIDDEN", "Your role does not include texting customers.");
  const customer = assertCustomerVisible(deps.db, user, customerId);
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (!body) throw new ApiError(400, "EMPTY_MESSAGE", "Write a message to schedule.");
  if (body.length > 1500) throw new ApiError(400, "TOO_LONG", "Keep texts under 1,500 characters.");
  const when = typeof input.scheduledFor === "string" ? new Date(input.scheduledFor) : null;
  if (!when || Number.isNaN(when.getTime())) throw new ApiError(400, "BAD_TIME", "Pick a date and time to send this text.");
  if (when.getTime() <= deps.now().getTime()) throw new ApiError(400, "BAD_TIME", "Schedule the text for a future time.");
  const blocked = sendBlockReason(deps, customer);
  if (blocked) throw new ApiError(409, "CANT_TEXT", blocked);
  let jobId: string | null = null;
  if (typeof input.jobId === "string" && input.jobId) {
    const job = one<{ id: string }>(deps.db, `SELECT id FROM jobs WHERE id = ? AND company_id = ? AND customer_id = ?`, input.jobId, user.companyId, customer.id);
    if (!job) throw new ApiError(404, "NOT_FOUND", "Job not found.");
    jobId = job.id;
  }
  let estimateId: string | null = null;
  if (typeof input.estimateId === "string" && input.estimateId) {
    const est = one<{ id: string }>(deps.db, `SELECT id FROM estimates WHERE id = ? AND company_id = ? AND customer_id = ?`, input.estimateId, user.companyId, customer.id);
    if (est) estimateId = est.id;
  }
  const scheduleId = id("ssch");
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO scheduled_conversation_messages (id, company_id, customer_id, sender_user_id, body, job_id, estimate_id, scheduled_for, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    scheduleId,
    user.companyId,
    customer.id,
    user.id,
    body,
    jobId,
    estimateId,
    when.toISOString(),
    now,
  );
  unarchiveConversation(deps.db, user.companyId, customer.id);
  return { id: scheduleId, body, scheduledFor: when.toISOString(), status: "pending" };
}

export function cancelScheduledConversationMessage(deps: AppDeps, user: SessionUser, customerId: string, scheduleId: string) {
  if (!hasPermission(deps.db, user, "chat_customers")) throw new ApiError(403, "FORBIDDEN", "Your role does not include texting customers.");
  const customer = assertCustomerVisible(deps.db, user, customerId);
  const row = one<{ id: string; status: string }>(
    deps.db,
    `SELECT id, status FROM scheduled_conversation_messages WHERE id = ? AND company_id = ? AND customer_id = ?`,
    scheduleId,
    user.companyId,
    customer.id,
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "Scheduled text not found.");
  if (row.status !== "pending") throw new ApiError(409, "NOT_PENDING", "That text is no longer waiting to send.");
  const claimed = deps.db.prepare(`UPDATE scheduled_conversation_messages SET status = 'cancelled' WHERE id = ? AND company_id = ? AND status = 'pending'`).run(scheduleId, user.companyId);
  if (!claimed.changes) throw new ApiError(409, "NOT_PENDING", "That text is no longer waiting to send.");
  return { ok: true as const, id: scheduleId, status: "cancelled" };
}

function mergeNoteThreads(db: DB, user: SessionUser, conversations: ConversationSummary[]): void {
  const notes = many<{ customer_id: string; body: string; created_at: string; first_name: string; last_name: string; phone: string | null; archived: number }>(
    db,
    `SELECT n.customer_id, n.body, n.created_at, c.first_name, c.last_name, c.phone,
            CASE WHEN a.customer_id IS NULL THEN 0 ELSE 1 END AS archived
     FROM conversation_notes n
     JOIN customers c ON c.id = n.customer_id AND c.company_id = n.company_id
     LEFT JOIN conversation_archives a ON a.company_id = n.company_id AND a.customer_id = n.customer_id
     WHERE n.company_id = ?
     ORDER BY n.created_at DESC`,
    user.companyId,
  );
  const byCustomer = new Map(conversations.map((item) => [item.customerId, item]));
  for (const row of notes) {
    const existing = byCustomer.get(row.customer_id);
    if (existing) {
      if (row.created_at > existing.lastMessage.createdAt) {
        existing.lastMessage = { body: row.body, direction: "outbound", createdAt: row.created_at, status: "note", automated: false, hasMedia: false };
      }
      continue;
    }
    try {
      assertCustomerVisible(db, user, row.customer_id);
    } catch {
      continue;
    }
    const item: ConversationSummary = {
      customerId: row.customer_id,
      customer: { firstName: row.first_name, lastName: row.last_name, phone: row.phone },
      lastMessage: { body: row.body, direction: "outbound", createdAt: row.created_at, status: "note", automated: false, hasMedia: false },
      unread: 0,
      waitingOnUs: false,
      archived: Boolean(row.archived),
    };
    conversations.push(item);
    byCustomer.set(row.customer_id, item);
  }
  conversations.sort((a, b) => b.lastMessage.createdAt.localeCompare(a.lastMessage.createdAt));
}

function mergeScheduledThreads(db: DB, user: SessionUser, conversations: ConversationSummary[]): void {
  const pending = many<{ customer_id: string; body: string; created_at: string; first_name: string; last_name: string; phone: string | null; archived: number }>(
    db,
    `SELECT s.customer_id, s.body, s.created_at, c.first_name, c.last_name, c.phone,
            CASE WHEN a.customer_id IS NULL THEN 0 ELSE 1 END AS archived
     FROM scheduled_conversation_messages s
     JOIN customers c ON c.id = s.customer_id AND c.company_id = s.company_id
     LEFT JOIN conversation_archives a ON a.company_id = s.company_id AND a.customer_id = s.customer_id
     WHERE s.company_id = ? AND s.status = 'pending'
     ORDER BY s.created_at DESC`,
    user.companyId,
  );
  const seen = new Set(conversations.map((item) => item.customerId));
  for (const row of pending) {
    if (seen.has(row.customer_id)) continue;
    try {
      assertCustomerVisible(db, user, row.customer_id);
    } catch {
      continue;
    }
    seen.add(row.customer_id);
    conversations.push({
      customerId: row.customer_id,
      customer: { firstName: row.first_name, lastName: row.last_name, phone: row.phone },
      lastMessage: { body: row.body, direction: "outbound", createdAt: row.created_at, status: "queued", automated: false, hasMedia: false },
      unread: 0,
      waitingOnUs: false,
      archived: Boolean(row.archived),
    });
  }
  conversations.sort((a, b) => b.lastMessage.createdAt.localeCompare(a.lastMessage.createdAt));
}

function conversationLinks(deps: AppDeps, user: SessionUser, customerId: string) {
  const estimate = one<{ public_token: string; number: string }>(
    deps.db,
    `SELECT public_token, number FROM estimates WHERE company_id = ? AND customer_id = ? AND public_token IS NOT NULL AND public_token != '' ORDER BY created_at DESC LIMIT 1`,
    user.companyId,
    customerId,
  );
  const invoice = one<{ public_token: string; number: string }>(
    deps.db,
    `SELECT public_token, number FROM invoices WHERE company_id = ? AND customer_id = ? AND public_token IS NOT NULL AND public_token != '' ORDER BY created_at DESC LIMIT 1`,
    user.companyId,
    customerId,
  );
  const company = one<{ name: string; slug: string; review_url: string | null; timezone: string }>(
    deps.db,
    `SELECT name, slug, review_url, timezone FROM companies WHERE id = ?`,
    user.companyId,
  );
  const review = company ? reviewUrlFor({ name: company.name, slug: company.slug, reviewUrl: company.review_url }) : "";
  return {
    timezone: company?.timezone || "America/Chicago",
    estimate: estimate ? { number: estimate.number, url: estimateLink(deps, estimate.public_token) } : null,
    invoice: invoice ? { number: invoice.number, url: payLink(deps, invoice.public_token) } : null,
    review: review || null,
  };
}

/** The newest texts in one customer's thread, oldest first, for the "AI suggest" helper. Company-scoped like the thread itself. */
export function recentThread(db: DB, user: SessionUser, customerId: string, limit = 20) {
  assertCustomerVisible(db, user, customerId);
  const rows = many<{ direction: string; body: string; automated: number; source: string; template_key: string | null; created_at: string; status: string; media_json: string | null }>(
    db,
    `${ITEMS_CTE}
     SELECT i.direction, i.body, i.automated, i.source, i.template_key, i.created_at, i.status, i.media_json
     FROM items i WHERE i.customer_id = ? AND (i.body <> '' OR i.media_json IS NOT NULL)
     ORDER BY i.created_at DESC, i.id DESC LIMIT ?`,
    user.companyId,
    user.companyId,
    customerId,
    Math.max(1, Math.min(40, Math.floor(limit))),
  );
  return rows.reverse().map((row) => ({
    inbound: isInbound(row.direction),
    body: row.body,
    automated: Boolean(row.automated) || row.source !== "text",
    hasMedia: parseMedia(row.media_json).length > 0,
    createdAt: row.created_at,
  }));
}

/** Why a text can't go to this customer right now (opted out, no mobile number, texting off), or null. Shared with sending. */
export function textBlockReason(deps: AppDeps, user: SessionUser, customerId: string): string | null {
  return sendBlockReason(deps, assertCustomerVisible(deps.db, user, customerId));
}

const SOURCE_LABEL: Record<string, string> = { estimate: "Estimate text", invoice: "Invoice / receipt text", outbox: "Automatic text" };
const TEMPLATE_LABEL: Record<string, string> = {
  job_scheduled: "Job scheduled",
  on_my_way: "On my way",
  job_complete: "Job finished",
  job_reminder: "Reminder",
};

/** The full thread for one customer, oldest first, plus quick replies and the jobs/estimates it can be tied to. */
export function getConversation(deps: AppDeps, user: SessionUser, customerId: string, opts: { markRead?: boolean } = {}) {
  const customer = assertCustomerVisible(deps.db, user, customerId);
  const publicDemo = isPublicDemoCompany(customer.company_id);
  const demo = isSimulatedInbox(deps, customer.company_id);
  const rows = many<{
    id: string;
    job_id: string | null;
    estimate_id: string | null;
    direction: string;
    body: string;
    status: string;
    automated: number;
    template_key: string | null;
    sender_name: string | null;
    media_json: string | null;
    error: string | null;
    created_at: string;
    simulated: number;
    source: string;
    job_number: string | null;
  }>(
    deps.db,
    `${ITEMS_CTE}
     SELECT i.id, i.job_id, i.estimate_id, i.direction, i.body, i.status, i.automated, i.template_key, u.name AS sender_name,
            i.media_json, i.error, i.created_at, i.simulated, i.source, j.number AS job_number
     FROM items i
     LEFT JOIN users u ON u.id = i.sender_user_id
     LEFT JOIN jobs j ON j.id = i.job_id
     WHERE i.customer_id = ?
     ORDER BY i.created_at, i.id
     LIMIT 500`,
    user.companyId,
    user.companyId,
    customerId,
  );
  const lastRead = one<{ last_read_at: string }>(deps.db, `SELECT last_read_at FROM customer_reads WHERE user_id = ? AND customer_id = ?`, user.id, customerId)?.last_read_at ?? null;
  const messages = rows.map((row) => {
    const inbound = isInbound(row.direction);
    const label = inbound
      ? null
      : row.source !== "text"
        ? SOURCE_LABEL[row.source] ?? "Automatic text"
        : row.automated
          ? TEMPLATE_LABEL[row.template_key ?? ""] ?? "Automatic text"
          : row.template_key
            ? TEMPLATE_LABEL[row.template_key] ?? null
            : null;
    return {
      id: row.id,
      direction: inbound ? "inbound" : "outbound",
      body: row.body,
      media: parseMedia(row.media_json),
      createdAt: row.created_at,
      status: row.status,
      statusLabel: statusLabel(row.status, demo, inbound),
      automated: Boolean(row.automated),
      label,
      senderName: inbound ? null : row.automated || row.source !== "text" ? "Automatic" : row.sender_name,
      jobId: row.job_id,
      jobNumber: row.job_number,
      estimateId: row.estimate_id,
      error: row.status === "sent" ? null : row.error,
      simulated: Boolean(row.simulated),
      unread: inbound && (!lastRead || row.created_at > lastRead),
      kind: "sms" as const,
    };
  });
  const notes = many<{ id: string; body: string; created_at: string; author_name: string | null }>(
    deps.db,
    `SELECT n.id, n.body, n.created_at, u.name AS author_name
     FROM conversation_notes n LEFT JOIN users u ON u.id = n.author_user_id
     WHERE n.company_id = ? AND n.customer_id = ?
     ORDER BY n.created_at, n.id`,
    user.companyId,
    customerId,
  );
  const scheduled = many<{ id: string; body: string; scheduled_for: string; created_at: string; status: string; error: string | null; sender_name: string | null }>(
    deps.db,
    `SELECT s.id, s.body, s.scheduled_for, s.created_at, s.status, s.error, u.name AS sender_name
     FROM scheduled_conversation_messages s LEFT JOIN users u ON u.id = s.sender_user_id
     WHERE s.company_id = ? AND s.customer_id = ? AND s.status IN ('pending', 'failed')
     ORDER BY s.scheduled_for, s.id`,
    user.companyId,
    customerId,
  );
  const timeline = [
    ...messages,
    ...notes.map((note) => ({
      id: note.id,
      direction: "note",
      body: note.body,
      media: [] as MediaItem[],
      createdAt: note.created_at,
      status: "note",
      statusLabel: "Internal note",
      automated: false,
      label: "Internal note · not sent to the customer",
      senderName: note.author_name,
      jobId: null,
      jobNumber: null,
      estimateId: null,
      error: null,
      simulated: false,
      unread: false,
      kind: "note" as const,
    })),
    ...scheduled.map((item) => ({
      id: item.id,
      direction: "outbound",
      body: item.body,
      media: [] as MediaItem[],
      createdAt: item.scheduled_for,
      status: item.status === "pending" ? "queued" : "failed",
      statusLabel: item.status === "pending" ? "Scheduled" : "Failed",
      automated: false,
      label: item.status === "pending" ? "Scheduled text" : "Scheduled text failed",
      senderName: item.sender_name,
      jobId: null,
      jobNumber: null,
      estimateId: null,
      error: item.error,
      simulated: false,
      unread: false,
      kind: "scheduled" as const,
      scheduledFor: item.scheduled_for,
      scheduleId: item.id,
    })),
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const jobs = many<{ id: string; number: string; title: string; status: string }>(
    deps.db,
    `SELECT j.id, j.number, j.title, j.status FROM jobs j WHERE j.customer_id = ? AND j.company_id = ?
     ${canDispatch(user.role) ? "" : `AND (${user.crewIds.length ? `j.crew_id IN (${user.crewIds.map(() => "?").join(",")}) OR ` : ""}${assigneeMatchSql("j")})`}
     ORDER BY (j.status = 'complete'), j.scheduled_start DESC, j.created_at DESC LIMIT 20`,
    customerId,
    user.companyId,
    ...(canDispatch(user.role) ? [] : [...user.crewIds, user.id, user.id]),
  );
  const company = one<{ name: string; shop_phone: string | null }>(deps.db, `SELECT name, shop_phone FROM companies WHERE id = ?`, user.companyId);
  const templates = quickReplies(deps.db, user, customer, company?.name ?? "our team");
  if (opts.markRead !== false) markConversationRead(deps, user, customerId);
  const blocked = sendBlockReason(deps, customer);
  const links = conversationLinks(deps, user, customer.id);
  const archived = Boolean(one(deps.db, `SELECT customer_id FROM conversation_archives WHERE company_id = ? AND customer_id = ?`, user.companyId, customer.id));
  return {
    customer: {
      id: customer.id,
      firstName: customer.first_name,
      lastName: customer.last_name,
      phone: customer.phone,
      smsOptedOut: Boolean(customer.sms_opted_out),
      phoneType: customer.phone_type ?? "mobile",
    },
    messages: timeline,
    jobs: jobs.map((job) => ({ id: job.id, number: job.number, title: job.title, status: job.status })),
    templates,
    canSend: !blocked,
    blocked,
    demo,
    canSimulateReply: demoSimulationAllowed(),
    // The app shows the AI suggest button only when the server has it (older servers don't).
    aiSuggest: !blocked,
    archived,
    timezone: links.timezone,
    links: { estimate: links.estimate, invoice: links.invoice, review: links.review },
    badges: {
      optedOut: Boolean(customer.sms_opted_out),
      blocked: blocked,
      landline: (customer.phone_type ?? "mobile") !== "mobile",
    },
    note: publicDemo
      ? "Public demo: replies stay in this thread and are marked as not sent. Nothing goes to a real phone."
      : demo && demoSimulationAllowed()
        ? "Demo: texts are saved here but never sent to a real phone. Use “Simulate customer reply” to test a reply and the push alert."
        : demo
          ? "Demo: replies stay in this thread and are marked as not sent. Nothing goes to a real phone."
          : "Texts go out from your company's business number, not your cell.",
  };
}

function statusLabel(status: string, demo: boolean, inbound: boolean): string {
  if (inbound) return "Received";
  if (status === "sent") return demo ? "Sent (demo, not delivered)" : "Sent";
  if (status === "queued") return "Scheduled";
  if (status === "draft") return "Saved as draft (texting is off)";
  if (status === "blocked") return demo ? "Logged (demo, not delivered)" : "Not sent";
  if (status === "skipped") return demo ? "Logged (demo, not delivered)" : "Not sent";
  if (status === "failed") return "Failed";
  return status;
}

/** Saved replies (HCP "canned responses"): a few built-ins plus the company's own message templates. */
function quickReplies(db: DB, user: SessionUser, customer: CustomerBits, companyName: string): { key: string; label: string; body: string }[] {
  const vars = {
    first_name: customer.first_name || "there",
    last_name: customer.last_name || "",
    company_name: companyName,
    company_phone: "",
    crew_lead: user.name.split(/\s+/)[0] || "our team",
    eta: "about 20 minutes",
    job_date: "the scheduled day",
    job_time: "the scheduled time",
    area: "floor",
  };
  const builtIns = [
    { key: "qr_thanks", label: "Thanks", body: "Thanks, {first_name}! We'll be in touch shortly." },
    { key: "qr_call", label: "Call you", body: "Hi {first_name}, this is {crew_lead} with {company_name}. Is now a good time for a quick call?" },
    { key: "qr_photos", label: "Ask for photos", body: "Hi {first_name}, could you text us a couple of photos of the area? It helps us give you an accurate price." },
    { key: "qr_omw", label: "On my way", body: "Hi {first_name}, {crew_lead} from {company_name} is on the way. See you in {eta}." },
    { key: "qr_schedule", label: "Scheduling", body: "Hi {first_name}, what day and time work best for you this week?" },
  ];
  const own = many<{ key: string; name: string; body: string }>(db, `SELECT key, name, body FROM message_templates WHERE company_id = ? AND automated = 0 ORDER BY name`, user.companyId);
  const render = (body: string) => renderTemplate(body, vars).replace(/[ \t]+([,.!?])/g, "$1").trim();
  // A company's own template with the same name wins, so a thread never shows two "On my way" chips.
  const ownLabels = new Set(own.map((item) => item.name.trim().toLowerCase()));
  return [
    ...builtIns.filter((item) => !ownLabels.has(item.label.toLowerCase())).map((item) => ({ key: item.key, label: item.label, body: render(item.body) })),
    ...own.map((item) => ({ key: `tpl_${item.key}`, label: item.name, body: render(item.body).replace(`\n\n${SMS_OPT_OUT_FOOTER}`, "") })),
  ];
}

function sendBlockReason(deps: AppDeps, customer: CustomerBits): string | null {
  if (customer.sms_opted_out || phoneOptedOut(deps.db, customer.company_id, customer.phone)) return "This customer replied STOP. Call them instead.";
  if (customer.updates_enabled === 0) return "Updates by text and email are turned off for this customer.";
  if (!customer.phone) return "No phone number on file for this customer.";
  if ((customer.phone_type ?? "mobile") !== "mobile") return "Texts only go to mobile numbers.";
  // Demo inboxes skip the contact link and the A2P switch. Opt-out, missing phone, and landlines still block.
  if (isSimulatedInbox(deps, customer.company_id)) return null;
  // Live outbound on: a missing GoHighLevel contact is looked up or created when the text is sent.
  if (ghlDelivery(deps.db, customer.company_id) === "direct") return null;
  if (!customer.ghl_contact_id) return "This customer isn't linked to a GoHighLevel contact yet, so texts can't go out.";
  return "Texting is turned off for this company until A2P texting is approved and switched on.";
}

/* ---------------- photos (MMS) ---------------- */

const MAX_MEDIA = 3;

function saveMedia(deps: AppDeps, user: SessionUser, customerId: string, input: unknown): MediaItem[] {
  if (!Array.isArray(input) || input.length === 0) return [];
  if (input.length > MAX_MEDIA) throw new ApiError(400, "TOO_MANY_PHOTOS", `Send up to ${MAX_MEDIA} photos at a time.`);
  const out: MediaItem[] = [];
  for (const raw of input) {
    const item = (raw ?? {}) as { contentType?: unknown; dataBase64?: unknown };
    const contentType = String(item.contentType ?? "").toLowerCase();
    const ext = IMAGE_TYPES[contentType];
    if (!ext) throw new ApiError(400, "BAD_FILE", "Use a JPEG, PNG, WebP, or HEIC photo.");
    const bytes = Buffer.from(String(item.dataBase64 ?? "").replace(/^data:[^;]+;base64,/, ""), "base64");
    // Carriers cap MMS around 1–5 MB; keep each photo small.
    if (!bytes.length || bytes.length > 5_000_000) throw new ApiError(413, "FILE_TOO_LARGE", "Photos need to be under 5 MB.");
    const mediaId = id("mmed");
    const token = randomBytes(18).toString("base64url");
    const dir = path.join(deps.uploadDir, user.companyId, "messages", customerId);
    mkdirSync(dir, { recursive: true });
    const storagePath = path.join(dir, `${mediaId}.${ext}`);
    writeFileSync(storagePath, bytes);
    run(
      deps.db,
      `INSERT INTO message_media (id, company_id, customer_id, token, storage_path, content_type, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      mediaId,
      user.companyId,
      customerId,
      token,
      storagePath,
      contentType,
      user.id,
      deps.now().toISOString(),
    );
    out.push({ url: `${deps.publicApiUrl.replace(/\/$/, "")}/public/message-media/${token}`, contentType });
  }
  return out;
}

/** Public, unguessable link to a photo sent from a thread (the texting provider fetches it to deliver the MMS). */
export function readMessageMedia(db: DB, token: string): { bytes: Uint8Array<ArrayBuffer>; contentType: string } | null {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const row = one<{ storage_path: string; content_type: string; company_id: string }>(db, `SELECT storage_path, content_type, company_id FROM message_media WHERE token = ?`, token);
  if (!row) return null;
  const company = one<{ status: string }>(db, `SELECT status FROM companies WHERE id = ?`, row.company_id);
  if (!company || company.status === "closed") return null;
  try {
    const file = readFileSync(row.storage_path);
    const bytes = new Uint8Array(new ArrayBuffer(file.length));
    bytes.set(file);
    return { bytes, contentType: row.content_type };
  } catch {
    return null;
  }
}

/* ---------------- sending ---------------- */

/**
 * Send a text from the thread. Same rules as every SPL text: opted-out and non-mobile numbers are blocked; live sends need
 * the company's direct-send switch. A customer with no GoHighLevel contact yet is looked up or created on send, then the
 * id is saved so later texts and inbound replies match. On the demo nothing is delivered: it's recorded as sent (demo).
 * The opt-out line is added to the first text a customer gets from the thread, not to every reply.
 */
export async function sendConversationMessage(deps: AppDeps, user: SessionUser, customerId: string, input: Record<string, unknown>) {
  if (!hasPermission(deps.db, user, "chat_customers")) throw new ApiError(403, "FORBIDDEN", "Your role does not include texting customers.");
  const customer = assertCustomerVisible(deps.db, user, customerId);
  const typed = typeof input.body === "string" ? input.body.trim() : "";
  if (typed.length > 1500) throw new ApiError(400, "TOO_LONG", "Keep texts under 1,500 characters.");
  let jobId: string | null = null;
  if (typeof input.jobId === "string" && input.jobId) {
    const job = one<{ id: string }>(deps.db, `SELECT id FROM jobs WHERE id = ? AND company_id = ? AND customer_id = ?`, input.jobId, user.companyId, customer.id);
    if (!job) throw new ApiError(404, "NOT_FOUND", "Job not found.");
    if (!canDispatch(user.role) && !jobAssigneeIds(deps.db, job.id).includes(user.id)) {
      const crew = one<{ crew_id: string | null }>(deps.db, `SELECT crew_id FROM jobs WHERE id = ?`, job.id)?.crew_id;
      if (!crew || !user.crewIds.includes(crew)) throw new ApiError(404, "NOT_FOUND", "Job not found.");
    }
    jobId = job.id;
  }
  let estimateId: string | null = null;
  if (typeof input.estimateId === "string" && input.estimateId) {
    const est = one<{ id: string }>(deps.db, `SELECT id FROM estimates WHERE id = ? AND company_id = ? AND customer_id = ?`, input.estimateId, user.companyId, customer.id);
    if (est) estimateId = est.id;
  }
  const blocked = sendBlockReason(deps, customer);
  if (blocked) throw new ApiError(409, "CANT_TEXT", blocked);
  const media = saveMedia(deps, user, customer.id, input.media);
  if (!typed && media.length === 0) throw new ApiError(400, "EMPTY_MESSAGE", "Write a message or add a photo.");
  const earlier = one<{ n: number }>(deps.db, `SELECT COUNT(*) AS n FROM messages WHERE company_id = ? AND customer_id = ? AND direction = 'outbound' AND status = 'sent'`, user.companyId, customer.id)?.n ?? 0;
  const drafted = earlier === 0 && typed && !typed.includes(SMS_OPT_OUT_FOOTER) ? `${typed}\n\n${SMS_OPT_OUT_FOOTER}` : typed;
  const body = typed ? withFirstSmsNotice(deps.db, user.companyId, customer.phone, drafted) : drafted;
  const now = deps.now();
  // Public Bayshore demo, Sample Coatings, Demo Floors, and the whole DEMO_MODE server: always simulated, even if this
  // process's GoHighLevel client is live. A real company falls through and uses its own client.
  const publicDemo = isPublicDemoCompany(user.companyId);
  const demo = isSimulatedInbox(deps, user.companyId);
  let status: "sent" | "failed" = "sent";
  let error: string | null = null;
  let providerId: string | null = null;
  let conversationId: string | null = null;
  if (demo) {
    // Never reaches a phone. The mock client (tests / local) only records the call; the demo server doesn't even do that.
    if (process.env.DEMO_MODE !== "1" && deps.ghl.mode === "mock" && !publicDemo) {
      const sent = await deps.ghl.sendSms({ locationId: "", contactId: customer.ghl_contact_id ?? customer.id, message: body, fromNumber: "", attachments: media.map((item) => item.url) });
      providerId = sent.messageId;
      conversationId = sent.conversationId;
    } else {
      providerId = `demo_${id("m")}`;
    }
  } else {
    const connection = one<{ location_id: string; sms_from_number: string }>(deps.db, `SELECT location_id, sms_from_number FROM ghl_connections WHERE company_id = ?`, user.companyId);
    const linked = await resolveTextContact(deps, { companyId: user.companyId, customerId: customer.id });
    if (!linked.ok) throw new ApiError(409, "CANT_TEXT", linked.reason);
    if (syncCustomerSmsOptOut(deps.db, user.companyId, customer.id)) throw new ApiError(409, "CANT_TEXT", "This customer replied STOP. Call them instead.");
    try {
      const sent = await ghlFor(deps, user.companyId).sendSms({
        locationId: connection?.location_id ?? "",
        contactId: linked.contactId,
        message: body,
        fromNumber: connection?.sms_from_number ?? "",
        attachments: media.map((item) => item.url),
      });
      providerId = sent.messageId;
      conversationId = sent.conversationId;
    } catch (err) {
      status = "failed";
      error = err instanceof Error ? err.message : "Text failed";
    }
  }
  const messageId = id("sms");
  run(
    deps.db,
    `INSERT INTO messages (id, company_id, job_id, customer_id, estimate_id, ghl_conversation_id, ghl_message_id, direction, body, template_key,
       automated, sender_user_id, status, quiet_hours_warning, attempts, error, media_json, simulated, created_at, sent_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'outbound', ?, ?, 0, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
    messageId,
    user.companyId,
    jobId,
    customer.id,
    estimateId,
    conversationId,
    providerId,
    body,
    typeof input.templateKey === "string" ? input.templateKey.slice(0, 60) : null,
    user.id,
    status,
    status === "failed" ? 1 : 0,
    error,
    media.length ? JSON.stringify(media) : null,
    demo ? 1 : 0,
    now.toISOString(),
    status === "sent" ? now.toISOString() : null,
  );
  logSync(deps.db, { companyId: user.companyId, jobId, direction: "out", action: "sms", status: status === "sent" ? "ok" : "failed", detail: { thread: true, demo, photos: media.length }, now });
  unarchiveConversation(deps.db, user.companyId, customer.id);
  markConversationRead(deps, user, customer.id);
  if (status === "failed") throw new ApiError(502, "TEXT_FAILED", error ?? "Text failed");
  return { id: messageId, status, demo, body, media };
}

/* ---------------- inbound ---------------- */

/** Find the customer a text came from, inside one company only: GoHighLevel contact id first, then phone number. */
export function matchInboundCustomer(db: DB, companyId: string, input: { contactId?: string | null; phone?: string | null }): CustomerBits | undefined {
  const found = findInboundCustomer(db, companyId, input);
  if (found && syncCustomerSmsOptOut(db, companyId, found.id, !found.phone ? input.phone : null)) {
    return { ...found, sms_opted_out: 1 };
  }
  return found;
}

function findInboundCustomer(db: DB, companyId: string, input: { contactId?: string | null; phone?: string | null }): CustomerBits | undefined {
  const cols = `id, company_id, first_name, last_name, phone, ghl_contact_id, sms_opted_out, phone_type, updates_enabled`;
  if (input.contactId) {
    const byContact = one<CustomerBits>(db, `SELECT ${cols} FROM customers WHERE company_id = ? AND ghl_contact_id = ?`, companyId, input.contactId);
    if (byContact) return byContact;
  }
  const phone = normalizePhone(input.phone ?? null);
  if (!phone) return undefined;
  const last10 = phone.replace(/\D/g, "").slice(-10);
  // Prefer a customer with a job, then the most recently updated one.
  return one<CustomerBits>(
    db,
    `SELECT ${cols} FROM customers c WHERE c.company_id = ? AND c.phone IS NOT NULL AND (c.phone = ? OR substr(replace(replace(replace(replace(replace(c.phone, '+', ''), '-', ''), ' ', ''), '(', ''), ')', ''), -10) = ?)
     ORDER BY EXISTS (SELECT 1 FROM jobs j WHERE j.customer_id = c.id) DESC, c.updated_at DESC LIMIT 1`,
    companyId,
    phone,
    last10,
  );
}

/** The customer's current job (open first, newest), for tying a reply to a job and alerting the people on it. */
function currentJob(db: DB, customerId: string): { id: string; number: string } | undefined {
  return (
    one<{ id: string; number: string }>(db, `SELECT id, number FROM jobs WHERE customer_id = ? AND status != 'complete' ORDER BY created_at DESC LIMIT 1`, customerId) ??
    one<{ id: string; number: string }>(db, `SELECT id, number FROM jobs WHERE customer_id = ? ORDER BY created_at DESC LIMIT 1`, customerId)
  );
}

/** Who gets the push for a customer's reply: everyone on the customer's open jobs (people and crew), plus owner and office. Only people allowed to text customers. */
export function replyRecipients(db: DB, companyId: string, customerId: string): string[] {
  const ids = new Set<string>();
  const jobs = many<{ id: string; crew_id: string | null }>(db, `SELECT id, crew_id FROM jobs WHERE customer_id = ? AND company_id = ? AND status != 'complete'`, customerId, companyId);
  for (const job of jobs) {
    for (const person of jobAssigneeIds(db, job.id)) ids.add(person);
    if (job.crew_id) for (const row of many<{ user_id: string }>(db, `SELECT user_id FROM crew_members WHERE crew_id = ?`, job.crew_id)) ids.add(row.user_id);
  }
  for (const row of many<{ id: string; role: string }>(db, `SELECT id, role FROM users WHERE company_id = ? AND active = 1`, companyId)) {
    if (canDispatch(row.role as never)) ids.add(row.id);
  }
  const people = many<{ id: string; role: string; active: number; company_id: string; deleted_at: string | null }>(
    db,
    `SELECT id, role, active, company_id, deleted_at FROM users WHERE id IN (${[...ids].map(() => "?").join(",") || "NULL"})`,
    ...ids,
  );
  return people
    .filter((person) => person.company_id === companyId && person.active === 1 && !person.deleted_at && hasPermission(db, { id: person.id, role: person.role as never }, "chat_customers"))
    .map((person) => person.id)
    .sort();
}

/**
 * Store a customer's text in their thread and alert the team. Used by the GoHighLevel webhook and the demo simulator.
 * Provider message ids are de-duplicated so a retried webhook doesn't post twice.
 */
export async function recordInboundText(
  deps: AppDeps,
  companyId: string,
  customer: CustomerBits,
  input: { body: string; media?: MediaItem[]; providerMessageId?: string | null; simulated?: boolean; jobId?: string | null },
): Promise<{ messageId: string; jobId: string | null; duplicate: boolean; notified: number }> {
  if (customer.company_id !== companyId) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
  if (input.providerMessageId) {
    if (providerIdWasDeleted(deps.db, companyId, input.providerMessageId)) {
      return { messageId: "", jobId: null, duplicate: true, notified: 0 };
    }
    const seen = one<{ id: string; job_id: string | null }>(deps.db, `SELECT id, job_id FROM messages WHERE company_id = ? AND ghl_message_id = ?`, companyId, input.providerMessageId);
    if (seen) return { messageId: seen.id, jobId: seen.job_id, duplicate: true, notified: 0 };
  }
  const job = input.jobId ? { id: input.jobId } : currentJob(deps.db, customer.id);
  const now = deps.now().toISOString();
  const messageId = id("sms");
  const media = (input.media ?? []).slice(0, 10);
  run(
    deps.db,
    `INSERT INTO messages (id, company_id, job_id, customer_id, ghl_message_id, direction, body, automated, status, media_json, simulated, created_at)
     VALUES (?, ?, ?, ?, ?, 'inbound', ?, 0, 'sent', ?, ?, ?)`,
    messageId,
    companyId,
    job?.id ?? null,
    customer.id,
    input.providerMessageId ?? null,
    input.body,
    media.length ? JSON.stringify(media) : null,
    input.simulated ? 1 : 0,
    now,
  );
  if (isStopKeyword(input.body) || isStartKeyword(input.body) || isHelpKeyword(input.body)) {
    await handleInboundSmsKeywords(deps, companyId, { customerId: customer.id, phone: customer.phone, body: input.body });
  }
  unarchiveConversation(deps.db, companyId, customer.id);
  const name = `${customer.first_name} ${customer.last_name}`.trim() || "A customer";
  const preview = input.body.replace(/\s+/g, " ").trim();
  const notified = await notifyUsers(deps, {
    companyId,
    userIds: replyRecipients(deps.db, companyId, customer.id),
    kind: "customer_message",
    refId: messageId,
    title: `New text from ${name}`,
    body: preview ? (preview.length > 120 ? `${preview.slice(0, 119)}…` : preview) : media.length ? "Sent a photo" : "New message",
    data: { customerId: customer.id },
  });
  return { messageId, jobId: job?.id ?? null, duplicate: false, notified };
}

/** A text the office sent from GoHighLevel itself (not through SPL): shown in the thread as outbound, never as a customer reply. */
export function recordProviderOutbound(deps: AppDeps, companyId: string, customer: CustomerBits, input: { body: string; media?: MediaItem[]; providerMessageId?: string | null }): { messageId: string; duplicate: boolean } {
  if (input.providerMessageId) {
    if (providerIdWasDeleted(deps.db, companyId, input.providerMessageId)) return { messageId: "", duplicate: true };
    const seen = one<{ id: string }>(deps.db, `SELECT id FROM messages WHERE company_id = ? AND ghl_message_id = ?`, companyId, input.providerMessageId);
    if (seen) return { messageId: seen.id, duplicate: true };
  }
  // Our own sends echo back without an id we know about only if GoHighLevel changed the id; skip exact repeats within 2 minutes.
  const since = new Date(deps.now().getTime() - 120_000).toISOString();
  const echo = one<{ id: string }>(deps.db, `SELECT id FROM messages WHERE company_id = ? AND customer_id = ? AND direction = 'outbound' AND body = ? AND created_at >= ?`, companyId, customer.id, input.body, since);
  if (echo) return { messageId: echo.id, duplicate: true };
  const messageId = id("sms");
  const now = deps.now().toISOString();
  const job = currentJob(deps.db, customer.id);
  run(
    deps.db,
    `INSERT INTO messages (id, company_id, job_id, customer_id, ghl_message_id, direction, body, automated, status, media_json, created_at, sent_at)
     VALUES (?, ?, ?, ?, ?, 'outbound', ?, 0, 'sent', ?, ?, ?)`,
    messageId,
    companyId,
    job?.id ?? null,
    customer.id,
    input.providerMessageId ?? null,
    input.body,
    input.media?.length ? JSON.stringify(input.media) : null,
    now,
    now,
  );
  unarchiveConversation(deps.db, companyId, customer.id);
  return { messageId, duplicate: false };
}

/* ---------------- demo: simulate a customer reply ---------------- */

export function demoSimulationAllowed(): boolean {
  return process.env.DEMO_MODE === "1" || process.env.NODE_ENV === "test";
}

const SAMPLE_REPLIES = [
  "Sounds good, thank you! What time should I expect the crew?",
  "Can we move it to Thursday morning instead?",
  "Got the estimate. Does the price include the flake color we talked about?",
  "Thanks! I'll make sure the garage is cleared out the night before.",
  "Is there anything I need to do to get the floor ready?",
];

/**
 * Demo only: pretend the customer texted back. Runs the same path as a real reply (stored in the thread, push to the team).
 * delaySeconds (0–60) gives a tester time to lock the phone and watch the push arrive.
 */
export async function simulateCustomerReply(deps: AppDeps, user: SessionUser, customerId: string, input: Record<string, unknown>) {
  if (!demoSimulationAllowed()) throw new ApiError(404, "NOT_FOUND", "Not found.");
  const customer = assertCustomerVisible(deps.db, user, customerId);
  const typed = typeof input.body === "string" ? input.body.trim().slice(0, 600) : "";
  const count = one<{ n: number }>(deps.db, `SELECT COUNT(*) AS n FROM messages WHERE customer_id = ? AND direction = 'inbound'`, customer.id)?.n ?? 0;
  const body = typed || SAMPLE_REPLIES[count % SAMPLE_REPLIES.length]!;
  const delay = Math.max(0, Math.min(60, Number(input.delaySeconds) || 0));
  const go = () => recordInboundText(deps, user.companyId, customer, { body, simulated: true });
  if (delay > 0 && process.env.NODE_ENV !== "test") {
    setTimeout(() => {
      go().catch((error: unknown) => console.error("Simulated reply failed", error instanceof Error ? error.message : error));
    }, delay * 1000).unref?.();
    return { scheduled: true, delaySeconds: delay, body };
  }
  const result = await go();
  return { scheduled: false, delaySeconds: 0, body, messageId: result.messageId, notified: result.notified };
}
