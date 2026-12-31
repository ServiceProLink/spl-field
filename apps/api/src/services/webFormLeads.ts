import { syncCustomerSmsOptOut } from "../smsOptOut";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { canDispatch, displayPhone, hasRealName, leadCompleteness, normalizePhone, type LeadCompleteness, type LeadMissingField } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { loadCompany, recordCustomerSend, type OutboxStatus } from "./office";
import { applyConsentCapture, parseConsentFields, requireAutomationConsent } from "./consentRecords";
import { sendConversationMessage } from "./conversations";
import { nextLeadNumber, recordIntake, rememberSource } from "./leads";
import { startAiForNewLead } from "./ai/rep";
import { notifyUsers } from "./push";
import { sendLeadSmsAlert } from "./leadSmsAlerts";
import { classifyService, cleanServiceType } from "./serviceTypes";
import { companyServiceTypes } from "./tradeConfig";
import { capReached, logAssist } from "./ai/assist";
import { customerGuide } from "./ai/companyKnowledge";
import { getAiProvider } from "./ai/provider";
import { recordAiUsage, withAiUsageLogging } from "./ai/usage";
import type { AppDeps, SessionUser } from "./types";
import { emitWebhookEvent } from "./outboundWebhooks";

/**
 * SPL Field pipeline Phase 1 (Dec 12 2026): website forms straight into the pipeline, lead completeness,
 * missing-info reply drafts, and office push alerts.
 *
 * Rules that never change:
 *   - Every query is scoped to one company. The web-form URL carries the company id AND that company's own token;
 *     a token from one company never opens another.
 *   - Repeat inquiries (same email or phone in THAT company) link to the existing customer instead of a duplicate.
 *   - Drafts are drafts. Nothing goes to a customer until a person taps Send, except the optional web-form
 *     auto-reply, which is OFF by default, only for brand-new customers with an email, at most once per lead, and still
 *     goes through the normal outbound gate (GHL_ALLOW_OUTBOUND + the company's direct-send switch).
 *   - Push alerts for leads go to the office (owner / dispatcher) of that company only, never field crew.
 */

/* ---------------- completeness ---------------- */

export type CompletenessFields = { completeness: LeadCompleteness; missingFields: LeadMissingField[] };

type LeadFacts = {
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  email: string | null;
  address1: string | null;
  city: string | null;
  postal_code: string | null;
  service_type: string | null;
  notes: string | null;
};

export function completenessOf(row: Partial<LeadFacts> | Record<string, unknown>): CompletenessFields {
  const r = row as Record<string, unknown>;
  const s = (key: string) => (r[key] === null || r[key] === undefined ? null : String(r[key]));
  return leadCompleteness({
    firstName: s("first_name"),
    lastName: s("last_name"),
    phone: s("phone"),
    email: s("email"),
    address1: s("address1"),
    city: s("city"),
    postalCode: s("postal_code"),
    serviceType: s("service_type"),
    notes: s("notes"),
  });
}

function leadCompletenessById(db: DB, companyId: string, leadId: string): CompletenessFields | null {
  const row = one<LeadFacts>(db, `SELECT first_name, last_name, phone, email, address1, city, postal_code, service_type, notes FROM leads WHERE id = ? AND company_id = ?`, leadId, companyId);
  return row ? completenessOf(row) : null;
}

/* ---------------- push alerts (office only) ---------------- */

/** Owner and dispatcher (office) users of ONE company. Field crew (crew_lead / crew_member) never get lead alerts. */
export function officeRecipientIds(db: DB, companyId: string): string[] {
  return many<{ id: string; role: string }>(db, `SELECT id, role FROM users WHERE company_id = ? AND active = 1`, companyId)
    .filter((row) => canDispatch(row.role as never))
    .map((row) => row.id);
}

function missingLabel(fields: LeadMissingField[]): string {
  const names: Record<LeadMissingField, string> = { name: "Name", phone: "Phone", address: "Address", project_type: "Project" };
  return fields.length ? "Missing: " + fields.map((field) => names[field]).join(" · ") : "Ready to book";
}

export async function pushNewLeadAlert(deps: AppDeps, companyId: string, leadId: string): Promise<number> {
  const lead = one<{ id: string; number: string; first_name: string; last_name: string; source: string | null }>(deps.db, `SELECT id, number, first_name, last_name, source FROM leads WHERE id = ? AND company_id = ?`, leadId, companyId);
  if (!lead) return 0;
  const office = officeRecipientIds(deps.db, companyId);
  const state = leadCompletenessById(deps.db, companyId, leadId)!;
  const who = hasRealName(lead.first_name, lead.last_name) ? (lead.first_name + " " + (lead.last_name ?? "")).trim() : "New lead";
  // Optional text copy (off unless the company turned it on). Best effort, never throws.
  await sendLeadSmsAlert(deps, companyId, "New lead: " + who + " (" + lead.number + ")" + (lead.source ? " from " + lead.source : "") + ". " + missingLabel(state.missingFields) + ".");
  if (!office.length) return 0;
  // Same kind + ref id as the background watcher, so one lead never alerts the same person twice.
  return notifyUsers(deps, {
    companyId,
    userIds: office,
    kind: "new_lead",
    refId: lead.id,
    title: "New lead: " + who,
    body: lead.number + (lead.source ? " · from " + lead.source : "") + " · " + missingLabel(state.missingFields),
    data: { completeness: state.completeness },
  });
}

/** Call with the completeness from BEFORE a change. Alerts the office once when an incomplete lead becomes Ready. */
export async function pushLeadReadyIfFlipped(deps: AppDeps, companyId: string, leadId: string, before: LeadCompleteness | null | undefined): Promise<number> {
  if (!before || before === "green") return 0;
  const after = leadCompletenessById(deps.db, companyId, leadId);
  if (!after || after.completeness !== "green") return 0;
  const lead = one<{ id: string; number: string; first_name: string; last_name: string }>(deps.db, `SELECT id, number, first_name, last_name FROM leads WHERE id = ? AND company_id = ?`, leadId, companyId);
  if (!lead) return 0;
  const office = officeRecipientIds(deps.db, companyId);
  await sendLeadSmsAlert(deps, companyId, "Lead ready: " + (lead.first_name + " " + (lead.last_name ?? "")).trim() + " (" + lead.number + ") now has name, phone, address and project. Ready to book.");
  if (!office.length) return 0;
  return notifyUsers(deps, {
    companyId,
    userIds: office,
    kind: "lead_ready",
    refId: lead.id + "@" + deps.now().toISOString(),
    title: "Lead ready: " + (lead.first_name + " " + (lead.last_name ?? "")).trim(),
    body: lead.number + " now has name, phone, address and project. Ready to book.",
    data: { completeness: "green" },
  });
}

/* ---------------- per-company web-form settings ---------------- */

function newToken(): string {
  return "wf_" + randomBytes(24).toString("base64url");
}

function requireOffice(user: SessionUser) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can manage the website form.");
}

type WebFormRow = { id: string; web_form_token: string | null; web_form_auto_reply_enabled: number };

function webFormRow(db: DB, companyId: string): WebFormRow {
  const row = one<WebFormRow>(db, `SELECT id, web_form_token, web_form_auto_reply_enabled FROM companies WHERE id = ?`, companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Company not found.");
  return row;
}

function presentWebForm(deps: AppDeps, row: WebFormRow) {
  const path = "/webhooks/web-form/" + row.id;
  const base = deps.publicApiUrl.replace(/\/$/, "");
  return {
    path,
    url: base + path,
    // Website forms can't set headers, so the token rides in the URL (or an X-Form-Token header / "token" field).
    urlWithToken: base + path + "?token=" + encodeURIComponent(row.web_form_token ?? ""),
    token: row.web_form_token ?? "",
    autoReplyEnabled: row.web_form_auto_reply_enabled === 1,
    fields: ["name", "first_name", "last_name", "email", "phone", "address", "city", "state", "zip", "project_type", "notes", "source", "sms_consent", "call_consent", "email_consent", "consent_disclosure", "consent_version"],
  };
}

/** Office only. Makes the company's token the first time it's asked for. */
export function getWebFormSettings(deps: AppDeps, user: SessionUser) {
  requireOffice(user);
  let row = webFormRow(deps.db, user.companyId);
  if (!row.web_form_token) {
    run(deps.db, `UPDATE companies SET web_form_token = ? WHERE id = ? AND web_form_token IS NULL`, newToken(), user.companyId);
    row = webFormRow(deps.db, user.companyId);
  }
  return presentWebForm(deps, row);
}

export function regenerateWebFormToken(deps: AppDeps, user: SessionUser) {
  requireOffice(user);
  run(deps.db, `UPDATE companies SET web_form_token = ? WHERE id = ?`, newToken(), user.companyId);
  return presentWebForm(deps, webFormRow(deps.db, user.companyId));
}

export function updateWebFormSettings(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireOffice(user);
  if (input.autoReplyEnabled !== undefined) {
    if (typeof input.autoReplyEnabled !== "boolean") throw new ApiError(400, "BAD_SETTING", "Send autoReplyEnabled as true or false.");
    if (input.autoReplyEnabled) requireAutomationConsent(deps.db, user.companyId);
    run(deps.db, `UPDATE companies SET web_form_auto_reply_enabled = ? WHERE id = ?`, input.autoReplyEnabled ? 1 : 0, user.companyId);
  }
  return getWebFormSettings(deps, user);
}

/** Constant-time check of the company's own token. Unknown company and wrong token look the same to the caller. */
export function verifyWebFormToken(db: DB, companyId: string, token: string | null | undefined): boolean {
  if (!token) return false;
  const row = one<{ web_form_token: string | null }>(db, `SELECT web_form_token FROM companies WHERE id = ?`, companyId);
  const expected = row?.web_form_token;
  if (!expected) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(String(token));
  return a.length === b.length && timingSafeEqual(a, b);
}

/* ---------------- web-form intake ---------------- */

export type WebFormFields = Record<string, unknown>;

const pick = (fields: WebFormFields, keys: string[], max: number): string | null => {
  for (const key of keys) {
    const value = fields[key];
    const text = Array.isArray(value) ? value.map(String).join(", ") : value === undefined || value === null ? "" : typeof value === "object" ? "" : String(value);
    const clean = text.replace(/\s+/g, " ").trim();
    if (clean) return clean.slice(0, max);
  }
  return null;
};

/** Fields that can carry a secret or a link back to the sender's own webhook. Never stored in the intake record. */
const SECRET_FIELD = /webhook|token|secret|password|authorization/i;
const SECRET_IN_URL = /([?&](?:token|_token|access_token|key|secret)=)[^&\s"'<>]+/gi;

/**
 * What is safe to keep in the intake record: no webhook/token/secret keys (the pricing calculator echoes our own
 * webhook URL back as partnerWebhookUrl), and any ?token= left inside a text value is blanked.
 */
export function sanitizeWebFormFields(fields: WebFormFields): WebFormFields {
  const clean: WebFormFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SECRET_FIELD.test(key)) continue;
    if (typeof value === "string") clean[key] = value.replace(SECRET_IN_URL, "$1[removed]");
    else if (Array.isArray(value)) clean[key] = value.map((item) => (typeof item === "string" ? item.replace(SECRET_IN_URL, "$1[removed]") : item));
    else clean[key] = value;
  }
  return clean;
}

/** The pricing calculator (floorcoat.getpricing.io) posts partnerId and a formatted price range. */
function isPricingCalculator(fields: WebFormFields): boolean {
  return Boolean(pick(fields, ["partnerId", "priceRangeFormatted"], 200));
}

const money = (value: unknown): string | null => {
  const n = typeof value === "number" ? value : Number(String(value ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? "$" + Math.round(n).toLocaleString("en-US") : null;
};

const yesNo = (value: unknown): string | null => {
  if (value === true || value === "true" || value === "yes" || value === "on" || value === "1") return "Yes";
  if (value === false || value === "false" || value === "no" || value === "0") return "No";
  return null;
};

/** Calculator answers as short note lines. Only what was sent; nothing is invented. */
function calculatorLines(fields: WebFormFields): string[] {
  const lines: string[] = [];
  const design = pick(fields, ["design"], 80);
  const color = pick(fields, ["colorChoice", "color_choice"], 80);
  const coating = pick(fields, ["coatingType", "coating_type"], 60);
  const finish = [design, color && color !== design ? color : null].filter(Boolean).join(" / ");
  if (finish) lines.push("Design: " + finish);
  else if (coating) lines.push("Coating: " + coating);
  const size = pick(fields, ["squareFootage", "square_footage", "sqft", "sq_ft"], 60);
  if (size) lines.push("Size: " + size);
  const timeline = pick(fields, ["timeline"], 60);
  if (timeline) lines.push("Timeline: " + timeline);
  const formatted = pick(fields, ["priceRangeFormatted"], 60);
  const low = money(fields.priceRangeLow);
  const high = money(fields.priceRangeHigh);
  const range = formatted ?? (low && high ? low + " - " + high : low ?? high);
  if (range) lines.push("Quoted range: " + range);
  const financing = money(fields.monthlyFinancing);
  if (financing) lines.push("Financing from: " + financing + "/month (if qualified)");
  const existing = yesNo(fields.hasExistingCoating);
  if (existing) lines.push("Existing coating: " + existing);
  const cracks = yesNo(fields.hasCracks);
  if (cracks) {
    const count = pick(fields, ["crackCount"], 40);
    lines.push("Cracks: " + cracks + (cracks === "Yes" && count ? " (" + count + ")" : ""));
  }
  return lines;
}

export type ParsedWebForm = {
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  phoneRaw: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  projectType: string | null;
  notes: string | null;
  source: string;
};

export function parseWebForm(fields: WebFormFields): ParsedWebForm {
  let firstName = pick(fields, ["first_name", "firstName", "fname", "first"], 80) ?? "";
  let lastName = pick(fields, ["last_name", "lastName", "lname", "last"], 80) ?? "";
  const full = pick(fields, ["name", "full_name", "fullName", "your_name"], 160);
  if (!firstName && full) {
    const parts = full.split(" ");
    firstName = parts.shift() ?? "";
    lastName = lastName || parts.join(" ");
  }
  const emailRaw = pick(fields, ["email", "email_address", "emailAddress", "your_email"], 200)?.toLowerCase() ?? null;
  const email = emailRaw && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw : null;
  const phoneRaw = pick(fields, ["phone", "phone_number", "phoneNumber", "mobile", "tel", "your_phone"], 40);
  const phone = normalizePhone(phoneRaw);
  const projectRaw = pick(fields, ["project_type", "projectType", "service", "service_type", "serviceType", "project", "interest"], 120);
  const message = pick(fields, ["notes", "message", "comments", "details", "description"], 2000);
  const calculator = calculatorLines(fields);
  const notes = [projectRaw ? "Project: " + projectRaw : null, ...calculator, message, emailRaw && !email ? "Email as typed: " + emailRaw : null, phoneRaw && !phone ? "Phone as typed: " + phoneRaw : null].filter(Boolean).join("\n") || null;
  return {
    firstName: firstName.slice(0, 80),
    lastName: lastName.slice(0, 80),
    email,
    phone,
    phoneRaw,
    address1: pick(fields, ["address", "address1", "street", "street_address", "streetAddress"], 200),
    city: pick(fields, ["city", "town"], 80),
    state: pick(fields, ["state", "province"], 40),
    postalCode: pick(fields, ["zip", "zipcode", "zipCode", "zip_code", "postal_code", "postalCode", "postcode"], 20),
    projectType: projectRaw,
    notes,
    source: pick(fields, ["source", "lead_source", "utm_source"], 60) ?? (isPricingCalculator(fields) ? "Pricing Calculator" : "Website"),
  };
}

type CustomerRow = { id: string; first_name: string; last_name: string; phone: string | null; email: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null };

const DIGITS_SQL = "substr(replace(replace(replace(replace(replace(replace(COALESCE(phone, ''), '+', ''), '-', ''), ' ', ''), '(', ''), ')', ''), '.', ''), -10)";

/** Existing customer in THIS company with the same email or the same phone (last 10 digits, any formatting). */
export function findCustomerByContact(db: DB, companyId: string, email: string | null, phone: string | null): CustomerRow | undefined {
  const last10 = phone ? phone.replace(/\D/g, "").slice(-10) : null;
  if (!email && !last10) return undefined;
  const found = one<CustomerRow>(
    db,
    `SELECT id, first_name, last_name, phone, email, address1, city, state, postal_code FROM customers
      WHERE company_id = ? AND ((? IS NOT NULL AND lower(email) = ?) OR (? IS NOT NULL AND length(? ) = 10 AND ${DIGITS_SQL} = ?))
      ORDER BY (lower(COALESCE(email, '')) = COALESCE(?, '')) DESC, updated_at DESC LIMIT 1`,
    companyId,
    email,
    email,
    last10,
    last10 ?? "",
    last10,
    email,
  );
  if (found) syncCustomerSmsOptOut(db, companyId, found.id, !found.phone ? phone : null);
  return found;
}

export type WebFormResult = {
  ok: true;
  customer_id: string;
  lead_id: string;
  lead_number: string;
  completeness: LeadCompleteness;
  missing_fields: LeadMissingField[];
  deduped: boolean;
  existing_customer: boolean;
  auto_reply: { status: OutboxStatus | "skipped"; reason: string | null } | null;
};

export async function ingestWebForm(deps: AppDeps, companyId: string, fields: WebFormFields, meta?: { ip?: string | null; userAgent?: string | null }): Promise<WebFormResult> {
  const db = deps.db;
  const now = deps.now().toISOString();
  const form = parseWebForm(fields);
  if (!form.email && !form.phone && !form.phoneRaw && !form.firstName && !form.notes) throw new ApiError(400, "EMPTY_FORM", "The form had no name, email, phone or message.");
  const serviceList = companyServiceTypes(db, companyId);
  const serviceType = form.projectType ? cleanServiceType(form.projectType, serviceList) ?? classifyService(form.projectType, serviceList) : null;
  const existing = findCustomerByContact(db, companyId, form.email, form.phone);
  let customerId: string;
  if (existing) {
    customerId = existing.id;
    // Only fills blanks on the customer; never overwrites what the office already has.
    run(
      db,
      `UPDATE customers SET phone = COALESCE(phone, ?), email = COALESCE(email, ?), address1 = COALESCE(address1, ?), city = COALESCE(city, ?), state = COALESCE(state, ?), postal_code = COALESCE(postal_code, ?), updated_at = ? WHERE id = ? AND company_id = ?`,
      form.phone, form.email, form.address1, form.city, form.state, form.postalCode, now, existing.id, companyId,
    );
  } else {
    customerId = id("cus");
    run(
      db,
      `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, phone_type, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'mobile', ?)`,
      customerId, companyId, form.firstName || "Lead", form.lastName, form.phone, form.email, form.address1, form.city, form.state, form.postalCode, now,
    );
  }
  const customer = one<CustomerRow>(db, `SELECT id, first_name, last_name, phone, email, address1, city, state, postal_code FROM customers WHERE id = ? AND company_id = ?`, customerId, companyId)!;
  // An open lead for this customer (not Won/Lost/archived) gets the new inquiry instead of a second card.
  const openLead = one<{ id: string; number: string }>(
    db,
    `SELECT id, number FROM leads WHERE company_id = ? AND customer_id = ? AND archived = 0 AND status NOT IN ('Won', 'Lost') ORDER BY created_at DESC LIMIT 1`,
    companyId,
    customerId,
  );
  let leadId: string;
  let leadNumber: string;
  let deduped = false;
  if (openLead) {
    deduped = true;
    leadId = openLead.id;
    leadNumber = openLead.number;
    const before = leadCompletenessById(db, companyId, leadId)?.completeness ?? null;
    const stamp = "Website form " + now.slice(0, 10) + (form.notes ? ":\n" + form.notes : "");
    run(
      db,
      `UPDATE leads SET
         first_name = CASE WHEN trim(COALESCE(first_name, '')) = '' OR lower(first_name) IN ('lead', 'website', 'unknown') THEN COALESCE(NULLIF(?, ''), first_name) ELSE first_name END,
         last_name = CASE WHEN trim(COALESCE(last_name, '')) = '' THEN ? ELSE last_name END,
         phone = COALESCE(phone, ?), email = COALESCE(email, ?), address1 = COALESCE(address1, ?), city = COALESCE(city, ?), state = COALESCE(state, ?),
         postal_code = COALESCE(postal_code, ?), service_type = COALESCE(service_type, ?),
         notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || char(10) || char(10) || ? END,
         last_activity_at = ?, updated_at = ?
       WHERE id = ? AND company_id = ?`,
      form.firstName, form.lastName, form.phone, form.email, form.address1, form.city, form.state, form.postalCode, serviceType, form.notes ?? stamp, stamp, now, now, leadId, companyId,
    );
    void pushLeadReadyIfFlipped(deps, companyId, leadId, before).catch((error: unknown) => console.error("lead ready push failed", error instanceof Error ? error.message : error));
  } else {
    leadId = id("lead");
    leadNumber = nextLeadNumber(db, companyId);
    // The lead shows what we know: this submission first, then what's already on file for a returning customer.
    run(
      db,
      `INSERT INTO leads (
        id, company_id, number, customer_id, first_name, last_name, phone, email, address1, city, state, postal_code,
        source, notes, status, value, assignee_user_id, archived, external_id, service_type, created_at, updated_at, last_activity_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New Lead', 0, NULL, 0, NULL, ?, ?, ?, ?)`,
      leadId, companyId, leadNumber, customerId,
      form.firstName || (existing ? customer.first_name : "") || "Lead",
      form.lastName || (existing ? customer.last_name : "") || "",
      form.phone ?? customer.phone, form.email ?? customer.email,
      form.address1 ?? customer.address1, form.city ?? customer.city, form.state ?? customer.state, form.postalCode ?? customer.postal_code,
      form.source, form.notes, serviceType, now, now, now,
    );
    rememberSource(db, companyId, form.source);
    emitWebhookEvent(db, companyId, "lead.created", { kind: "lead", id: leadId });
    for (const personId of officeRecipientIds(db, companyId)) {
      run(db, `INSERT INTO staff_notifications (id, company_id, user_id, lead_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`, id("note"), companyId, personId, leadId, "New lead " + leadNumber + " from the website form. This notice stays inside the office.", now);
    }
  }
  const state = leadCompletenessById(db, companyId, leadId)!;
  recordIntake(db, companyId, "web_form", JSON.stringify(sanitizeWebFormFields(fields)).slice(0, 20_000), null, leadId);
  if (!deduped) {
    void pushNewLeadAlert(deps, companyId, leadId).catch((error: unknown) => console.error("new lead push failed", error instanceof Error ? error.message : error));
    await startAiForNewLead(deps, companyId, leadId);
  }
  applyConsentCapture(db, companyId, parseConsentFields(fields), {
    source: "web_form",
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
    customerId,
    leadId,
    phone: form.phone,
    email: form.email,
  }, now);
  const autoReply = !deduped && !existing ? await maybeAutoReply(deps, companyId, leadId) : null;
  return { ok: true, customer_id: customerId, lead_id: leadId, lead_number: leadNumber, completeness: state.completeness, missing_fields: state.missingFields, deduped, existing_customer: Boolean(existing), auto_reply: autoReply };
}

/**
 * The optional first reply to a brand-new web-form lead. Every condition must hold:
 * the company turned it on, the customer is new, the lead is incomplete, it has an email, and it hasn't had one yet.
 * The send itself goes through recordCustomerSend, so GHL_ALLOW_OUTBOUND / direct-send still decide if it leaves.
 */
export async function maybeAutoReply(
  deps: AppDeps,
  companyId: string,
  leadId: string,
  setting: "web_form_auto_reply_enabled" | "inbound_email_auto_reply_enabled" = "web_form_auto_reply_enabled",
): Promise<WebFormResult["auto_reply"]> {
  const db = deps.db;
  const column = setting === "inbound_email_auto_reply_enabled" ? "inbound_email_auto_reply_enabled" : "web_form_auto_reply_enabled";
  const company = one<{ enabled: number }>(db, `SELECT ${column} AS enabled FROM companies WHERE id = ?`, companyId);
  if (company?.enabled !== 1) return null;
  const lead = one<LeadFacts & { id: string; customer_id: string | null; missing_info_auto_reply_at: string | null }>(
    db,
    `SELECT id, customer_id, first_name, last_name, phone, email, address1, city, postal_code, service_type, notes, missing_info_auto_reply_at FROM leads WHERE id = ? AND company_id = ?`,
    leadId,
    companyId,
  );
  if (!lead || !lead.email || !lead.customer_id) return null;
  if (completenessOf(lead).completeness === "green") return null;
  // Claim the one allowed reply first, so two quick submissions can't both send.
  const now = deps.now().toISOString();
  const claimed = db.prepare(`UPDATE leads SET missing_info_auto_reply_at = ?, missing_info_auto_reply_status = 'pending' WHERE id = ? AND company_id = ? AND missing_info_auto_reply_at IS NULL`).run(now, leadId, companyId) as { changes: number | bigint };
  if (Number(claimed.changes) !== 1) return null;
  try {
    const draft = await composeMissingInfoDraft(deps, companyId, leadId, { channel: "email", senderFirst: null, actor: null });
    const sent = await recordCustomerSend(deps, {
      companyId,
      estimateId: null,
      customerId: lead.customer_id,
      channel: "email",
      to: lead.email,
      subject: draft.subject,
      body: draft.body,
      html: null,
      attachmentName: null,
      actorId: null,
    });
    run(db, `UPDATE leads SET missing_info_auto_reply_status = ? WHERE id = ? AND company_id = ?`, sent.status, leadId, companyId);
    return { status: sent.status, reason: sent.reason };
  } catch (error) {
    run(db, `UPDATE leads SET missing_info_auto_reply_status = 'failed' WHERE id = ? AND company_id = ?`, leadId, companyId);
    return { status: "failed", reason: error instanceof Error ? error.message.slice(0, 200) : "Auto-reply failed." };
  }
}

/* ---------------- missing-info drafts ---------------- */

const ASK: Record<LeadMissingField, string> = {
  name: "your name",
  phone: "the best phone number to reach you",
  address: "the address where the work would be done",
  project_type: "what you'd like done (garage floor, patio, pool deck, etc.) and about how big the area is",
};

const MENTIONS: Record<LeadMissingField, RegExp> = {
  name: /\bname\b/i,
  phone: /\b(phone|number)\b/i,
  address: /\baddress\b/i,
  project_type: /\b(project|work|floor|garage|patio|area|done|space)\b/i,
};

/** Asking for something we already have is the main thing that makes these feel automated. */
const WRONG_ASK: Record<LeadMissingField, RegExp> = {
  name: /\byour (full )?name\b/i,
  phone: /\b(your|best|good) (phone|number|cell)\b/i,
  address: /\baddress\b/i,
  project_type: /\bhow (big|large)\b|\bsquare (feet|footage)\b/i,
};

const AI_SMELL = /\b(delve|rest assured|don't hesitate|do not hesitate|i hope this (email|message) finds you|as an ai|certainly!|i'd be happy to assist|seamless|elevate|tailored|valued customer|kind regards)\b|—/i;
const PROMISE = /\b(guarantee|guaranteed|promise|free|discount|lowest|best price|same[- ]day|within \d+)\b/i;

function joinList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return items[0] + " and " + items[1];
  return items.slice(0, -1).join(", ") + ", and " + items[items.length - 1];
}

type DraftFacts = { firstName: string | null; companyName: string; companyPhone: string | null; senderFirst: string | null; missing: LeadMissingField[] };

export function rulesMissingInfoDraft(channel: "email" | "text", facts: DraftFacts): { subject: string | null; body: string } {
  const asks = facts.missing.map((field) => ASK[field]);
  const phoneLine = facts.companyPhone ? displayPhone(facts.companyPhone) || facts.companyPhone : null;
  if (channel === "text") {
    const who = facts.senderFirst ? "this is " + facts.senderFirst + " with " + facts.companyName : "this is " + facts.companyName;
    const hi = facts.firstName ? "Hi " + facts.firstName + ", " + who + "." : "Hi, " + who + ".";
    return { subject: null, body: hi + " Thanks for reaching out! Could you send me " + joinList(asks) + "? That way we can get you set up." };
  }
  const hi = facts.firstName ? "Hi " + facts.firstName + "," : "Hi there,";
  const ask = asks.length === 1
    ? "So we can get you set up, could you reply with " + asks[0] + "?"
    : "So we can get you set up, could you reply with:\n\n" + asks.map((item) => "- " + item).join("\n");
  const lines = [hi, "", "Thanks for reaching out to " + facts.companyName + ". " + ask];
  if (phoneLine) lines.push("", "If it's easier, you can call or text us at " + phoneLine + ".");
  lines.push("", "Thanks,", facts.senderFirst ? facts.senderFirst + "\n" + facts.companyName : "The " + facts.companyName + " team");
  return { subject: "Quick question about your request with " + facts.companyName, body: lines.join("\n") };
}

/** The model's version is only kept if it still asks for exactly the missing items and adds nothing we didn't give it. */
export function modelDraftAcceptable(text: string, draft: string, channel: "email" | "text", missing: LeadMissingField[]): boolean {
  const clean = text.trim();
  if (!clean || clean.length > (channel === "text" ? 480 : 1500)) return false;
  if (/\$|%|https?:\/\//i.test(clean) || AI_SMELL.test(clean) || PROMISE.test(clean)) return false;
  const allowedDigits = new Set((draft.match(/\d+/g) ?? []));
  if ((clean.match(/\d+/g) ?? []).some((run) => !allowedDigits.has(run))) return false;
  for (const field of missing) if (!MENTIONS[field].test(clean)) return false;
  for (const field of ["name", "phone", "address", "project_type"] as LeadMissingField[]) {
    if (!missing.includes(field) && WRONG_ASK[field].test(clean) && !(field === "phone" && /call or text us/i.test(clean) && !/\b(your|best) (phone|number)\b/i.test(clean))) return false;
  }
  return true;
}

export type MissingInfoDraft = {
  leadId: string;
  leadNumber: string;
  channel: "email" | "text";
  to: string;
  subject: string | null;
  body: string;
  completeness: LeadCompleteness;
  missingFields: LeadMissingField[];
  usedModel: boolean;
  provider: string;
  fallbackReason: "demo" | "daily_cap" | "model_failed" | "model_rejected" | null;
  note: string;
};

type LeadForDraft = LeadFacts & { id: string; number: string; customer_id: string | null; assignee_user_id: string | null };

function loadLeadForDraft(db: DB, companyId: string, leadId: string): LeadForDraft {
  const lead = one<LeadForDraft>(
    db,
    `SELECT id, number, customer_id, assignee_user_id, first_name, last_name, phone, email, address1, city, postal_code, service_type, notes FROM leads WHERE id = ? AND company_id = ?`,
    leadId,
    companyId,
  );
  if (!lead) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  return lead;
}

function pickChannel(lead: LeadForDraft, requested: unknown): "email" | "text" {
  if (requested === "email") {
    if (!lead.email) throw new ApiError(409, "NO_EMAIL", "This lead has no email address. Draft a text instead.");
    return "email";
  }
  if (requested === "text" || requested === "sms") {
    if (!lead.phone) throw new ApiError(409, "NO_PHONE", "This lead has no phone number. Draft an email instead.");
    return "text";
  }
  if (lead.email) return "email";
  if (lead.phone) return "text";
  throw new ApiError(409, "NO_CONTACT", "This lead has no email or phone, so there's no way to reach them yet.");
}

export async function composeMissingInfoDraft(
  deps: AppDeps,
  companyId: string,
  leadId: string,
  options: { channel?: unknown; senderFirst: string | null; actor: SessionUser | null },
): Promise<MissingInfoDraft> {
  const db = deps.db;
  const lead = loadLeadForDraft(db, companyId, leadId);
  const state = completenessOf(lead);
  if (state.completeness === "green") throw new ApiError(409, "NOTHING_MISSING", "This lead already has everything needed. It's ready to book.");
  const channel = pickChannel(lead, options.channel);
  const company = loadCompany(db, companyId);
  const facts: DraftFacts = {
    firstName: hasRealName(lead.first_name, lead.last_name) ? String(lead.first_name).trim() : null,
    companyName: company.name,
    companyPhone: company.shop_phone,
    senderFirst: options.senderFirst,
    missing: state.missingFields,
  };
  const rules = rulesMissingInfoDraft(channel, facts);
  const provider = getAiProvider();
  let body = rules.body;
  let usedModel = false;
  let fallbackReason: MissingInfoDraft["fallbackReason"] = null;
  if (!provider.live) fallbackReason = "demo";
  else if (capReached(db, companyId, deps.now())) fallbackReason = "daily_cap";
  else {
    const guide = customerGuide(db, companyId);
    const system = [
      "You write short follow-up " + (channel === "email" ? "emails" : "text messages") + " for " + company.name + ", a home-improvement contractor, to a new lead.",
      "Rewrite the draft so it sounds like a real person at the company wrote it: warm, plain, brief. No emojis, no em dashes, no sales language.",
      "Ask ONLY for the items the draft asks for. Do not ask for anything else. Keep the greeting name and the sign-off as given.",
      "Never mention prices, discounts, timelines, availability, guarantees or anything that isn't in the draft. Keep any phone number exactly as written.",
      channel === "email" ? "Reply with the email body only (no subject line)." : "Max 320 characters. Reply with the text only.",
      guide ? "\nThis company's writing rules (follow them for wording and what must not be said; never add a fact that isn't in the draft):\n" + guide.slice(0, 6000) : "",
    ].join("\n");
    const reply = await withAiUsageLogging(
      (usage) => recordAiUsage(db, companyId, "missing_info_draft", usage, deps.now()),
      () => provider.complete({ system, user: "Draft to rewrite:\n" + rules.body, maxTokens: 400 }),
    ).catch(() => null);
    if (!reply) fallbackReason = "model_failed";
    else if (!modelDraftAcceptable(reply, rules.body, channel, state.missingFields)) fallbackReason = "model_rejected";
    else {
      body = reply.trim();
      usedModel = true;
    }
    // Model requests count toward the company's daily AI cap.
    if (options.actor) logAssist(db, options.actor, "missing_info_draft", "Missing-info draft for " + lead.number, provider.name, deps.now());
    else run(db, `INSERT INTO ask_log (id, company_id, user_id, question, tools_json, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("ask"), companyId, "system:web_form", "Missing-info auto-reply for " + lead.number, JSON.stringify([{ name: "missing_info_auto_reply", args: {} }]), provider.name, deps.now().toISOString());
  }
  return {
    leadId: lead.id,
    leadNumber: lead.number,
    channel,
    to: channel === "email" ? String(lead.email) : String(lead.phone),
    subject: rules.subject,
    body,
    completeness: state.completeness,
    missingFields: state.missingFields,
    usedModel,
    provider: provider.name,
    fallbackReason,
    note: "Draft only. Nothing is sent until you tap Send.",
  };
}

function visibleLeadOrThrow(db: DB, user: SessionUser, leadId: string): LeadForDraft {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can draft or send lead replies.");
  return loadLeadForDraft(db, user.companyId, leadId);
}

/** Office only. Never sends. */
export async function draftMissingInfo(deps: AppDeps, user: SessionUser, leadId: string, input: Record<string, unknown>): Promise<MissingInfoDraft> {
  visibleLeadOrThrow(deps.db, user, leadId);
  return composeMissingInfoDraft(deps, user.companyId, leadId, { channel: input.channel, senderFirst: user.name.split(/\s+/)[0] || null, actor: user });
}

/** Office only. Sends the (edited) draft through the app's normal email outbox or the customer's text thread. */
export async function sendMissingInfo(deps: AppDeps, user: SessionUser, leadId: string, input: Record<string, unknown>) {
  const lead = visibleLeadOrThrow(deps.db, user, leadId);
  if (!lead.customer_id) throw new ApiError(409, "NO_CUSTOMER", "This lead isn't linked to a customer yet.");
  const channel = pickChannel(lead, input.channel);
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (!body) throw new ApiError(400, "EMPTY_MESSAGE", "Write a message first.");
  if (body.length > (channel === "text" ? 1500 : 5000)) throw new ApiError(400, "TOO_LONG", channel === "text" ? "Keep texts under 1,500 characters." : "Keep emails under 5,000 characters.");
  const now = deps.now().toISOString();
  let result: { status: string; reason: string | null };
  if (channel === "email") {
    const subject = typeof input.subject === "string" && input.subject.trim() ? input.subject.trim().slice(0, 200) : "Following up on your request";
    const sent = await recordCustomerSend(deps, { companyId: user.companyId, estimateId: null, customerId: lead.customer_id, channel: "email", to: lead.email, subject, body, html: null, attachmentName: null, actorId: user.id });
    result = { status: sent.status, reason: sent.reason };
  } else {
    const sent = await sendConversationMessage(deps, user, lead.customer_id, { body });
    result = { status: sent.status, reason: null };
  }
  run(deps.db, `UPDATE leads SET last_activity_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`, now, now, lead.id, user.companyId);
  return { channel, to: channel === "email" ? lead.email : lead.phone, ...result };
}
