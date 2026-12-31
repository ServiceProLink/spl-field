import { syncCustomerSmsOptOut } from "../smsOptOut";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  CONSENT_DISCLOSURE_VERSION,
  consentFlag,
  emailConsentDisclosure,
  floridaCallConsentDisclosure,
  smsConsentDisclosure,
} from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import type { AppDeps, SessionUser } from "./types";

export type ConsentCapture = {
  sms?: boolean;
  call?: boolean;
  email?: boolean;
  sendUpdates?: boolean;
  disclosure?: string | null;
  version?: string | null;
};

export type ConsentMeta = {
  source: string;
  ip?: string | null;
  userAgent?: string | null;
  actorId?: string | null;
  customerId?: string | null;
  leadId?: string | null;
  phone?: string | null;
  email?: string | null;
};

const pick = (fields: Record<string, unknown>, keys: string[]): unknown => {
  for (const key of keys) {
    if (fields[key] !== undefined && fields[key] !== null && fields[key] !== "") return fields[key];
  }
  return undefined;
};

/** Reads consent flags from a web form, office body, or GoHighLevel custom fields. Missing keys stay undefined. */
export function parseConsentFields(fields: Record<string, unknown>): ConsentCapture {
  const smsRaw = pick(fields, ["smsConsent", "sms_consent", "sms_opt_in", "smsOptIn", "text_consent", "textConsent"]);
  const callRaw = pick(fields, ["callConsent", "call_consent", "phone_consent", "phoneConsent", "tcpa_consent", "tcpaConsent"]);
  const emailRaw = pick(fields, ["emailConsent", "email_consent", "email_opt_in", "emailOptIn"]);
  const updatesRaw = pick(fields, ["sendUpdates", "send_updates", "updatesEnabled", "updates_enabled"]);
  const disclosure = pick(fields, ["consentDisclosure", "consent_disclosure", "disclosure", "disclosure_text"]);
  const version = pick(fields, ["consentVersion", "consent_version", "disclosure_version"]);
  return {
    sms: smsRaw === undefined ? undefined : consentFlag(smsRaw),
    call: callRaw === undefined ? undefined : consentFlag(callRaw),
    email: emailRaw === undefined ? undefined : consentFlag(emailRaw),
    sendUpdates: updatesRaw === undefined ? undefined : consentFlag(updatesRaw),
    disclosure: disclosure == null ? null : String(disclosure).slice(0, 2000),
    version: version == null ? null : String(version).slice(0, 40),
  };
}

const UPDATES_DISCLOSURE_VERSION = "2026-12-30";

function updatesDisclosure(company: string, on: boolean): string {
  return on
    ? `Staff turned on "${"Send updates by text and email"}" for ${company}.`
    : `Staff turned off "${"Send updates by text and email"}" for ${company}.`;
}

/** Persist the staff updates switch, who set it, and when. Does not clear a customer STOP. */
export function applyUpdatesSwitch(
  db: DB,
  companyId: string,
  enabled: boolean,
  meta: ConsentMeta,
  now: string,
): void {
  const name = companyName(db, companyId);
  recordConsent(db, companyId, "sms", enabled, meta, updatesDisclosure(name, enabled), UPDATES_DISCLOSURE_VERSION, now);
  recordConsent(db, companyId, "email", enabled, meta, updatesDisclosure(name, enabled), UPDATES_DISCLOSURE_VERSION, now);
  if (!meta.customerId) return;
  const current = one<{ sms_opted_out: number }>(db, `SELECT sms_opted_out FROM customers WHERE id = ? AND company_id = ?`, meta.customerId, companyId);
  run(
    db,
    `UPDATE customers SET updates_enabled = ?, updates_set_by = ?, updates_set_at = ?, sms_consent = ?, email_opted_out = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    enabled ? 1 : 0,
    meta.actorId ?? null,
    now,
    enabled ? 1 : 0,
    enabled ? 0 : 1,
    now,
    meta.customerId,
    companyId,
  );
  // A customer STOP stays in place until they reply START. Turning the switch on does not override that.
  if (enabled && current?.sms_opted_out === 1) {
    run(db, `UPDATE customers SET sms_opted_out = 1, sms_consent = 0 WHERE id = ? AND company_id = ?`, meta.customerId, companyId);
  }
}

function companyName(db: DB, companyId: string): string {
  return one<{ name: string }>(db, `SELECT name FROM companies WHERE id = ?`, companyId)?.name ?? "this contractor";
}

function optOutHistoryJson(db: DB, companyId: string, customerId: string | null | undefined, phone: string | null | undefined, email: string | null | undefined): string | null {
  const rows = many<{ action: string; channel: string; created_at: string; reason: string | null }>(
    db,
    `SELECT action, channel, created_at, reason FROM opt_out_log
      WHERE company_id = ? AND ((? IS NOT NULL AND customer_id = ?) OR (? IS NOT NULL AND phone = ?) OR (? IS NOT NULL AND lower(email) = lower(?)))
      ORDER BY created_at DESC LIMIT 20`,
    companyId,
    customerId ?? null,
    customerId ?? null,
    phone ?? null,
    phone ?? null,
    email ?? null,
    email ?? null,
  );
  return rows.length ? JSON.stringify(rows) : null;
}

export function recordConsent(
  db: DB,
  companyId: string,
  channel: "sms" | "call" | "email",
  granted: boolean,
  meta: ConsentMeta,
  disclosure: string,
  version: string,
  now: string,
): string {
  const recordId = id("cns");
  run(
    db,
    `INSERT INTO consent_records (
      id, company_id, customer_id, lead_id, phone, email, channel, granted, disclosure_text, disclosure_version,
      source, ip_address, user_agent, actor_id, opt_out_history, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    recordId,
    companyId,
    meta.customerId ?? null,
    meta.leadId ?? null,
    meta.phone ?? null,
    meta.email ?? null,
    channel,
    granted ? 1 : 0,
    disclosure,
    version,
    meta.source,
    meta.ip ?? null,
    meta.userAgent ?? null,
    meta.actorId ?? null,
    optOutHistoryJson(db, companyId, meta.customerId, meta.phone, meta.email),
    now,
  );
  return recordId;
}

export function logOptOut(
  db: DB,
  companyId: string,
  input: { customerId?: string | null; phone?: string | null; email?: string | null; channel: string; action: string; reason?: string | null; body?: string | null; confirmationSent?: boolean },
  now: string,
): void {
  run(
    db,
    `INSERT INTO opt_out_log (id, company_id, customer_id, phone, email, channel, action, reason, body, confirmation_sent, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id("opt"),
    companyId,
    input.customerId ?? null,
    input.phone ?? null,
    input.email ?? null,
    input.channel,
    input.action,
    input.reason ?? null,
    input.body ?? null,
    input.confirmationSent ? 1 : 0,
    now,
  );
}

/**
 * Persist whatever consent was sent, and apply customer flags.
 * `smsConsent: false` opts the number out of texts. Omitted flags leave send-state unchanged
 * so older clients and tests keep working; the office UI always sends the checkbox value.
 */
/** A form or staff consent capture does not undo a STOP; only the customer's START does. */
export function applyConsentCapture(
  db: DB,
  companyId: string,
  capture: ConsentCapture,
  meta: ConsentMeta,
  now: string,
): void {
  applyCapturedConsent(db, companyId, capture, meta, now);
  if (meta.customerId) {
    const customer = one<{ phone: string | null }>(db, "SELECT phone FROM customers WHERE id = ? AND company_id = ?", meta.customerId, companyId);
    syncCustomerSmsOptOut(db, companyId, meta.customerId, customer && !customer.phone ? meta.phone : null);
  }
}

function applyCapturedConsent(
  db: DB,
  companyId: string,
  capture: ConsentCapture,
  meta: ConsentMeta,
  now: string,
): void {
  const name = companyName(db, companyId);
  const version = capture.version || CONSENT_DISCLOSURE_VERSION;
  if (capture.sendUpdates !== undefined) {
    applyUpdatesSwitch(db, companyId, capture.sendUpdates, meta, now);
    if (capture.call !== undefined) {
      recordConsent(db, companyId, "call", capture.call, meta, capture.disclosure || floridaCallConsentDisclosure(name), version, now);
      if (meta.customerId) {
        run(db, `UPDATE customers SET call_consent = ?, do_not_call = ?, updated_at = ? WHERE id = ? AND company_id = ?`, capture.call ? 1 : 0, capture.call ? 0 : 1, now, meta.customerId, companyId);
      }
    }
    return;
  }
  const any = capture.sms !== undefined || capture.call !== undefined || capture.email !== undefined;
  if (!any && !capture.disclosure) return;

  if (capture.sms !== undefined) {
    recordConsent(db, companyId, "sms", capture.sms, meta, capture.disclosure || smsConsentDisclosure(name), version, now);
    if (meta.customerId) {
      run(db, `UPDATE customers SET sms_consent = ?, sms_opted_out = ?, updated_at = ? WHERE id = ? AND company_id = ?`, capture.sms ? 1 : 0, capture.sms ? 0 : 1, now, meta.customerId, companyId);
    }
  }
  if (capture.call !== undefined) {
    recordConsent(db, companyId, "call", capture.call, meta, capture.disclosure || floridaCallConsentDisclosure(name), version, now);
    if (meta.customerId) {
      run(db, `UPDATE customers SET call_consent = ?, do_not_call = ?, updated_at = ? WHERE id = ? AND company_id = ?`, capture.call ? 1 : 0, capture.call ? 0 : 1, now, meta.customerId, companyId);
    }
  }
  if (capture.email !== undefined) {
    recordConsent(db, companyId, "email", capture.email, meta, capture.disclosure || emailConsentDisclosure(name), version, now);
    if (meta.customerId) {
      run(db, `UPDATE customers SET email_opted_out = ?, updated_at = ? WHERE id = ? AND company_id = ?`, capture.email ? 0 : 1, now, meta.customerId, companyId);
    }
  }
}

export function companyHasVerifiedConsent(db: DB, companyId: string): boolean {
  const row = one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM consent_records WHERE company_id = ? AND granted = 1`, companyId);
  return (row?.n ?? 0) > 0;
}

export function consentBasisCertified(db: DB, companyId: string): boolean {
  const row = one<{ consent_basis_certified: number | null }>(db, `SELECT consent_basis_certified FROM companies WHERE id = ?`, companyId);
  return row?.consent_basis_certified === 1;
}

export function requireAutomationConsent(db: DB, companyId: string): void {
  if (consentBasisCertified(db, companyId) || companyHasVerifiedConsent(db, companyId)) return;
  throw new ApiError(
    409,
    "CONSENT_REQUIRED",
    "Turn this on only after you certify that you have consent to text, email or call these customers, or after at least one customer consent record is on file.",
  );
}

export function presentConsentBasis(db: DB, companyId: string) {
  const row = one<{ consent_basis_certified: number | null; consent_basis_certified_at: string | null; consent_basis_certified_by: string | null; consent_basis_note: string | null }>(
    db,
    `SELECT consent_basis_certified, consent_basis_certified_at, consent_basis_certified_by, consent_basis_note FROM companies WHERE id = ?`,
    companyId,
  );
  return {
    certified: row?.consent_basis_certified === 1,
    certifiedAt: row?.consent_basis_certified_at ?? null,
    certifiedBy: row?.consent_basis_certified_by ?? null,
    note: row?.consent_basis_note ?? null,
    verifiedConsentOnFile: companyHasVerifiedConsent(db, companyId),
    canEnableAutomation: consentBasisCertified(db, companyId) || companyHasVerifiedConsent(db, companyId),
  };
}

export function saveConsentBasis(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  if (user.role !== "owner" && user.role !== "dispatcher") throw new ApiError(403, "FORBIDDEN", "Only the office can certify consent.");
  const certified = input.certified === true || input.certified === "true" || input.certified === 1;
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 500) : null;
  const now = deps.now().toISOString();
  run(
    deps.db,
    `UPDATE companies SET consent_basis_certified = ?, consent_basis_certified_at = ?, consent_basis_certified_by = ?, consent_basis_note = ? WHERE id = ?`,
    certified ? 1 : 0,
    certified ? now : null,
    certified ? user.id : null,
    note,
    user.companyId,
  );
  return presentConsentBasis(deps.db, user.companyId);
}

export function listConsentRecords(db: DB, companyId: string, customerId?: string) {
  const rows = customerId
    ? many<Record<string, unknown>>(db, `SELECT * FROM consent_records WHERE company_id = ? AND customer_id = ? ORDER BY created_at DESC LIMIT 100`, companyId, customerId)
    : many<Record<string, unknown>>(db, `SELECT * FROM consent_records WHERE company_id = ? ORDER BY created_at DESC LIMIT 100`, companyId);
  return rows.map((row) => ({
    id: String(row.id),
    customerId: row.customer_id ? String(row.customer_id) : null,
    leadId: row.lead_id ? String(row.lead_id) : null,
    phone: row.phone ? String(row.phone) : null,
    email: row.email ? String(row.email) : null,
    channel: String(row.channel),
    granted: Boolean(row.granted),
    disclosureText: row.disclosure_text ? String(row.disclosure_text) : null,
    disclosureVersion: row.disclosure_version ? String(row.disclosure_version) : null,
    source: String(row.source),
    ipAddress: row.ip_address ? String(row.ip_address) : null,
    createdAt: String(row.created_at),
  }));
}

export function listOptOutLog(db: DB, companyId: string) {
  return many<Record<string, unknown>>(db, `SELECT * FROM opt_out_log WHERE company_id = ? ORDER BY created_at DESC LIMIT 100`, companyId).map((row) => ({
    id: String(row.id),
    customerId: row.customer_id ? String(row.customer_id) : null,
    phone: row.phone ? String(row.phone) : null,
    email: row.email ? String(row.email) : null,
    channel: String(row.channel),
    action: String(row.action),
    reason: row.reason ? String(row.reason) : null,
    confirmationSent: Boolean(row.confirmation_sent),
    createdAt: String(row.created_at),
  }));
}

const UNSUB_TTL_SECONDS = 60 * 60 * 24 * 30;

type UnsubPayload = { c: string; e: string; u: string; exp: number };

function signUnsub(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("base64url");
}

export function signUnsubscribeToken(secret: string, companyId: string, email: string, customerId: string, now: Date): string {
  const payload: UnsubPayload = { c: companyId, e: email.trim().toLowerCase(), u: customerId, exp: Math.floor(now.getTime() / 1000) + UNSUB_TTL_SECONDS };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${signUnsub(body, secret)}`;
}

export function readUnsubscribeToken(token: string, secret: string, now: Date): UnsubPayload | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = signUnsub(body, secret);
  const actualBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString()) as UnsubPayload;
    if (!payload.c || !payload.e || payload.exp * 1000 <= now.getTime()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function unsubscribeUrl(deps: AppDeps, companyId: string, email: string, customerId: string): string {
  const token = signUnsubscribeToken(deps.authSecret, companyId, email, customerId, deps.now());
  const web = (deps.publicWebUrl || process.env.PUBLIC_WEB_URL || "").replace(/\/$/, "");
  if (web) return `${web}/unsubscribe/${token}`;
  return `${deps.publicApiUrl.replace(/\/$/, "")}/public/unsubscribe/${token}`;
}

export function withEmailUnsubscribe(body: string, url: string): string {
  if (body.includes(url) || /unsubscribe/i.test(body)) return body;
  return `${body.trim()}\n\nTo stop commercial emails from this contractor, unsubscribe here (link works for 30 days): ${url}`;
}

export function applyEmailUnsubscribe(deps: AppDeps, token: string, ip?: string | null): { ok: true; companyName: string; email: string } {
  const payload = readUnsubscribeToken(token, deps.authSecret, deps.now());
  if (!payload) throw new ApiError(400, "BAD_TOKEN", "This unsubscribe link is invalid or has expired.");
  const company = one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, payload.c);
  if (!company) throw new ApiError(404, "NOT_FOUND", "Company not found.");
  const now = deps.now().toISOString();
  const customer = (payload.u
    ? one<{ id: string; email: string | null; phone: string | null }>(deps.db, `SELECT id, email, phone FROM customers WHERE id = ? AND company_id = ?`, payload.u, payload.c)
    : undefined)
    ?? one<{ id: string; email: string | null; phone: string | null }>(deps.db, `SELECT id, email, phone FROM customers WHERE company_id = ? AND lower(email) = ?`, payload.c, payload.e);
  if (customer) {
    run(deps.db, `UPDATE customers SET email_opted_out = 1, updated_at = ? WHERE id = ? AND company_id = ?`, now, customer.id, payload.c);
  }
  if (payload.e && payload.e.trim()) {
    run(deps.db, `UPDATE customers SET email_opted_out = 1, updated_at = ? WHERE company_id = ? AND lower(trim(email)) = lower(trim(?))`, now, payload.c, payload.e);
  }
  logOptOut(deps.db, payload.c, { customerId: customer?.id ?? payload.u, email: payload.e, phone: customer?.phone ?? null, channel: "email", action: "opt_out", reason: "unsubscribe_link" }, now);
  recordConsent(
    deps.db,
    payload.c,
    "email",
    false,
    { source: "unsubscribe_link", ip: ip ?? null, customerId: customer?.id ?? payload.u, email: payload.e, phone: customer?.phone ?? null },
    emailConsentDisclosure(company.name),
    CONSENT_DISCLOSURE_VERSION,
    now,
  );
  return { ok: true, companyName: company.name, email: payload.e };
}

export function customerDoNotCall(db: DB, companyId: string, customerId: string | null | undefined): boolean {
  if (!customerId) return false;
  const row = one<{ do_not_call: number | null }>(db, `SELECT do_not_call FROM customers WHERE id = ? AND company_id = ?`, customerId, companyId);
  return row?.do_not_call === 1;
}

type SendCustomer = { id: string; ghl_contact_id: string | null; phone: string | null; email: string | null; sms_opted_out: number; email_opted_out: number; phone_type: string | null; do_not_call: number; updates_enabled: number | null };

export function findCustomerForSend(
  db: DB,
  companyId: string,
  input: { customerId?: string | null; estimateId?: string | null; to?: string | null; channel: "text" | "email" },
): SendCustomer | undefined {
  const customer = lookupCustomerForSend(db, companyId, input);
  if (customer && input.channel === "text" && syncCustomerSmsOptOut(db, companyId, customer.id)) {
    return { ...customer, sms_opted_out: 1 };
  }
  return customer;
}

function lookupCustomerForSend(
  db: DB,
  companyId: string,
  input: { customerId?: string | null; estimateId?: string | null; to?: string | null; channel: "text" | "email" },
): { id: string; ghl_contact_id: string | null; phone: string | null; email: string | null; sms_opted_out: number; email_opted_out: number; phone_type: string | null; do_not_call: number; updates_enabled: number | null } | undefined {
  const cols = `id, ghl_contact_id, phone, email, sms_opted_out, COALESCE(email_opted_out, 0) AS email_opted_out, phone_type, COALESCE(do_not_call, 0) AS do_not_call, updates_enabled`;
  if (input.customerId) {
    const row = one<{ id: string; ghl_contact_id: string | null; phone: string | null; email: string | null; sms_opted_out: number; email_opted_out: number; phone_type: string | null; do_not_call: number; updates_enabled: number | null }>(
      db,
      `SELECT ${cols} FROM customers WHERE id = ? AND company_id = ?`,
      input.customerId,
      companyId,
    );
    if (row) return row;
  }
  if (input.estimateId) {
    const estimate = one<{ customer_id: string }>(db, `SELECT customer_id FROM estimates WHERE id = ? AND company_id = ?`, input.estimateId, companyId);
    if (estimate?.customer_id) {
      const row = one<{ id: string; ghl_contact_id: string | null; phone: string | null; email: string | null; sms_opted_out: number; email_opted_out: number; phone_type: string | null; do_not_call: number; updates_enabled: number | null }>(
        db,
        `SELECT ${cols} FROM customers WHERE id = ? AND company_id = ?`,
        estimate.customer_id,
        companyId,
      );
      if (row) return row;
    }
  }
  const to = (input.to ?? "").trim();
  if (!to) return undefined;
  if (input.channel === "email") {
    return one(db, `SELECT ${cols} FROM customers WHERE company_id = ? AND lower(email) = ? ORDER BY updated_at DESC LIMIT 1`, companyId, to.toLowerCase());
  }
  const last10 = to.replace(/\D/g, "").slice(-10);
  if (last10.length !== 10) return undefined;
  return one(
    db,
    `SELECT ${cols} FROM customers WHERE company_id = ? AND substr(replace(replace(replace(replace(replace(replace(COALESCE(phone, ''), '+', ''), '-', ''), ' ', ''), '(', ''), ')', ''), '.', ''), -10) = ? ORDER BY updated_at DESC LIMIT 1`,
    companyId,
    last10,
  );
}
