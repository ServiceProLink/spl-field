import { randomBytes, timingSafeEqual } from "node:crypto";
import { canDispatch, hasRealName, normalizePhone, type LeadCompleteness, type LeadMissingField } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { nextLeadNumber, rememberSource } from "./leads";
import { startAiForNewLead } from "./ai/rep";
import { notifyUsers } from "./push";
import { sendLeadSmsAlert } from "./leadSmsAlerts";
import { classifyService } from "./serviceTypes";
import { serviceTypeForCompany } from "./tradeConfig";
import { capReached } from "./ai/assist";
import { getAiProvider } from "./ai/provider";
import { recordAiUsage, withAiUsageLogging } from "./ai/usage";
import { parseMarketplaceLead, type MarketplaceLead } from "./marketplaceLeads";
import { completenessOf, findCustomerByContact, maybeAutoReply, officeRecipientIds, pushLeadReadyIfFlipped, pushNewLeadAlert } from "./webFormLeads";
import type { AppDeps, SessionUser } from "./types";
import { applyConsentCapture, logOptOut, requireAutomationConsent } from "./consentRecords";
import { CONSENT_DISCLOSURE_VERSION, emailConsentDisclosure } from "@serviceprolink/shared";
import { emitWebhookEvent } from "./outboundWebhooks";

/**
 * SPL Field pipeline Phase 2 (Dec 12 2026): inbound email to lead.
 *
 * A forwarder (Mailgun, Postmark, Cloudflare Email Workers, Zapier, Make, or a Gmail forward through one of those)
 * posts each email to /webhooks/inbound-email/:companyId with that company's own token.
 *
 * Rules that never change:
 *   - Every query is scoped to ONE company. A token from one company never opens another; unknown company and wrong
 *     token both get the same 401.
 *   - Non-leads are dropped BEFORE any pipeline card is made: automated / bulk / bounce mail, no-reply senders,
 *     receipts, invoices, payment notices, ad approvals, vendor and SEO pitches, and the company's own address.
 *     Every email, kept or dropped, is logged in inbound_emails with the reason.
 *   - Existing customers are matched by email (and phone) in THAT company. A reply fills ONLY blank fields on an open
 *     incomplete lead; an existing customer with no open incomplete lead never gets a duplicate lead.
 *   - Draft-first: the optional auto-reply is OFF by default, only for brand-new incomplete leads, at most once per
 *     lead (claimed in the DB), and still goes through the normal outbound gates.
 *   - Push alerts go to the office (owner / dispatcher) of that company only, never field crew.
 */

/* ---------------- settings (office only) ---------------- */

type InboundRow = { id: string; inbound_email_token: string | null; inbound_email_enabled: number; inbound_email_auto_reply_enabled: number };

function newToken(): string {
  return "ie_" + randomBytes(24).toString("base64url");
}

function requireOffice(user: SessionUser) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can manage inbound email.");
}

function inboundRow(db: DB, companyId: string): InboundRow {
  const row = one<InboundRow>(db, "SELECT id, inbound_email_token, inbound_email_enabled, inbound_email_auto_reply_enabled FROM companies WHERE id = ?", companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Company not found.");
  return row;
}

export const INBOUND_EMAIL_SETUP_NOTES: { name: string; steps: string }[] = [
  { name: "Gmail", steps: "Gmail can't post to a webhook by itself. Add a Gmail filter that forwards customer mail to a Mailgun, Postmark or Cloudflare inbound address (below), or use a Zapier / Make \"New email in Gmail\" trigger that POSTs to this URL." },
  { name: "Mailgun", steps: "Receiving > Create route > Match recipient (or catch-all) > Forward to this URL (with ?token=). Mailgun's form fields (sender, from, subject, body-plain, stripped-text, Message-Id, message-headers) are read as-is." },
  { name: "Postmark", steps: "Servers > Inbound > Webhook URL: paste this URL with ?token=. Postmark's JSON (FromFull, Subject, TextBody, StrippedTextReply, MessageID, Headers) is read as-is." },
  { name: "Cloudflare Email Workers", steps: "Email Routing > route your address to a Worker that fetch()es this URL with JSON { from, from_name, to, subject, text, html, message_id, in_reply_to, headers } and an X-Inbound-Token header." },
  { name: "Zapier / Make", steps: "Trigger on new email, then a Webhooks POST (JSON) to this URL with fields from, from_name, from_email, to, subject, text, html, message_id, in_reply_to, headers, and an X-Inbound-Token header or ?token=." },
];

function presentInbound(deps: AppDeps, row: InboundRow) {
  const path = "/webhooks/inbound-email/" + row.id;
  const base = deps.publicApiUrl.replace(/\/$/, "");
  return {
    path,
    url: base + path,
    urlWithToken: base + path + "?token=" + encodeURIComponent(row.inbound_email_token ?? ""),
    token: row.inbound_email_token ?? "",
    tokenHeader: "X-Inbound-Token",
    enabled: row.inbound_email_enabled === 1,
    autoReplyEnabled: row.inbound_email_auto_reply_enabled === 1,
    fields: ["from", "from_name", "from_email", "to", "subject", "text", "html", "message_id", "in_reply_to", "headers"],
    setup: INBOUND_EMAIL_SETUP_NOTES,
    recent: recentInboundEmails(deps.db, row.id, 20),
  };
}

export function getInboundEmailSettings(deps: AppDeps, user: SessionUser) {
  requireOffice(user);
  let row = inboundRow(deps.db, user.companyId);
  if (!row.inbound_email_token) {
    run(deps.db, "UPDATE companies SET inbound_email_token = ? WHERE id = ? AND inbound_email_token IS NULL", newToken(), user.companyId);
    row = inboundRow(deps.db, user.companyId);
  }
  return presentInbound(deps, row);
}

export function regenerateInboundEmailToken(deps: AppDeps, user: SessionUser) {
  requireOffice(user);
  run(deps.db, "UPDATE companies SET inbound_email_token = ? WHERE id = ?", newToken(), user.companyId);
  return presentInbound(deps, inboundRow(deps.db, user.companyId));
}

export function updateInboundEmailSettings(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireOffice(user);
  for (const [key, column] of [["enabled", "inbound_email_enabled"], ["autoReplyEnabled", "inbound_email_auto_reply_enabled"]] as const) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "boolean") throw new ApiError(400, "BAD_SETTING", "Send " + key + " as true or false.");
    if (key === "autoReplyEnabled" && input[key] === true) requireAutomationConsent(deps.db, user.companyId);
    run(deps.db, "UPDATE companies SET " + column + " = ? WHERE id = ?", input[key] ? 1 : 0, user.companyId);
  }
  return getInboundEmailSettings(deps, user);
}

export function verifyInboundEmailToken(db: DB, companyId: string, token: string | null | undefined): boolean {
  if (!token) return false;
  const row = one<{ inbound_email_token: string | null }>(db, "SELECT inbound_email_token FROM companies WHERE id = ?", companyId);
  const expected = row?.inbound_email_token;
  if (!expected) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(String(token));
  return a.length === b.length && timingSafeEqual(a, b);
}

/* ---------------- log ---------------- */

export type InboundAction = "lead_created" | "lead_updated" | "customer_note" | "ignored" | "email_opt_out";

function recentInboundEmails(db: DB, companyId: string, limit: number, where = "", ...args: unknown[]) {
  return many<Record<string, unknown>>(
    db,
    "SELECT id, from_email, from_name, subject, action, reason, customer_id, lead_id, filled_json, body_text, created_at FROM inbound_emails WHERE company_id = ?" + where + " ORDER BY created_at DESC, rowid DESC LIMIT " + Math.max(1, Math.min(100, limit)),
    companyId,
    ...(args as never[]),
  ).map((row) => ({
    id: String(row.id),
    fromEmail: row.from_email ? String(row.from_email) : null,
    fromName: row.from_name ? String(row.from_name) : null,
    subject: row.subject ? String(row.subject) : null,
    action: String(row.action) as InboundAction,
    reason: row.reason ? String(row.reason) : null,
    customerId: row.customer_id ? String(row.customer_id) : null,
    leadId: row.lead_id ? String(row.lead_id) : null,
    filled: row.filled_json ? (JSON.parse(String(row.filled_json)) as string[]) : [],
    excerpt: row.body_text ? String(row.body_text).slice(0, 400) : "",
    createdAt: String(row.created_at),
  }));
}

/** Office only: the emails a customer (or a lead's customer) sent in, newest first. */
export function listInboundEmailsFor(db: DB, user: SessionUser, kind: "customer" | "lead", targetId: string) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can read inbound email.");
  if (kind === "customer") {
    if (!one(db, "SELECT id FROM customers WHERE id = ? AND company_id = ?", targetId, user.companyId)) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
    return recentInboundEmails(db, user.companyId, 50, " AND customer_id = ? AND action <> 'ignored'", targetId);
  }
  const lead = one<{ id: string; customer_id: string | null }>(db, "SELECT id, customer_id FROM leads WHERE id = ? AND company_id = ?", targetId, user.companyId);
  if (!lead) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  return recentInboundEmails(db, user.companyId, 50, " AND action <> 'ignored' AND (lead_id = ? OR (? IS NOT NULL AND customer_id = ?))", lead.id, lead.customer_id, lead.customer_id);
}

/* ---------------- payload normalizing ---------------- */

export type InboundEmail = {
  fromEmail: string | null;
  fromName: string | null;
  to: string[];
  subject: string;
  text: string;
  reply: string;
  messageId: string | null;
  inReplyTo: string | null;
  headers: Map<string, string>;
  /** Raw HTML part, when the forwarder sent one (used to find marketplace link ids). */
  html?: string;
};

const str = (value: unknown): string => (value === null || value === undefined ? "" : typeof value === "string" ? value : typeof value === "number" ? String(value) : "");

function firstOf(fields: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = fields[key];
    const text = Array.isArray(value) ? value.map(str).filter(Boolean).join(", ") : str(value);
    if (text.trim()) return text;
  }
  return "";
}

function parseHeaders(raw: unknown): Map<string, string> {
  const map = new Map<string, string>();
  const add = (name: unknown, value: unknown) => {
    const key = str(name).trim().toLowerCase();
    if (!key) return;
    const prior = map.get(key);
    const text = str(value).trim();
    map.set(key, prior ? prior + ", " + text : text);
  };
  let value = raw;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try { value = JSON.parse(trimmed); } catch { value = trimmed; }
    }
  }
  if (typeof value === "string") {
    for (const line of value.replace(/\r\n[ \t]+/g, " ").split(/\r?\n/)) {
      const at = line.indexOf(":");
      if (at > 0) add(line.slice(0, at), line.slice(at + 1));
    }
  } else if (Array.isArray(value)) {
    for (const item of value) {
      if (Array.isArray(item)) add(item[0], item[1]);
      else if (item && typeof item === "object") {
        const entry = item as Record<string, unknown>;
        add(entry.name ?? entry.Name ?? entry.key, entry.value ?? entry.Value);
      }
    }
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) add(key, Array.isArray(item) ? item.map(str).join(", ") : item);
  }
  return map;
}

/** "Jim Mohr <Jim@Example.com>" -> name + lowercased address. */
export function parseAddress(raw: string): { name: string | null; email: string | null } {
  const text = raw.trim();
  if (!text) return { name: null, email: null };
  const angle = text.match(/^(.*?)<\s*([^<>\s]+@[^<>\s]+)\s*>/);
  const email = (angle ? angle[2] : (text.match(/[^\s<>"',;]+@[^\s<>"',;]+\.[^\s<>"',;]+/) ?? [""])[0]).toLowerCase().replace(/^mailto:/, "");
  const name = angle ? angle[1].replace(/^["'\s]+|["'\s]+$/g, "").trim() : null;
  return { name: name || null, email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null };
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

/** Only what the customer wrote this time: no quoted thread, no "Sent from my iPhone". */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*On .{0,200}(wrote|écrit):\s*$/i.test(line) || (/^\s*On .{0,200}$/i.test(line) && /wrote:\s*$/i.test(lines[index + 1] ?? ""))) break;
    if (/^\s*-{2,}\s*(Original|Forwarded) Message\s*-{2,}/i.test(line)) break;
    if (/^\s*From:\s.+/i.test(line) && lines.slice(index + 1, index + 5).some((next) => /^\s*(Sent|Date|To|Subject):/i.test(next))) break;
    if (/^\s*>/.test(line)) continue;
    if (/^\s*Sent from my (iPhone|iPad|Android|Samsung|Galaxy|phone|mobile)/i.test(line)) continue;
    if (/^\s*Get Outlook for /i.test(line)) continue;
    kept.push(line);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function normalizeInboundEmail(fields: Record<string, unknown>): InboundEmail {
  const headers = parseHeaders(fields.headers ?? fields.Headers ?? fields["message-headers"] ?? null);
  const fromFull = fields.FromFull && typeof fields.FromFull === "object" ? (fields.FromFull as Record<string, unknown>) : null;
  const fromRaw = firstOf(fields, ["from", "From", "sender", "Sender"]) || headers.get("from") || "";
  const parsedFrom = parseAddress(fromRaw);
  const explicitEmail = parseAddress(firstOf(fields, ["from_email", "fromEmail", "sender_email"]) || str(fromFull?.Email)).email;
  const fromEmail = explicitEmail ?? parsedFrom.email ?? parseAddress(firstOf(fields, ["sender", "Sender"])).email;
  const fromName = (firstOf(fields, ["from_name", "fromName", "FromName"]) || str(fromFull?.Name) || parsedFrom.name || "").replace(/\s+/g, " ").trim().slice(0, 120) || null;
  const toRaw = firstOf(fields, ["to", "To", "recipient", "OriginalRecipient"]) || headers.get("to") || "";
  const to = toRaw.split(/[,;]/).map((part) => parseAddress(part).email).filter((item): item is string => Boolean(item));
  const html = firstOf(fields, ["html", "HtmlBody", "body-html", "stripped-html"]);
  const htmlRaw = html;
  const textBody = firstOf(fields, ["text", "TextBody", "body-plain", "plain", "body"]) || (html ? htmlToText(html) : "");
  const stripped = firstOf(fields, ["stripped-text", "StrippedTextReply"]);
  const text = textBody.replace(/\r\n/g, "\n").slice(0, 50_000);
  const reply = (stripped.trim() ? stripped.replace(/\r\n/g, "\n") : stripQuotedReply(text)).slice(0, 20_000);
  const messageId = (firstOf(fields, ["message_id", "messageId", "MessageID", "Message-Id", "Message-ID"]) || headers.get("message-id") || "").trim().slice(0, 300) || null;
  const inReplyTo = (firstOf(fields, ["in_reply_to", "inReplyTo", "In-Reply-To"]) || headers.get("in-reply-to") || "").trim().slice(0, 300) || null;
  const subject = (firstOf(fields, ["subject", "Subject"]) || headers.get("subject") || "").replace(/\s+/g, " ").trim().slice(0, 300);
  return { fromEmail, fromName, to, subject, text, reply: reply || text.slice(0, 20_000), messageId, inReplyTo, headers, html: htmlRaw.slice(0, 200_000) };
}

/* ---------------- filters ---------------- */

const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "hotmail.com", "outlook.com", "live.com", "msn.com", "aol.com", "icloud.com", "me.com", "mac.com", "comcast.net", "att.net", "bellsouth.net", "cox.net", "verizon.net", "protonmail.com", "proton.me", "mediacomcc.com", "charter.net", "earthlink.net"]);

const AUTOMATED_LOCAL = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|mailer[-_.]?daemon|postmaster|bounces?|bounce[-+].*|notifications?|notify|alerts?|newsletters?|news|marketing|mailer|automated|auto[-_.]?confirm|billing|invoices?|receipts?|payments?|accounting|digest|updates?)([-+._].*)?$/i;

const AUTOMATED_DOMAINS = /(^|\.)(facebookmail\.com|stripe\.com|paypal\.com|intuit\.com|squareup\.com|google\.com|linkedin\.com|mailchimp\.com|mcsv\.net|hubspot(email)?\.(com|net)|constantcontact\.com|sendgrid\.net|amazonses\.com|msgsndr\.com|leadconnectorhq\.com|housecallpro\.com|quickbooks\.com|godaddy\.com|wix\.com|bing\.com|microsoft\.com|apple\.com|x\.com|twitter\.com|nextdoor\.com|indeed\.com)$/i;

const SUBJECT_RULES: [RegExp, string][] = [
  [/(delivery status notification|undeliver(able|ed)|mail delivery (failed|subsystem)|returned mail|failure notice|delivery (has )?failed)/i, "bounce"],
  [/(out of (the )?office|automatic reply|auto[- ]?reply|autoreply|away from (my|the) (desk|office)|on vacation)/i, "auto_reply"],
  [/\b(receipt|your (order|purchase)|order (confirmation|confirmed|#|no\.?)|invoice|statement (is )?(ready|available)|payment (received|confirmation|confirmed|failed|declined|due|reminder|processed)|payout|refund (issued|processed)|subscription|renewal|billing|charge (succeeded|failed))\b/i, "receipt_or_payment"],
  [/(\b(ad|ads|campaign|advert)\b.*\b(approved|disapproved|rejected|under review|is live|policy|limited)\b|google ads|meta ads|facebook ads|microsoft advertising|ad account)/i, "ad_notice"],
  [/\b(newsletter|webinar|digest|% off|sale ends|limited time|black friday|cyber monday|weekly update)\b/i, "newsletter"],
  [/\b(verify your (email|account)|verification code|security alert|password reset|sign[- ]in attempt|one[- ]time (code|passcode))\b/i, "account_notice"],
];

const PITCH = /\b(seo|search engine optimi[sz]ation|first page of google|top of google|rank(ing)? (higher|on google|#1|number one)|backlinks?|guest post(ing)?|web ?design(er)? services?|redesign(ing)? your (web)?site|website (audit|redesign|proposal)|lead generation|generate (more )?(qualified )?leads|more (leads|customers|clients|jobs) (for|to) your|appointment setting|estimating services?|takeoff services?|(cost|quantity) estimat(ing|ors?)|virtual assistants?|outsourc(e|ing)|white[- ]label|business (loans?|funding|financing|line of credit)|merchant cash|working capital|credit card processing|processing (fees|rates)|google (business|maps) (listing|profile) (optimization|ranking|management)|reputation management|partnership opportunity|i came across your (website|business|company|listing)|quick question about your (website|business)|we help (contractors|businesses|companies)|schedule a (quick )?(call|demo)|book a (quick )?(call|demo)|free (audit|consultation for your business)|social media management|marketing agency|our agency)\b/i;

export type FilterResult = { lead: true } | { lead: false; reason: string };

/** Automated, bulk, bounce and self mail. Applies to everyone, existing customers included. */
export function hardFilter(email: InboundEmail, self: SelfAddresses): FilterResult {
  if (!email.fromEmail) return { lead: false, reason: "no_sender" };
  const [local, domain] = email.fromEmail.split("@");
  if (self.emails.has(email.fromEmail) || (domain && self.domains.has(domain))) return { lead: false, reason: "self_loop" };
  const h = email.headers;
  const autoSubmitted = (h.get("auto-submitted") ?? "").toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return { lead: false, reason: "automated" };
  if (h.has("x-autoreply") || h.has("x-autorespond") || /^(auto[-_ ]?reply|oof)$/i.test(h.get("x-auto-response-suppress") ?? "")) return { lead: false, reason: "auto_reply" };
  if (/^(bulk|list|junk|auto_reply)$/i.test((h.get("precedence") ?? "").trim())) return { lead: false, reason: "bulk" };
  if (h.has("list-unsubscribe") || h.has("list-id") || h.has("list-post")) return { lead: false, reason: "newsletter" };
  if (h.has("feedback-id") || h.has("x-campaign-id") || h.has("x-mc-user") || h.has("x-mailchimp-campaign") || h.has("x-hs-email-id") || h.has("x-sg-eid")) return { lead: false, reason: "marketing" };
  if ((h.get("return-path") ?? "").trim() === "<>" || /multipart\/report/i.test(h.get("content-type") ?? "")) return { lead: false, reason: "bounce" };
  if (AUTOMATED_LOCAL.test(local ?? "")) return { lead: false, reason: "no_reply_sender" };
  if (domain && AUTOMATED_DOMAINS.test(domain)) return { lead: false, reason: "automated_sender" };
  return { lead: true };
}

/** Receipts, invoices, ad notices, newsletters and vendor pitches. Only for senders who aren't already customers. */
export function contentFilter(email: InboundEmail): FilterResult {
  for (const [pattern, reason] of SUBJECT_RULES) if (pattern.test(email.subject)) return { lead: false, reason };
  if (/\b(newsletter|webinar|digest)\b/i.test(email.subject) && /\bunsubscribe\b/i.test(email.text)) return { lead: false, reason: "newsletter" };
  if (PITCH.test(email.subject + "\n" + email.reply)) return { lead: false, reason: "vendor_pitch" };
  if (!email.reply.trim() && !email.subject.trim()) return { lead: false, reason: "empty" };
  return { lead: true };
}

type SelfAddresses = { emails: Set<string>; domains: Set<string>; phones: Set<string> };

function selfAddresses(db: DB, companyId: string, to: string[]): SelfAddresses {
  const company = one<{ support_email: string | null; website: string | null; shop_phone: string | null }>(db, "SELECT support_email, website, shop_phone FROM companies WHERE id = ?", companyId);
  const emails = new Set<string>();
  const domains = new Set<string>();
  const add = (value: string | null | undefined) => {
    const email = parseAddress(value ?? "").email;
    if (!email) return;
    emails.add(email);
    const domain = email.split("@")[1];
    if (domain && !FREE_MAIL.has(domain)) domains.add(domain);
  };
  add(company?.support_email);
  for (const row of many<{ email: string | null }>(db, "SELECT email FROM users WHERE company_id = ?", companyId)) {
    const email = parseAddress(row.email ?? "").email;
    if (email) emails.add(email);
  }
  const site = (company?.website ?? "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  if (site && site.includes(".") && !FREE_MAIL.has(site)) domains.add(site);
  // The forwarding address itself (the company's inbox) is the company, too.
  for (const address of to) emails.add(address);
  const phones = new Set<string>();
  const shop = normalizePhone(company?.shop_phone ?? null);
  if (shop) phones.add(shop);
  return { emails, domains, phones };
}

/* ---------------- extraction ---------------- */

export type Extracted = {
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  serviceType: string | null;
};

const STREET = "(?:St|Street|Rd|Road|Ave|Avenue|Blvd|Boulevard|Dr|Drive|Ln|Lane|Ct|Court|Cir|Circle|Way|Pkwy|Parkway|Hwy|Highway|Pl|Place|Trl|Trail|Ter|Terrace|Loop|Pk|Pike|Cv|Cove|Run|Pt|Point|Sq|Square|Xing|Crossing|Bnd|Bend|Path|Row)";
const ADDRESS_RE = new RegExp("\\b(\\d{1,6}\\s+(?:[NSEW]\\.?\\s+)?(?:[A-Za-z0-9.'-]+\\s+){0,4}" + STREET + "\\b\\.?(?:\\s*,?\\s*(?:Apt|Unit|Suite|Ste|#)\\.?\\s*[A-Za-z0-9-]+)?)", "i");
const AFTER_STREET_RE = /^\s*,?\s*([A-Za-z][A-Za-z .'-]{1,30}?)\s*,?\s+([A-Z]{2})\b\.?(?:\s+(\d{5})(?:-\d{4})?)?|^\s*,?\s*([A-Za-z][A-Za-z .'-]{1,30}?)\s*,?\s+(\d{5})(?:-\d{4})?\b/;
const CITY_STATE_ZIP_RE = /\b([A-Za-z][A-Za-z .'-]{1,30}),\s*([A-Z]{2})\s+(\d{5})(?:-\d{4})?\b/;
const PHONE_RE = /(?:\+?1[\s.-]?)?\(?\b(\d{3})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})\b/g;
const US_STATES = new Set("AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC".split(" "));
const PROJECT_WORDS = /\b(garage|patio|porch|lanai|pool ?deck|pool|driveway|drive way|walkway|sidewalk|basement|shop floor|warehouse|showroom|epoxy|polyaspartic|flake|metallic|floor coating|concrete coating|coat(ing)? (my|our|the) (floor|garage|patio)|resurfac\w*)\b/i;

function labeled(text: string, labels: string[]): string | null {
  for (const label of labels) {
    const found = text.match(new RegExp("^\\s*" + label + "\\s*[:\\-]\\s*(.+)$", "im"));
    if (found && found[1].trim()) return found[1].trim().slice(0, 200);
  }
  return null;
}

function splitName(full: string | null): { first: string | null; last: string | null } {
  const clean = (full ?? "").replace(/["']/g, "").replace(/\s+/g, " ").trim();
  if (!clean || clean.includes("@") || /\d/.test(clean) || clean.split(" ").length > 4) return { first: null, last: null };
  // "Mohr, Jim"
  const comma = clean.match(/^([^,]+),\s*(.+)$/);
  const parts = comma ? [comma[2], comma[1]] : clean.split(" ");
  const first = parts.shift() ?? "";
  return { first: first ? first.slice(0, 80) : null, last: parts.join(" ").slice(0, 80) || null };
}

const SIGN_OFF = /(?:^|\n)\s*(?:thanks|thank you|thx|regards|best regards|best|sincerely|cheers|respectfully)[,!.]?\s*\n+\s*([A-Z][a-z'-]+(?:\s+[A-Z][a-z'-]+){0,2})\s*(?:\n|$)/i;

/** Rules-only extraction. Phone numbers that are the company's own (quoted signatures) are skipped. */
export function extractFromEmail(email: InboundEmail, selfPhones: Set<string> = new Set()): Extracted {
  const body = email.reply;
  const nameFromLabel = labeled(body, ["Name", "Full name", "Customer name"]);
  const fromName = email.fromName && !/(team|support|office|info|llc|inc\b|company|coatings?|floors?)/i.test(email.fromName) ? email.fromName : null;
  const signOff = body.match(SIGN_OFF)?.[1] ?? null;
  const name = splitName(nameFromLabel ?? fromName ?? signOff);

  let phone: string | null = null;
  const labeledPhone = normalizePhone(labeled(body, ["Phone", "Phone number", "Cell", "Mobile", "Tel"]));
  if (labeledPhone && !selfPhones.has(labeledPhone)) phone = labeledPhone;
  if (!phone) {
    for (const match of body.matchAll(PHONE_RE)) {
      const candidate = normalizePhone(match[1] + match[2] + match[3]);
      if (candidate && !selfPhones.has(candidate) && !/^\+1(555)?0{3}/.test(candidate)) { phone = candidate; break; }
    }
  }

  let address1: string | null = null;
  let city: string | null = null;
  let state: string | null = null;
  let postalCode: string | null = null;
  const labeledAddress = labeled(body, ["Address", "Property address", "Job address", "Street address", "Location"]);
  const addressSource = labeledAddress ?? body;
  const street = addressSource.match(ADDRESS_RE);
  if (street && street.index !== undefined) {
    address1 = street[1].replace(/\s+/g, " ").replace(/[,.]$/, "").trim().slice(0, 200);
    const rest = addressSource.slice(street.index + street[0].length).split("\n")[0];
    const tail = rest.match(AFTER_STREET_RE);
    if (tail) {
      if (tail[1] && tail[2] && US_STATES.has(tail[2].toUpperCase())) {
        city = tail[1].trim().slice(0, 80);
        state = tail[2].toUpperCase();
        postalCode = tail[3] ?? null;
      } else if (tail[4] && tail[5]) {
        city = tail[4].trim().slice(0, 80);
        postalCode = tail[5];
      }
    }
  }
  const csz = body.match(CITY_STATE_ZIP_RE);
  if (csz && US_STATES.has(csz[2])) {
    city = city ?? csz[1].trim().replace(/^.*\n/, "").slice(0, 80);
    state = state ?? csz[2];
    postalCode = postalCode ?? csz[3];
  }
  if (!postalCode) postalCode = labeled(body, ["Zip", "Zip code", "Postal code"])?.match(/\b\d{5}\b/)?.[0] ?? null;
  if (!city) city = labeled(body, ["City", "Town"])?.slice(0, 80) ?? null;

  const projectText = labeled(body, ["Project", "Project type", "Service", "Service type", "Job type"]) ?? (email.subject + "\n" + body);
  let serviceType: string | null = null;
  if (PROJECT_WORDS.test(projectText) || /garage|patio|porch|pool|drive ?way|walkway|sidewalk|shop|warehouse|commercial|crack|repair/i.test(labeled(body, ["Project", "Project type", "Service", "Service type", "Job type"]) ?? "")) {
    serviceType = classifyService(projectText);
  }
  return { firstName: name.first, lastName: name.last, phone, address1, city, state, postalCode, serviceType };
}

/* ---------------- optional AI read (classify + extract) ---------------- */

type AiRead = { isLead: boolean | null; reason: string | null; fields: Partial<Extracted> };

const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** A value the model gives back is only kept if it's really in the email. */
export function aiValueInEmail(value: string, haystack: string, kind: "phone" | "text"): boolean {
  if (!value.trim()) return false;
  if (kind === "phone") {
    const digits = value.replace(/\D/g, "").slice(-10);
    return digits.length === 10 && haystack.replace(/\D/g, "").includes(digits);
  }
  return squash(haystack).includes(squash(value));
}

async function aiReadEmail(deps: AppDeps, companyId: string, email: InboundEmail, classify: boolean): Promise<AiRead | null> {
  const provider = getAiProvider();
  if (!provider.live || capReached(deps.db, companyId, deps.now())) return null;
  const company = one<{ name: string }>(deps.db, "SELECT name FROM companies WHERE id = ?", companyId);
  const system = [
    "You read one inbound email sent to " + (company?.name ?? "a contractor") + ", a home-improvement contractor (floor coatings).",
    classify ? "Decide if it is from a homeowner or business asking about work (a LEAD), or not (vendor pitch, marketing, receipt, notification, spam, job application)." : "The sender is an existing customer.",
    "Extract ONLY details the sender wrote in this email. Never guess. Use null when not stated.",
    'Reply with JSON only: {"is_lead": true|false, "reason": "<=8 words", "first_name": null, "last_name": null, "phone": null, "address1": null, "city": null, "state": null, "postal_code": null, "project": null}',
  ].join("\n");
  const user = "From: " + (email.fromName ?? "") + " <" + (email.fromEmail ?? "") + ">\nSubject: " + email.subject + "\n\n" + email.reply.slice(0, 4000);
  const reply = await withAiUsageLogging(
    (usage) => recordAiUsage(deps.db, companyId, "inbound_email_read", usage, deps.now()),
    () => provider.complete({ system, user, maxTokens: 300 }),
  ).catch(() => null);
  // Counts toward the company's daily AI cap, like every other AI call.
  run(deps.db, "INSERT INTO ask_log (id, company_id, user_id, question, tools_json, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id("ask"), companyId, "system:inbound_email", "Inbound email read: " + email.subject.slice(0, 120), JSON.stringify([{ name: "inbound_email_read", args: { classify } }]), provider.name, deps.now().toISOString());
  if (!reply) return null;
  let parsed: Record<string, unknown>;
  try {
    const json = reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1);
    parsed = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  const haystack = (email.fromName ?? "") + "\n" + email.subject + "\n" + email.reply;
  const textField = (key: string, max: number) => {
    const value = typeof parsed[key] === "string" ? String(parsed[key]).trim().slice(0, max) : "";
    return value && aiValueInEmail(value, haystack, "text") ? value : null;
  };
  const phoneRaw = typeof parsed.phone === "string" ? parsed.phone : "";
  const phone = phoneRaw && aiValueInEmail(phoneRaw, email.reply, "phone") ? normalizePhone(phoneRaw) : null;
  const zip = textField("postal_code", 10);
  const stateValue = textField("state", 20);
  const project = textField("project", 120);
  return {
    isLead: typeof parsed.is_lead === "boolean" ? parsed.is_lead : null,
    reason: typeof parsed.reason === "string" ? parsed.reason.replace(/\s+/g, " ").trim().slice(0, 80) : null,
    fields: {
      firstName: textField("first_name", 80),
      lastName: textField("last_name", 80),
      phone,
      address1: textField("address1", 200),
      city: textField("city", 80),
      state: stateValue && US_STATES.has(stateValue.toUpperCase()) ? stateValue.toUpperCase() : null,
      postalCode: zip && /^\d{5}(-\d{4})?$/.test(zip) ? zip.slice(0, 5) : null,
      serviceType: project ? classifyService(project) : null,
    },
  };
}

function merge(rules: Extracted, ai: Partial<Extracted> | undefined): Extracted {
  if (!ai) return rules;
  const out = { ...rules };
  for (const key of Object.keys(out) as (keyof Extracted)[]) if (!out[key] && ai[key]) out[key] = ai[key] as string;
  return out;
}

/* ---------------- intake ---------------- */

export type InboundEmailResult = {
  ok: true;
  action: InboundAction | "duplicate";
  reason: string | null;
  inbound_id: string | null;
  customer_id: string | null;
  lead_id: string | null;
  lead_number: string | null;
  completeness: LeadCompleteness | null;
  missing_fields: LeadMissingField[];
  filled: string[];
  flipped_to_green: boolean;
  auto_reply: { status: string; reason: string | null } | null;
};

type LeadRow = { id: string; number: string; customer_id: string | null; first_name: string; last_name: string; phone: string | null; email: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null; service_type: string | null; notes: string | null };
const LEAD_COLS = "id, number, customer_id, first_name, last_name, phone, email, address1, city, state, postal_code, service_type, notes";

function logInbound(deps: AppDeps, companyId: string, email: InboundEmail, action: InboundAction, reason: string | null, refs: { customerId?: string | null; leadId?: string | null; filled?: string[] }): string {
  const inboundId = id("iem");
  run(
    deps.db,
    "INSERT INTO inbound_emails (id, company_id, message_id, in_reply_to, from_email, from_name, to_address, subject, body_text, action, reason, customer_id, lead_id, filled_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    inboundId, companyId, email.messageId, email.inReplyTo, email.fromEmail, email.fromName, email.to.join(", ").slice(0, 300) || null, email.subject || null, email.reply.slice(0, 4000) || null,
    action, reason, refs.customerId ?? null, refs.leadId ?? null, refs.filled?.length ? JSON.stringify(refs.filled) : null, deps.now().toISOString(),
  );
  return inboundId;
}

const result = (partial: Partial<InboundEmailResult> & { action: InboundEmailResult["action"] }): InboundEmailResult => ({
  ok: true, reason: null, inbound_id: null, customer_id: null, lead_id: null, lead_number: null, completeness: null, missing_fields: [], filled: [], flipped_to_green: false, auto_reply: null, ...partial,
});

function emailNote(email: InboundEmail, now: string): string {
  const head = "Email " + now.slice(0, 10) + (email.subject ? " · " + email.subject : "");
  const body = email.reply.trim().slice(0, 1200);
  return body ? head + ":\n" + body : head;
}

const blank = (value: string | null | undefined) => value === null || value === undefined || String(value).trim() === "";

/* ---------------- Angi / Thumbtack lead notifications ---------------- */

async function ingestMarketplaceLead(deps: AppDeps, companyId: string, email: InboundEmail, mk: MarketplaceLead): Promise<InboundEmailResult> {
  const db = deps.db;
  const now = deps.now().toISOString();
  const note = mk.notes + "\n\nEmail " + now.slice(0, 10) + (email.subject ? " · " + email.subject : "");
  const appendNote = (leadId: string) =>
    run(db, "UPDATE leads SET notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || char(10) || char(10) || ? END, last_activity_at = ?, updated_at = ? WHERE id = ? AND company_id = ?", note, note, now, now, leadId, companyId);
  const leadState = (leadId: string) => completenessOf(one<LeadRow>(db, "SELECT " + LEAD_COLS + " FROM leads WHERE id = ? AND company_id = ?", leadId, companyId)!);

  // The same marketplace lead delivered again (same Angi job # / Thumbtack bid): note it, never a second card.
  if (mk.externalId) {
    const same = one<{ id: string; number: string; customer_id: string | null }>(db, "SELECT id, number, customer_id FROM leads WHERE company_id = ? AND external_id = ?", companyId, mk.externalId);
    if (same) {
      appendNote(same.id);
      const state = leadState(same.id);
      return result({ action: "lead_updated", reason: "marketplace_duplicate", inbound_id: logInbound(deps, companyId, email, "lead_updated", "marketplace_duplicate", { customerId: same.customer_id, leadId: same.id }), customer_id: same.customer_id, lead_id: same.id, lead_number: same.number, completeness: state.completeness, missing_fields: state.missingFields });
    }
  }

  // Thumbtack's HTML part hides the bid id behind tracking links, so a copy without the text part has no external id.
  // Fall back to the same name + ZIP on an open Thumbtack lead from the last 30 days.
  if (!mk.externalId && mk.source === "Thumbtack" && mk.firstName) {
    const same = one<{ id: string; number: string; customer_id: string | null }>(
      db,
      "SELECT id, number, customer_id FROM leads WHERE company_id = ? AND source = 'Thumbtack' AND archived = 0 AND status NOT IN ('Won', 'Lost') AND lower(first_name) = ? AND replace(lower(COALESCE(last_name, '')), '.', '') = ? AND COALESCE(postal_code, '') = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1",
      companyId, mk.firstName.toLowerCase(), (mk.lastName ?? "").toLowerCase().replace(/\./g, ""), mk.postalCode ?? "", new Date(deps.now().getTime() - 30 * 86400_000).toISOString(),
    );
    if (same) {
      appendNote(same.id);
      const state = leadState(same.id);
      return result({ action: "lead_updated", reason: mk.kind === "message" ? "marketplace_message" : "marketplace_duplicate", inbound_id: logInbound(deps, companyId, email, "lead_updated", mk.kind === "message" ? "marketplace_message" : "marketplace_duplicate", { customerId: same.customer_id, leadId: same.id }), customer_id: same.customer_id, lead_id: same.id, lead_number: same.number, completeness: state.completeness, missing_fields: state.missingFields });
    }
  }

  // Thumbtack sends the "New direct lead" email and a "message" email together. A message attaches to the open
  // Thumbtack lead with the same name instead of making a second card. A message with no lead yet becomes one.
  if (mk.source === "Thumbtack" && mk.kind === "message" && mk.firstName) {
    const open = one<{ id: string; number: string; customer_id: string | null }>(
      db,
      "SELECT id, number, customer_id FROM leads WHERE company_id = ? AND source = 'Thumbtack' AND archived = 0 AND status NOT IN ('Won', 'Lost') AND lower(first_name) = ? AND replace(lower(COALESCE(last_name, '')), '.', '') = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1",
      companyId, mk.firstName.toLowerCase(), (mk.lastName ?? "").toLowerCase().replace(/\./g, ""), new Date(deps.now().getTime() - 30 * 86400_000).toISOString(),
    );
    if (open) {
      appendNote(open.id);
      if (open.customer_id && mk.externalId) run(db, "UPDATE leads SET external_id = ? WHERE id = ? AND company_id = ? AND external_id IS NULL", mk.externalId, open.id, companyId);
      const state = leadState(open.id);
      return result({ action: "lead_updated", reason: "marketplace_message", inbound_id: logInbound(deps, companyId, email, "lead_updated", "marketplace_message", { customerId: open.customer_id, leadId: open.id }), customer_id: open.customer_id, lead_id: open.id, lead_number: open.number, completeness: state.completeness, missing_fields: state.missingFields });
    }
  }

  // A returning customer (matched by THEIR email/phone from the body, never the marketplace's no-reply sender) keeps one customer record.
  const existing = mk.email || mk.phone ? findCustomerByContact(db, companyId, mk.email, mk.phone) : undefined;
  const customerId = existing?.id ?? id("cus");
  if (!existing) {
    run(
      db,
      "INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, phone_type, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'mobile', ?)",
      customerId, companyId, mk.firstName || "Lead", mk.lastName ?? "", mk.phone, mk.email, mk.address1, mk.city, mk.state, mk.postalCode, now,
    );
  }
  const leadId = id("lead");
  const leadNumber = nextLeadNumber(db, companyId);
  run(
    db,
    "INSERT INTO leads (id, company_id, number, customer_id, first_name, last_name, phone, email, address1, city, state, postal_code, source, notes, status, value, assignee_user_id, archived, external_id, service_type, created_at, updated_at, last_activity_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New Lead', 0, NULL, 0, ?, ?, ?, ?, ?)",
    leadId, companyId, leadNumber, customerId, mk.firstName || "Lead", mk.lastName ?? "", mk.phone, mk.email, mk.address1, mk.city, mk.state, mk.postalCode, mk.source, note, mk.externalId, serviceTypeForCompany(db, companyId, mk.serviceType, mk.notes), now, now, now,
  );
  rememberSource(db, companyId, mk.source);
  emitWebhookEvent(db, companyId, "lead.created", { kind: "lead", id: leadId });
  for (const personId of officeRecipientIds(db, companyId)) {
    run(db, "INSERT INTO staff_notifications (id, company_id, user_id, lead_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)", id("note"), companyId, personId, leadId, "New " + mk.source + " lead " + leadNumber + " from an email. This notice stays inside the office.", now);
  }
  const state = leadState(leadId);
  const inboundId = logInbound(deps, companyId, email, "lead_created", "marketplace_" + mk.source.toLowerCase(), { customerId, leadId });
  await pushNewLeadAlert(deps, companyId, leadId).catch((error: unknown) => console.error("new lead push failed", error instanceof Error ? error.message : error));
  await startAiForNewLead(deps, companyId, leadId);
  // No auto-reply: the sender is the marketplace, and Thumbtack leads have no customer email.
  return result({ action: "lead_created", reason: "marketplace_" + mk.source.toLowerCase(), inbound_id: inboundId, customer_id: customerId, lead_id: leadId, lead_number: leadNumber, completeness: state.completeness, missing_fields: state.missingFields });
}

function isEmailOptOutRequest(email: InboundEmail): boolean {
  const subject = email.subject.trim();
  const reply = (email.reply || email.text).trim();
  if (/^(unsubscribe|opt[- ]?out|remove me|stop emailing)\b/i.test(subject) && reply.length <= 500) return true;
  if (reply.length > 400) return false;
  return /\b(please unsubscribe|unsubscribe me|opt me out|remove me from (your )?(list|emails?)|take me off (your )?(list|emails?)|stop emailing me|do not email me|don't email me)\b/i.test(`${subject}\n${reply}`);
}

function recordInboundEmailOptOut(deps: AppDeps, companyId: string, email: InboundEmail): InboundEmailResult {
  const now = deps.now().toISOString();
  const existing = email.fromEmail ? findCustomerByContact(deps.db, companyId, email.fromEmail, null) : undefined;
  let customerId = existing?.id ?? null;
  if (!customerId && email.fromEmail) {
    customerId = id("cus");
    run(
      deps.db,
      "INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, phone_type, email_opted_out, updated_at) VALUES (?, ?, NULL, ?, ?, NULL, ?, NULL, NULL, NULL, NULL, 0, 'mobile', 1, ?)",
      customerId, companyId, email.fromName || "Email", "", email.fromEmail, now,
    );
  } else if (customerId) {
    run(deps.db, "UPDATE customers SET email_opted_out = 1, updated_at = ? WHERE id = ? AND company_id = ?", now, customerId, companyId);
  }
  const company = one<{ name: string }>(deps.db, "SELECT name FROM companies WHERE id = ?", companyId);
  logOptOut(deps.db, companyId, { customerId, email: email.fromEmail, channel: "email", action: "opt_out", reason: "inbound_email", body: (email.subject || email.reply).slice(0, 500) }, now);
  applyConsentCapture(
    deps.db,
    companyId,
    { email: false, disclosure: emailConsentDisclosure(company?.name ?? "this contractor"), version: CONSENT_DISCLOSURE_VERSION },
    { source: "inbound_email", customerId, email: email.fromEmail },
    now,
  );
  const inboundId = logInbound(deps, companyId, email, "email_opt_out", "unsubscribe", { customerId });
  return result({ action: "email_opt_out", reason: "unsubscribe", inbound_id: inboundId, customer_id: customerId });
}

export async function ingestInboundEmail(deps: AppDeps, companyId: string, fields: Record<string, unknown>): Promise<InboundEmailResult> {
  const db = deps.db;
  const now = deps.now().toISOString();
  const email = normalizeInboundEmail(fields);
  const settings = one<{ inbound_email_enabled: number }>(db, "SELECT inbound_email_enabled FROM companies WHERE id = ?", companyId);
  if (!settings) throw new ApiError(404, "NOT_FOUND", "Company not found.");

  // The same email delivered twice (forwarder retries) is handled once.
  if (email.messageId) {
    const seen = one<{ id: string; lead_id: string | null; customer_id: string | null }>(db, "SELECT id, lead_id, customer_id FROM inbound_emails WHERE company_id = ? AND message_id = ?", companyId, email.messageId);
    if (seen) return result({ action: "duplicate", reason: "already_received", inbound_id: seen.id, lead_id: seen.lead_id, customer_id: seen.customer_id });
  }
  if (settings.inbound_email_enabled !== 1) {
    return result({ action: "ignored", reason: "inbound_email_off", inbound_id: logInbound(deps, companyId, email, "ignored", "inbound_email_off", {}) });
  }

  // Angi / Thumbtack lead notifications come from no-reply senders with marketing headers; recognized ones are parsed here.
  const marketplace = parseMarketplaceLead(email);
  if (marketplace) return ingestMarketplaceLead(deps, companyId, email, marketplace);

  const self = selfAddresses(db, companyId, email.to);
  const hard = hardFilter(email, self);
  if (!hard.lead) return result({ action: "ignored", reason: hard.reason, inbound_id: logInbound(deps, companyId, email, "ignored", hard.reason, {}) });

  if (isEmailOptOutRequest(email)) {
    return recordInboundEmailOptOut(deps, companyId, email);
  }

  const rules = extractFromEmail(email, self.phones);
  const byEmail = findCustomerByContact(db, companyId, email.fromEmail, null);
  // A phone in the body only links to an existing customer when the names agree (Jim writing from his work address),
  // so a referral who mentions someone else's number still becomes their own lead.
  const byPhone = !byEmail && rules.phone ? findCustomerByContact(db, companyId, null, rules.phone) : undefined;
  const samePerson = byPhone && (!rules.firstName || !hasRealName(byPhone.first_name, byPhone.last_name) || byPhone.first_name.trim().toLowerCase() === rules.firstName.trim().toLowerCase());
  const existing = byEmail ?? (samePerson ? byPhone : undefined);
  const openLead = one<LeadRow>(
    db,
    "SELECT " + LEAD_COLS + " FROM leads WHERE company_id = ? AND archived = 0 AND status NOT IN ('Won', 'Lost') AND ((? IS NOT NULL AND customer_id = ?) OR lower(COALESCE(email, '')) = ?) ORDER BY created_at DESC LIMIT 1",
    companyId, existing?.id ?? null, existing?.id ?? null, email.fromEmail ?? "",
  );

  if (!existing && !openLead) {
    const content = contentFilter(email);
    if (!content.lead) return result({ action: "ignored", reason: content.reason, inbound_id: logInbound(deps, companyId, email, "ignored", content.reason, {}) });
  }

  const before = openLead ? completenessOf(openLead) : null;
  const needsFill = !openLead || before?.completeness !== "green";
  const ai = needsFill ? await aiReadEmail(deps, companyId, email, !existing && !openLead) : null;
  if (!existing && !openLead && ai?.isLead === false) {
    const reason = "ai_not_lead" + (ai.reason ? ": " + ai.reason : "");
    return result({ action: "ignored", reason, inbound_id: logInbound(deps, companyId, email, "ignored", reason, {}) });
  }
  const facts = merge(rules, ai?.fields);
  facts.serviceType = serviceTypeForCompany(db, companyId, facts.serviceType, email.subject + "\n" + email.text);

  /* Case A: an open lead that's missing info. Fill blanks only, then re-check completeness. */
  // Only a sender matched by their own email address can fill in a lead. A phone number found in the body (which
  // could be a neighbor's or a referral's) only attaches a note, so it can never put one person's details on another's lead.
  const matchedByEmail = Boolean(byEmail) || (openLead !== undefined && (openLead.email ?? "").toLowerCase() === (email.fromEmail ?? ""));
  if (openLead && before && before.completeness !== "green" && matchedByEmail) {
    const filled: string[] = [];
    const updates: [string, string | null][] = [];
    const want = (column: keyof LeadRow, value: string | null, label: string) => {
      if (value && blank(openLead[column] as string | null)) { updates.push([column, value]); filled.push(label); }
    };
    if (!hasRealName(openLead.first_name, openLead.last_name) && facts.firstName) {
      updates.push(["first_name", facts.firstName]);
      filled.push("name");
      if (blank(openLead.last_name) && facts.lastName) updates.push(["last_name", facts.lastName]);
    }
    want("phone", facts.phone, "phone");
    want("email", email.fromEmail, "email");
    want("address1", facts.address1, "address");
    want("city", facts.city, "city");
    want("state", facts.state, "state");
    want("postal_code", facts.postalCode, "zip");
    want("service_type", facts.serviceType, "project_type");
    const note = emailNote(email, now);
    run(
      db,
      "UPDATE leads SET " + updates.map(([column]) => column + " = ?, ").join("") + "notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || char(10) || char(10) || ? END, last_activity_at = ?, updated_at = ? WHERE id = ? AND company_id = ?",
      ...updates.map(([, value]) => value), note, note, now, now, openLead.id, companyId,
    );
    const customerId = openLead.customer_id ?? existing?.id ?? null;
    if (customerId) {
      run(
        db,
        "UPDATE customers SET first_name = CASE WHEN trim(COALESCE(first_name, '')) = '' OR lower(first_name) IN ('lead', 'website', 'unknown', 'new lead') THEN COALESCE(?, first_name) ELSE first_name END, last_name = CASE WHEN trim(COALESCE(last_name, '')) = '' THEN COALESCE(?, last_name) ELSE last_name END, phone = COALESCE(NULLIF(phone, ''), ?), email = COALESCE(NULLIF(email, ''), ?), address1 = COALESCE(NULLIF(address1, ''), ?), city = COALESCE(NULLIF(city, ''), ?), state = COALESCE(NULLIF(state, ''), ?), postal_code = COALESCE(NULLIF(postal_code, ''), ?), updated_at = ? WHERE id = ? AND company_id = ?",
        facts.firstName, facts.lastName, facts.phone, email.fromEmail, facts.address1, facts.city, facts.state, facts.postalCode, now, customerId, companyId,
      );
    }
    const after = completenessOf(one<LeadRow>(db, "SELECT " + LEAD_COLS + " FROM leads WHERE id = ? AND company_id = ?", openLead.id, companyId)!);
    const inboundId = logInbound(deps, companyId, email, "lead_updated", filled.length ? "filled_blanks" : "note_only", { customerId, leadId: openLead.id, filled });
    for (const personId of officeRecipientIds(db, companyId)) {
      run(db, "INSERT INTO staff_notifications (id, company_id, user_id, lead_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)", id("note"), companyId, personId, openLead.id, "Email from " + (email.fromName ?? email.fromEmail) + " on lead " + openLead.number + (filled.length ? " · filled in: " + filled.join(", ") : "") + ".", now);
    }
    const flipped = after.completeness === "green";
    if (flipped) await pushLeadReadyIfFlipped(deps, companyId, openLead.id, before.completeness).catch((error: unknown) => console.error("lead ready push failed", error instanceof Error ? error.message : error));
    return result({ action: "lead_updated", reason: filled.length ? "filled_blanks" : "note_only", inbound_id: inboundId, customer_id: customerId, lead_id: openLead.id, lead_number: openLead.number, completeness: after.completeness, missing_fields: after.missingFields, filled, flipped_to_green: flipped });
  }

  /* Case B: an existing customer (or a lead that's already complete). Note it, tell the office, no new lead. */
  if (existing || openLead) {
    const customerId = existing?.id ?? openLead?.customer_id ?? null;
    if (openLead) {
      const note = emailNote(email, now);
      run(db, "UPDATE leads SET notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || char(10) || char(10) || ? END, last_activity_at = ?, updated_at = ? WHERE id = ? AND company_id = ?", note, note, now, now, openLead.id, companyId);
    }
    const noteReason = openLead && before?.completeness === "green" ? "existing_lead_complete" : openLead ? "matched_by_phone" : "existing_customer";
    const inboundId = logInbound(deps, companyId, email, "customer_note", noteReason, { customerId, leadId: openLead?.id ?? null });
    const who = existing && hasRealName(existing.first_name, existing.last_name) ? (existing.first_name + " " + (existing.last_name ?? "")).trim() : email.fromName ?? email.fromEmail ?? "A customer";
    const office = officeRecipientIds(db, companyId);
    for (const personId of office) {
      run(db, "INSERT INTO staff_notifications (id, company_id, user_id, lead_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)", id("note"), companyId, personId, openLead?.id ?? null, "Email from existing customer " + who + (email.subject ? ": " + email.subject.slice(0, 120) : "") + ". No new lead was made.", now);
    }
    if (office.length) {
      await notifyUsers(deps, {
        companyId,
        userIds: office,
        kind: "customer_email",
        refId: inboundId,
        title: "Email from " + who,
        body: (email.subject || email.reply.slice(0, 80) || "New email").slice(0, 120) + " · existing customer",
        data: customerId ? { customerId } : undefined,
      }).catch((error: unknown) => console.error("customer email push failed", error instanceof Error ? error.message : error));
    }
    await sendLeadSmsAlert(deps, companyId, "Email from existing customer " + who + (email.subject ? ": " + email.subject.slice(0, 80) : "") + ". No new lead was made.");
    const state = openLead ? completenessOf(openLead) : null;
    return result({ action: "customer_note", reason: noteReason, inbound_id: inboundId, customer_id: customerId, lead_id: openLead?.id ?? null, lead_number: openLead?.number ?? null, completeness: state?.completeness ?? null, missing_fields: state?.missingFields ?? [] });
  }

  /* Case C: a brand-new lead. */
  const customerId = id("cus");
  run(
    db,
    "INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, phone_type, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'mobile', ?)",
    customerId, companyId, facts.firstName || "Lead", facts.lastName ?? "", facts.phone, email.fromEmail, facts.address1, facts.city, facts.state, facts.postalCode, now,
  );
  const leadId = id("lead");
  const leadNumber = nextLeadNumber(db, companyId);
  run(
    db,
    "INSERT INTO leads (id, company_id, number, customer_id, first_name, last_name, phone, email, address1, city, state, postal_code, source, notes, status, value, assignee_user_id, archived, external_id, service_type, created_at, updated_at, last_activity_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Email', ?, 'New Lead', 0, NULL, 0, NULL, ?, ?, ?, ?)",
    leadId, companyId, leadNumber, customerId, facts.firstName || "Lead", facts.lastName ?? "", facts.phone, email.fromEmail, facts.address1, facts.city, facts.state, facts.postalCode, emailNote(email, now), facts.serviceType, now, now, now,
  );
  rememberSource(db, companyId, "Email");
  emitWebhookEvent(db, companyId, "lead.created", { kind: "lead", id: leadId });
  for (const personId of officeRecipientIds(db, companyId)) {
    run(db, "INSERT INTO staff_notifications (id, company_id, user_id, lead_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)", id("note"), companyId, personId, leadId, "New lead " + leadNumber + " from an email. This notice stays inside the office.", now);
  }
  const state = completenessOf(one<LeadRow>(db, "SELECT " + LEAD_COLS + " FROM leads WHERE id = ?", leadId)!);
  const inboundId = logInbound(deps, companyId, email, "lead_created", null, { customerId, leadId });
  await pushNewLeadAlert(deps, companyId, leadId).catch((error: unknown) => console.error("new lead push failed", error instanceof Error ? error.message : error));
  await startAiForNewLead(deps, companyId, leadId);
  const autoReply = await maybeAutoReply(deps, companyId, leadId, "inbound_email_auto_reply_enabled");
  return result({ action: "lead_created", inbound_id: inboundId, customer_id: customerId, lead_id: leadId, lead_number: leadNumber, completeness: state.completeness, missing_fields: state.missingFields, auto_reply: autoReply });
}
