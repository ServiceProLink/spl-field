/**
 * HCP parity (Dec 9 2026): customer portal (one private link per customer), calendar sync (per-person ICS feed for
 * Google/Apple/Outlook calendars), and team chat. All three are company features the owner can switch off.
 */
import { randomBytes } from "node:crypto";
import { canDispatch, formatDateInZone, formatTimeInZone } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { requireDispatch } from "./access";
import { ApiError } from "./errors";
import { featureOn, requireFeature } from "./features";
import { estimateLink } from "./office";
import { invoiceLedger, payLink, publicWebUrl, type InvoiceRow } from "./payments";
import { notifyUsers } from "./push";
import { companyZone } from "./pushPrefs";
import type { AppDeps, SessionUser } from "./types";

function token(): string {
  return randomBytes(18).toString("base64url");
}

/* ---------------- customer portal ---------------- */

export function portalLink(deps: AppDeps, user: SessionUser, customerId: string, input: Record<string, unknown> = {}) {
  requireFeature(deps.db, user.companyId, "customer_portal");
  requireDispatch(user);
  const customer = one<{ id: string; portal_token: string | null }>(deps.db, `SELECT id, portal_token FROM customers WHERE id = ? AND company_id = ?`, customerId, user.companyId);
  if (!customer) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
  let value = customer.portal_token;
  if (!value || input.reset === true) {
    value = token();
    run(deps.db, `UPDATE customers SET portal_token = ? WHERE id = ? AND company_id = ?`, value, customer.id, user.companyId);
  }
  return { url: `${publicWebUrl(deps)}/portal/${value}`, note: "Share this private link with the customer. Resetting it turns off the old one." };
}

type PortalCustomer = { id: string; company_id: string; first_name: string; last_name: string };

function portalCustomer(db: DB, value: string): PortalCustomer {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(value)) throw new ApiError(404, "NOT_FOUND", "This link isn't valid.");
  const customer = one<PortalCustomer>(db, `SELECT id, company_id, first_name, last_name FROM customers WHERE portal_token = ?`, value);
  if (!customer || !featureOn(db, customer.company_id, "customer_portal")) throw new ApiError(404, "NOT_FOUND", "This link isn't valid.");
  return customer;
}

export function publicPortal(deps: AppDeps, value: string) {
  const customer = portalCustomer(deps.db, value);
  const company = one<{ name: string; shop_phone: string | null; timezone: string }>(deps.db, `SELECT name, shop_phone, timezone FROM companies WHERE id = ?`, customer.company_id)!;
  const tz = company.timezone || "America/Chicago";
  // Estimates the customer has been sent (awaiting approval or decided); not internal drafts.
  const estimates = many<{ number: string; status: string; public_token: string; created_at: string }>(deps.db,
    `SELECT number, status, public_token, created_at FROM estimates e WHERE company_id = ? AND customer_id = ? AND status IN ('awaiting_approval','customer_approved','pro_approved','declined') ORDER BY created_at DESC LIMIT 20`,
    customer.company_id, customer.id);
  const invoices = many<InvoiceRow>(deps.db, `SELECT * FROM invoices WHERE company_id = ? AND customer_id = ? AND sent_at IS NOT NULL ORDER BY created_at DESC LIMIT 20`, customer.company_id, customer.id);
  const jobs = many<{ title: string; scheduled_start: string | null; arrival_start: string | null; arrival_end: string | null; status: string }>(deps.db,
    `SELECT title, scheduled_start, arrival_start, arrival_end, status FROM jobs WHERE company_id = ? AND customer_id = ? AND scheduled_start IS NOT NULL AND scheduled_start >= ? AND status <> 'complete' ORDER BY scheduled_start LIMIT 10`,
    customer.company_id, customer.id, new Date(deps.now().getTime() - 12 * 3_600_000).toISOString());
  const plans = featureOn(deps.db, customer.company_id, "service_plans")
    ? many<{ name: string; status: string; price: number; billing_frequency: string; next_bill_date: string | null; end_date: string | null }>(deps.db, `SELECT name, status, price, billing_frequency, next_bill_date, end_date FROM customer_plans WHERE company_id = ? AND customer_id = ? AND status = 'active'`, customer.company_id, customer.id)
    : [];
  return {
    company: { name: company.name, phone: company.shop_phone },
    customer: { firstName: customer.first_name, lastName: customer.last_name },
    upcoming: jobs.map((job) => {
      const when = job.arrival_start && job.arrival_end
        ? `${formatDateInZone(new Date(job.arrival_start), tz)}, arriving ${formatTimeInZone(new Date(job.arrival_start), tz)}–${formatTimeInZone(new Date(job.arrival_end), tz)}`
        : `${formatDateInZone(new Date(job.scheduled_start!), tz)} at ${formatTimeInZone(new Date(job.scheduled_start!), tz)}`;
      return { title: job.title, when, status: job.status };
    }),
    estimates: estimates.map((e) => ({ number: e.number, status: e.status === "awaiting_approval" ? "Waiting for you" : e.status === "declined" ? "Declined" : "Approved", url: estimateLink(deps, e.public_token), createdAt: e.created_at })),
    invoices: invoices.map((inv) => {
      const ledger = invoiceLedger(deps.db, inv);
      return { number: inv.number, status: ledger.status, total: ledger.total, balance: ledger.balance, payUrl: ledger.balance > 0 ? payLink(deps, inv.public_token) : null, createdAt: inv.created_at };
    }),
    plans: plans.map((p) => ({ name: p.name, price: p.price, billing: p.billing_frequency, nextBillDate: p.next_bill_date, endDate: p.end_date })),
    canRequest: true,
  };
}

/** Customer asks for service from the portal. Lands in the office's alerts; nothing is sent to the customer. */
export async function portalRequest(deps: AppDeps, value: string, input: Record<string, unknown>) {
  const customer = portalCustomer(deps.db, value);
  const message = typeof input.message === "string" ? input.message.replace(/\s+/g, " ").trim().slice(0, 1000) : "";
  if (message.length < 3) throw new ApiError(400, "MESSAGE_REQUIRED", "Tell us what you need.");
  const preferred = typeof input.preferred === "string" ? input.preferred.trim().slice(0, 200) || null : null;
  const recent = one<{ n: number }>(deps.db, `SELECT count(*) AS n FROM portal_requests WHERE customer_id = ? AND created_at > ?`, customer.id, new Date(deps.now().getTime() - 3_600_000).toISOString());
  if ((recent?.n ?? 0) >= 5) throw new ApiError(429, "TOO_MANY", "We got your requests. Someone will reach out soon.");
  const requestId = id("preq");
  run(deps.db, `INSERT INTO portal_requests (id, company_id, customer_id, message, preferred, created_at) VALUES (?, ?, ?, ?, ?, ?)`, requestId, customer.company_id, customer.id, message, preferred, deps.now().toISOString());
  const office = many<{ id: string }>(deps.db, `SELECT id FROM users WHERE company_id = ? AND active = 1 AND role IN ('owner','dispatcher')`, customer.company_id).map((u) => u.id);
  await notifyUsers(deps, { companyId: customer.company_id, userIds: office, kind: "customer_message", refId: requestId, title: "Service request from portal", body: `${customer.first_name} ${customer.last_name}: ${message.slice(0, 120)}`, data: { customerId: customer.id } });
  return { ok: true, message: "Thanks! We got your request and will reach out soon." };
}

export function listPortalRequests(db: DB, user: SessionUser) {
  requireDispatch(user);
  requireFeature(db, user.companyId, "customer_portal");
  return {
    requests: many<{ id: string; customer_id: string; message: string; preferred: string | null; created_at: string; handled_at: string | null; first_name: string; last_name: string }>(db,
      `SELECT r.*, c.first_name, c.last_name FROM portal_requests r JOIN customers c ON c.id = r.customer_id WHERE r.company_id = ? ORDER BY r.handled_at IS NOT NULL, r.created_at DESC LIMIT 100`, user.companyId)
      .map((r) => ({ id: r.id, customerId: r.customer_id, customerName: `${r.first_name} ${r.last_name}`.trim(), message: r.message, preferred: r.preferred, createdAt: r.created_at, handled: !!r.handled_at })),
  };
}

export function handlePortalRequest(deps: AppDeps, user: SessionUser, requestId: string) {
  requireDispatch(user);
  const row = one<{ id: string }>(deps.db, `SELECT id FROM portal_requests WHERE id = ? AND company_id = ?`, requestId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Request not found.");
  run(deps.db, `UPDATE portal_requests SET handled_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), row.id, user.companyId);
  return { ok: true };
}

/* ---------------- calendar sync (ICS feed) ---------------- */

export function calendarLink(deps: AppDeps, user: SessionUser, input: Record<string, unknown> = {}) {
  requireFeature(deps.db, user.companyId, "calendar_sync");
  const row = one<{ calendar_token: string | null }>(deps.db, `SELECT calendar_token FROM users WHERE id = ?`, user.id);
  let value = row?.calendar_token ?? null;
  if (!value || input.reset === true) {
    value = token();
    run(deps.db, `UPDATE users SET calendar_token = ? WHERE id = ? AND company_id = ?`, value, user.id, user.companyId);
  }
  const url = `${deps.publicApiUrl.replace(/\/$/, "")}/public/calendar/${value}.ics`;
  return { url, webcalUrl: url.replace(/^https?:/, "webcal:"), note: "Add this link to Google Calendar (Other calendars > From URL), Apple Calendar or Outlook. It's read-only and updates every few hours. Keep it private." };
}

function icsEscape(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/[,;]/g, (m) => `\\${m}`);
}

function icsDate(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function fold(line: string): string {
  if (line.length <= 74) return line;
  const parts: string[] = [];
  for (let i = 0; i < line.length; i += 73) parts.push((i ? " " : "") + line.slice(i, i + 73));
  return parts.join("\r\n");
}

export function calendarFeed(deps: AppDeps, value: string): string {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(value)) throw new ApiError(404, "NOT_FOUND", "Calendar not found.");
  const user = one<{ id: string; company_id: string; role: string; name: string; active: number }>(deps.db, `SELECT id, company_id, role, name, active FROM users WHERE calendar_token = ?`, value);
  if (!user || !user.active || !featureOn(deps.db, user.company_id, "calendar_sync")) throw new ApiError(404, "NOT_FOUND", "Calendar not found.");
  const company = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, user.company_id)!;
  const from = new Date(deps.now().getTime() - 30 * 86_400_000).toISOString();
  const to = new Date(deps.now().getTime() + 180 * 86_400_000).toISOString();
  // Everyone gets their own jobs. The calendar never carries prices or customer phone numbers.
  const jobs = many<{ id: string; number: string; title: string; status: string; scheduled_start: string; scheduled_end: string | null; address1: string | null; city: string | null; first_name: string; last_name: string; updated_at: string }>(deps.db,
    `SELECT j.id, j.number, j.title, j.status, j.scheduled_start, j.scheduled_end, j.address1, j.city, c.first_name, c.last_name, j.updated_at FROM jobs j JOIN customers c ON c.id = j.customer_id
      WHERE j.company_id = ? AND j.scheduled_start IS NOT NULL AND j.scheduled_start BETWEEN ? AND ? 
        AND (j.assignee_user_id = ? OR EXISTS (SELECT 1 FROM job_assignees a WHERE a.job_id = j.id AND a.user_id = ?))
      ORDER BY j.scheduled_start LIMIT 1000`,
    user.company_id, from, to, user.id, user.id);
  const stamp = icsDate(deps.now().toISOString());
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ServiceProLink//SPL Field//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${icsEscape(`${company.name} – ${user.name}`)}`, "REFRESH-INTERVAL;VALUE=DURATION:PT3H"];
  for (const job of jobs) {
    const end = job.scheduled_end && job.scheduled_end > job.scheduled_start ? job.scheduled_end : new Date(new Date(job.scheduled_start).getTime() + 3_600_000).toISOString();
    lines.push("BEGIN:VEVENT", `UID:${job.id}@splfield`, `DTSTAMP:${stamp}`, `LAST-MODIFIED:${icsDate(job.updated_at)}`, `DTSTART:${icsDate(job.scheduled_start)}`, `DTEND:${icsDate(end)}`,
      fold(`SUMMARY:${icsEscape(`${job.title} – ${job.first_name} ${job.last_name}`.trim())}`),
      fold(`LOCATION:${icsEscape([job.address1, job.city].filter(Boolean).join(", "))}`),
      fold(`DESCRIPTION:${icsEscape(`Job ${job.number} (${job.status}). Open SPL Field for details.`)}`),
      job.status === "complete" ? "STATUS:CONFIRMED" : "STATUS:TENTATIVE", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}

/* ---------------- team chat ---------------- */

export function teamMessages(db: DB, user: SessionUser, query: { before?: string | null }) {
  requireFeature(db, user.companyId, "team_chat");
  const rows = many<{ id: string; user_id: string; body: string; created_at: string; name: string; role: string }>(db,
    `SELECT m.id, m.user_id, m.body, m.created_at, u.name, u.role FROM team_messages m JOIN users u ON u.id = m.user_id WHERE m.company_id = ?${query.before ? " AND m.created_at < ?" : ""} ORDER BY m.created_at DESC LIMIT 100`,
    user.companyId, ...(query.before ? [query.before] : []));
  const read = one<{ last_read_at: string }>(db, `SELECT last_read_at FROM team_reads WHERE user_id = ?`, user.id);
  return { messages: rows.reverse().map((r) => ({ id: r.id, userId: r.user_id, name: r.name, role: r.role, body: r.body, createdAt: r.created_at, mine: r.user_id === user.id })), lastReadAt: read?.last_read_at ?? null };
}

export function teamUnread(db: DB, user: SessionUser): number {
  if (!featureOn(db, user.companyId, "team_chat")) return 0;
  const read = one<{ last_read_at: string }>(db, `SELECT last_read_at FROM team_reads WHERE user_id = ?`, user.id);
  return one<{ n: number }>(db, `SELECT count(*) AS n FROM team_messages WHERE company_id = ? AND user_id <> ? AND created_at > ?`, user.companyId, user.id, read?.last_read_at ?? "")?.n ?? 0;
}

export async function postTeamMessage(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireFeature(deps.db, user.companyId, "team_chat");
  const body = typeof input.body === "string" ? input.body.trim().slice(0, 2000) : "";
  if (!body) throw new ApiError(400, "MESSAGE_REQUIRED", "Type a message.");
  const messageId = id("tmsg");
  const now = deps.now().toISOString();
  run(deps.db, `INSERT INTO team_messages (id, company_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)`, messageId, user.companyId, user.id, body, now);
  run(deps.db, `INSERT INTO team_reads (user_id, last_read_at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET last_read_at = excluded.last_read_at`, user.id, now);
  const others = many<{ id: string }>(deps.db, `SELECT id FROM users WHERE company_id = ? AND active = 1 AND id <> ?`, user.companyId, user.id).map((u) => u.id);
  await notifyUsers(deps, { companyId: user.companyId, userIds: others, kind: "team_message", refId: messageId, title: `${user.name} (team chat)`, body: body.slice(0, 140), data: { screen: "teamChat" } });
  return { message: { id: messageId, userId: user.id, name: user.name, role: user.role, body, createdAt: now, mine: true } };
}

export function markTeamRead(deps: AppDeps, user: SessionUser) {
  requireFeature(deps.db, user.companyId, "team_chat");
  const now = deps.now().toISOString();
  run(deps.db, `INSERT INTO team_reads (user_id, last_read_at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET last_read_at = excluded.last_read_at`, user.id, now);
  return { ok: true };
}

export function deleteTeamMessage(deps: AppDeps, user: SessionUser, messageId: string) {
  requireFeature(deps.db, user.companyId, "team_chat");
  const row = one<{ user_id: string }>(deps.db, `SELECT user_id FROM team_messages WHERE id = ? AND company_id = ?`, messageId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Message not found.");
  if (row.user_id !== user.id && !canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "You can only delete your own messages.");
  run(deps.db, `DELETE FROM team_messages WHERE id = ? AND company_id = ?`, messageId, user.companyId);
  return { deleted: true };
}

export { companyZone };
