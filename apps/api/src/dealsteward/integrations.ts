import { createHash, createHmac, randomBytes } from "node:crypto";
import dns from "node:dns";
import { contactFollowUp, DEAL_SIDES, normalizePhone, type DealSide } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { decryptSecret, encryptSecret } from "../services/ghlConnect";
import { ApiError } from "../services/errors";
import { loadUser } from "../services/access";
import { assertSafeWebhookTarget, type HostResolver, WebhookUrlError } from "../services/webhookSafety";
import type { AppDeps, SessionUser } from "../services/types";
import { officeOnly } from "./access";
import { scoreAndDraftLead } from "./aiFeatures";
import { isDealStewardDemoCompany } from "./demo";

export const DEALSTEWARD_WEBHOOK_EVENTS = [
  "deal.created",
  "deal.stage_changed",
  "contract.approved",
  "signature.completed",
  "listing_pack.approved",
  "document.reviewed",
  "showing.feedback_logged",
] as const;
export type DealStewardWebhookEvent = (typeof DEALSTEWARD_WEBHOOK_EVENTS)[number];

type SendCall = { url: string; body: string; headers: Record<string, string> };
type TestHooks = { resolve?: HostResolver; send?: (call: SendCall) => Promise<{ status: number }> };
let testHooks: TestHooks = {};

/** Tests only. Does not change the contractor webhook sender. */
export function setDealStewardWebhookTestHooks(hooks: TestHooks): void {
  if (process.env.NODE_ENV !== "test") throw new Error("DealSteward webhook test hooks only work when NODE_ENV=test.");
  testHooks = hooks;
}
export function resetDealStewardWebhookTestHooks(): void {
  testHooks = {};
}

const pending = new Set<Promise<void>>();

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function hashKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const dnsResolve: HostResolver = async (hostname) => (await dns.promises.lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

async function checkTarget(raw: unknown): Promise<string> {
  try {
    const { url } = await assertSafeWebhookTarget(raw, testHooks.resolve ?? dnsResolve, { allowHttp: false });
    return url.toString();
  } catch (error) {
    if (error instanceof WebhookUrlError) throw new ApiError(400, "BAD_URL", error.message);
    throw error;
  }
}

export function userFromDealStewardApiKey(db: DB, token: string): SessionUser | null {
  if (!token.startsWith("ds_")) return null;
  const row = one<{ created_by: string; revoked_at: string | null }>(db, `SELECT created_by, revoked_at FROM dealsteward_api_keys WHERE key_hash = ?`, hashKey(token));
  if (!row || row.revoked_at) return null;
  return loadUser(db, row.created_by);
}

export function listApiKeys(deps: AppDeps, user: SessionUser) {
  officeOnly(user);
  const rows = many<{ id: string; label: string; key_prefix: string; created_at: string; revoked_at: string | null }>(
    deps.db,
    `SELECT id, label, key_prefix, created_at, revoked_at FROM dealsteward_api_keys WHERE company_id = ? ORDER BY created_at DESC`,
    user.companyId,
  );
  return {
    inboundUrl: "/dealsteward/webhooks/inbound/lead",
    keys: rows.map((row) => ({ id: row.id, label: row.label, prefix: row.key_prefix, createdAt: row.created_at, revokedAt: row.revoked_at })),
  };
}

export function createApiKey(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  officeOnly(user);
  const label = text(body.label);
  if (!label) throw new ApiError(400, "BAD_REQUEST", "Give the API key a label, like Zapier.");
  const secret = `ds_${randomBytes(24).toString("hex")}`;
  const keyId = id("dkey");
  run(
    deps.db,
    `INSERT INTO dealsteward_api_keys (id, company_id, label, key_prefix, key_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    keyId,
    user.companyId,
    label.slice(0, 60),
    secret.slice(0, 11),
    hashKey(secret),
    user.id,
    deps.now().toISOString(),
  );
  return { id: keyId, label, prefix: secret.slice(0, 11), apiKey: secret };
}

export function revokeApiKey(deps: AppDeps, user: SessionUser, keyId: string) {
  officeOnly(user);
  const row = one(deps.db, `SELECT id FROM dealsteward_api_keys WHERE id = ? AND company_id = ?`, keyId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "API key not found.");
  run(deps.db, `UPDATE dealsteward_api_keys SET revoked_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), keyId, user.companyId);
  return { revoked: true };
}

function cleanEvents(value: unknown): DealStewardWebhookEvent[] {
  if (!Array.isArray(value) || value.length === 0) throw new ApiError(400, "BAD_EVENTS", "Pick at least one event.");
  const picked: DealStewardWebhookEvent[] = [];
  for (const item of value) {
    if (!(DEALSTEWARD_WEBHOOK_EVENTS as readonly string[]).includes(String(item))) throw new ApiError(400, "BAD_EVENTS", "Unknown event.");
    picked.push(String(item) as DealStewardWebhookEvent);
  }
  return picked;
}

export async function listWebhooks(deps: AppDeps, user: SessionUser) {
  officeOnly(user);
  const rows = many<{ id: string; label: string; target_url: string; events_json: string; enabled: number; created_at: string }>(
    deps.db,
    `SELECT id, label, target_url, events_json, enabled, created_at FROM dealsteward_webhooks WHERE company_id = ? ORDER BY created_at DESC`,
    user.companyId,
  );
  return {
    events: DEALSTEWARD_WEBHOOK_EVENTS,
    webhooks: rows.map((row) => ({
      id: row.id,
      label: row.label,
      targetUrl: row.target_url,
      events: JSON.parse(row.events_json) as string[],
      enabled: row.enabled === 1,
      createdAt: row.created_at,
    })),
  };
}

export async function createWebhook(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  officeOnly(user);
  const label = text(body.label);
  if (!label) throw new ApiError(400, "BAD_REQUEST", "Give the webhook a label.");
  const target = await checkTarget(body.targetUrl);
  const events = cleanEvents(body.events);
  const secret = `whsec_${randomBytes(24).toString("hex")}`;
  const webhookId = id("dwh");
  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO dealsteward_webhooks (id, company_id, label, target_url, signing_secret, events_json, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    webhookId,
    user.companyId,
    label.slice(0, 60),
    target,
    encryptSecret(secret),
    JSON.stringify(events),
    now,
    now,
  );
  return { id: webhookId, label, targetUrl: target, events, signingSecret: secret };
}

export function listDeliveries(deps: AppDeps, user: SessionUser, webhookId: string) {
  officeOnly(user);
  const hook = one(deps.db, `SELECT id FROM dealsteward_webhooks WHERE id = ? AND company_id = ?`, webhookId, user.companyId);
  if (!hook) throw new ApiError(404, "NOT_FOUND", "Webhook not found.");
  const rows = many<{ id: string; event: string; status_code: number | null; ok: number; error: string | null; created_at: string }>(
    deps.db,
    `SELECT id, event, status_code, ok, error, created_at FROM dealsteward_webhook_deliveries WHERE webhook_id = ? AND company_id = ? ORDER BY created_at DESC LIMIT 50`,
    webhookId,
    user.companyId,
  );
  return { deliveries: rows.map((row) => ({ id: row.id, event: row.event, statusCode: row.status_code, ok: row.ok === 1, error: row.error, createdAt: row.created_at })) };
}

async function postOne(db: DB, companyId: string, hook: { id: string; target_url: string; signing_secret: string }, event: string, data: unknown, nowIso: string) {
  const deliveryId = id("dely");
  const record = data && typeof data === "object" && !Array.isArray(data) ? { ...(data as Record<string, unknown>) } : { value: data };
  const payload = JSON.stringify({ id: deliveryId, source: "dealsteward", event, createdAt: nowIso, data: { ...record, brokerageId: companyId } });
  if (isDealStewardDemoCompany(companyId)) {
    run(
      db,
      `INSERT INTO dealsteward_webhook_deliveries (id, company_id, webhook_id, event, status_code, ok, error, created_at) VALUES (?, ?, ?, ?, NULL, 0, ?, ?)`,
      deliveryId,
      companyId,
      hook.id,
      event,
      "Sample brokerage does not call outside webhooks.",
      nowIso,
    );
    return;
  }
  const timestamp = String(Math.floor(Date.parse(nowIso) / 1000));
  let secret = "";
  try {
    secret = decryptSecret(hook.signing_secret);
  } catch {
    secret = "";
  }
  const signature = `sha256=${createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex")}`;
  const headers = { "content-type": "application/json", "X-DealSteward-Timestamp": timestamp, "X-DealSteward-Signature": signature, "X-DealSteward-Event": event };
  let status = 0;
  let error: string | null = null;
  try {
    await checkTarget(hook.target_url);
    if (testHooks.send) {
      const result = await testHooks.send({ url: hook.target_url, body: payload, headers });
      status = result.status;
    } else {
      const response = await fetch(hook.target_url, { method: "POST", headers, body: payload, signal: AbortSignal.timeout(8000), redirect: "manual" });
      status = response.status;
    }
    if (status < 200 || status >= 300) error = `Endpoint returned ${status}.`;
  } catch (err) {
    error = err instanceof Error ? err.message : "Delivery failed.";
  }
  run(
    db,
    `INSERT INTO dealsteward_webhook_deliveries (id, company_id, webhook_id, event, status_code, ok, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    deliveryId,
    companyId,
    hook.id,
    event,
    status || null,
    error ? 0 : 1,
    error,
    nowIso,
  );
}

export function emitDealStewardEvent(db: DB, companyId: string, event: DealStewardWebhookEvent | "webhook.test", data: unknown, now = new Date()): void {
  const job = (async () => {
    const hooks = many<{ id: string; target_url: string; signing_secret: string; events_json: string; enabled: number }>(
      db,
      `SELECT id, target_url, signing_secret, events_json, enabled FROM dealsteward_webhooks WHERE company_id = ? AND enabled = 1`,
      companyId,
    );
    const nowIso = now.toISOString();
    for (const hook of hooks) {
      const events = JSON.parse(hook.events_json) as string[];
      if (event !== "webhook.test" && !events.includes(event)) continue;
      await postOne(db, companyId, hook, event, data, nowIso);
    }
  })().catch(() => undefined);
  pending.add(job);
  void job.finally(() => pending.delete(job));
}

export async function flushDealStewardWebhooks(): Promise<void> {
  await Promise.all([...pending]);
}

export async function sendWebhookTest(deps: AppDeps, user: SessionUser, webhookId: string) {
  officeOnly(user);
  const hook = one<{ id: string }>(deps.db, `SELECT id FROM dealsteward_webhooks WHERE id = ? AND company_id = ?`, webhookId, user.companyId);
  if (!hook) throw new ApiError(404, "NOT_FOUND", "Webhook not found.");
  emitDealStewardEvent(deps.db, user.companyId, "webhook.test", { ok: true, message: "DealSteward test event" }, deps.now());
  await flushDealStewardWebhooks();
  return listDeliveries(deps, user, webhookId);
}

export async function ingestInboundLead(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const name = leadName(body);
  const phone = leadPhone(body);
  const email = leadEmail(body);
  if (!name && !phone && !email) throw new ApiError(400, "BAD_REQUEST", "A lead needs a name, or a phone or email.");
  const address = leadAddress(body);
  const side = text(body.side) || "buyer";
  if (!DEAL_SIDES.includes(side as DealSide)) throw new ApiError(400, "BAD_REQUEST", "Side must be buyer, seller, or dual.");
  const source = leadSource(body);
  const now = deps.now().toISOString();
  const dealId = id("deal");
  run(
    deps.db,
    `INSERT INTO deals (id, company_id, agent_id, side, property_address, stage, status, lead_source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'lead', 'active', ?, ?, ?)`,
    dealId,
    user.companyId,
    user.id,
    side,
    address,
    source,
    now,
    now,
  );
  const partyId = id("dpty");
  const role = side === "seller" ? "seller" : "buyer";
  const consentSource = text(body.smsConsentSource) || text(body.sms_consent_source);
  const consentAt = text(body.smsConsentAt) || text(body.sms_consent_at);
  const notes = text(body.notes) || text(body.message);
  run(
    deps.db,
    `INSERT INTO deal_parties (id, deal_id, company_id, role, name, email, phone, sms_consent_status, sms_consent_source, sms_consent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    partyId,
    dealId,
    user.companyId,
    role,
    name || "New lead",
    email || null,
    normalizePhone(phone),
    consentSource && consentAt ? "granted" : "unknown",
    consentSource || null,
    consentSource && consentAt ? consentAt : null,
  );
  run(
    deps.db,
    `INSERT INTO deal_audit (id, company_id, deal_id, actor_id, action, detail_json, created_at) VALUES (?, ?, ?, ?, 'lead.inbound', ?, ?)`,
    id("daud"),
    user.companyId,
    dealId,
    user.id,
    JSON.stringify({ source, notes: notes || null }),
    now,
  );
  const followUp = contactFollowUp({ phone, email });
  emitDealStewardEvent(deps.db, user.companyId, "deal.created", { dealId, propertyAddress: address, side, source, followUp }, deps.now());
  const intel = await scoreAndDraftLead(deps, user, { dealId, partyId, name: name || "there", notes, address, source: source || "" }).catch(() => null);
  return { dealId, partyId, companyId: user.companyId, followUp, leadSource: source, addressPending: address.length === 0, leadScore: intel?.score ?? null, leadReasons: intel?.reasons ?? [], draftId: intel?.draftId ?? null, sent: false as const };
}

/** A lead needs a name, or a phone or email when the form has no name. Property address is optional. */
function leadName(body: Record<string, unknown>): string {
  const full = text(body.name) || text(body.full_name) || text(body.fullName);
  const combined = [text(body.first_name) || text(body.firstName), text(body.last_name) || text(body.lastName)].filter(Boolean).join(" ");
  return full || combined;
}

function leadPhone(body: Record<string, unknown>): string {
  return text(body.phone) || text(body.phone_number) || text(body.phoneNumber);
}

function leadEmail(body: Record<string, unknown>): string {
  return text(body.email) || text(body.email_address) || text(body.emailAddress);
}

function leadAddress(body: Record<string, unknown>): string {
  return text(body.propertyAddress) || text(body.property_address) || text(body.address) || text(body.listing_address) || text(body.listingAddress);
}

export function leadSource(body: Record<string, unknown>): string | null {
  if (text(body.gclid) || text(body.gcl_id)) return "Google Ads";
  const raw = text(body.source) || text(body.lead_source) || text(body.leadSource) || text(body.utm_source) || text(body.utmSource);
  const lower = raw.toLowerCase();
  if (!raw) return null;
  if (lower.includes("google") || lower === "adwords" || lower === "ppc" || lower === "cpc") return "Google Ads";
  if (lower.includes("zillow")) return "Zillow";
  if (lower.includes("realtor")) return "Realtor.com";
  return raw;
}
