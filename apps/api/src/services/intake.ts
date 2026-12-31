import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { normalizePhone, type Role } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB } from "../db";
import { hashPassword } from "../password";
import { ApiError } from "./errors";
import { decryptSecret, encryptSecret } from "./ghlConnect";
import { ensureTermsHistory, saveTermsVersion } from "./compliance";
import { parseDiscountTypeInput, replaceDiscountTypes } from "./discountTypes";
import { defaultPermissions } from "./office";
import { loadUser } from "./access";
import { paymentMode } from "./payments";
import { PRICE_BOOK_UNITS, seedPriceBook, type SeedItem } from "./priceBook";
import { TRIAL_DAYS, addDays, audit as platformAuditRow, ensureCompanyBasics, ensureSubscription, grantFreeAccess, hashToken, requirePlatformAdmin, uniqueSlug } from "./platform";
import type { AppDeps, SessionUser } from "./types";
import { syncFloorVisualizerForTrade } from "./features";

/**
 * Customer onboarding intake.
 *
 * After a client signs up (serviceprolink.io / /public/signup), the app emails them a private, one-time /intake/<token>
 * link. SPL staff can also make, resend or revoke a link from Platform > Customer onboarding. Submitting the form
 * creates a company, or fills in the company that already signed up: business info, address, EIN (encrypted), crew
 * logins with roles, deposit and discounts, terms, price items, the texting (A2P) registration answers and the Stripe
 * choice. New clients start on a 30-day free trial. If they already have a password from signup, that login stays as it is.
 * Otherwise an invite link from SPL staff lands them on "Set up payments", pointed at the Stripe option they picked.
 *
 * Safety rules baked in:
 *  - the form never asks for, and the server refuses, Stripe keys, card or bank numbers, SSNs and passwords;
 *  - the EIN is stored encrypted (AES-256-GCM) with only the last 4 digits readable, and every reveal is audited;
 *  - email is from michael@serviceprolink.io. On the demo and in tests, messages are captured in intake_alerts and
 *    never sent to real addresses. Staff alerts go to INTAKE_ALERT_EMAILS (Michael, Leo and Sergio).
 */

export const INTAKE_FORM_VERSION = "2.0";
const LINK_DEFAULT_DAYS = 14;
const LINK_MAX_DAYS = 60;
const SESSION_KEY_SECONDS = 6 * 60 * 60;
const INVITE_DAYS = 14;
export const INTAKE_MAX_BODY_BYTES = 28 * 1024 * 1024;

const LOGO_MAX_BYTES = 1_500_000;
const PHOTO_MAX_BYTES = 4_000_000;
const PHOTOS_MAX = 6;
const FILES_TOTAL_MAX = 20_000_000;

/* ----------------------------------------------------------- small helpers */

const hits = new Map<string, number[]>();
function rateLimit(key: string, max: number, windowMs: number, now: Date, message = "Too many tries. Please wait a few minutes and try again."): void {
  const list = (hits.get(key) ?? []).filter((at) => now.getTime() - at < windowMs);
  if (list.length >= max) {
    hits.set(key, list);
    throw new ApiError(429, "SLOW_DOWN", message);
  }
  list.push(now.getTime());
  hits.set(key, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((at) => now.getTime() - at < windowMs)) hits.delete(k);
}
/** Test helper: clear the in-memory limiter. */
export function resetIntakeRateLimits(): void {
  hits.clear();
}

const ipHash = (secret: string, ip: string) => createHmac("sha256", secret).update(`intake-ip:${ip}`).digest("hex").slice(0, 16);
const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

function auditRow(db: DB, row: { linkId?: string | null; intakeId?: string | null; companyId?: string | null; actor: string; action: string; detail?: unknown; ipHash?: string | null; now: Date }): void {
  run(
    db,
    `INSERT INTO intake_audit (id, link_id, intake_id, company_id, actor, action, detail, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id("iau"),
    row.linkId ?? null,
    row.intakeId ?? null,
    row.companyId ?? null,
    row.actor,
    row.action,
    JSON.stringify(row.detail ?? {}),
    row.ipHash ?? null,
    row.now.toISOString(),
  );
}

export function einLabel(last4: string | null | undefined): string {
  return last4 ? `\u2022\u2022-\u2022\u2022\u2022${last4}` : "not on file";
}

/* --------------------------------------------------------------- the link */

type LinkRow = {
  id: string;
  token_hash: string;
  token_enc: string | null;
  label: string;
  prefill_json: string;
  free_access: number;
  created_by: string | null;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  opened_count: number;
  last_opened_at: string | null;
  submitted_at: string | null;
  company_id: string | null;
  source: string | null;
};

function linkStatus(row: LinkRow, now: Date): "submitted" | "revoked" | "expired" | "opened" | "waiting" {
  if (row.submitted_at) return "submitted";
  if (row.revoked_at) return "revoked";
  if (new Date(row.expires_at) <= now) return "expired";
  return row.opened_count > 0 ? "opened" : "waiting";
}

function linkUrl(deps: AppDeps, token: string): string {
  return `${(deps.publicApiUrl || "").replace(/\/$/, "")}/intake/${token}`;
}

export const INTAKE_FROM_ADDRESS = "michael@serviceprolink.io";
/** Default staff alert list. Override with INTAKE_ALERT_EMAILS (comma-separated). */
const DEFAULT_ALERT_EMAILS = "michael@serviceprolink.io,leoduro.highlevel@gmail.com,sergio@goldsharksolutions.com";
const ALERT_NAMES: Record<string, string> = {
  "michael@serviceprolink.io": "Michael",
  "leoduro.highlevel@gmail.com": "Leo",
  "sergio@goldsharksolutions.com": "Sergio",
};

export function intakeFromAddress(): string {
  const from = (process.env.INTAKE_EMAIL_FROM ?? INTAKE_FROM_ADDRESS).trim();
  return isEmail(from) ? from : INTAKE_FROM_ADDRESS;
}

/**
 * Real sending is not wired yet. Demo and tests never send, even if someone sets INTAKE_EMAIL_SEND.
 * Going live will need INTAKE_EMAIL_SEND=1 plus an SMTP transport, and Michael's OK.
 */
export function intakeEmailSendEnabled(): boolean {
  return false;
}

export function alertRecipients(): { name: string; email: string }[] {
  const raw = (process.env.INTAKE_ALERT_EMAILS ?? DEFAULT_ALERT_EMAILS).trim() || DEFAULT_ALERT_EMAILS;
  const extras = ["INTAKE_ALERT_MICHAEL", "INTAKE_ALERT_LEO", "INTAKE_ALERT_SERGIO"]
    .map((key) => process.env[key]?.trim().toLowerCase() ?? "")
    .filter((value) => isEmail(value));
  const seen = new Set<string>();
  const list: { name: string; email: string }[] = [];
  for (const value of [...raw.split(/[,;]+/), ...extras]) {
    const email = value.trim().toLowerCase();
    if (!isEmail(email) || seen.has(email)) continue;
    seen.add(email);
    list.push({ name: ALERT_NAMES[email] ?? (email.split("@")[0] || email), email });
  }
  return list;
}

function captureReason(): string {
  if (process.env.DEMO_MODE === "1" || process.env.NODE_ENV === "test") {
    return "Captured only. Demo and tests never send email to real addresses.";
  }
  return "Outbound email is off. The message was stored and not sent. Going live needs INTAKE_EMAIL_SEND=1 and an SMTP transport.";
}

function firstNameOf(name: string): string {
  return name.trim().split(/\s+/)[0] || "there";
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function clientIntakeEmailCopy(input: { ownerName: string; url: string }): { subject: string; body: string; html: string } {
  const first = firstNameOf(input.ownerName);
  const subject = "Your setup form for the SPL Field app";
  const body = [
    `Hi ${first},`,
    "",
    "Thanks for signing up for the SPL Field Management App. Your first month is free, and we'll help you get your price book and crew set up so you're using it in your first week. The free month starts when texting is turned on for your account. Billing starts the day after it ends, and you can cancel any time before then.",
    "",
    "The next step is a short form about your business, your crew, your pricing, and how you want to take payments with Stripe. When you send it, that information goes into your account so you don't have to enter it again.",
    "",
    "Here's your private link. It's just for you, and it works once:",
    "",
    input.url,
    "",
    "If the link stops working or you need a new one, reply to this email and we'll send another.",
    "",
    "Michael",
    "ServiceProLink",
  ].join("\n");
  const url = escapeHtml(input.url);
  const html = `<div style="font-family:Georgia,serif;font-size:16px;line-height:1.5;color:#121821;max-width:560px"><p>Hi ${escapeHtml(first)},</p><p>Thanks for signing up for the SPL Field Management App. Your first month is free, and we'll help you get your price book and crew set up so you're using it in your first week. The free month starts when texting is turned on for your account. Billing starts the day after it ends, and you can cancel any time before then.</p><p>The next step is a short form about your business, your crew, your pricing, and how you want to take payments with Stripe. When you send it, that information goes into your account so you don't have to enter it again.</p><p>Here's your private link. It's just for you, and it works once:</p><p><a href="${url}">${url}</a></p><p>If the link stops working or you need a new one, reply to this email and we'll send another.</p><p>Michael<br>ServiceProLink</p></div>`;
  return { subject, body, html };
}

function recordIntakeEmail(deps: AppDeps, row: {
  kind: "client_link" | "staff_alert";
  linkId?: string | null;
  intakeId?: string | null;
  companyId?: string | null;
  recipientName: string;
  to: string | null;
  subject: string;
  body: string;
  html?: string | null;
  now: Date;
}): { id: string; status: string; reason: string } {
  const status = row.to ? "captured" : "blocked";
  const reason = row.to ? captureReason() : "No email on file, so nothing was sent.";
  const mailId = id("ial");
  run(
    deps.db,
    `INSERT INTO intake_alerts (id, intake_id, company_id, link_id, kind, recipient_name, to_address, from_address, subject, body, html_body, status, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    mailId,
    row.intakeId ?? null,
    row.companyId ?? null,
    row.linkId ?? null,
    row.kind,
    row.recipientName,
    row.to,
    intakeFromAddress(),
    row.subject,
    row.body,
    row.html ?? null,
    status,
    reason,
    row.now.toISOString(),
  );
  return { id: mailId, status, reason };
}

function sendClientLinkEmail(deps: AppDeps, input: { linkId: string; companyId: string | null; ownerName: string; email: string; url: string; now: Date }) {
  const copy = clientIntakeEmailCopy({ ownerName: input.ownerName, url: input.url });
  const stored = recordIntakeEmail(deps, {
    kind: "client_link",
    linkId: input.linkId,
    companyId: input.companyId,
    recipientName: input.ownerName || "Owner",
    to: input.email,
    subject: copy.subject,
    body: copy.body,
    html: copy.html,
    now: input.now,
  });
  auditRow(deps.db, { linkId: input.linkId, companyId: input.companyId, actor: "system", action: "client_email_queued", detail: { to: input.email, status: stored.status, sent: false }, now: input.now });
  return { ...copy, ...stored, to: input.email, from: intakeFromAddress() };
}

function insertLink(deps: AppDeps, input: {
  label: string;
  prefill: { companyName: string; ownerName: string; email: string; phone: string };
  days: number;
  freeAccess: boolean;
  createdBy: string | null;
  companyId: string | null;
  source: "admin" | "signup";
  now: Date;
}): { id: string; token: string; url: string; expiresAt: string } {
  const token = randomBytes(32).toString("base64url");
  const linkId = id("ilk");
  const expiresAt = addDays(input.now, input.days);
  run(
    deps.db,
    `INSERT INTO intake_links (id, token_hash, token_enc, label, prefill_json, free_access, created_by, created_at, expires_at, company_id, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    linkId,
    hashToken(token),
    encryptSecret(token),
    input.label,
    JSON.stringify(input.prefill),
    input.freeAccess ? 1 : 0,
    input.createdBy,
    input.now.toISOString(),
    expiresAt,
    input.companyId,
    input.source,
  );
  return { id: linkId, token, url: linkUrl(deps, token), expiresAt };
}

export function createIntakeLink(deps: AppDeps, admin: SessionUser, input: Record<string, unknown>) {
  requirePlatformAdmin(deps.db, admin);
  const now = deps.now();
  const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
  const label = text(input.companyName ?? input.label, 80);
  if (label.length < 2) throw new ApiError(400, "BAD_COMPANY", "Enter the company name this link is for.");
  const email = text(input.email, 160).toLowerCase();
  if (email && !isEmail(email)) throw new ApiError(400, "BAD_EMAIL", "Enter a valid email, or leave it blank.");
  const days = Math.min(LINK_MAX_DAYS, Math.max(1, Math.trunc(Number(input.days ?? LINK_DEFAULT_DAYS)) || LINK_DEFAULT_DAYS));
  const made = insertLink(deps, {
    label,
    prefill: { companyName: label, ownerName: text(input.ownerName, 80), email, phone: text(input.phone, 30) },
    days,
    freeAccess: input.freeAccess === true,
    createdBy: admin.id,
    companyId: null,
    source: "admin",
    now,
  });
  auditRow(deps.db, { linkId: made.id, actor: admin.id, action: "link_created", detail: { label, days, freeAccess: input.freeAccess === true, source: "admin" }, now });
  return { id: made.id, url: made.url, expiresAt: made.expiresAt };
}

/** Called after a successful self-serve signup: make the private form link and capture the email to the owner. */
export function issueSignupIntakeLink(deps: AppDeps, input: { companyId: string; userId: string; companyName: string; ownerName: string; email: string; phone?: string | null }) {
  const now = deps.now();
  const email = input.email.trim().toLowerCase();
  if (!isEmail(email)) return { linkId: null as string | null, url: null as string | null, email: null };
  const open = one<LinkRow>(deps.db, `SELECT * FROM intake_links WHERE company_id = ? AND submitted_at IS NULL AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC`, input.companyId, now.toISOString());
  if (open?.token_enc) {
    try {
      const url = linkUrl(deps, decryptSecret(open.token_enc));
      const mail = sendClientLinkEmail(deps, { linkId: open.id, companyId: input.companyId, ownerName: input.ownerName, email, url, now });
      return { linkId: open.id, url, email: mail };
    } catch {
      /* fall through and make a fresh link */
    }
  }
  const made = insertLink(deps, {
    label: input.companyName,
    prefill: { companyName: input.companyName, ownerName: input.ownerName, email, phone: input.phone ?? "" },
    days: LINK_DEFAULT_DAYS,
    freeAccess: false,
    createdBy: null,
    companyId: input.companyId,
    source: "signup",
    now,
  });
  auditRow(deps.db, { linkId: made.id, companyId: input.companyId, actor: input.userId, action: "link_created", detail: { label: input.companyName, days: LINK_DEFAULT_DAYS, source: "signup" }, now });
  const mail = sendClientLinkEmail(deps, { linkId: made.id, companyId: input.companyId, ownerName: input.ownerName, email, url: made.url, now });
  return { linkId: made.id, url: made.url, email: mail };
}

export function resendIntakeLink(deps: AppDeps, admin: SessionUser, linkId: string) {
  requirePlatformAdmin(deps.db, admin);
  const row = one<LinkRow>(deps.db, `SELECT * FROM intake_links WHERE id = ?`, linkId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "No such link.");
  const now = deps.now();
  const status = linkStatus(row, now);
  if (status === "submitted") throw new ApiError(409, "ALREADY_USED", "That link was already used.");
  if (status === "revoked" || status === "expired") throw new ApiError(409, "LINK_INVALID", "That link isn't valid anymore. Make a new one.");
  if (!row.token_enc) throw new ApiError(409, "LINK_INVALID", "That link isn't valid anymore. Make a new one.");
  let prefill: { ownerName?: string; email?: string } = {};
  try {
    prefill = JSON.parse(row.prefill_json) as { ownerName?: string; email?: string };
  } catch {
    prefill = {};
  }
  const email = (prefill.email ?? "").trim().toLowerCase();
  if (!isEmail(email)) throw new ApiError(400, "BAD_EMAIL", "This link doesn't have an email to send to.");
  let url: string;
  try {
    url = linkUrl(deps, decryptSecret(row.token_enc));
  } catch {
    throw new ApiError(409, "LINK_INVALID", "That link isn't valid anymore. Make a new one.");
  }
  const mail = sendClientLinkEmail(deps, { linkId: row.id, companyId: row.company_id, ownerName: prefill.ownerName || row.label, email, url, now });
  auditRow(deps.db, { linkId: row.id, companyId: row.company_id, actor: admin.id, action: "link_resent", detail: { to: email, status: mail.status }, now });
  return { ok: true, to: email, from: mail.from, subject: mail.subject, body: mail.body, status: mail.status, sent: false, url };
}

export function listIntakeLinks(deps: AppDeps, admin: SessionUser) {
  requirePlatformAdmin(deps.db, admin);
  const now = deps.now();
  const rows = many<LinkRow>(deps.db, `SELECT * FROM intake_links ORDER BY created_at DESC LIMIT 200`);
  return rows.map((row) => {
    const status = linkStatus(row, now);
    let url: string | null = null;
    if ((status === "waiting" || status === "opened") && row.token_enc) {
      try {
        url = linkUrl(deps, decryptSecret(row.token_enc));
      } catch {
        url = null;
      }
    }
    const company = row.company_id ? one<{ name: string }>(deps.db, `SELECT name FROM companies WHERE id = ?`, row.company_id) : undefined;
    const intake = one<{ id: string }>(deps.db, `SELECT id FROM onboarding_intakes WHERE link_id = ?`, row.id);
    return {
      id: row.id,
      label: row.label,
      status,
      url,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      openedCount: row.opened_count,
      lastOpenedAt: row.last_opened_at,
      submittedAt: row.submitted_at,
      freeAccess: Boolean(row.free_access),
      companyId: row.company_id,
      companyName: company?.name ?? null,
      intakeId: intake?.id ?? null,
      source: row.source === "signup" ? "signup" : "admin",
      email: (() => { try { return ((JSON.parse(row.prefill_json) as { email?: string }).email ?? "") || null; } catch { return null; } })(),
      lastEmailedAt: one<{ created_at: string }>(deps.db, `SELECT created_at FROM intake_alerts WHERE link_id = ? AND kind = 'client_link' ORDER BY created_at DESC`, row.id)?.created_at ?? null,
      canResend: (status === "waiting" || status === "opened") && Boolean(row.token_enc) && isEmail((() => { try { return ((JSON.parse(row.prefill_json) as { email?: string }).email ?? "").trim().toLowerCase(); } catch { return ""; } })()),
    };
  });
}

export function revokeIntakeLink(deps: AppDeps, admin: SessionUser, linkId: string) {
  requirePlatformAdmin(deps.db, admin);
  const row = one<LinkRow>(deps.db, `SELECT * FROM intake_links WHERE id = ?`, linkId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "No such link.");
  if (row.submitted_at) throw new ApiError(409, "ALREADY_USED", "That link was already used.");
  const now = deps.now();
  run(deps.db, `UPDATE intake_links SET revoked_at = COALESCE(revoked_at, ?), token_enc = NULL WHERE id = ?`, now.toISOString(), linkId);
  auditRow(deps.db, { linkId, actor: admin.id, action: "link_revoked", now });
  return { ok: true };
}

const BAD_LINK = "This link isn't valid anymore. It may have expired. Ask ServiceProLink to send you a new one.";

function findLink(db: DB, token: string, now: Date): LinkRow {
  const row = typeof token === "string" && token.length >= 20 && token.length <= 80 ? one<LinkRow>(db, `SELECT * FROM intake_links WHERE token_hash = ?`, hashToken(token)) : undefined;
  if (!row || row.revoked_at || new Date(row.expires_at) <= now) throw new ApiError(404, "LINK_INVALID", BAD_LINK);
  if (row.submitted_at) throw new ApiError(410, "LINK_USED", "This form was already submitted. If something needs to change, tell your ServiceProLink contact.");
  return row;
}

/** Short-lived key the page carries, signed by the server. A submission must present it, so a blind POST with only a stolen link fails. */
export function signSessionKey(secret: string, linkId: string, now: Date): string {
  const body = Buffer.from(JSON.stringify({ l: linkId, exp: Math.floor(now.getTime() / 1000) + SESSION_KEY_SECONDS, n: randomBytes(6).toString("hex") })).toString("base64url");
  return `${body}.${createHmac("sha256", secret).update(`intake-session:${body}`).digest("base64url")}`;
}

export function verifySessionKey(secret: string, key: string, linkId: string, now: Date): boolean {
  const [body, sig] = String(key ?? "").split(".");
  if (!body || !sig) return false;
  const expected = createHmac("sha256", secret).update(`intake-session:${body}`).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { l: string; exp: number };
    return data.l === linkId && data.exp >= Math.floor(now.getTime() / 1000);
  } catch {
    return false;
  }
}

/** Public: someone opened the link. Returns what the page needs (prefill + a signed session key). */
export function openIntakeForm(deps: AppDeps, token: string, ip: string) {
  const now = deps.now();
  rateLimit(`intake-open:${ip}`, process.env.NODE_ENV === "test" ? 1000 : 40, 10 * 60_000, now);
  const row = findLink(deps.db, token, now);
  run(deps.db, `UPDATE intake_links SET opened_count = opened_count + 1, last_opened_at = ? WHERE id = ?`, now.toISOString(), row.id);
  auditRow(deps.db, { linkId: row.id, actor: "public", action: "link_opened", ipHash: ipHash(deps.authSecret, ip), now });
  return {
    prefill: JSON.parse(row.prefill_json || "{}") as { companyName?: string; ownerName?: string; email?: string; phone?: string },
    sessionKey: signSessionKey(deps.authSecret, row.id, now),
    formVersion: INTAKE_FORM_VERSION,
    expiresAt: row.expires_at,
  };
}

/** Public: a page that has been open a while asks for a fresh session key (same link, same limits). */
export function refreshIntakeSession(deps: AppDeps, token: string, ip: string) {
  const now = deps.now();
  rateLimit(`intake-session:${ip}`, process.env.NODE_ENV === "test" ? 1000 : 30, 60 * 60_000, now);
  const row = findLink(deps.db, token, now);
  return { sessionKey: signSessionKey(deps.authSecret, row.id, now) };
}

/* ---------------------------------------------------------- the safety net */

const SECRET_KEY_NAME = /pass(word|code)?$|secret|token|api.?key|private.?key|card|cvv|cvc|ssn|social.?sec|routing|iban|account.?num|pin$/i;
const SECRET_VALUE_PATTERNS: [RegExp, string][] = [
  [/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{6,}/, "a Stripe key"],
  [/\bwhsec_[A-Za-z0-9]{6,}/, "a Stripe webhook secret"],
  [/\bac?ct_[A-Za-z0-9]{10,}\b/, "a Stripe account id"],
  [/\b\d{3}-\d{2}-\d{4}\b/, "a Social Security number"],
  [/(password|passcode|passwd|login code|verification code|one[- ]time code)\s*(is|:|=|-)\s*\S+/i, "a password or login code"],
  [/(routing|account)\s*(number|no\.?|#)\s*(is|:|=|-)?\s*\d{6,}/i, "a bank number"],
];

function luhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** Returns what the text looks like (for the error message), or null if it is clean. */
export function looksSecret(text: string): string | null {
  for (const [pattern, label] of SECRET_VALUE_PATTERNS) if (pattern.test(text)) return label;
  const runs = text.match(/\d[\d \-]{11,24}\d/g) ?? [];
  for (const candidate of runs) {
    const digits = candidate.replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return "a card number";
  }
  return null;
}

const FILE_KEYS = new Set(["dataBase64"]);
/** Walks the whole body: refuses suspicious field names and anything that looks like a key, card, SSN or password. */
export function scanBody(value: unknown, path = "", depth = 0): void {
  if (depth > 8) return;
  if (typeof value === "string") {
    const label = looksSecret(value);
    if (label) throw new ApiError(400, "SECRET_REFUSED", `Something in "${path || "the form"}" looks like ${label}. We never ask for that here. Please remove it.`, { fields: { [path]: `Looks like ${label}. Please remove it.` } });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanBody(item, `${path}[${index}]`, depth + 1));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (FILE_KEYS.has(key)) continue;
      if (SECRET_KEY_NAME.test(key)) throw new ApiError(400, "SECRET_REFUSED", `The form can't take "${key}". We never collect passwords, keys, card or bank numbers.`, { fields: { [key]: "Not collected here." } });
      scanBody(item, path ? `${path}.${key}` : key, depth + 1);
    }
  }
}

/* -------------------------------------------------------------- validation */

type Fields = Record<string, string>;
const ROLE_MAP: Record<string, Role> = { "Owner / admin": "owner", Office: "dispatcher", "Crew lead": "crew_lead", Crew: "crew_member" };
const STRUCTURES = new Set(["LLC", "S-Corporation", "C-Corporation", "Sole proprietorship", "Partnership", "Nonprofit", "Other"]);
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const BAD_EIN_PREFIX = new Set(["00", "07", "08", "09", "17", "18", "19", "28", "29", "49", "69", "70", "78", "79", "89", "96", "97"]);
const STATE_CODES = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA PR RI SC SD TN TX UT VT VA VI WA WV WI WY".split(" "));

const str = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max) : "");
const obj = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const isHttps = (value: string) => /^https:\/\/[^\s/]+\.[^\s/]+/i.test(value);
const digitsOf = (value: string) => value.replace(/\D/g, "");
const hhmm = (value: unknown, fallback: string) => (typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback);
function num(value: unknown): number | null {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

type FileIn = { kind: "logo" | "photo"; filename: string; contentType: string; bytes: Buffer };

function sniffImage(bytes: Buffer): string | null {
  if (bytes.length > 12 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length > 12 && bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

function readFile(raw: unknown, kind: "logo" | "photo", field: string, errors: Fields): FileIn | null {
  const item = obj(raw);
  if (!Object.keys(item).length) return null;
  const encoded = typeof item.dataBase64 === "string" ? item.dataBase64.replace(/^data:[^;]+;base64,/, "") : "";
  if (!encoded) return null;
  const bytes = Buffer.from(encoded, "base64");
  const limit = kind === "logo" ? LOGO_MAX_BYTES : PHOTO_MAX_BYTES;
  if (!bytes.length) {
    errors[field] = "That file looks empty.";
    return null;
  }
  if (bytes.length > limit) {
    errors[field] = `That file is too big. Keep it under ${Math.round(limit / 1_000_000 * 10) / 10} MB.`;
    return null;
  }
  const type = sniffImage(bytes);
  if (!type) {
    errors[field] = "Use a PNG, JPG or WebP image.";
    return null;
  }
  return { kind, filename: str(item.name, 120).replace(/[^\w.\- ]/g, "_") || `${kind}.${type.split("/")[1]}`, contentType: type, bytes };
}

export type CleanIntake = ReturnType<typeof validateIntake>["clean"];

export function validateIntake(body: Record<string, unknown>) {
  const errors: Fields = {};
  const need = (path: string, ok: boolean, message: string) => {
    if (!ok && !errors[path]) errors[path] = message;
  };
  const b = obj(body.business);
  const t = obj(body.texting);
  const rep = obj(t.rep);
  const br = obj(body.branding);
  const sv = obj(body.services);
  const pr = obj(body.prices);
  const py = obj(body.payments);
  const ac = obj(body.accounts);
  const co = obj(body.consent);

  // Business
  const legalName = str(b.legalName, 120);
  need("business.legalName", legalName.length >= 2, "Enter the legal business name.");
  const dba = str(b.dba, 120);
  const einDigits = digitsOf(str(b.ein, 20));
  need("business.ein", einDigits.length === 9 && !BAD_EIN_PREFIX.has(einDigits.slice(0, 2)), "Enter your 9-digit EIN. If you copied it from your IRS letter, check the first two digits.");
  const structure = str(b.structure, 40);
  need("business.structure", STRUCTURES.has(structure), "Pick your business structure.");
  const years = num(b.yearsInBusiness);
  need("business.yearsInBusiness", years !== null && years >= 0 && years <= 150, "Enter years in business (0 is fine).");
  const la = obj(b.legalAddress);
  const legal = { line1: str(la.line1, 120), line2: str(la.line2, 120), city: str(la.city, 80), state: str(la.state, 2).toUpperCase(), postalCode: str(la.postalCode, 10) };
  need("business.legalAddress.line1", legal.line1.length >= 2, "Enter the legal street address.");
  need("business.legalAddress.city", legal.city.length >= 2, "Enter the city.");
  need("business.legalAddress.state", STATE_CODES.has(legal.state), "Pick the state.");
  need("business.legalAddress.postalCode", [5, 9].includes(digitsOf(legal.postalCode).length), "Enter a 5-digit ZIP.");
  const shopDifferent = b.shopDifferent === true;
  const sa = obj(b.shopAddress);
  const shop = { line1: str(sa.line1, 120), city: str(sa.city, 80), state: str(sa.state, 2).toUpperCase(), postalCode: str(sa.postalCode, 10) };
  if (shopDifferent) {
    need("business.shopAddress.line1", shop.line1.length >= 2, "Enter the shop street address.");
    need("business.shopAddress.city", shop.city.length >= 2, "Enter the shop city.");
    need("business.shopAddress.state", STATE_CODES.has(shop.state), "Pick the shop state.");
    need("business.shopAddress.postalCode", [5, 9].includes(digitsOf(shop.postalCode).length), "Enter the shop ZIP.");
  }
  const email = str(b.email, 160).toLowerCase();
  need("business.email", isEmail(email), "Enter a valid business email.");
  const phone = normalizePhone(str(b.phone, 30));
  need("business.phone", Boolean(phone), "Enter a 10-digit business phone.");
  const website = str(b.website, 200);
  const facebook = str(b.facebookUrl, 200);
  const webOk = (website && isHttps(website)) || (facebook && /^https?:\/\/[^\s/]+\.[^\s/]+/i.test(facebook));
  need("business.website", Boolean(webOk), "Enter a website that starts with https://, or a public Facebook page address.");
  if (website && !isHttps(website)) errors["business.website"] = "A website should start with https://";
  const license = str(b.licenseNumber, 60);

  // Texting
  const repFirst = str(rep.firstName, 60);
  const repLast = str(rep.lastName, 60);
  const repTitle = str(rep.title, 60);
  const repEmail = str(rep.email, 160).toLowerCase();
  const repMobile = normalizePhone(str(rep.mobile, 30));
  need("texting.rep.firstName", repFirst.length > 0, "Enter a first name.");
  need("texting.rep.lastName", repLast.length > 0, "Enter a last name.");
  need("texting.rep.title", repTitle.length > 0, "Enter a title.");
  need("texting.rep.email", isEmail(repEmail), "Enter a valid email.");
  need("texting.rep.mobile", Boolean(repMobile), "Enter a 10-digit mobile number.");
  const uc = obj(t.useCases);
  const useCases = { estimates: uc.estimates === true, invoices: uc.invoices === true, reminders: uc.reminders === true, onMyWay: uc.onMyWay === true };
  const marketing = t.marketing === true || t.marketing === "yes";
  need("texting.useCases", Object.values(useCases).some(Boolean) || marketing, "Pick at least one kind of text you'll send.");
  need("texting.marketing", t.marketing === true || t.marketing === false || t.marketing === "yes" || t.marketing === "no", "Choose yes or no.");
  const optIn = str(t.optInMethod, 1500);
  const sample1 = str(t.sample1, 600);
  const sample2 = str(t.sample2, 600);
  need("texting.optInMethod", optIn.length >= 9, "Tell us how customers agree to get texts.");
  need("texting.sample1", sample1.length >= 9, "Enter a sample message.");
  need("texting.sample2", sample2.length >= 9, "Enter a second sample message.");

  // Branding
  const colorOk = (v: string) => /^#[0-9a-fA-F]{6}$/.test(v);
  const primary = str(br.primaryColor, 7);
  const secondary = str(br.secondaryColor, 7);
  if (primary) need("branding.primaryColor", colorOk(primary), "Use a color like #0d1b2a.");
  if (secondary) need("branding.secondaryColor", colorOk(secondary), "Use a color like #ff7a1a.");
  const tagline = str(br.tagline, 120);
  const files: FileIn[] = [];
  const logo = readFile(br.logo, "logo", "branding.logo", errors);
  if (logo) files.push(logo);
  const photoList = Array.isArray(br.photos) ? br.photos.slice(0, PHOTOS_MAX) : [];
  if (Array.isArray(br.photos) && br.photos.length > PHOTOS_MAX) errors["branding.photos"] = `Send up to ${PHOTOS_MAX} photos now. You can add more later.`;
  photoList.forEach((raw, index) => {
    const file = readFile(raw, "photo", "branding.photos", errors);
    if (file) files.push(file);
    void index;
  });
  need("branding.photos", files.reduce((sum, f) => sum + f.bytes.length, 0) <= FILES_TOTAL_MAX, "Those files add up to too much. Send fewer photos.");

  // Services, hours, crew
  const services = Array.isArray(sv.list) ? sv.list.map((v) => str(v, 80)).filter(Boolean).slice(0, 20) : [];
  need("services.list", services.length > 0, "Pick at least one service.");
  const servicesOther = str(sv.other, 120);
  const pricingApproach = str(sv.pricingApproach, 60);
  need("services.pricingApproach", pricingApproach.length > 0, "Pick a pricing approach.");
  const cities = str(sv.cities, 300);
  const zips = str(sv.zips, 300);
  const radius = num(sv.radiusMiles);
  need("services.area", Boolean(cities || zips || (radius !== null && radius > 0)), "Add cities, ZIP codes or a radius.");
  const timeZone = str(sv.timeZone, 40) || "America/Chicago";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    errors["services.timeZone"] = "Pick a valid time zone.";
  }
  const hoursIn = obj(sv.hours);
  const hours: Record<string, { open: string; close: string; closed: boolean }> = {};
  for (const day of DAYS) {
    const row = obj(hoursIn[day]);
    const open = hhmm(row.open, "07:00");
    const close = hhmm(row.close, "17:00");
    const closed = row.closed === true;
    if (!closed && close <= open) errors[`services.hours.${day}`] = "Closing time has to be after opening time.";
    hours[day] = { open, close, closed };
  }
  const crewSize = num(sv.crewSize);
  need("services.crewSize", crewSize !== null && crewSize >= 1 && crewSize <= 500, "Enter your crew size.");

  const crewIn = Array.isArray(body.crew) ? body.crew.slice(0, 60) : [];
  const crew: { name: string; email: string; role: Role; roleLabel: string }[] = [];
  const seen = new Set<string>();
  crewIn.forEach((raw, index) => {
    const row = obj(raw);
    const name = str(row.name, 80);
    const mail = str(row.email, 160).toLowerCase();
    if (!name && !mail) return;
    const label = str(row.role, 30);
    const role = ROLE_MAP[label];
    if (name.length < 2) errors[`crew[${index}].name`] = "Enter the person's name.";
    if (!isEmail(mail)) errors[`crew[${index}].email`] = "Enter a valid email.";
    if (!role) errors[`crew[${index}].role`] = "Pick a role.";
    if (isEmail(mail) && seen.has(mail)) errors[`crew[${index}].email`] = "That email is on the list twice.";
    seen.add(mail);
    if (name.length >= 2 && isEmail(mail) && role) crew.push({ name, email: mail, role, roleLabel: label });
  });
  need("crew", crew.length > 0, "Add at least one person who will sign in.");
  need("crew.owner", crew.length === 0 || crew.some((c) => c.role === "owner"), "Add at least one Owner / admin.");

  // Prices and estimate defaults
  const deposit = num(pr.depositPercent);
  need("prices.depositPercent", deposit === null || (deposit >= 0 && deposit <= 100), "Deposit has to be between 0 and 100 percent.");
  const discountsIn = Array.isArray(pr.discounts) ? pr.discounts.slice(0, 5) : [];
  const discounts: { name: string; percent: number; cap: number | null }[] = [];
  discountsIn.forEach((raw, index) => {
    const row = obj(raw);
    const name = str(row.name, 60);
    const pct = num(row.percent);
    const cap = num(row.cap);
    if (!name && pct === null) return;
    if (!name) errors[`prices.discounts[${index}].name`] = "Name this discount.";
    else if (pct === null || pct <= 0 || pct > 100) errors[`prices.discounts[${index}].percent`] = "Enter a percent between 1 and 100.";
    else if (cap !== null && (cap < 0 || cap > 1_000_000)) errors[`prices.discounts[${index}].cap`] = "Enter a dollar maximum, or leave it blank.";
    else {
      try {
        parseDiscountTypeInput({ name, kind: "percent", value: pct, cap: cap ?? 0, enabled: true }, index);
        discounts.push({ name, percent: pct, cap: cap && cap > 0 ? cap : null });
      } catch {
        errors[`prices.discounts[${index}].name`] = "We couldn't use that discount. Check the name and percent.";
      }
    }
  });
  const paymentTerms = str(pr.paymentTerms, 1000);
  const careNote = str(pr.careNote, 1000);
  const terms = str(pr.terms, 8000);
  if (terms) need("prices.terms", terms.length >= 40, "Terms are too short to use. Paste your full terms, or leave this blank to start with ours.");
  const itemsIn = Array.isArray(pr.items) ? pr.items.slice(0, 25) : [];
  const items: SeedItem[] = [];
  itemsIn.forEach((raw, index) => {
    const row = obj(raw);
    const name = str(row.name, 80);
    const price = num(row.price);
    if (!name && price === null) return;
    if (name.length < 2) errors[`prices.items[${index}].name`] = "Name this item.";
    else if (price === null || price < 0 || price > 1_000_000) errors[`prices.items[${index}].price`] = "Enter a price (0 or more).";
    else {
      const unit = (PRICE_BOOK_UNITS as readonly string[]).includes(str(row.unit, 20)) ? str(row.unit, 20) : "each";
      items.push({ kind: "service", category: "other", name, unit: unit as SeedItem["unit"], unitPrice: Math.round(price * 100) / 100, unitCost: 0 } as SeedItem);
    }
  });

  // Payments (Stripe choice; Stripe itself collects every sensitive detail later)
  const stripe = str(py.stripe, 12);
  need("payments.stripe", ["existing", "new", "unsure", "later"].includes(stripe), "Tell us where you are with Stripe.");
  const stripeEmail = str(py.stripeEmail, 160).toLowerCase();
  if (stripe === "existing" || stripe === "new") need("payments.stripeEmail", isEmail(stripeEmail), "Enter the email you use (or will use) for Stripe.");
  else if (stripeEmail) need("payments.stripeEmail", isEmail(stripeEmail), "That email doesn't look right.");
  const methods = str(py.methods, 6) || "both";
  need("payments.methods", ["card", "ach", "both"].includes(methods), "Pick card, bank transfer (ACH), or both.");
  const passFee = str(py.passFee, 8) || "unsure";
  need("payments.passFee", ["yes", "no", "unsure"].includes(passFee), "Pick yes, no or not sure.");

  // Accounts and notes (staff-only)
  const accounts = {
    bookingPreferences: str(ac.bookingPreferences, 1500),
    leadSources: Array.isArray(ac.leadSources) ? ac.leadSources.map((v) => str(v, 60)).filter(Boolean).slice(0, 15) : [],
    existingCrm: str(ac.existingCrm, 120),
    crmNotes: str(ac.crmNotes, 1500),
    numbersToPort: str(ac.numbersToPort, 300),
    gbpStatus: str(ac.gbpStatus, 40),
    facebookAccessStatus: str(ac.facebookAccessStatus, 40),
    socialAccessAck: ac.socialAccessAck === true,
  };

  // Consent
  need("consent", co.a2p === true && co.accuracy === true && co.use === true, "Please agree to all three statements.");

  if (Object.keys(errors).length) {
    const first = Object.values(errors)[0]!;
    const count = Object.keys(errors).length;
    throw new ApiError(400, "INTAKE_INVALID", count === 1 ? first : `${first} (and ${count - 1} more to fix)`, { fields: errors });
  }

  const clean = {
    business: { legalName, dba, ein: einDigits, structure, years: Math.round(years ?? 0), legal, shopDifferent, shop, email, phone: phone!, website, facebook, license },
    texting: { rep: { firstName: repFirst, lastName: repLast, title: repTitle, email: repEmail, mobile: repMobile! }, useCases, marketing, optIn, sample1, sample2 },
    branding: { primary, secondary, tagline },
    services: { list: services, other: servicesOther, pricingApproach, pricingNotes: str(sv.pricingNotes, 300), cities, zips, radius, timeZone, hours, crewSize: Math.round(crewSize ?? 1) },
    crew,
    prices: { deposit, discounts, paymentTerms, careNote, terms, items },
    payments: { stripe: stripe as "existing" | "new" | "unsure" | "later", stripeEmail, methods: methods as "card" | "ach" | "both", passFee: passFee as "yes" | "no" | "unsure" },
    accounts,
    consent: { a2p: true, accuracy: true, use: true },
  };
  return { clean, files };
}

/* ------------------------------------------------------------ apply (submit) */

export function submitIntake(deps: AppDeps, token: string, sessionKey: string, rawBody: Record<string, unknown>, ip: string) {
  const now = deps.now();
  const hash = ipHash(deps.authSecret, ip);
  const testing = process.env.NODE_ENV === "test";
  rateLimit(`intake-submit-ip:${ip}`, testing ? 1000 : 12, 60 * 60_000, now);
  const link = findLink(deps.db, token, now);
  rateLimit(`intake-submit-link:${link.id}`, testing ? 1000 : 10, 60 * 60_000, now);
  const reject = (code: string, status: number, message: string, why: string): never => {
    auditRow(deps.db, { linkId: link.id, actor: "public", action: "submit_rejected", detail: { why }, ipHash: hash, now });
    throw new ApiError(status, code, message);
  };
  if (!verifySessionKey(deps.authSecret, sessionKey, link.id, now)) {
    reject("SESSION_EXPIRED", 401, "This page was open too long. Reload it and send again. Your answers on this page are still here until you reload, so copy anything long first.", "bad_session_key");
  }
  let clean: CleanIntake;
  let files: FileIn[];
  try {
    scanBody(rawBody);
    ({ clean, files } = validateIntake(rawBody));
  } catch (error) {
    if (error instanceof ApiError) auditRow(deps.db, { linkId: link.id, actor: "public", action: "submit_rejected", detail: { code: error.code, fields: Object.keys((error.details as { fields?: Fields } | undefined)?.fields ?? {}).slice(0, 12) }, ipHash: hash, now });
    throw error;
  }

  const existingCompanyId = link.company_id && one<{ id: string }>(deps.db, `SELECT id FROM companies WHERE id = ? AND status != 'closed'`, link.company_id)?.id || null;
  const alreadyHasLogin = Boolean(existingCompanyId);
  const companyId = existingCompanyId ?? id("co");
  const intakeId = id("ink");
  const stamp = now.toISOString();
  const b = clean.business;
  const companyName = b.dba || b.legalName;
  const workAddress = b.shopDifferent ? { line1: b.shop.line1, city: b.shop.city, state: b.shop.state, postalCode: b.shop.postalCode } : { line1: [b.legal.line1, b.legal.line2].filter(Boolean).join(", "), city: b.legal.city, state: b.legal.state, postalCode: b.legal.postalCode };
  const logoFile = files.find((f) => f.kind === "logo");
  const logoDataUrl = logoFile ? `data:${logoFile.contentType};base64,${logoFile.bytes.toString("base64")}` : null;
  const owner = clean.crew.find((c) => c.role === "owner")!;
  const userIds: { id: string; email: string; name: string; role: Role }[] = [];
  const paymentsRow = clean.payments;
  const acceptCard = paymentsRow.methods !== "ach" ? 1 : 0;
  const acceptAch = paymentsRow.methods !== "card" ? 1 : 0;
  const mode = paymentMode();
  const onboardingMarks = JSON.stringify({ company: true, ...(clean.crew.length > 1 ? { team: true } : {}), ...(clean.prices.items.length ? { priceBook: true } : {}) });

  // What we keep as readable text: everything except the EIN and the files.
  const stored = {
    business: { ...b, ein: undefined, einLast4: b.ein.slice(-4) },
    texting: clean.texting,
    branding: clean.branding,
    services: clean.services,
    crew: clean.crew.map((c) => ({ name: c.name, email: c.email, role: c.roleLabel })),
    prices: { ...clean.prices, terms: clean.prices.terms ? "(custom terms supplied; stored on the company)" : "" },
    payments: clean.payments,
    accounts: clean.accounts,
    consent: { ...clean.consent, at: stamp },
    files: files.map((f) => ({ kind: f.kind, name: f.filename, size: f.bytes.length })),
  };

  tx(deps.db, () => {
    const fresh = one<{ submitted_at: string | null }>(deps.db, `SELECT submitted_at FROM intake_links WHERE id = ?`, link.id);
    if (fresh?.submitted_at) throw new ApiError(410, "LINK_USED", "This form was already submitted.");
    if (existingCompanyId) {
      run(
        deps.db,
        `UPDATE companies SET name = ?, timezone = ?, shop_phone = ?, legal_name = ?, address1 = ?, city = ?, state = ?, postal_code = ?, website = ?, support_email = ?, license_number = ?, description = ?, logo_data_url = COALESCE(?, logo_data_url),
           business_hours_json = ?, estimate_deposit_percent = ?, estimate_payment_terms = ?, estimate_care_note = ?, pass_processing_fees = ?, ein_enc = ?, ein_last4 = ?, onboarding_json = ? WHERE id = ?`,
        companyName,
        clean.services.timeZone,
        b.phone,
        b.legalName,
        workAddress.line1,
        workAddress.city,
        workAddress.state,
        workAddress.postalCode,
        b.website || b.facebook || null,
        b.email,
        b.license || null,
        clean.branding.tagline || null,
        logoDataUrl,
        JSON.stringify(clean.services.hours),
        clean.prices.deposit,
        clean.prices.paymentTerms || null,
        clean.prices.careNote || null,
        paymentsRow.passFee === "yes" ? 1 : 0,
        encryptSecret(b.ein),
        b.ein.slice(-4),
        onboardingMarks,
        companyId,
      );
    } else {
      run(
        deps.db,
        `INSERT INTO companies (id, name, slug, timezone, shop_phone, legal_name, created_at, address1, city, state, postal_code, website, support_email, license_number, description, logo_data_url,
           business_hours_json, estimate_deposit_percent, estimate_payment_terms, estimate_care_note, pass_processing_fees, accept_cash, accept_check, ein_enc, ein_last4, status, created_via, onboarding_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 'active', 'intake', ?)`,
        companyId,
        companyName,
        uniqueSlug(deps.db, companyName),
        clean.services.timeZone,
        b.phone,
        b.legalName,
        stamp,
        workAddress.line1,
        workAddress.city,
        workAddress.state,
        workAddress.postalCode,
        b.website || b.facebook || null,
        b.email,
        b.license || null,
        clean.branding.tagline || null,
        logoDataUrl,
        JSON.stringify(clean.services.hours),
        clean.prices.deposit,
        clean.prices.paymentTerms || null,
        clean.prices.careNote || null,
        paymentsRow.passFee === "yes" ? 1 : 0,
        encryptSecret(b.ein),
        b.ein.slice(-4),
        onboardingMarks,
      );
    }
    ensureCompanyBasics(deps.db, companyId, now);
    syncFloorVisualizerForTrade(deps.db, companyId, one<{ trade: string | null }>(deps.db, `SELECT trade FROM companies WHERE id = ?`, companyId)?.trade ?? "concrete_coatings");
    const officeId = one<{ default_office_id: string }>(deps.db, `SELECT default_office_id FROM companies WHERE id = ?`, companyId)?.default_office_id ?? null;
    if (officeId) {
      run(deps.db, `UPDATE offices SET address = ?, city = ?, state = ?, postal_code = ? WHERE id = ? AND company_id = ?`, workAddress.line1, workAddress.city, workAddress.state, workAddress.postalCode, officeId, companyId);
    }
    const existingUsers = many<{ id: string; email: string; role: string }>(deps.db, `SELECT id, email, role FROM users WHERE company_id = ? AND deleted_at IS NULL`, companyId);
    for (const person of clean.crew) {
      const match = existingUsers.find((u) => u.email.toLowerCase() === person.email);
      if (match) {
        const role = match.role === "owner" ? "owner" : person.role;
        run(deps.db, `UPDATE users SET name = ?, phone = COALESCE(?, phone), role = ?, permissions_json = ? WHERE id = ? AND company_id = ?`, person.name, person === owner ? b.phone : null, role, JSON.stringify(defaultPermissions(role)), match.id, companyId);
        userIds.push({ id: match.id, email: person.email, name: person.name, role: role as Role });
        continue;
      }
      const userId = id("usr");
      userIds.push({ id: userId, email: person.email, name: person.name, role: person.role });
      run(
        deps.db,
        `INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, permissions_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'Added from the onboarding form.', ?, ?)`,
        userId,
        companyId,
        officeId,
        person.name,
        person.email,
        person === owner ? b.phone : null,
        person.role,
        hashPassword(randomBytes(24).toString("hex")),
        stamp,
        JSON.stringify(defaultPermissions(person.role)),
      );
      run(deps.db, `INSERT INTO invites (id, company_id, user_id, token_hash, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)`, id("inv"), companyId, userId, hashToken(randomBytes(24).toString("base64url")), addDays(now, INVITE_DAYS), stamp);
    }
    // Existing signup companies already have a 30-day trial; ON CONFLICT leaves that row alone.
    ensureSubscription(deps.db, companyId, "standard", "trialing", now, null); // clock starts when texting is turned on
    // Terms: their own if they pasted them, otherwise the plain starter text ensureCompanyBasics wrote.
    ensureTermsHistory(deps.db, companyId, null, stamp);
    if (clean.prices.terms) saveTermsVersion(deps.db, companyId, clean.prices.terms, null, stamp);
    if (clean.prices.items.length) {
      const existingNames = new Set(many<{ name: string }>(deps.db, `SELECT name FROM price_book_items WHERE company_id = ? AND archived = 0`, companyId).map((item) => item.name.toLowerCase()));
      const freshItems = clean.prices.items.filter((item) => !existingNames.has(item.name.toLowerCase()));
      if (freshItems.length) seedPriceBook(deps.db, companyId, freshItems, stamp);
    }
    run(
      deps.db,
      `INSERT INTO payment_accounts (company_id, provider, account_id, dashboard, charges_enabled, accept_card, accept_ach, application_fee_percent, connect_intent, stripe_email, updated_at)
       VALUES (?, ?, NULL, 'full', 0, ?, ?, 0, ?, ?, ?)
       ON CONFLICT(company_id) DO UPDATE SET accept_card = excluded.accept_card, accept_ach = excluded.accept_ach, connect_intent = excluded.connect_intent, stripe_email = excluded.stripe_email, updated_at = excluded.updated_at`,
      companyId,
      mode,
      acceptCard,
      acceptAch,
      paymentsRow.stripe,
      paymentsRow.stripeEmail || null,
      stamp,
    );
    run(
      deps.db,
      `INSERT INTO a2p_registrations (company_id, intake_id, status, legal_name, dba, business_structure, years_in_business, legal_address1, legal_address2, legal_city, legal_state, legal_postal_code,
         rep_first_name, rep_last_name, rep_title, rep_email, rep_mobile, website, facebook_url, use_cases_json, marketing_texts, opt_in_method, sample_message_1, sample_message_2, consent_json, consent_at, updated_at)
       VALUES (?, ?, 'collected', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(company_id) DO UPDATE SET intake_id = excluded.intake_id, status = 'collected', legal_name = excluded.legal_name, dba = excluded.dba, business_structure = excluded.business_structure, years_in_business = excluded.years_in_business, legal_address1 = excluded.legal_address1, legal_address2 = excluded.legal_address2, legal_city = excluded.legal_city, legal_state = excluded.legal_state, legal_postal_code = excluded.legal_postal_code, rep_first_name = excluded.rep_first_name, rep_last_name = excluded.rep_last_name, rep_title = excluded.rep_title, rep_email = excluded.rep_email, rep_mobile = excluded.rep_mobile, website = excluded.website, facebook_url = excluded.facebook_url, use_cases_json = excluded.use_cases_json, marketing_texts = excluded.marketing_texts, opt_in_method = excluded.opt_in_method, sample_message_1 = excluded.sample_message_1, sample_message_2 = excluded.sample_message_2, consent_json = excluded.consent_json, consent_at = excluded.consent_at, updated_at = excluded.updated_at`,
      companyId,
      intakeId,
      b.legalName,
      b.dba || null,
      b.structure,
      b.years,
      b.legal.line1,
      b.legal.line2 || null,
      b.legal.city,
      b.legal.state,
      b.legal.postalCode,
      clean.texting.rep.firstName,
      clean.texting.rep.lastName,
      clean.texting.rep.title,
      clean.texting.rep.email,
      clean.texting.rep.mobile,
      b.website || null,
      b.facebook || null,
      JSON.stringify(clean.texting.useCases),
      clean.texting.marketing ? 1 : 0,
      clean.texting.optIn,
      clean.texting.sample1,
      clean.texting.sample2,
      JSON.stringify({ ...clean.consent, formVersion: INTAKE_FORM_VERSION }),
      stamp,
      stamp,
    );
    run(
      deps.db,
      `INSERT INTO onboarding_intakes (id, link_id, company_id, form_version, payload_json, ein_enc, ein_last4, submitter_ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      intakeId,
      link.id,
      companyId,
      INTAKE_FORM_VERSION,
      JSON.stringify(stored),
      encryptSecret(b.ein),
      b.ein.slice(-4),
      hash,
      stamp,
    );
    for (const file of files) {
      deps.db
        .prepare(`INSERT INTO intake_files (id, intake_id, company_id, kind, filename, content_type, size, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id("ifl"), intakeId, companyId, file.kind, file.filename, file.contentType, file.bytes.length, new Uint8Array(file.bytes), stamp);
    }
    run(deps.db, `UPDATE intake_links SET submitted_at = ?, company_id = ?, token_enc = NULL WHERE id = ? AND company_id IS ?`, stamp, companyId, link.id, link.company_id ?? null);
    platformAuditRow(deps.db, companyId, null, existingCompanyId ? "intake_apply_company" : "intake_create_company", { intakeId, linkId: link.id }, now);
    auditRow(deps.db, { linkId: link.id, intakeId, companyId, actor: "public", action: "submit_applied", detail: { users: clean.crew.length, priceItems: clean.prices.items.length, files: files.length, stripe: paymentsRow.stripe, existingCompany: Boolean(existingCompanyId) }, ipHash: hash, now });
    const lines = [
      `${companyName} just filled in their onboarding form${workAddress.city ? ` (${workAddress.city}, ${workAddress.state})` : ""}.`,
      `Owner sign-in: ${owner.name} <${owner.email}>. ${clean.crew.length} ${clean.crew.length === 1 ? "person" : "people"} on the crew list.`,
      `Texting registration answers: collected, not submitted yet.`,
      `Stripe: ${({ existing: "already has an account", new: "needs a new account", unsure: "not sure", later: "wants to do it later" } as const)[paymentsRow.stripe]}.`,
      alreadyHasLogin
        ? "They already have a login from signup. Open ServiceProLink admin, go to Customer onboarding, and review what they sent."
        : "Next: open ServiceProLink admin, go to Customer onboarding, review it and get their first sign-in link.",
    ];
    const subject = `New onboarding form: ${companyName}`;
    const body = lines.join("\n");
    for (const person of alertRecipients()) {
      recordIntakeEmail(deps, { kind: "staff_alert", linkId: link.id, intakeId, companyId, recipientName: person.name, to: person.email, subject, body, now });
    }
    auditRow(deps.db, { linkId: link.id, intakeId, companyId, actor: "system", action: "alerts_queued", detail: { recipients: alertRecipients().map((r) => r.email), sent: false }, now });
  });

  // Discounts last: replaceDiscountTypes opens its own transaction. The inputs were validated above.
  if (clean.prices.discounts.length) {
    replaceDiscountTypes(deps.db, companyId, clean.prices.discounts.map((d) => ({ name: d.name, kind: "percent", value: d.percent, cap: d.cap ?? 0, enabled: true })));
  }
  if (link.free_access && link.created_by) {
    const admin = loadUser(deps.db, link.created_by);
    if (admin) grantFreeAccess(deps, admin, companyId, { note: "Free access from the onboarding link" });
  }
  return {
    ok: true,
    reference: intakeId.slice(-6).toUpperCase(),
    companyName,
    ownerEmail: owner.email,
    alreadyHasLogin,
    summary: {
      people: clean.crew.length,
      priceItems: clean.prices.items.length,
      discounts: clean.prices.discounts.length,
      depositPercent: clean.prices.deposit,
      stripe: paymentsRow.stripe,
      methods: paymentsRow.methods,
      textingRegistration: "collected",
    },
  };
}

/* ------------------------------------------------- after submit: first login */

/** Where a freshly invited intake user should land after setting a password. */
export function inviteLanding(db: DB, userId: string): string {
  const user = one<{ company_id: string; role: string }>(db, `SELECT company_id, role FROM users WHERE id = ?`, userId);
  if (!user || user.role !== "owner") return "/";
  const company = one<{ created_via: string | null }>(db, `SELECT created_via FROM companies WHERE id = ?`, user.company_id);
  const hasIntake = Boolean(one<{ id: string }>(db, `SELECT id FROM onboarding_intakes WHERE company_id = ?`, user.company_id));
  if (!hasIntake && company?.created_via !== "intake") return "/";
  const pay = one<{ connect_intent: string | null; account_id: string | null }>(db, `SELECT connect_intent, account_id FROM payment_accounts WHERE company_id = ?`, user.company_id);
  if (pay && !pay.account_id && pay.connect_intent && pay.connect_intent !== "later") return "/onboarding?step=payments";
  return "/onboarding";
}

/* ------------------------------------------------------------ admin views */

type IntakeRow = { id: string; link_id: string; company_id: string; form_version: string; payload_json: string; ein_enc: string | null; ein_last4: string | null; created_at: string };

export function getIntakeDetail(deps: AppDeps, admin: SessionUser, intakeId: string) {
  requirePlatformAdmin(deps.db, admin);
  const row = one<IntakeRow>(deps.db, `SELECT * FROM onboarding_intakes WHERE id = ?`, intakeId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "No such submission.");
  const company = one<{ name: string; slug: string; status: string }>(deps.db, `SELECT name, slug, status FROM companies WHERE id = ?`, row.company_id);
  const users = many<{ id: string; name: string; email: string; role: string; accepted_at: string | null; expires_at: string | null }>(
    deps.db,
    `SELECT u.id, u.name, u.email, u.role, (SELECT max(accepted_at) FROM invites i WHERE i.user_id = u.id) AS accepted_at, (SELECT max(expires_at) FROM invites i WHERE i.user_id = u.id AND accepted_at IS NULL) AS expires_at FROM users u WHERE u.company_id = ? ORDER BY u.created_at, u.name`,
    row.company_id,
  );
  const a2p = one<Record<string, unknown>>(deps.db, `SELECT * FROM a2p_registrations WHERE company_id = ?`, row.company_id);
  const pay = one<{ connect_intent: string | null; stripe_email: string | null; account_id: string | null; charges_enabled: number; accept_card: number; accept_ach: number }>(deps.db, `SELECT connect_intent, stripe_email, account_id, charges_enabled, accept_card, accept_ach FROM payment_accounts WHERE company_id = ?`, row.company_id);
  return {
    id: row.id,
    companyId: row.company_id,
    companyName: company?.name ?? null,
    companyStatus: company?.status ?? null,
    submittedAt: row.created_at,
    formVersion: row.form_version,
    einMasked: einLabel(row.ein_last4),
    answers: JSON.parse(row.payload_json) as unknown,
    texting: a2p,
    payments: pay ? { intent: pay.connect_intent, email: pay.stripe_email, connected: Boolean(pay.account_id), chargesEnabled: Boolean(pay.charges_enabled), card: Boolean(pay.accept_card), ach: Boolean(pay.accept_ach) } : null,
    users: users.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, signedIn: Boolean(u.accepted_at), inviteExpiresAt: u.expires_at })),
    files: many<{ id: string; kind: string; filename: string; content_type: string; size: number }>(deps.db, `SELECT id, kind, filename, content_type, size FROM intake_files WHERE intake_id = ?`, row.id).map((f) => ({ id: f.id, kind: f.kind, name: f.filename, type: f.content_type, size: f.size })),
    alerts: many<{ id: string; recipient_name: string; to_address: string | null; subject: string; status: string; reason: string | null; created_at: string }>(deps.db, `SELECT id, recipient_name, to_address, subject, status, reason, created_at FROM intake_alerts WHERE intake_id = ? ORDER BY created_at`, row.id).map((a) => ({ id: a.id, recipient: a.recipient_name, to: a.to_address, subject: a.subject, status: a.status, reason: a.reason, createdAt: a.created_at })),
    audit: many<{ actor: string; action: string; detail: string | null; created_at: string }>(deps.db, `SELECT actor, action, detail, created_at FROM intake_audit WHERE link_id = ? OR intake_id = ? ORDER BY created_at, rowid`, row.link_id, row.id).map((a) => ({ actor: a.actor, action: a.action, detail: a.detail ? (JSON.parse(a.detail) as unknown) : null, at: a.created_at })),
  };
}

/** The only way to read the full EIN back. Platform admins only, and the audit row is written before the value is returned. */
export function revealEin(deps: AppDeps, admin: SessionUser, intakeId: string, reason: unknown) {
  requirePlatformAdmin(deps.db, admin);
  const now = deps.now();
  rateLimit(`intake-ein:${admin.id}`, process.env.NODE_ENV === "test" ? 1000 : 30, 60 * 60_000, now);
  const row = one<IntakeRow>(deps.db, `SELECT * FROM onboarding_intakes WHERE id = ?`, intakeId);
  if (!row || !row.ein_enc) throw new ApiError(404, "NOT_FOUND", "No EIN on file for that submission.");
  const why = str(reason, 200);
  if (why.length < 3) throw new ApiError(400, "REASON_REQUIRED", "Say why you need the full EIN (for example, submitting the texting registration).");
  auditRow(deps.db, { linkId: row.link_id, intakeId, companyId: row.company_id, actor: admin.id, action: "ein_revealed", detail: { reason: why }, now });
  const digits = decryptSecret(row.ein_enc);
  return { ein: `${digits.slice(0, 2)}-${digits.slice(2)}`, reason: why };
}

/** New first-sign-in link for one person. Older unused links for that person stop working. The link is shown once. */
export function reissueInvite(deps: AppDeps, admin: SessionUser, intakeId: string, userId: string) {
  requirePlatformAdmin(deps.db, admin);
  const row = one<IntakeRow>(deps.db, `SELECT * FROM onboarding_intakes WHERE id = ?`, intakeId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "No such submission.");
  const user = one<{ id: string; name: string; email: string }>(deps.db, `SELECT id, name, email FROM users WHERE id = ? AND company_id = ? AND active = 1`, userId, row.company_id);
  if (!user) throw new ApiError(404, "NOT_FOUND", "That person isn't on this company.");
  const now = deps.now();
  const token = randomBytes(24).toString("base64url");
  tx(deps.db, () => {
    run(deps.db, `UPDATE invites SET expires_at = ? WHERE user_id = ? AND accepted_at IS NULL AND company_id = ?`, now.toISOString(), userId, row.company_id);
    run(deps.db, `INSERT INTO invites (id, company_id, user_id, token_hash, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("inv"), row.company_id, userId, hashToken(token), addDays(now, INVITE_DAYS), admin.id, now.toISOString());
    auditRow(deps.db, { linkId: row.link_id, intakeId, companyId: row.company_id, actor: admin.id, action: "invite_issued", detail: { userId, email: user.email }, now });
  });
  const web = (deps.publicWebUrl || "").replace(/\/$/, "");
  return { name: user.name, email: user.email, inviteUrl: `${web}/invite/${token}`, expiresAt: addDays(now, INVITE_DAYS) };
}

export function listIntakeAlerts(deps: AppDeps, admin: SessionUser) {
  requirePlatformAdmin(deps.db, admin);
  return many<{ id: string; intake_id: string | null; link_id: string | null; kind: string | null; recipient_name: string; to_address: string | null; from_address: string | null; subject: string; body: string; html_body: string | null; status: string; reason: string | null; created_at: string }>(deps.db, `SELECT * FROM intake_alerts ORDER BY created_at DESC LIMIT 100`).map((a) => ({
    id: a.id, intakeId: a.intake_id, linkId: a.link_id, kind: a.kind === "client_link" ? "client_link" : "staff_alert", recipient: a.recipient_name, to: a.to_address, from: a.from_address || intakeFromAddress(), subject: a.subject, body: a.body, html: a.html_body, status: a.status, reason: a.reason, createdAt: a.created_at,
  }));
}

export function readIntakeFile(deps: AppDeps, admin: SessionUser, intakeId: string, fileId: string) {
  requirePlatformAdmin(deps.db, admin);
  const row = one<{ filename: string; content_type: string; data: Uint8Array; company_id: string }>(deps.db, `SELECT filename, content_type, data, company_id FROM intake_files WHERE id = ? AND intake_id = ?`, fileId, intakeId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "No such file.");
  auditRow(deps.db, { intakeId, companyId: row.company_id, actor: admin.id, action: "file_downloaded", detail: { fileId }, now: deps.now() });
  return { filename: row.filename, contentType: row.content_type, data: row.data };
}
