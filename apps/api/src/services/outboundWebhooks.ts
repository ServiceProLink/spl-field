import { createHmac, randomBytes } from "node:crypto";
import dns from "node:dns";
import https from "node:https";
import { id, many, one, run, tx, type DB } from "../db";
import { isPublicDemoCompany } from "../publicDemoIds";
import { ApiError } from "./errors";
import { decryptSecret, encryptSecret } from "./ghlConnect";
import { assertPermission, presentEstimate } from "./office";
import { assertSafeWebhookTarget, blockedIp, WebhookUrlError, type HostResolver } from "./webhookSafety";
import type { AppDeps, SessionUser } from "./types";

type EstimateRow = Parameters<typeof presentEstimate>[1];

/**
 * Per-company OUTBOUND webhooks (Dec 12, 2026): a contractor points Zapier, Make, n8n or their own endpoint at a URL, and
 * we POST a signed JSON message when something happens in their account (new lead, estimate sent / approved, job
 * scheduled / completed, invoice paid).
 *
 * Rules this file keeps:
 *  - Delivery is fire-and-forget. emitWebhookEvent never throws, never waits for the network and never touches the request
 *    that caused the event. A dead endpoint only adds a line to that webhook's delivery log.
 *  - Every message is signed: X-SPL-Signature = "sha256=" + HMAC-SHA256(secret, timestamp + "." + body).
 *  - Target URLs go through the SSRF checks in webhookSafety.ts when saved, again before each send, and the real
 *    connection re-checks the address it connects to.
 *  - The public demo company never sends anything.
 *  - The signing secret is stored encrypted, shown in full only to owner / office staff, and never written to a log.
 */

export const WEBHOOK_EVENTS = ["lead.created", "estimate.sent", "estimate.approved", "job.scheduled", "job.completed", "invoice.paid"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
export const TEST_EVENT = "webhook.test";
export const EVENT_LABELS: Record<WebhookEvent, string> = {
  "lead.created": "New lead comes in",
  "estimate.sent": "Estimate is sent to a customer",
  "estimate.approved": "Estimate is approved",
  "job.scheduled": "Job gets a date and time (or is rescheduled)",
  "job.completed": "Job is completed",
  "invoice.paid": "Invoice is paid in full",
};
export const MAX_WEBHOOKS_PER_COMPANY = 10;
export const DELIVERIES_KEPT = 50;
const DELIVERY_TIMEOUT_MS = 8000;
const MAX_IN_FLIGHT = 40;

/* --------------------------------------------------------------- transport (replaceable in automated tests only) */

export type SendRequest = { url: URL; headers: Record<string, string>; body: string; timeoutMs: number; signal?: AbortSignal };
export type SendFn = (request: SendRequest) => Promise<{ status: number }>;

const dnsResolve: HostResolver = async (hostname) => (await dns.promises.lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

/** Real sender: HTTPS only, no redirects, and the connection itself refuses any private address (DNS-rebinding guard). */
export const httpsSend: SendFn = (request) =>
  new Promise((resolve, reject) => {
    if (request.url.protocol !== "https:") return reject(new Error("Only https:// addresses are allowed."));
    const guardedLookup = (hostname: string, options: dns.LookupOptions, callback: (...args: unknown[]) => void) => {
      dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
        if (error) return callback(error);
        const bad = addresses.find((entry) => blockedIp(entry.address));
        if (bad || !addresses.length) return callback(new Error("Blocked: that host name points at a private address."));
        if (options && (options as { all?: boolean }).all) return callback(null, addresses);
        callback(null, addresses[0]!.address, addresses[0]!.family);
      });
    };
    const req = https.request(
      request.url,
      { method: "POST", headers: { ...request.headers, "content-length": String(Buffer.byteLength(request.body)) }, timeout: request.timeoutMs, lookup: guardedLookup as never, signal: request.signal },
      (response) => {
        response.on("data", () => undefined);
        response.on("end", () => resolve({ status: response.statusCode ?? 0 }));
        response.on("error", reject);
        // We never read the answer, so stop early.
        response.destroy();
        resolve({ status: response.statusCode ?? 0 });
      },
    );
    req.on("timeout", () => req.destroy(new Error("Timed out waiting for your endpoint.")));
    req.on("error", reject);
    req.end(request.body);
  });

type Runtime = { send: SendFn; resolve: HostResolver; allowHttp: boolean; timeoutMs: number };
const productionRuntime = (): Runtime => ({ send: httpsSend, resolve: dnsResolve, allowHttp: false, timeoutMs: DELIVERY_TIMEOUT_MS });
let runtime: Runtime = productionRuntime();

/** Automated tests only (refuses to run anywhere else): swap the sender / DNS lookup / timeout, or allow http:// to a fake. */
export function setWebhookRuntimeForTests(partial: Partial<Runtime>): void {
  if (process.env.NODE_ENV !== "test") throw new Error("Webhook test hooks only work when NODE_ENV=test.");
  runtime = { ...runtime, ...partial };
}
export function resetWebhookRuntimeForTests(): void {
  runtime = productionRuntime();
}

/* --------------------------------------------------------------- rows */

type WebhookRow = { id: string; company_id: string; name: string; target_url: string; signing_secret: string; events_json: string; enabled: number; created_at: string; updated_at: string };
type DeliveryRow = { id: string; webhook_id: string; company_id: string; event: string; status_code: number | null; ok: number; duration_ms: number | null; error: string | null; created_at: string };

function parseEvents(json: string): string[] {
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function presentDelivery(row: DeliveryRow) {
  return { id: row.id, event: row.event, statusCode: row.status_code, ok: Boolean(row.ok), durationMs: row.duration_ms, error: row.error, createdAt: row.created_at };
}

function secretHint(row: WebhookRow): string {
  try {
    return "whsec_••••" + decryptSecret(row.signing_secret).slice(-4);
  } catch {
    return "whsec_••••";
  }
}

function presentWebhook(db: DB, row: WebhookRow) {
  const last = one<DeliveryRow>(db, "SELECT * FROM outbound_webhook_deliveries WHERE webhook_id = ? ORDER BY rowid DESC LIMIT 1", row.id);
  return {
    id: row.id,
    name: row.name,
    targetUrl: row.target_url,
    secretHint: secretHint(row),
    events: parseEvents(row.events_json),
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastDelivery: last ? presentDelivery(last) : null,
  };
}

function newSecret(): string {
  return "whsec_" + randomBytes(24).toString("hex");
}

/* --------------------------------------------------------------- management (Settings > Integrations) */

/** Owner and office staff with the company-settings switch. Crew gets 403. The public demo can't change anything. */
function assertAdmin(db: DB, user: SessionUser, mutating: boolean): void {
  if (user.role !== "owner" && user.role !== "dispatcher") throw new ApiError(403, "FORBIDDEN", "Only the owner or office staff can manage outbound webhooks.");
  assertPermission(user, db, "update_company");
  if (mutating && isPublicDemoCompany(user.companyId)) throw new ApiError(403, "PUBLIC_DEMO_LOCKED", "Outbound webhooks are turned off in the public demo. In your own account you connect Zapier, Make or n8n here.");
}

function loadWebhook(db: DB, user: SessionUser, webhookId: string): WebhookRow {
  const row = one<WebhookRow>(db, "SELECT * FROM outbound_webhooks WHERE id = ? AND company_id = ?", webhookId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Webhook not found.");
  return row;
}

function cleanName(value: unknown, fallback: string | null): string {
  const text = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : value === undefined ? (fallback ?? "") : "";
  if (!text) throw new ApiError(400, "BAD_NAME", "Give this webhook a name, like Zapier leads.");
  if (text.length > 60) throw new ApiError(400, "BAD_NAME", "The name is too long (60 characters max).");
  return text;
}

function cleanEvents(value: unknown): WebhookEvent[] {
  if (!Array.isArray(value)) throw new ApiError(400, "BAD_EVENTS", "Pick at least one event.");
  const picked = new Set<WebhookEvent>();
  for (const item of value) {
    if (!(WEBHOOK_EVENTS as readonly string[]).includes(String(item))) throw new ApiError(400, "BAD_EVENTS", "Unknown event: " + String(item).slice(0, 40));
    picked.add(String(item) as WebhookEvent);
  }
  if (!picked.size) throw new ApiError(400, "BAD_EVENTS", "Pick at least one event.");
  return WEBHOOK_EVENTS.filter((event) => picked.has(event));
}

async function cleanUrl(value: unknown): Promise<string> {
  try {
    const { url } = await assertSafeWebhookTarget(value, runtime.resolve, { allowHttp: runtime.allowHttp });
    return url.toString();
  } catch (error) {
    if (error instanceof WebhookUrlError) throw new ApiError(400, "BAD_URL", error.message);
    throw error;
  }
}

export function webhookCatalog() {
  return WEBHOOK_EVENTS.map((event) => ({ event, label: EVENT_LABELS[event] }));
}

export function listWebhooks(db: DB, user: SessionUser) {
  assertAdmin(db, user, false);
  const rows = many<WebhookRow>(db, "SELECT * FROM outbound_webhooks WHERE company_id = ? ORDER BY created_at, rowid", user.companyId);
  return { webhooks: rows.map((row) => presentWebhook(db, row)), events: webhookCatalog(), max: MAX_WEBHOOKS_PER_COMPANY };
}

export async function createWebhook(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  assertAdmin(deps.db, user, true);
  const count = one<{ n: number }>(deps.db, "SELECT count(*) AS n FROM outbound_webhooks WHERE company_id = ?", user.companyId)?.n ?? 0;
  if (count >= MAX_WEBHOOKS_PER_COMPANY) throw new ApiError(409, "TOO_MANY", "You can have up to " + MAX_WEBHOOKS_PER_COMPANY + " webhooks. Delete one you don't use first.");
  const name = cleanName(input.name, null);
  const events = cleanEvents(input.events);
  const targetUrl = await cleanUrl(input.targetUrl);
  const secret = newSecret();
  const now = deps.now().toISOString();
  const webhookId = id("owh");
  run(
    deps.db,
    "INSERT INTO outbound_webhooks (id, company_id, name, target_url, signing_secret, events_json, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    webhookId,
    user.companyId,
    name,
    targetUrl,
    encryptSecret(secret),
    JSON.stringify(events),
    input.enabled === false ? 0 : 1,
    now,
    now,
  );
  return { webhook: presentWebhook(deps.db, loadWebhook(deps.db, user, webhookId)), secret };
}

export async function updateWebhook(deps: AppDeps, user: SessionUser, webhookId: string, input: Record<string, unknown>) {
  assertAdmin(deps.db, user, true);
  const row = loadWebhook(deps.db, user, webhookId);
  const name = input.name === undefined ? row.name : cleanName(input.name, row.name);
  const events = input.events === undefined ? parseEvents(row.events_json) : cleanEvents(input.events);
  const targetUrl = input.targetUrl === undefined || input.targetUrl === row.target_url ? row.target_url : await cleanUrl(input.targetUrl);
  const enabled = input.enabled === undefined ? row.enabled : input.enabled ? 1 : 0;
  run(deps.db, "UPDATE outbound_webhooks SET name = ?, target_url = ?, events_json = ?, enabled = ?, updated_at = ? WHERE id = ? AND company_id = ?", name, targetUrl, JSON.stringify(events), enabled, deps.now().toISOString(), row.id, user.companyId);
  return { webhook: presentWebhook(deps.db, loadWebhook(deps.db, user, row.id)) };
}

export function rotateOutboundWebhookSecret(deps: AppDeps, user: SessionUser, webhookId: string) {
  assertAdmin(deps.db, user, true);
  const row = loadWebhook(deps.db, user, webhookId);
  const secret = newSecret();
  run(deps.db, "UPDATE outbound_webhooks SET signing_secret = ?, updated_at = ? WHERE id = ? AND company_id = ?", encryptSecret(secret), deps.now().toISOString(), row.id, user.companyId);
  return { webhook: presentWebhook(deps.db, loadWebhook(deps.db, user, row.id)), secret };
}

/** The full signing secret, for the Copy button. Same access as changing the webhook. */
export function revealWebhookSecret(db: DB, user: SessionUser, webhookId: string) {
  assertAdmin(db, user, false);
  const row = loadWebhook(db, user, webhookId);
  try {
    return { secret: decryptSecret(row.signing_secret) };
  } catch {
    throw new ApiError(500, "SECRET_UNREADABLE", "The saved secret can't be read. Rotate the secret to get a new one.");
  }
}

export function deleteWebhook(db: DB, user: SessionUser, webhookId: string) {
  assertAdmin(db, user, true);
  const row = loadWebhook(db, user, webhookId);
  tx(db, () => {
    run(db, "DELETE FROM outbound_webhook_deliveries WHERE webhook_id = ? AND company_id = ?", row.id, user.companyId);
    run(db, "DELETE FROM outbound_webhooks WHERE id = ? AND company_id = ?", row.id, user.companyId);
  });
  return { ok: true };
}

export function listWebhookDeliveries(db: DB, user: SessionUser, webhookId: string, limit = DELIVERIES_KEPT) {
  assertAdmin(db, user, false);
  const row = loadWebhook(db, user, webhookId);
  const rows = many<DeliveryRow>(db, "SELECT * FROM outbound_webhook_deliveries WHERE webhook_id = ? ORDER BY rowid DESC LIMIT ?", row.id, Math.max(1, Math.min(limit, DELIVERIES_KEPT)));
  return { deliveries: rows.map(presentDelivery) };
}

/** "Send test": one real signed webhook.test message, awaited so the screen can show what happened. Works while paused. */
export async function sendWebhookTest(deps: AppDeps, user: SessionUser, webhookId: string) {
  assertAdmin(deps.db, user, true);
  const row = loadWebhook(deps.db, user, webhookId);
  const company = one<{ name: string }>(deps.db, "SELECT name FROM companies WHERE id = ?", user.companyId);
  const delivery = await deliverOne(deps.db, row, TEST_EVENT, { message: "This is a test from ServiceProLink Field. Your webhook is connected.", webhookId: row.id, webhookName: row.name }, company?.name ?? "");
  return { delivery };
}

/* --------------------------------------------------------------- signing + delivery */

export function signWebhookBody(secret: string, timestamp: string, body: string): string {
  return "sha256=" + createHmac("sha256", secret).update(timestamp + "." + body).digest("hex");
}

function clip(text: string, max = 200): string {
  return text.replace(/\s+/g, " ").slice(0, max);
}

async function deliverOne(db: DB, row: WebhookRow, event: string, data: unknown, companyName: string): Promise<ReturnType<typeof presentDelivery>> {
  const deliveryId = id("owd");
  const started = Date.now();
  const createdAt = new Date(started).toISOString();
  let statusCode: number | null = null;
  let ok = false;
  let error: string | null = null;
  try {
    const secret = decryptSecret(row.signing_secret);
    const { url } = await assertSafeWebhookTarget(row.target_url, runtime.resolve, { allowHttp: runtime.allowHttp });
    const body = JSON.stringify({ id: deliveryId, event, createdAt, company: { id: row.company_id, name: companyName }, data });
    const timestamp = String(Math.floor(started / 1000));
    const headers = {
      "content-type": "application/json",
      "user-agent": "ServiceProLink-Webhooks/1.0",
      "x-spl-event": event,
      "x-spl-delivery-id": deliveryId,
      "x-spl-timestamp": timestamp,
      "x-spl-signature": signWebhookBody(secret, timestamp, body),
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new Error("Timed out after " + Math.round(runtime.timeoutMs / 1000) + " seconds."));
      }, runtime.timeoutMs);
    });
    try {
      const sending = runtime.send({ url, headers, body, timeoutMs: runtime.timeoutMs, signal: abort.signal });
      sending.catch(() => undefined);
      const result = await Promise.race([sending, timeout]);
      statusCode = result.status;
      ok = result.status >= 200 && result.status < 300;
      if (!ok) error = "Your endpoint answered HTTP " + result.status + ".";
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (caught) {
    error = clip(caught instanceof WebhookUrlError ? "Blocked: " + caught.message : caught instanceof Error ? caught.message : "The message couldn't be sent.");
    // Never let a secret or the full URL leak into the log line.
    error = error.split(row.target_url).join("[your url]");
  }
  const durationMs = Date.now() - started;
  try {
    run(db, "INSERT INTO outbound_webhook_deliveries (id, webhook_id, company_id, event, status_code, ok, duration_ms, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", deliveryId, row.id, row.company_id, event, statusCode, ok ? 1 : 0, durationMs, error, createdAt);
    run(db, "DELETE FROM outbound_webhook_deliveries WHERE webhook_id = ? AND rowid NOT IN (SELECT rowid FROM outbound_webhook_deliveries WHERE webhook_id = ? ORDER BY rowid DESC LIMIT ?)", row.id, row.id, DELIVERIES_KEPT);
  } catch {
    /* The webhook may have been deleted while the message was in flight. */
  }
  return { id: deliveryId, event, statusCode, ok, durationMs, error, createdAt };
}

/* --------------------------------------------------------------- events from the real handlers */

type EntityRef = { kind: "lead" | "estimate" | "job" | "invoice"; id: string; extra?: Record<string, unknown> };

const pending = new Set<Promise<void>>();
let inFlight = 0;

/** Waits for every queued webhook message to finish. Tests (and a graceful shutdown) use it; request handlers never do. */
export async function flushWebhookDeliveries(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}

function hasListener(db: DB, companyId: string, event: WebhookEvent): boolean {
  return many<{ events_json: string }>(db, "SELECT events_json FROM outbound_webhooks WHERE company_id = ? AND enabled = 1", companyId).some((row) => parseEvents(row.events_json).includes(event));
}

/**
 * Called from the real handlers AFTER the change is saved. Returns immediately: the lookup of the saved record, the
 * signing and the network call all happen on a later tick, and every error is swallowed. The public demo company never sends.
 */
export function emitWebhookEvent(db: DB, companyId: string, event: WebhookEvent, ref: EntityRef): void {
  try {
    if (!companyId || isPublicDemoCompany(companyId)) return;
    if (!hasListener(db, companyId, event)) return;
    const job = new Promise<void>((resolve) => setImmediate(resolve)).then(() => dispatchEvent(db, companyId, event, ref)).catch(() => undefined);
    pending.add(job);
    void job.finally(() => pending.delete(job));
  } catch {
    /* Webhooks must never break the request that caused the event. */
  }
}

async function dispatchEvent(db: DB, companyId: string, event: WebhookEvent, ref: EntityRef): Promise<void> {
  const hooks = many<WebhookRow>(db, "SELECT * FROM outbound_webhooks WHERE company_id = ? AND enabled = 1 ORDER BY created_at, rowid", companyId).filter((row) => parseEvents(row.events_json).includes(event));
  if (!hooks.length) return;
  const data = buildPayload(db, companyId, event, ref);
  // The record is gone (the change was rolled back or deleted): nothing happened, so nothing is sent.
  if (!data) return;
  const company = one<{ name: string }>(db, "SELECT name FROM companies WHERE id = ?", companyId);
  await Promise.all(
    hooks.map(async (row) => {
      if (inFlight >= MAX_IN_FLIGHT) {
        try {
          run(db, "INSERT INTO outbound_webhook_deliveries (id, webhook_id, company_id, event, status_code, ok, duration_ms, error, created_at) VALUES (?, ?, ?, ?, NULL, 0, 0, ?, ?)", id("owd"), row.id, companyId, event, "Skipped: too many messages were waiting.", new Date().toISOString());
        } catch {
          /* ignore */
        }
        return;
      }
      inFlight += 1;
      try {
        await deliverOne(db, row, event, data, company?.name ?? "");
      } catch {
        /* deliverOne already records its own failures */
      } finally {
        inFlight -= 1;
      }
    }),
  );
}

type PersonRow = { first_name: string; last_name: string; phone: string | null; email: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null };
const person = (row: PersonRow | undefined | null) =>
  row ? { firstName: row.first_name, lastName: row.last_name, phone: row.phone, email: row.email, address1: row.address1, city: row.city, state: row.state, postalCode: row.postal_code } : null;
const CUSTOMER_COLUMNS = "c.first_name, c.last_name, c.phone, c.email, c.address1, c.city, c.state, c.postal_code";

/** The data a receiver gets. Customer contact details are included (it is the contractor's own data going to their own tool); costs, margins, private notes and customer-facing links are not. */
function buildPayload(db: DB, companyId: string, event: WebhookEvent, ref: EntityRef): Record<string, unknown> | null {
  if (ref.kind === "lead") {
    const row = one<Record<string, string | number | null>>(db, "SELECT * FROM leads WHERE id = ? AND company_id = ?", ref.id, companyId);
    if (!row) return null;
    return {
      lead: {
        id: row.id,
        number: row.number,
        firstName: row.first_name,
        lastName: row.last_name,
        phone: row.phone,
        email: row.email,
        address1: row.address1,
        city: row.city,
        state: row.state,
        postalCode: row.postal_code,
        source: row.source,
        serviceType: row.service_type ?? null,
        notes: row.notes,
        status: row.status,
        createdAt: row.created_at,
      },
    };
  }
  if (ref.kind === "estimate") {
    const row = one<EstimateRow>(db, "SELECT * FROM estimates WHERE id = ? AND company_id = ?", ref.id, companyId);
    if (!row) return null;
    // presentEstimate does the real pricing; only these fields leave (no costs, profit, private notes or customer links).
    const estimate = presentEstimate(db, row);
    return {
      estimate: {
        id: estimate.id,
        number: estimate.number,
        status: estimate.status,
        total: estimate.total,
        depositAmount: estimate.depositAmount,
        summary: estimate.summary,
        jobType: estimate.jobTypeLabel,
        leadSource: estimate.leadSource,
        sentAt: (row as { sent_at?: string | null }).sent_at ?? null,
        approvedAt: estimate.approval?.signedAt ?? null,
        approvedBy: estimate.approval?.signerName || null,
        jobId: estimate.jobId,
        createdAt: estimate.createdAt,
        customer: estimate.customer ? { firstName: estimate.customer.firstName, lastName: estimate.customer.lastName, phone: estimate.customer.phone, email: estimate.customer.email, address1: estimate.customer.address1, city: estimate.customer.city, state: estimate.customer.state, postalCode: estimate.customer.postalCode } : null,
      },
    };
  }
  if (ref.kind === "job") {
    const row = one<Record<string, string | number | null>>(db, "SELECT j.*, " + CUSTOMER_COLUMNS + " FROM jobs j LEFT JOIN customers c ON c.id = j.customer_id WHERE j.id = ? AND j.company_id = ?", ref.id, companyId);
    if (!row) return null;
    return {
      job: {
        id: row.id,
        number: row.number,
        title: row.title,
        status: row.status,
        serviceType: row.service_type ?? null,
        leadSource: row.lead_source ?? null,
        amount: row.monetary_value,
        scheduledStart: row.scheduled_start,
        scheduledEnd: row.scheduled_end,
        completedAt: row.completed_at,
        address1: row.address1,
        city: row.city,
        state: row.state,
        postalCode: row.postal_code,
        customer: person(row as unknown as PersonRow),
      },
      ...(ref.extra ?? {}),
    };
  }
  const row = one<Record<string, string | number | null>>(db, "SELECT i.*, " + CUSTOMER_COLUMNS + " FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id WHERE i.id = ? AND i.company_id = ?", ref.id, companyId);
  if (!row) return null;
  return {
    invoice: {
      id: row.id,
      number: row.number,
      title: row.title,
      total: row.total,
      jobId: row.job_id,
      estimateId: row.estimate_id,
      paidAt: ref.extra?.paidAt ?? null,
      customer: person(row as unknown as PersonRow),
    },
  };
}
