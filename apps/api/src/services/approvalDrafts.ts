/**
 * HCP-gap items 6 and 9: estimate follow-ups and invoice reminders.
 * The sweep only QUEUES drafts. Nothing reaches a customer until someone in the office
 * approves the draft, and even then it goes through recordCustomerSend (outbox + the
 * company's GoHighLevel delivery rules, which stay blocked unless outbound is switched on).
 */
import { addDaysKey, canDispatch, dateKeyInZone, formatMoney } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { estimateLink, recordCustomerSend } from "./office";
import { invoiceBalances, payLink } from "./payments";
import { withStopFooter } from "./compliance";
import type { AppDeps, JobRow, SessionUser } from "./types";
import { buildReviewRequestCopy } from "./jobMarketing";

export type DraftKind = "estimate_followup" | "invoice_reminder" | "review_request";
const DAY = 86_400_000;
const FOLLOWUP_KEYS = ["estimate_followup_1", "estimate_followup_3", "estimate_followup_5"];

type Setting = { key: string; channel: string; enabled: number; subject: string | null; body: string; config_json: string | null };
type Customer = { id: string; first_name: string | null; last_name: string | null; phone: string | null; email: string | null; sms_opted_out: number; phone_type: string | null };

function setting(db: DB, companyId: string, key: string, channel: string): Setting | undefined {
  return one<Setting>(db, `SELECT key, channel, enabled, subject, body, config_json FROM notification_settings WHERE company_id = ? AND key = ? AND channel = ?`, companyId, key, channel);
}
function config(row: Setting | undefined): Record<string, unknown> {
  try {
    return row?.config_json ? (JSON.parse(row.config_json) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
function zoneOf(db: DB, companyId: string): string {
  const row = one<{ timezone: string | null }>(db, `SELECT timezone FROM companies WHERE id = ?`, companyId);
  const conn = one<{ timezone: string | null }>(db, `SELECT timezone FROM ghl_connections WHERE company_id = ?`, companyId);
  return conn?.timezone || row?.timezone || "America/Chicago";
}
function fill(template: string, vars: Record<string, string>): string {
  return template
    .replace(/\{([^{}]+)\}/g, (_, name: string) => vars[name.trim()] ?? "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}
function customer(db: DB, customerId: string): Customer | undefined {
  return one<Customer>(db, `SELECT id, first_name, last_name, phone, email, sms_opted_out, phone_type FROM customers WHERE id = ?`, customerId);
}
function companyVars(db: DB, companyId: string) {
  const company = one<{ name: string; shop_phone: string | null }>(db, `SELECT name, shop_phone FROM companies WHERE id = ?`, companyId);
  return { "Company Name": company?.name ?? "your contractor", "Company Phone": company?.shop_phone ?? "" };
}
function textable(c: Customer | undefined): boolean {
  return Boolean(c?.phone && !c.sms_opted_out && (c.phone_type ?? "mobile") === "mobile");
}

function insertDraft(db: DB, row: { companyId: string; kind: DraftKind; refId: string; step: number; channel: "text" | "email"; to: string | null; subject: string | null; body: string; dueAt: string; now: string }): boolean {
  const exists = one<{ id: string }>(db, `SELECT id FROM approval_drafts WHERE company_id = ? AND kind = ? AND ref_id = ? AND step = ?`, row.companyId, row.kind, row.refId, row.step);
  if (exists) return false;
  run(
    db,
    `INSERT INTO approval_drafts (id, company_id, kind, ref_id, step, channel, to_address, subject, body, status, due_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    id("adr"),
    row.companyId,
    row.kind,
    row.refId,
    row.step,
    row.channel,
    row.to,
    row.subject,
    row.body,
    row.dueAt,
    row.now,
  );
  return true;
}

/** Estimates waiting on the customer get follow-up drafts 1, 3 and 5 days after they were sent (per the notification settings). */
export function queueEstimateFollowups(deps: AppDeps, companyId: string): number {
  const db = deps.db;
  const now = deps.now();
  // Anything that is no longer waiting on the customer: drop its pending drafts.
  run(
    db,
    `UPDATE approval_drafts SET status = 'canceled', decided_at = ? WHERE company_id = ? AND kind = 'estimate_followup' AND status = 'pending'
       AND ref_id NOT IN (SELECT id FROM estimates WHERE company_id = ? AND status = 'awaiting_approval')`,
    now.toISOString(),
    companyId,
    companyId,
  );
  const steps = FOLLOWUP_KEYS.map((key, index) => ({ index: index + 1, row: setting(db, companyId, key, "text") })).filter((item) => item.row?.enabled);
  if (!steps.length) return 0;
  const today = dateKeyInZone(now, zoneOf(db, companyId));
  const estimates = many<{ id: string; number: string; customer_id: string; sent_at: string; public_token: string; expiration_date: string | null }>(
    db,
    `SELECT id, number, customer_id, sent_at, public_token, expiration_date FROM estimates WHERE company_id = ? AND status = 'awaiting_approval' AND sent_at IS NOT NULL`,
    companyId,
  );
  let queued = 0;
  for (const estimate of estimates) {
    if (estimate.expiration_date && estimate.expiration_date.slice(0, 10) < today) continue;
    // Older than 30 days: too stale to start a sequence (keeps the first run from flooding the queue).
    if (now.getTime() - new Date(estimate.sent_at).getTime() > 30 * DAY) continue;
    const person = customer(db, estimate.customer_id);
    if (!textable(person)) continue;
    for (const step of steps) {
      const days = Number(config(step.row).daysAfter ?? [1, 3, 5][step.index - 1]);
      const due = new Date(new Date(estimate.sent_at).getTime() + days * DAY);
      if (due.getTime() > now.getTime()) continue;
      const link = estimateLink(deps, estimate.public_token);
      const vars = { ...companyVars(db, companyId), "Customer First Name": person?.first_name?.trim() || "there", "Estimate Number": estimate.number };
      const text = fill(step.row!.body, vars);
      const body = `${text}${text.includes(link) ? "" : ` You can review it here: ${link}`}`;
      if (insertDraft(db, { companyId, kind: "estimate_followup", refId: estimate.id, step: step.index, channel: "text", to: person?.phone ?? null, subject: null, body, dueAt: due.toISOString(), now: now.toISOString() })) queued += 1;
    }
  }
  return queued;
}

/** Past-due invoices with a balance get a reminder draft the day after the due date, then every N days (max M). Off until the office turns it on. */
export function queueInvoiceReminders(deps: AppDeps, companyId: string): number {
  const db = deps.db;
  const now = deps.now();
  const balances = invoiceBalances(db, companyId);
  const open = new Set(balances.filter((item) => item.balance > 0.004).map((item) => item.id));
  for (const draft of many<{ id: string; ref_id: string }>(db, `SELECT id, ref_id FROM approval_drafts WHERE company_id = ? AND kind = 'invoice_reminder' AND status = 'pending'`, companyId)) {
    if (!open.has(draft.ref_id)) run(db, `UPDATE approval_drafts SET status = 'canceled', decided_at = ? WHERE id = ? AND company_id = ?`, now.toISOString(), draft.id, companyId);
  }
  const textRow = setting(db, companyId, "invoice_reminder", "text");
  const emailRow = setting(db, companyId, "invoice_reminder", "email");
  if (!textRow?.enabled && !emailRow?.enabled) return 0;
  const cfg = config(textRow?.enabled ? textRow : emailRow);
  const every = Math.max(1, Math.min(60, Number(cfg.everyDays ?? 7) || 7));
  const max = Math.max(1, Math.min(10, Number(cfg.maxReminders ?? 5) || 5));
  const today = dateKeyInZone(now, zoneOf(db, companyId));
  let queued = 0;
  for (const invoice of balances) {
    if (invoice.balance <= 0.004 || !invoice.sentAt || !invoice.dueDate) continue;
    const dueKey = invoice.dueDate.slice(0, 10);
    if (dueKey >= today) continue;
    const person = customer(db, invoice.customerId);
    const token = one<{ public_token: string }>(db, `SELECT public_token FROM invoices WHERE id = ?`, invoice.id)?.public_token ?? "";
    for (let step = 1; step <= max; step += 1) {
      const sendKey = addDaysKey(dueKey, 1 + (step - 1) * every);
      if (sendKey > today) break;
      const useText = Boolean(textRow?.enabled && textable(person));
      const useEmail = !useText && Boolean(emailRow?.enabled && person?.email);
      if (!useText && !useEmail) break;
      const row = useText ? textRow! : emailRow!;
      const vars = {
        ...companyVars(db, companyId),
        "Customer First Name": person?.first_name?.trim() || "there",
        "Invoice Number": invoice.number,
        Balance: formatMoney(invoice.balance),
        "Pay Link": token ? payLink(deps, token) : "",
        "Due Date": dueKey,
      };
      const body = fill(row.body, vars);
      if (
        insertDraft(db, {
          companyId,
          kind: "invoice_reminder",
          refId: invoice.id,
          step,
          channel: useText ? "text" : "email",
          to: useText ? person?.phone ?? null : person?.email ?? null,
          subject: useText ? null : fill(row.subject ?? "Invoice reminder", vars),
          body,
          dueAt: `${sendKey}T15:00:00.000Z`,
          now: now.toISOString(),
        })
      )
        queued += 1;
    }
  }
  return queued;
}

type DraftRow = {
  id: string;
  kind: DraftKind;
  ref_id: string;
  step: number;
  channel: "text" | "email";
  to_address: string | null;
  subject: string | null;
  body: string;
  status: string;
  due_at: string;
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  result_status: string | null;
};

function present(db: DB, row: DraftRow) {
  const ref =
    row.kind === "estimate_followup"
      ? one<{ number: string; first_name: string | null; last_name: string | null; customer_id: string }>(
          db,
          `SELECT e.number, c.first_name, c.last_name, e.customer_id FROM estimates e JOIN customers c ON c.id = e.customer_id WHERE e.id = ?`,
          row.ref_id,
        )
      : row.kind === "review_request"
        ? one<{ number: string; first_name: string | null; last_name: string | null; customer_id: string }>(
            db,
            `SELECT j.number, c.first_name, c.last_name, j.customer_id FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.id = ?`,
            row.ref_id,
          )
      : one<{ number: string; first_name: string | null; last_name: string | null; customer_id: string }>(
          db,
          `SELECT i.number, c.first_name, c.last_name, i.customer_id FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.id = ?`,
          row.ref_id,
        );
  return {
    id: row.id,
    kind: row.kind,
    refId: row.ref_id,
    refNumber: ref?.number ?? "",
    customerName: `${ref?.first_name ?? ""} ${ref?.last_name ?? ""}`.trim() || "Customer",
    step: row.step,
    channel: row.channel,
    to: row.to_address,
    subject: row.subject,
    body: row.body,
    status: row.status,
    dueAt: row.due_at,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    resultStatus: row.result_status,
  };
}

function assertOffice(user: SessionUser) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can review follow-ups.");
}

export function listApprovalDrafts(db: DB, user: SessionUser, status = "pending") {
  assertOffice(user);
  const rows =
    status === "all"
      ? many<DraftRow>(db, `SELECT * FROM approval_drafts WHERE company_id = ? ORDER BY due_at DESC LIMIT 200`, user.companyId)
      : many<DraftRow>(db, `SELECT * FROM approval_drafts WHERE company_id = ? AND status = ? ORDER BY due_at ASC LIMIT 200`, user.companyId, status);
  const pending = one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM approval_drafts WHERE company_id = ? AND status = 'pending'`, user.companyId)?.n ?? 0;
  return { drafts: rows.map((row) => present(db, row)), pending };
}

function loadDraft(db: DB, user: SessionUser, draftId: string): DraftRow {
  const row = one<DraftRow>(db, `SELECT * FROM approval_drafts WHERE id = ? AND company_id = ?`, draftId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Draft not found.");
  if (row.status !== "pending") throw new ApiError(409, "ALREADY_DECIDED", "This draft was already handled.");
  return row;
}

/** Office approves (optionally after editing the words). Goes through the normal outbox and delivery rules. */
export async function approveDraft(deps: AppDeps, user: SessionUser, draftId: string, input: Record<string, unknown>) {
  assertOffice(user);
  const row = loadDraft(deps.db, user, draftId);
  const edited = typeof input.body === "string" ? input.body.trim() : "";
  if (typeof input.body === "string" && (!edited || edited.length > 1200)) throw new ApiError(400, "BAD_BODY", "The message needs words, under 1,200 characters.");
  const body = edited || row.body;
  const customerId =
    row.kind === "estimate_followup"
      ? one<{ customer_id: string }>(deps.db, `SELECT customer_id FROM estimates WHERE id = ? AND company_id = ?`, row.ref_id, user.companyId)?.customer_id
      : row.kind === "invoice_reminder"
        ? one<{ customer_id: string }>(deps.db, `SELECT customer_id FROM invoices WHERE id = ? AND company_id = ?`, row.ref_id, user.companyId)?.customer_id
        : one<{ customer_id: string }>(deps.db, `SELECT customer_id FROM jobs WHERE id = ? AND company_id = ?`, row.ref_id, user.companyId)?.customer_id;
  const result = await recordCustomerSend(deps, {
    companyId: user.companyId,
    estimateId: row.kind === "estimate_followup" ? row.ref_id : null,
    customerId: customerId ?? null,
    channel: row.channel,
    to: row.to_address,
    subject: row.subject,
    body: row.channel === "text" ? withStopFooter(body) : body,
    html: row.kind === "review_request" && row.channel === "email"
      ? (() => {
          const job = one<JobRow>(deps.db, `SELECT * FROM jobs WHERE id = ? AND company_id = ?`, row.ref_id, user.companyId);
          return job ? buildReviewRequestCopy(deps, job, "there").emailHtml : null;
        })()
      : null,
    attachmentName: null,
    actorId: user.id,
  });
  if (row.kind === "invoice_reminder") run(deps.db, `UPDATE outbox_messages SET invoice_id = ? WHERE id = ? AND company_id = ?`, row.ref_id, result.id, user.companyId);
  run(
    deps.db,
    `UPDATE approval_drafts SET status = 'approved', body = ?, decided_by = ?, decided_at = ?, outbox_id = ?, result_status = ? WHERE id = ? AND company_id = ?`,
    body,
    user.id,
    deps.now().toISOString(),
    result.id,
    result.status,
    row.id, user.companyId,
  );
  return { draft: present(deps.db, { ...row, status: "approved", body, result_status: result.status, decided_at: deps.now().toISOString() }), delivery: result.status, reason: result.reason };
}

export function skipDraft(deps: AppDeps, user: SessionUser, draftId: string) {
  assertOffice(user);
  const row = loadDraft(deps.db, user, draftId);
  run(deps.db, `UPDATE approval_drafts SET status = 'skipped', decided_by = ?, decided_at = ? WHERE id = ? AND company_id = ?`, user.id, deps.now().toISOString(), row.id, user.companyId);
  return { draft: present(deps.db, { ...row, status: "skipped" }) };
}

/** The on/off switches the phone screen shows (they map to the notification settings rows). */
export function draftSettings(db: DB, user: SessionUser) {
  assertOffice(user);
  const followups = FOLLOWUP_KEYS.map((key) => setting(db, user.companyId, key, "text"));
  const reminderText = setting(db, user.companyId, "invoice_reminder", "text");
  const reminderEmail = setting(db, user.companyId, "invoice_reminder", "email");
  const cfg = config(reminderText ?? reminderEmail);
  return {
    estimateFollowups: followups.some((row) => row?.enabled),
    invoiceReminders: Boolean(reminderText?.enabled || reminderEmail?.enabled),
    reminderEveryDays: Number(cfg.everyDays ?? 7),
    reminderMax: Number(cfg.maxReminders ?? 5),
    ...reviewDraftSettings(db, user.companyId),
  };
}

export function updateDraftSettings(db: DB, user: SessionUser, input: Record<string, unknown>, now: Date = new Date()) {
  assertOffice(user);
  if (input.estimateFollowups !== undefined) {
    for (const key of FOLLOWUP_KEYS) run(db, `UPDATE notification_settings SET enabled = ? WHERE company_id = ? AND key = ? AND channel = 'text'`, input.estimateFollowups ? 1 : 0, user.companyId, key);
  }
  if (input.invoiceReminders !== undefined) {
    run(db, `UPDATE notification_settings SET enabled = ? WHERE company_id = ? AND key = 'invoice_reminder' AND channel = 'text'`, input.invoiceReminders ? 1 : 0, user.companyId);
    if (!input.invoiceReminders) run(db, `UPDATE notification_settings SET enabled = 0 WHERE company_id = ? AND key = 'invoice_reminder' AND channel = 'email'`, user.companyId);
  }
  if (input.reminderEveryDays !== undefined || input.reminderMax !== undefined) {
    for (const channel of ["text", "email"]) {
      const row = setting(db, user.companyId, "invoice_reminder", channel);
      if (!row) continue;
      const next = { ...config(row) };
      if (input.reminderEveryDays !== undefined) next.everyDays = Math.max(1, Math.min(60, Math.round(Number(input.reminderEveryDays)) || 7));
      if (input.reminderMax !== undefined) next.maxReminders = Math.max(1, Math.min(10, Math.round(Number(input.reminderMax)) || 5));
      run(db, `UPDATE notification_settings SET config_json = ? WHERE company_id = ? AND key = 'invoice_reminder' AND channel = ?`, JSON.stringify(next), user.companyId, channel);
    }
  }
  if (input.reviewRequests !== undefined || input.reviewDelayHours !== undefined) {
    const row = setting(db, user.companyId, "review_request", "text");
    if (row) {
      const next = { ...config(row) };
      if (input.reviewRequests !== undefined) {
        const on = Boolean(input.reviewRequests);
        // Turning it on starts from now, so older finished jobs never get a surprise request.
        if (on && !next.draftsOn) next.since = now.toISOString();
        next.draftsOn = on;
      }
      if (input.reviewDelayHours !== undefined) next.delayHours = Math.max(0, Math.min(168, Math.round(Number(input.reviewDelayHours)) || 0));
      run(db, `UPDATE notification_settings SET config_json = ? WHERE company_id = ? AND key = 'review_request' AND channel = 'text'`, JSON.stringify(next), user.companyId);
    }
  }
  return draftSettings(db, user);
}

/** Gap 19: review-request drafts (no AI flag needed). Off by default; optional delay after the job is finished (default none). */
export function reviewDraftSettings(db: DB, companyId: string): { reviewRequests: boolean; reviewDelayHours: number } {
  const cfg = config(setting(db, companyId, "review_request", "text"));
  return { reviewRequests: Boolean(cfg.draftsOn), reviewDelayHours: Number(cfg.delayHours ?? 0) || 0 };
}

export function reviewDelayMs(db: DB, companyId: string): number {
  return reviewDraftSettings(db, companyId).reviewDelayHours * 3_600_000;
}

/**
 * Queue one review-request draft per finished job (finished after the setting was turned on, and at least the delay ago).
 * Text if the customer can get texts, else email. Office approves on Follow-ups; nothing is sent by the sweep.
 */
export function queueReviewDrafts(deps: AppDeps, companyId: string): number {
  const row = setting(deps.db, companyId, "review_request", "text");
  const cfg = config(row);
  if (!row || !cfg.draftsOn) return 0;
  const since = typeof cfg.since === "string" ? cfg.since : deps.now().toISOString();
  const cutoff = new Date(deps.now().getTime() - reviewDelayMs(deps.db, companyId)).toISOString();
  const jobs = many<{ id: string; customer_id: string; completed_at: string }>(
    deps.db,
    `SELECT id, customer_id, completed_at FROM jobs WHERE company_id = ? AND status = 'complete' AND review_requested_at IS NULL AND completed_at IS NOT NULL AND completed_at >= ? AND completed_at <= ?`,
    companyId,
    since,
    cutoff,
  );
  const vars = companyVars(deps.db, companyId);
  const emailRow = setting(deps.db, companyId, "review_request", "email");
  let queued = 0;
  for (const job of jobs) {
    const c = customer(deps.db, job.customer_id);
    const channel = textable(c) ? "text" : c?.email ? "email" : null;
    run(deps.db, `UPDATE jobs SET review_requested_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), job.id, companyId);
    if (!channel) continue;
    const fullJob = one<JobRow>(deps.db, `SELECT * FROM jobs WHERE id = ? AND company_id = ?`, job.id, companyId);
    const copy = fullJob ? buildReviewRequestCopy(deps, fullJob, c?.first_name || "there") : null;
    const body = copy ? (channel === "email" ? copy.emailBody : copy.smsBody) : fill(channel === "email" && emailRow?.body ? emailRow.body : row.body, { ...vars, "Customer First Name": c?.first_name || "there" });
    if (insertDraft(deps.db, { companyId, kind: "review_request", refId: job.id, step: 1, channel, to: channel === "text" ? c!.phone : c!.email, subject: channel === "email" ? copy?.emailSubject ?? emailRow?.subject ?? `Thanks from ${vars["Company Name"]}` : null, body, dueAt: deps.now().toISOString(), now: deps.now().toISOString() })) queued += 1;
  }
  return queued;
}
