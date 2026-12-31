import { createRequire } from "node:module";
import { canSeeEveryDeal } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal } from "./access";
import { brokerageZone } from "./clock";
import { isDealStewardDemoCompany } from "./demo";

type WebPushModule = typeof import("web-push");
let webpushCache: WebPushModule | null = null;

/**
 * web-push is loaded only when a push is actually sent, so a problem loading it can never stop the
 * shared API (which SPL Field also uses) from starting. web-push 4 is an ES module; the API runs under
 * tsx (npm start), and Node 22.12+ can require() ES modules. Depending on the loader the functions sit
 * on the namespace or on .default.
 */
function loadWebPush(): WebPushModule {
  if (!webpushCache) {
    const mod = createRequire(import.meta.url)("web-push") as WebPushModule & { default?: WebPushModule };
    webpushCache = mod.default ?? mod;
  }
  return webpushCache;
}

/**
 * Installable DealSteward app: web push for new seller leads, per-agent alert settings,
 * and the phone lead inbox with speed-to-lead timing. Everything is behind DEALSTEWARD_PWA=1.
 */

export function isPwaEnabled(): boolean {
  return process.env.DEALSTEWARD_PWA === "1";
}

export function assertPwaEnabled(): void {
  if (!isPwaEnabled()) throw new ApiError(404, "NOT_FOUND", "Not found.");
}

type VapidConfig = { publicKey: string; privateKey: string; subject: string };

export function vapidConfig(): VapidConfig | null {
  const publicKey = process.env.DEALSTEWARD_VAPID_PUBLIC_KEY?.trim() ?? "";
  const privateKey = process.env.DEALSTEWARD_VAPID_PRIVATE_KEY?.trim() ?? "";
  const subject = process.env.DEALSTEWARD_VAPID_SUBJECT?.trim() || "mailto:admin@serviceprolink.io";
  if (!publicKey || !privateKey) return null;
  if (!/^(mailto:|https:\/\/)/.test(subject)) return null;
  return { publicKey, privateKey, subject };
}

export type PushTarget = { endpoint: string; keys: { p256dh: string; auth: string } };
export type PushPayload = { title: string; body: string; url: string; tag: string; dealId: string };
export type PushSender = (target: PushTarget, payload: PushPayload, vapid: VapidConfig) => Promise<{ statusCode: number }>;

const defaultSender: PushSender = async (target, payload, vapid) => {
  const webpush = loadWebPush();
  const result = await webpush.sendNotification(target, JSON.stringify(payload), {
    vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
    TTL: 60 * 60 * 6,
    urgency: "high",
    timeout: 10_000,
  });
  return { statusCode: result.statusCode };
};

/** Hard deadline for one push request, on top of web-push's idle timeout. */
const PUSH_DEADLINE_MS = 15_000;

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error("push timeout"), { statusCode: 0 })), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

// Only the browsers' own push services may receive pushes from this server.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.push\.apple\.com$/, /^[a-z0-9.-]+\.notify\.windows\.com$/];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || (url.port && url.port !== "443") || url.username || url.password) return false;
    if (endpoint.length > 1000) return false;
    // Local previews and tests may point at a local fake push service.
    if (process.env.NODE_ENV !== "production" && process.env.DEALSTEWARD_PUSH_ALLOW_TEST_HOSTS === "1" && /(^|\.)example\.test$/.test(url.hostname)) return true;
    return PUSH_HOSTS.some((pattern) => pattern.test(url.hostname));
  } catch {
    return false;
  }
}

const MAX_DEVICES_PER_AGENT = 10;
const TEST_WINDOW_MS = 60_000;
const TEST_MAX_PER_WINDOW = 5;
const testBuckets = new Map<string, { count: number; resetAt: number }>();

function limitTestPush(userId: string, nowMs: number): void {
  const bucket = testBuckets.get(userId);
  if (!bucket || bucket.resetAt <= nowMs) {
    testBuckets.set(userId, { count: 1, resetAt: nowMs + TEST_WINDOW_MS });
    return;
  }
  bucket.count += 1;
  if (bucket.count > TEST_MAX_PER_WINDOW) throw new ApiError(429, "RATE_LIMITED", "Too many test alerts. Please wait a minute.");
}

let sender: PushSender = defaultSender;

/** Tests swap in a fake sender so nothing leaves the machine. */
export function setPushSenderForTests(next: PushSender | null): void {
  sender = next ?? defaultSender;
}

// ---------------------------------------------------------------------------
// After-commit scheduling
// ---------------------------------------------------------------------------

const pending = new Set<Promise<void>>();

function dbOpen(db: DB): boolean {
  try {
    db.prepare("SELECT 1").get();
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs `job` once no save transaction is open on this connection. Seller Readiness and the
 * Military Move Planner save inside tx(); the five seller modules save without one. Either way
 * the push goes out only after the lead is committed, and never for a rolled-back lead.
 */
function afterCommit(db: DB, job: () => Promise<void>): void {
  const task = new Promise<void>((resolve) => {
    const attempt = (tries: number) => {
      setImmediate(() => {
        if (!dbOpen(db)) return resolve();
        if (db.isTransaction) {
          if (tries < 600) return attempt(tries + 1);
          return resolve();
        }
        job().then(() => undefined, () => undefined).finally(resolve);
      });
    };
    attempt(0);
  });
  pending.add(task);
  void task.finally(() => pending.delete(task));
}

/** Waits for queued lead alerts. Used by tests and harmless elsewhere. */
export async function flushSellerLeadPushes(): Promise<void> {
  while (pending.size > 0) await Promise.all([...pending]);
}

/**
 * Cash Offer, Prep Planner and Farm QR create a new deal on every resubmit. Skip the alert when the
 * same agent already got a lead from the same tool for the same address and contact in the last 24 hours
 * and that earlier lead's alert was sent or is still queued. If the earlier alert was skipped (quiet
 * hours, alerts off) or failed, the resubmit still alerts.
 */
export function isRepeatSellerModuleLead(deps: AppDeps, lead: SellerLeadCreated): boolean {
  try {
    const deal = one<{ property_address: string; created_at: string }>(deps.db, `SELECT property_address, created_at FROM deals WHERE id = ? AND company_id = ?`, lead.dealId, lead.companyId);
    if (!deal) return false;
    const party = one<{ phone: string | null; email: string | null }>(deps.db, `SELECT phone, email FROM deal_parties WHERE company_id = ? AND deal_id = ? ORDER BY rowid LIMIT 1`, lead.companyId, lead.dealId);
    const phone = party?.phone ?? "";
    const email = (party?.email ?? "").toLowerCase();
    if (!phone && !email) return false;
    const since = new Date(Date.parse(deal.created_at) - 24 * 60 * 60 * 1000).toISOString();
    const earlier = many<{ id: string }>(
        deps.db,
        `SELECT DISTINCT d.id FROM deals d JOIN deal_parties p ON p.deal_id = d.id AND p.company_id = d.company_id
         WHERE d.company_id = ? AND d.agent_id = ? AND d.id != ? AND d.lead_source = ? AND d.created_at >= ? AND d.created_at <= ?
           AND lower(d.property_address) = lower(?)
           AND ((? != '' AND p.phone = ?) OR (? != '' AND lower(COALESCE(p.email, '')) = ?))
         ORDER BY d.created_at DESC`,
        lead.companyId,
        lead.agentId,
        lead.dealId,
        lead.source,
        since,
        deal.created_at,
        deal.property_address,
        phone,
        phone,
        email,
        email,
      );
    // Suppress only when an earlier matching lead's alert was sent, or is queued and about to be sent.
    return earlier.some(
      (row) =>
        queuedAlerts.has(row.id) ||
        Boolean(one(deps.db, `SELECT 1 AS ok FROM dealsteward_push_deliveries WHERE deal_id = ? AND company_id = ? AND status = 'sent' LIMIT 1`, row.id, lead.companyId)),
    );
  } catch {
    return false;
  }
}

export type SellerLeadCreated = { dealId: string; companyId: string; agentId: string; source: string };

/**
 * Call right after a seller tool creates a NEW seller lead (not for a repeat/duplicate send).
 * Does nothing unless DEALSTEWARD_PWA=1, and never throws into the lead-saving request.
 */
/** Leads whose alert is queued but not delivered yet, so a quick resubmit does not alert twice. */
const queuedAlerts = new Set<string>();

export function notifySellerLeadCreated(deps: AppDeps, lead: SellerLeadCreated): void {
  try {
    if (!isPwaEnabled()) return;
    if (!lead.dealId || !lead.agentId) return;
    queuedAlerts.add(lead.dealId);
    afterCommit(deps.db, () =>
      deliverSellerLeadPush(deps, lead)
        .then(() => undefined)
        .finally(() => queuedAlerts.delete(lead.dealId)),
    );
  } catch {
    /* alerts must never break lead capture */
  }
}

// ---------------------------------------------------------------------------
// Settings and quiet hours
// ---------------------------------------------------------------------------

type SettingsRow = { enabled: number; quiet_hours_enabled: number; quiet_start: string; quiet_end: string };

export type PushSettings = {
  enabled: boolean;
  quietHoursEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  timeZone: string;
};

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function settingsRow(db: DB, companyId: string, userId: string): SettingsRow {
  return (
    one<SettingsRow>(db, `SELECT enabled, quiet_hours_enabled, quiet_start, quiet_end FROM dealsteward_push_settings WHERE company_id = ? AND user_id = ?`, companyId, userId) ?? {
      enabled: 1,
      quiet_hours_enabled: 0,
      quiet_start: "21:00",
      quiet_end: "07:00",
    }
  );
}

export function getPushSettings(deps: AppDeps, user: SessionUser) {
  assertPwaEnabled();
  const row = settingsRow(deps.db, user.companyId, user.id);
  const devices = one<{ n: number }>(deps.db, `SELECT COUNT(*) AS n FROM dealsteward_push_subscriptions WHERE company_id = ? AND user_id = ?`, user.companyId, user.id)?.n ?? 0;
  const vapid = vapidConfig();
  return {
    settings: {
      enabled: row.enabled === 1,
      quietHoursEnabled: row.quiet_hours_enabled === 1,
      quietStart: row.quiet_start,
      quietEnd: row.quiet_end,
      timeZone: brokerageZone(deps.db, user.companyId, user.id),
    } satisfies PushSettings,
    devices,
    pushConfigured: Boolean(vapid),
    vapidPublicKey: vapid?.publicKey ?? null,
  };
}

export function updatePushSettings(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  assertPwaEnabled();
  const current = settingsRow(deps.db, user.companyId, user.id);
  const bool = (value: unknown, fallback: number, label: string): number => {
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") throw new ApiError(400, "BAD_REQUEST", `${label} must be true or false.`);
    return value ? 1 : 0;
  };
  const time = (value: unknown, fallback: string, label: string): string => {
    if (value === undefined) return fallback;
    if (typeof value !== "string" || !HHMM.test(value)) throw new ApiError(400, "BAD_REQUEST", `${label} must be a time like 21:00.`);
    return value;
  };
  const enabled = bool(body.enabled, current.enabled, "Lead alerts");
  const quiet = bool(body.quietHoursEnabled, current.quiet_hours_enabled, "Quiet hours");
  const start = time(body.quietStart, current.quiet_start, "Quiet hours start");
  const end = time(body.quietEnd, current.quiet_end, "Quiet hours end");
  if (quiet && start === end) throw new ApiError(400, "BAD_REQUEST", "Quiet hours start and end must be different.");
  run(
    deps.db,
    `INSERT INTO dealsteward_push_settings (company_id, user_id, enabled, quiet_hours_enabled, quiet_start, quiet_end, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(company_id, user_id) DO UPDATE SET enabled = excluded.enabled, quiet_hours_enabled = excluded.quiet_hours_enabled,
       quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, updated_at = excluded.updated_at`,
    user.companyId,
    user.id,
    enabled,
    quiet,
    start,
    end,
    deps.now().toISOString(),
  );
  return getPushSettings(deps, user);
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function localMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return hour * 60 + minute;
}

/** Quiet window may cross midnight (21:00 to 07:00). Start is inclusive, end exclusive. */
export function inQuietHours(nowMinutes: number, start: string, end: string): boolean {
  const s = minutesOf(start);
  const e = minutesOf(end);
  if (s === e) return false;
  return s < e ? nowMinutes >= s && nowMinutes < e : nowMinutes >= s || nowMinutes < e;
}

// ---------------------------------------------------------------------------
// Subscriptions
// ---------------------------------------------------------------------------

function text(value: unknown, max = 500): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

export function subscribePush(deps: AppDeps, user: SessionUser, body: Record<string, unknown>, userAgent = "") {
  assertPwaEnabled();
  if (isDealStewardDemoCompany(user.companyId)) throw new ApiError(403, "DEMO_NOT_ALLOWED", "Lead alerts are not available in the sample brokerage.");
  const sub = (body.subscription && typeof body.subscription === "object" ? body.subscription : body) as Record<string, unknown>;
  const endpoint = text(sub.endpoint, 1200);
  const keys = (sub.keys && typeof sub.keys === "object" ? sub.keys : {}) as Record<string, unknown>;
  const p256dh = text(keys.p256dh, 200);
  const auth = text(keys.auth, 100);
  if (!isAllowedPushEndpoint(endpoint)) throw new ApiError(400, "BAD_REQUEST", "That push subscription is not from a supported browser push service.");
  if (!p256dh || !auth || !B64URL.test(p256dh) || !B64URL.test(auth)) throw new ApiError(400, "BAD_REQUEST", "That push subscription is missing its keys.");
  const stamp = deps.now().toISOString();
  const existing = one<{ user_id: string; company_id: string }>(deps.db, `SELECT user_id, company_id FROM dealsteward_push_subscriptions WHERE endpoint = ?`, endpoint);
  const mine = existing && existing.user_id === user.id && existing.company_id === user.companyId;
  if (!mine) {
    const count = one<{ n: number }>(deps.db, `SELECT COUNT(*) AS n FROM dealsteward_push_subscriptions WHERE company_id = ? AND user_id = ?`, user.companyId, user.id)?.n ?? 0;
    if (count >= MAX_DEVICES_PER_AGENT) throw new ApiError(409, "TOO_MANY_DEVICES", `You can get lead alerts on up to ${MAX_DEVICES_PER_AGENT} devices. Turn alerts off on one first.`);
  }
  // One browser endpoint belongs to one signed-in agent. If another agent signs in on the same
  // phone, the subscription moves to them so the previous agent stops getting alerts there.
  run(
    deps.db,
    `INSERT INTO dealsteward_push_subscriptions (id, company_id, user_id, endpoint, p256dh, auth, user_agent, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET company_id = excluded.company_id, user_id = excluded.user_id, p256dh = excluded.p256dh,
       auth = excluded.auth, user_agent = excluded.user_agent, updated_at = excluded.updated_at,
       failure_count = CASE
         WHEN dealsteward_push_subscriptions.user_id = excluded.user_id
          AND dealsteward_push_subscriptions.company_id = excluded.company_id
          AND dealsteward_push_subscriptions.p256dh = excluded.p256dh
          AND dealsteward_push_subscriptions.auth = excluded.auth
         THEN dealsteward_push_subscriptions.failure_count
         ELSE 0
       END`,
    id("dpush"),
    user.companyId,
    user.id,
    endpoint,
    p256dh,
    auth,
    userAgent.slice(0, 300) || null,
    stamp,
    stamp,
  );
  return { subscribed: true, ...getPushSettings(deps, user) };
}

export function unsubscribePush(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  assertPwaEnabled();
  const endpoint = text(body.endpoint, 1200);
  if (endpoint) {
    run(deps.db, `DELETE FROM dealsteward_push_subscriptions WHERE endpoint = ? AND company_id = ? AND user_id = ?`, endpoint, user.companyId, user.id);
  } else if (body.all === true) {
    run(deps.db, `DELETE FROM dealsteward_push_subscriptions WHERE company_id = ? AND user_id = ?`, user.companyId, user.id);
  } else {
    throw new ApiError(400, "BAD_REQUEST", "Send the device endpoint, or all: true to turn off every device.");
  }
  return { subscribed: false, ...getPushSettings(deps, user) };
}

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

type SubRow = { id: string; endpoint: string; p256dh: string; auth: string };

function leadName(db: DB, companyId: string, dealId: string): string {
  return one<{ name: string }>(db, `SELECT name FROM deal_parties WHERE company_id = ? AND deal_id = ? ORDER BY rowid LIMIT 1`, companyId, dealId)?.name?.trim() || "New lead";
}

function logDelivery(deps: AppDeps, lead: SellerLeadCreated, userId: string, status: string, detail: string | null = null): void {
  run(
    deps.db,
    `INSERT INTO dealsteward_push_deliveries (id, company_id, user_id, deal_id, source, status, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id("dpdl"),
    lead.companyId,
    userId,
    lead.dealId,
    lead.source,
    status,
    detail,
    deps.now().toISOString(),
  );
}

export async function deliverSellerLeadPush(deps: AppDeps, lead: SellerLeadCreated): Promise<{ status: string; sent: number }> {
  if (!isPwaEnabled()) return { status: "off", sent: 0 };
  // Rolled back or removed before we got here: nothing to announce.
  const deal = one<{ agent_id: string }>(deps.db, `SELECT agent_id FROM deals WHERE id = ? AND company_id = ?`, lead.dealId, lead.companyId);
  if (!deal) return { status: "missing", sent: 0 };
  const userId = deal.agent_id || lead.agentId;
  const settings = settingsRow(deps.db, lead.companyId, userId);
  if (settings.enabled !== 1) {
    logDelivery(deps, lead, userId, "skipped_disabled");
    return { status: "skipped_disabled", sent: 0 };
  }
  if (settings.quiet_hours_enabled === 1) {
    const zone = brokerageZone(deps.db, lead.companyId, userId);
    if (inQuietHours(localMinutes(deps.now(), zone), settings.quiet_start, settings.quiet_end)) {
      logDelivery(deps, lead, userId, "skipped_quiet_hours");
      return { status: "skipped_quiet_hours", sent: 0 };
    }
  }
  const subs = many<SubRow>(deps.db, `SELECT id, endpoint, p256dh, auth FROM dealsteward_push_subscriptions WHERE company_id = ? AND user_id = ?`, lead.companyId, userId);
  if (subs.length === 0) {
    logDelivery(deps, lead, userId, "no_devices");
    return { status: "no_devices", sent: 0 };
  }
  const vapid = vapidConfig();
  if (!vapid) {
    logDelivery(deps, lead, userId, "not_configured");
    return { status: "not_configured", sent: 0 };
  }
  const name = leadName(deps.db, lead.companyId, lead.dealId);
  const payload: PushPayload = {
    title: `New seller lead: ${name}`,
    body: `From the ${lead.source}. Tap to call or text.`,
    url: `/m/leads/${encodeURIComponent(lead.dealId)}`,
    tag: `seller-lead-${lead.dealId}`,
    dealId: lead.dealId,
  };
  let sent = 0;
  for (const sub of subs) {
    try {
      if (!isAllowedPushEndpoint(sub.endpoint)) {
        run(deps.db, `DELETE FROM dealsteward_push_subscriptions WHERE id = ? AND company_id = ?`, sub.id, lead.companyId);
        logDelivery(deps, lead, userId, "blocked_endpoint");
        continue;
      }
      const result = await withDeadline(sender({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, vapid), PUSH_DEADLINE_MS);
      sent += 1;
      run(deps.db, `UPDATE dealsteward_push_subscriptions SET last_success_at = ?, failure_count = 0 WHERE id = ? AND company_id = ?`, deps.now().toISOString(), sub.id, lead.companyId);
      logDelivery(deps, lead, userId, "sent", String(result.statusCode));
    } catch (error) {
      const statusCode = (error as { statusCode?: number }).statusCode ?? 0;
      if (statusCode === 404 || statusCode === 410) {
        run(deps.db, `DELETE FROM dealsteward_push_subscriptions WHERE id = ? AND company_id = ?`, sub.id, lead.companyId);
        logDelivery(deps, lead, userId, "gone", String(statusCode));
      } else {
        run(deps.db, `UPDATE dealsteward_push_subscriptions SET failure_count = failure_count + 1 WHERE id = ? AND company_id = ?`, sub.id, lead.companyId);
        // Drop devices that keep failing (for example after the VAPID keys change).
        run(deps.db, `DELETE FROM dealsteward_push_subscriptions WHERE id = ? AND failure_count >= 8 AND company_id = ?`, sub.id, lead.companyId);
        logDelivery(deps, lead, userId, "failed", String(statusCode || (error instanceof Error ? error.message.slice(0, 120) : "error")));
      }
    }
  }
  return { status: sent > 0 ? "sent" : "failed", sent };
}

/** Lets an agent send a test alert to their own devices from the settings screen. */
export async function sendTestPush(deps: AppDeps, user: SessionUser) {
  assertPwaEnabled();
  if (isDealStewardDemoCompany(user.companyId)) throw new ApiError(403, "DEMO_NOT_ALLOWED", "Lead alerts are not available in the sample brokerage.");
  limitTestPush(user.id, Date.now());
  const vapid = vapidConfig();
  if (!vapid) throw new ApiError(409, "PUSH_NOT_CONFIGURED", "Push alerts are not set up on the server yet.");
  const subs = many<SubRow>(deps.db, `SELECT id, endpoint, p256dh, auth FROM dealsteward_push_subscriptions WHERE company_id = ? AND user_id = ?`, user.companyId, user.id);
  if (subs.length === 0) throw new ApiError(409, "NO_DEVICES", "Turn on lead alerts on this phone first.");
  const payload: PushPayload = { title: "DealSteward test alert", body: "Lead alerts are working on this phone.", url: "/m/leads", tag: "dealsteward-test", dealId: "" };
  let sent = 0;
  for (const sub of subs) {
    try {
      if (!isAllowedPushEndpoint(sub.endpoint)) {
        run(deps.db, `DELETE FROM dealsteward_push_subscriptions WHERE id = ? AND company_id = ?`, sub.id, user.companyId);
        continue;
      }
      await withDeadline(sender({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, vapid), PUSH_DEADLINE_MS);
      sent += 1;
    } catch (error) {
      const statusCode = (error as { statusCode?: number }).statusCode ?? 0;
      if (statusCode === 404 || statusCode === 410) run(deps.db, `DELETE FROM dealsteward_push_subscriptions WHERE id = ? AND company_id = ?`, sub.id, user.companyId);
    }
  }
  return { sent, devices: subs.length };
}

// ---------------------------------------------------------------------------
// Mobile lead inbox and speed-to-lead
// ---------------------------------------------------------------------------

type LeadRow = {
  id: string;
  company_id: string;
  agent_id: string;
  side: string;
  stage: string;
  property_address: string;
  lead_source: string | null;
  created_at: string;
};

type PartyRow = { id: string; name: string; phone: string | null; email: string | null; sms_consent_status: string; sms_opted_out_at: string | null };

function leadParty(db: DB, companyId: string, dealId: string): PartyRow | null {
  return (
    one<PartyRow>(
      db,
      `SELECT id, name, phone, email, sms_consent_status, sms_opted_out_at FROM deal_parties
       WHERE company_id = ? AND deal_id = ? ORDER BY CASE WHEN role IN ('seller', 'buyer') THEN 0 ELSE 1 END, rowid LIMIT 1`,
      companyId,
      dealId,
    ) ?? null
  );
}

/** Opted out on this party, or the same phone replied STOP on any record in this brokerage. */
function phoneOptedOut(db: DB, companyId: string, party: PartyRow | null): boolean {
  if (!party) return false;
  if (party.sms_consent_status === "opted_out" || party.sms_opted_out_at) return true;
  if (!party.phone) return false;
  return Boolean(one(db, `SELECT id FROM deal_parties WHERE company_id = ? AND phone = ? AND (sms_consent_status = 'opted_out' OR sms_opted_out_at IS NOT NULL) LIMIT 1`, companyId, party.phone));
}

function digitsForLink(phone: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^\d+]/g, "");
  if (!digits) return null;
  if (digits.startsWith("+")) return digits;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return digits;
}

function presentLead(deps: AppDeps, row: LeadRow) {
  const companyId = row.company_id;
  const party = leadParty(deps.db, companyId, row.id);
  const contact = one<{ contacted_at: string; method: string; contacted_by: string }>(
    deps.db,
    `SELECT contacted_at, method, contacted_by FROM dealsteward_push_lead_contacts WHERE deal_id = ? AND company_id = ?`,
    row.id,
    companyId,
  );
  const created = Date.parse(row.created_at);
  const end = contact ? Date.parse(contact.contacted_at) : deps.now().getTime();
  const seconds = Number.isFinite(created) ? Math.max(0, Math.round((end - created) / 1000)) : null;
  const optedOut = phoneOptedOut(deps.db, companyId, party);
  const dial = digitsForLink(party?.phone ?? null);
  return {
    dealId: row.id,
    name: party?.name?.trim() || "New lead",
    phone: party?.phone ?? null,
    email: party?.email ?? null,
    address: row.property_address,
    side: row.side,
    stage: row.stage,
    source: row.lead_source,
    createdAt: row.created_at,
    contacted: Boolean(contact),
    contactedAt: contact?.contacted_at ?? null,
    contactMethod: contact?.method ?? null,
    speedToLeadSeconds: contact ? seconds : null,
    waitingSeconds: contact ? null : seconds,
    smsOptedOut: optedOut,
    smsConsent: party?.sms_consent_status ?? "unknown",
    callHref: dial ? `tel:${dial}` : null,
    textHref: dial && !optedOut ? `sms:${dial}` : null,
    partyId: party?.id ?? null,
  };
}

const LEAD_COLUMNS = "id, company_id, agent_id, side, stage, property_address, lead_source, created_at";

export function listMobileLeads(deps: AppDeps, user: SessionUser, filter = "all") {
  assertPwaEnabled();
  const scope = canSeeEveryDeal(user.role) ? { sql: "", params: [] as string[] } : { sql: " AND agent_id = ?", params: [user.id] };
  const rows = many<LeadRow>(
    deps.db,
    `SELECT ${LEAD_COLUMNS} FROM deals WHERE company_id = ? AND status = 'active' AND stage = 'lead'${scope.sql} ORDER BY created_at DESC LIMIT 300`,
    user.companyId,
    ...scope.params,
  );
  const all = rows.map((row) => presentLead(deps, row));
  let leads = all;
  if (filter === "new") leads = all.filter((lead) => !lead.contacted);
  if (filter === "contacted") leads = all.filter((lead) => lead.contacted);
  const contacted = all.filter((lead) => lead.speedToLeadSeconds !== null);
  const speeds = contacted.map((lead) => lead.speedToLeadSeconds as number).sort((a, b) => a - b);
  const median = speeds.length === 0 ? null : speeds.length % 2 ? speeds[(speeds.length - 1) / 2] : Math.round((speeds[speeds.length / 2 - 1] + speeds[speeds.length / 2]) / 2);
  return {
    leads,
    summary: {
      total: rows.length,
      waiting: rows.length - contacted.length,
      contacted: contacted.length,
      medianSpeedSeconds: median,
      withinFiveMinutes: speeds.filter((s) => s <= 300).length,
    },
  };
}

function loadLead(deps: AppDeps, user: SessionUser, dealId: string): LeadRow {
  assertDeal(deps.db, user, dealId);
  const row = one<LeadRow>(deps.db, `SELECT ${LEAD_COLUMNS} FROM deals WHERE id = ? AND company_id = ?`, dealId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  return row;
}

export function getMobileLead(deps: AppDeps, user: SessionUser, dealId: string) {
  assertPwaEnabled();
  return { lead: presentLead(deps, loadLead(deps, user, dealId)) };
}

const METHODS = new Set(["call", "text", "email", "manual"]);

/** Records the FIRST contact only, so speed-to-lead measures the first response. */
export function markLeadContacted(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  assertPwaEnabled();
  loadLead(deps, user, dealId);
  const method = typeof body.method === "string" && METHODS.has(body.method) ? body.method : "manual";
  run(
    deps.db,
    `INSERT OR IGNORE INTO dealsteward_push_lead_contacts (deal_id, company_id, contacted_at, contacted_by, method) VALUES (?, ?, ?, ?, ?)`,
    dealId,
    user.companyId,
    deps.now().toISOString(),
    user.id,
    method,
  );
  return getMobileLead(deps, user, dealId);
}

/** Undo a mistaken "contacted" tap. */
export function unmarkLeadContacted(deps: AppDeps, user: SessionUser, dealId: string) {
  assertPwaEnabled();
  loadLead(deps, user, dealId);
  run(deps.db, `DELETE FROM dealsteward_push_lead_contacts WHERE deal_id = ? AND company_id = ?`, dealId, user.companyId);
  return getMobileLead(deps, user, dealId);
}

export function pwaStatus() {
  const vapid = vapidConfig();
  return { enabled: isPwaEnabled(), pushConfigured: Boolean(vapid), vapidPublicKey: isPwaEnabled() ? vapid?.publicKey ?? null : null };
}
