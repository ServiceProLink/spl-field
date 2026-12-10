import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { normalizePhone } from "@serviceprolink/shared";
import { one, run, type DB } from "../db";
import { LiveGhlClient } from "../ghl/live";
import { GhlRequestError, type GhlClient } from "../ghl/types";
import { ApiError } from "./errors";
import { logSync } from "./stageSync";
import type { AppDeps, GhlConnectionRow, SessionUser } from "./types";
import { startTrialWhenTextingEnabled } from "./trial";

/**
 * Per-company GoHighLevel connection.
 *
 * Each company stores its own private integration token (PIT) encrypted with
 * AES-256-GCM, its own location id, from-number, outbound switch and webhook secret.
 * Webhooks are routed to the company that owns the location id.
 *
 * Outbound needs BOTH the server-wide GHL_ALLOW_OUTBOUND=1 (unset today, always unset
 * in the demo) and the company's own "outbound on" switch (companies.ghl_direct_send).
 */

type ConnRow = GhlConnectionRow & {
  pit_ciphertext: string | null;
  pit_hint: string | null;
  connection_source: string | null;
  last_test_at: string | null;
  last_test_result: string | null;
  rate_limited_until: string | null;
  rate_limit_hits: number;
};

function encryptionKey(): Buffer {
  const explicit = process.env.GHL_TOKEN_KEY?.trim();
  if (explicit) {
    const key = /^[0-9a-f]{64}$/i.test(explicit) ? Buffer.from(explicit, "hex") : Buffer.from(explicit, "base64");
    if (key.length !== 32) throw new Error("GHL_TOKEN_KEY must be 32 bytes (64 hex characters or base64).");
    return key;
  }
  // Fallback: derive a separate key from AUTH_SECRET so the raw auth secret is never used for encryption.
  const secret = process.env.AUTH_SECRET || "dev-auth-secret-change-me";
  return Buffer.from(hkdfSync("sha256", secret, "serviceprolink", "ghl-pit-v1", 32));
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(":");
}

export function decryptSecret(stored: string): string {
  const [version, iv, tag, body] = stored.split(":");
  if (version !== "v1" || !iv || !tag || !body) throw new Error("Unknown token format.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8");
}

function hint(secret: string): string {
  return secret.length <= 4 ? "••••" : `••••${secret.slice(-4)}`;
}

function connRow(db: DB, companyId: string): ConnRow | undefined {
  return one<ConnRow>(db, `SELECT * FROM ghl_connections WHERE company_id = ?`, companyId);
}

export function globalOutboundOn(): boolean {
  return process.env.GHL_ALLOW_OUTBOUND === "1" && process.env.DEMO_MODE !== "1";
}

/** Base client for one company. Never hands one company's token to another company. */
function baseClient(deps: AppDeps, companyId: string): GhlClient {
  if (deps.ghl.mode === "mock") return deps.ghl;
  const conn = connRow(deps.db, companyId);
  if (!conn || !conn.location_id) return notConnected();
  if (conn.pit_ciphertext) {
    return new LiveGhlClient({ token: decryptSecret(conn.pit_ciphertext), locationId: conn.location_id });
  }
  // Pre-migration path: the env token belongs only to the env location (Fortress).
  if (process.env.GHL_LOCATION_ID && process.env.GHL_LOCATION_ID === conn.location_id) return deps.ghl;
  return notConnected();
}

function notConnected(): GhlClient {
  const fail = async (): Promise<never> => {
    throw new ApiError(409, "GHL_NOT_CONNECTED", "GoHighLevel isn't connected for this company. Connect it in Settings → GoHighLevel.");
  };
  return {
    mode: "live",
    updateOpportunity: fail,
    updateContact: fail,
    addNote: fail,
    addTags: fail,
    sendSms: fail,
    sendEmail: fail,
    updateAppointment: fail,
    getContact: fail,
    getPipelines: fail,
    getCustomFields: fail,
  };
}

/**
 * The GoHighLevel client for one company, with that company's rate-limit state.
 * A 429 from GoHighLevel pauses only that company (60 s, doubling to 15 min); other
 * companies keep working.
 */
export function ghlFor(deps: AppDeps, companyId: string): GhlClient {
  const base = baseClient(deps, companyId);
  return new Proxy(base, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        const state = one<{ rate_limited_until: string | null; rate_limit_hits: number }>(
          deps.db,
          `SELECT rate_limited_until, rate_limit_hits FROM ghl_connections WHERE company_id = ?`,
          companyId,
        );
        const now = deps.now();
        if (state?.rate_limited_until && new Date(state.rate_limited_until) > now) {
          throw new GhlRequestError(`GoHighLevel rate limit for this company. Paused until ${state.rate_limited_until}.`, 429);
        }
        try {
          const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          if (state?.rate_limit_hits) run(deps.db, `UPDATE ghl_connections SET rate_limit_hits = 0, rate_limited_until = NULL WHERE company_id = ?`, companyId);
          return result;
        } catch (error) {
          if (error instanceof GhlRequestError && error.status === 429) {
            const hits = (state?.rate_limit_hits ?? 0) + 1;
            const seconds = Math.min(60 * 2 ** (hits - 1), 15 * 60);
            const until = new Date(now.getTime() + seconds * 1000).toISOString();
            run(deps.db, `UPDATE ghl_connections SET rate_limit_hits = ?, rate_limited_until = ? WHERE company_id = ?`, hits, until, companyId);
            logSync(deps.db, { companyId, direction: "out", action: "rate_limited", status: "failed", detail: { pausedSeconds: seconds, until }, now });
          }
          throw error;
        }
      };
    },
  });
}

/** Moves the env-based connection (GHL_PIT + GHL_LOCATION_ID) into the owning company's record. Idempotent. */
export function adoptEnvGhlConnection(db: DB, now = new Date()): { adopted: boolean; companyId: string | null } {
  const pit = process.env.GHL_PIT?.trim();
  const locationId = process.env.GHL_LOCATION_ID?.trim();
  if (!pit || !locationId) return { adopted: false, companyId: null };
  const conn = one<ConnRow>(db, `SELECT * FROM ghl_connections WHERE location_id = ?`, locationId);
  if (!conn) return { adopted: false, companyId: null };
  if (conn.pit_ciphertext) return { adopted: false, companyId: conn.company_id };
  run(
    db,
    `UPDATE ghl_connections SET pit_ciphertext = ?, pit_hint = ?, connection_source = 'env-migrated', updated_at = ? WHERE company_id = ?`,
    encryptSecret(pit),
    hint(pit),
    now.toISOString(),
    conn.company_id,
  );
  return { adopted: true, companyId: conn.company_id };
}

function webhookUrl(deps: AppDeps): string {
  return `${deps.publicApiUrl.replace(/\/$/, "")}/webhooks/ghl`;
}

export function presentGhlConnection(deps: AppDeps, user: SessionUser) {
  const conn = connRow(deps.db, user.companyId);
  const company = one<{ ghl_direct_send: number }>(deps.db, `SELECT ghl_direct_send FROM companies WHERE id = ?`, user.companyId);
  const connected = Boolean(conn?.location_id) && (deps.ghl.mode === "mock" || Boolean(conn?.pit_ciphertext) || process.env.GHL_LOCATION_ID === conn?.location_id);
  return {
    mode: deps.ghl.mode,
    connected,
    locationId: conn?.location_id || null,
    tokenSaved: Boolean(conn?.pit_ciphertext),
    tokenHint: conn?.pit_hint ?? null,
    source: conn?.connection_source ?? (conn?.location_id ? "seed" : null),
    fromNumber: conn?.sms_from_number || null,
    outboundEnabled: Boolean(company?.ghl_direct_send),
    serverOutbound: globalOutboundOn(),
    effectiveOutbound: Boolean(company?.ghl_direct_send) && globalOutboundOn() && deps.ghl.mode === "live",
    webhookUrl: webhookUrl(deps),
    leadWebhookUrl: `${deps.publicApiUrl.replace(/\/$/, "")}/webhooks/ghl-leads/${user.companyId}`,
    webhookSecretHint: conn?.webhook_secret ? hint(conn.webhook_secret) : null,
    lastTestAt: conn?.last_test_at ?? null,
    lastTestResult: conn?.last_test_result ?? null,
    rateLimitedUntil: conn?.rate_limited_until && new Date(conn.rate_limited_until) > deps.now() ? conn.rate_limited_until : null,
    canEdit: user.role === "owner",
  };
}

function requireOwner(user: SessionUser): void {
  if (user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only an owner can change the GoHighLevel connection.");
}

export async function saveGhlConnection(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireOwner(user);
  const conn = connRow(deps.db, user.companyId);
  if (!conn) throw new ApiError(404, "NOT_FOUND", "Connection record missing.");
  const now = deps.now().toISOString();
  const locationId = typeof input.locationId === "string" ? input.locationId.trim() : conn.location_id;
  if (locationId && !/^[A-Za-z0-9_-]{6,64}$/.test(locationId)) throw new ApiError(400, "BAD_LOCATION", "That doesn't look like a GoHighLevel location id.");
  if (locationId && locationId !== conn.location_id) {
    const taken = one<{ company_id: string }>(deps.db, `SELECT company_id FROM ghl_connections WHERE location_id = ? AND company_id != ?`, locationId, user.companyId);
    if (taken) throw new ApiError(409, "LOCATION_TAKEN", "That GoHighLevel location is already connected to another company.");
  }
  const pit = typeof input.token === "string" ? input.token.trim() : "";
  if (pit && pit.length < 10) throw new ApiError(400, "BAD_TOKEN", "That token is too short.");
  let fromNumber = conn.sms_from_number;
  if (typeof input.fromNumber === "string") {
    const normalized = input.fromNumber.trim() ? normalizePhone(input.fromNumber) : "";
    if (input.fromNumber.trim() && !normalized) throw new ApiError(400, "BAD_PHONE", "Enter the from-number as a 10-digit phone number.");
    fromNumber = normalized ?? "";
  }
  const locationChanged = locationId !== conn.location_id;
  run(
    deps.db,
    `UPDATE ghl_connections SET location_id = ?, sms_from_number = ?,
       pit_ciphertext = CASE WHEN ? != '' THEN ? WHEN ? THEN NULL ELSE pit_ciphertext END,
       pit_hint = CASE WHEN ? != '' THEN ? WHEN ? THEN NULL ELSE pit_hint END,
       connection_source = CASE WHEN ? != '' THEN 'settings' ELSE connection_source END,
       rate_limited_until = NULL, rate_limit_hits = 0, updated_at = ?
     WHERE company_id = ?`,
    locationId,
    fromNumber,
    pit,
    pit ? encryptSecret(pit) : null,
    locationChanged ? 1 : 0,
    pit,
    pit ? hint(pit) : null,
    locationChanged ? 1 : 0,
    pit,
    now,
    user.companyId,
  );
  if (typeof input.outboundEnabled === "boolean") {
    run(deps.db, `UPDATE companies SET ghl_direct_send = ? WHERE id = ?`, input.outboundEnabled ? 1 : 0, user.companyId);
    if (input.outboundEnabled) await startTrialWhenTextingEnabled(deps, user.companyId, user.id);
  }
  logSync(deps.db, {
    companyId: user.companyId,
    direction: "out",
    action: "ghl_connection_saved",
    status: "ok",
    detail: { by: user.id, locationChanged, tokenChanged: Boolean(pit), outbound: input.outboundEnabled ?? null },
    now: deps.now(),
  });
  return presentGhlConnection(deps, user);
}

export async function testGhlConnection(deps: AppDeps, user: SessionUser) {
  requireOwner(user);
  const conn = connRow(deps.db, user.companyId);
  const now = deps.now().toISOString();
  let ok = false;
  let message: string;
  if (!conn?.location_id) {
    message = "Add your GoHighLevel location id first.";
  } else {
    try {
      const pipelines = await ghlFor(deps, user.companyId).getPipelines({ locationId: conn.location_id });
      ok = true;
      // Fill blank pipeline/stage ids by name ("Field Management": Job Scheduled / In Progress / Job Completed). Never creates them.
      const pipeline = pipelines.find((item) => item.id === conn.pipeline_id) ?? pipelines.find((item) => item.name.trim().toLowerCase() === "field management");
      if (pipeline) {
        const stage = (name: string) => pipeline.stages.find((item) => item.name.trim().toLowerCase() === name)?.id ?? "";
        run(
          deps.db,
          `UPDATE ghl_connections SET pipeline_id = CASE WHEN pipeline_id = '' THEN ? ELSE pipeline_id END, pipeline_name = ?,
             job_scheduled_stage_id = CASE WHEN job_scheduled_stage_id = '' THEN ? ELSE job_scheduled_stage_id END,
             in_progress_stage_id = CASE WHEN in_progress_stage_id = '' THEN ? ELSE in_progress_stage_id END,
             job_completed_stage_id = CASE WHEN job_completed_stage_id = '' THEN ? ELSE job_completed_stage_id END
           WHERE company_id = ?`,
          pipeline.id,
          pipeline.name,
          stage("job scheduled"),
          stage("in progress"),
          stage("job completed"),
          user.companyId,
        );
      }
      message =
        deps.ghl.mode === "mock"
          ? `Mock test passed (${pipelines.length} sample pipeline). No call was made to GoHighLevel.`
          : `Connected. GoHighLevel returned ${pipelines.length} pipeline${pipelines.length === 1 ? "" : "s"}.`;
    } catch (error) {
      message = error instanceof Error ? error.message : "Test failed.";
    }
  }
  run(deps.db, `UPDATE ghl_connections SET last_test_at = ?, last_test_result = ? WHERE company_id = ?`, now, `${ok ? "ok" : "failed"}: ${message}`, user.companyId);
  return { ok, message, connection: presentGhlConnection(deps, user) };
}

export function disconnectGhl(deps: AppDeps, user: SessionUser) {
  requireOwner(user);
  run(
    deps.db,
    `UPDATE ghl_connections SET location_id = '', pit_ciphertext = NULL, pit_hint = NULL, connection_source = NULL, rate_limited_until = NULL, rate_limit_hits = 0, updated_at = ? WHERE company_id = ?`,
    deps.now().toISOString(),
    user.companyId,
  );
  run(deps.db, `UPDATE companies SET ghl_direct_send = 0 WHERE id = ?`, user.companyId);
  return presentGhlConnection(deps, user);
}

/** New webhook secret, returned once so the owner can paste it into GoHighLevel. */
export function rotateWebhookSecret(deps: AppDeps, user: SessionUser): { secret: string; connection: ReturnType<typeof presentGhlConnection> } {
  requireOwner(user);
  const secret = randomBytes(24).toString("hex");
  run(deps.db, `UPDATE ghl_connections SET webhook_secret = ?, updated_at = ? WHERE company_id = ?`, secret, deps.now().toISOString(), user.companyId);
  return { secret, connection: presentGhlConnection(deps, user) };
}

export function fingerprint(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}
