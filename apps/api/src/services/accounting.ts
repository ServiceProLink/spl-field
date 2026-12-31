import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { featureOn } from "./features";
import { invoiceBalances } from "./payments";
import { assertFinance, resolvePeriod } from "./profit";
import { aiFeaturesAvailable } from "./ai/rep";
import type { AppDeps, SessionUser } from "./types";

/**
 * GB-8 accounting connectors: QuickBooks Online and Wave, one connection per contractor company.
 *
 * Live mode needs env vars on the API (never set in the demo, where they are deleted at boot):
 *   QuickBooks: QBO_CLIENT_ID, QBO_CLIENT_SECRET, QBO_REDIRECT_URI, optional QBO_ENVIRONMENT=sandbox|production
 *   Wave:       WAVE_CLIENT_ID, WAVE_CLIENT_SECRET, WAVE_REDIRECT_URI
 * With them unset each provider runs as a mock: "Connect" links a pretend company and "Sync" only
 * writes local link rows. No network calls, nothing leaves the app.
 *
 * Push only, ServiceProLink -> books: customers, invoices, payments, expenses. Not bookkeeping.
 * Tokens are stored AES-256-GCM encrypted. Wave: the business must use Wave's current accounting
 * (not "classic") for transactions, and Wave's public API cannot mark an invoice paid, so Wave
 * payments are left for the CSV / Wave UI.
 */

export const ACCOUNTING_PROVIDERS = ["quickbooks", "wave"] as const;
export type AccountingProvider = (typeof ACCOUNTING_PROVIDERS)[number];
type Entity = "customer" | "invoice" | "payment" | "expense" | "product";

const QBO_AUTHORIZE = "https://appcenter.intuit.com/connect/oauth2";
const QBO_TOKEN = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const WAVE_AUTHORIZE = "https://api.waveapps.com/oauth2/authorize/";
const WAVE_TOKEN = "https://api.waveapps.com/oauth2/token/";
const WAVE_GRAPHQL = "https://gql.waveapps.com/graphql/public";
const WAVE_SCOPES = "business:read account:read customer:* invoice:* product:* transaction:write";

function provider(value: string): AccountingProvider {
  if (!(ACCOUNTING_PROVIDERS as readonly string[]).includes(value)) throw new ApiError(404, "NOT_FOUND", "Unknown accounting connector.");
  return value as AccountingProvider;
}

function liveConfig(kind: AccountingProvider): { clientId: string; clientSecret: string; redirectUri: string } | null {
  if (process.env.DEMO_MODE === "1") return null;
  const prefix = kind === "quickbooks" ? "QBO" : "WAVE";
  const clientId = process.env[`${prefix}_CLIENT_ID`]?.trim();
  const clientSecret = process.env[`${prefix}_CLIENT_SECRET`]?.trim();
  const redirectUri = process.env[`${prefix}_REDIRECT_URI`]?.trim();
  return clientId && clientSecret && redirectUri ? { clientId, clientSecret, redirectUri } : null;
}

/* ---------------- token storage ---------------- */

function deriveKey(secret: string): Buffer {
  return createHash("sha256").update(secret).digest();
}

function legacyKey(deps: AppDeps): Buffer {
  return deriveKey(deps.authSecret + ":accounting-tokens");
}

function key(deps: AppDeps): Buffer {
  const dedicated = process.env.ACCOUNTING_TOKEN_KEY;
  // Keep the shared API running if production has not been given the dedicated key yet.
  return dedicated ? deriveKey(dedicated) : legacyKey(deps);
}

export function warnIfAccountingTokenKeyMissing(env: NodeJS.ProcessEnv = process.env): boolean {
  const production = env.NODE_ENV === "production" || env.FLY_APP_NAME === "serviceprolink-api";
  if (!production || env.ACCOUNTING_TOKEN_KEY) return false;
  console.error("WARNING: ACCOUNTING_TOKEN_KEY is missing. QuickBooks and Wave tokens are still being sealed with the key derived from AUTH_SECRET. Set ACCOUNTING_TOKEN_KEY as soon as possible.");
  return true;
}

function seal(deps: AppDeps, value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(deps), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((part) => part.toString("base64url")).join(".");
}

function openSealed<T>(sealed: string, encryptionKey: Buffer): T {
  const [iv, tag, body] = sealed.split(".").map((part) => Buffer.from(part, "base64url"));
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey, iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8")) as T;
}

function unseal<T>(deps: AppDeps, row: ConnectionRow): T | null {
  const sealed = row.tokens_enc;
  if (!sealed) return null;
  try {
    return openSealed<T>(sealed, key(deps));
  } catch {
    if (!process.env.ACCOUNTING_TOKEN_KEY) return null;
  }
  let legacy: T;
  try {
    legacy = openSealed<T>(sealed, legacyKey(deps));
  } catch {
    return null;
  }
  try {
    // Compare-and-set: never overwrite tokens refreshed, replaced, or disconnected in the meantime.
    run(deps.db, "UPDATE accounting_connections SET tokens_enc = ? WHERE company_id = ? AND provider = ? AND tokens_enc = ?",
      seal(deps, legacy), row.company_id, row.provider, sealed);
  } catch {
    console.error("Could not re-seal stored accounting tokens with ACCOUNTING_TOKEN_KEY; the existing tokens were kept.");
  }
  return legacy;
}

type Tokens = { access_token: string; refresh_token: string; expires_at: number };

/* ---------------- connections ---------------- */

type ConnectionRow = {
  company_id: string;
  provider: AccountingProvider;
  mode: "mock" | "live";
  status: "disconnected" | "pending" | "connected" | "error";
  external_company_id: string | null;
  external_company_name: string | null;
  tokens_enc: string | null;
  token_expires_at: string | null;
  oauth_state: string | null;
  link_realm: string | null;
  connected_at: string | null;
  connected_by: string | null;
  last_sync_at: string | null;
  last_sync_json: string | null;
  last_error: string | null;
  updated_at: string;
};

function connection(db: DB, companyId: string, kind: AccountingProvider): ConnectionRow | undefined {
  return one<ConnectionRow>(db, `SELECT * FROM accounting_connections WHERE company_id = ? AND provider = ?`, companyId, kind);
}

function upsert(deps: AppDeps, companyId: string, kind: AccountingProvider, fields: Partial<ConnectionRow>): void {
  const stamp = deps.now().toISOString();
  const mode = liveConfig(kind) ? "live" : "mock";
  run(deps.db, `INSERT INTO accounting_connections (company_id, provider, mode, status, updated_at) VALUES (?, ?, ?, 'disconnected', ?) ON CONFLICT(company_id, provider) DO NOTHING`, companyId, kind, mode, stamp);
  const entries = Object.entries({ ...fields, updated_at: stamp });
  run(deps.db, `UPDATE accounting_connections SET ${entries.map(([column]) => `${column} = ?`).join(", ")} WHERE company_id = ? AND provider = ?`, ...entries.map(([, value]) => (value ?? null) as string | number | null), companyId, kind);
}

const PROVIDER_INFO: Record<AccountingProvider, { name: string; syncs: string[]; requirements: string[] }> = {
  quickbooks: {
    name: "QuickBooks Online",
    syncs: ["Customers", "Invoices", "Payments (applied to the invoice)", "Expenses (as Purchases)"],
    requirements: ["Any QuickBooks Online plan.", "The owner signs in with Intuit and picks the company."],
  },
  wave: {
    name: "Wave",
    syncs: ["Customers", "Invoices", "Expenses (as money transactions)", "Payments: not available in Wave's API, use CSV"],
    requirements: ["Wave Pro plan for API access.", "Wave's current accounting (not classic) for expenses.", "Free Wave users can import the CSV export instead."],
  },
};

function present(deps: AppDeps, companyId: string, kind: AccountingProvider) {
  const row = connection(deps.db, companyId, kind);
  const live = Boolean(liveConfig(kind));
  return {
    provider: kind,
    name: PROVIDER_INFO[kind].name,
    mode: live ? "live" : "mock",
    status: row?.status ?? "disconnected",
    companyName: row?.external_company_name ?? null,
    connectedAt: row?.connected_at ?? null,
    lastSyncAt: row?.last_sync_at ?? null,
    lastSync: row?.last_sync_json ? (JSON.parse(row.last_sync_json) as Record<string, unknown>) : null,
    lastError: row?.last_error ?? null,
    syncs: PROVIDER_INFO[kind].syncs,
    requirements: PROVIDER_INFO[kind].requirements,
    note: live ? "Live connector. Sync pushes records to your books." : "Mock connector. Connect and Sync run locally; nothing is sent to " + PROVIDER_INFO[kind].name + ".",
  };
}

function qboOn(deps: AppDeps, companyId: string): boolean {
  return featureOn(deps.db, companyId, "quickbooksSync");
}

function waveOn(): boolean {
  return aiFeaturesAvailable();
}

function visibleProviders(deps: AppDeps, companyId: string): AccountingProvider[] {
  return ACCOUNTING_PROVIDERS.filter((kind) => (kind === "quickbooks" ? qboOn(deps, companyId) : waveOn()));
}

function requireProviderVisible(deps: AppDeps, user: SessionUser, kind: AccountingProvider): void {
  if (kind === "quickbooks" && !qboOn(deps, user.companyId)) {
    throw new ApiError(403, "FEATURE_OFF", "QuickBooks Online sync is turned off for this company. The owner can turn it on in Settings > Features.");
  }
  if (kind === "wave" && !waveOn()) {
    throw new ApiError(404, "NOT_AVAILABLE", "This feature is not turned on for this install.");
  }
}

function requireAccountingVisible(deps: AppDeps, user: SessionUser): void {
  if (!visibleProviders(deps, user.companyId).length) {
    throw new ApiError(404, "NOT_AVAILABLE", "Accounting connectors are turned off for this company.");
  }
}

function recordSyncRun(deps: AppDeps, companyId: string, provider: AccountingProvider, status: string, result: unknown, error: string | null, retryOf?: string | null) {
  run(
    deps.db,
    `INSERT INTO accounting_sync_runs (id, company_id, provider, status, started_at, finished_at, result_json, error, retry_of)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    `sync_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    companyId,
    provider,
    status,
    deps.now().toISOString(),
    deps.now().toISOString(),
    result ? JSON.stringify(result) : null,
    error,
    retryOf ?? null,
  );
}

export function listAccounting(deps: AppDeps, user: SessionUser) {
  assertFinance(deps.db, user);
  requireAccountingVisible(deps, user);
  const runs = many<{ id: string; provider: string; status: string; started_at: string; finished_at: string | null; error: string | null }>(
    deps.db,
    `SELECT id, provider, status, started_at, finished_at, error FROM accounting_sync_runs WHERE company_id = ? ORDER BY started_at DESC LIMIT 20`,
    user.companyId,
  );
  return {
    connectors: visibleProviders(deps, user.companyId).map((kind) => present(deps, user.companyId, kind)),
    syncRuns: runs.map((row) => ({ id: row.id, provider: row.provider, status: row.status, startedAt: row.started_at, finishedAt: row.finished_at, error: row.error })),
  };
}


const OAUTH_STATE_TTL_MS = 15 * 60_000;

export function connectAccounting(deps: AppDeps, user: SessionUser, kindRaw: string) {
  assertFinance(deps.db, user);
  const kind = provider(kindRaw);
  requireProviderVisible(deps, user, kind);
  const config = liveConfig(kind);
  if (!config) {
    upsert(deps, user.companyId, kind, {
      mode: "mock",
      status: "connected",
      external_company_id: `mock-${kind}-${user.companyId}`,
      external_company_name: `${kind === "quickbooks" ? "QuickBooks" : "Wave"} sandbox (mock)`,
      connected_at: deps.now().toISOString(),
      connected_by: user.id,
      last_error: null,
    });
    return { connector: present(deps, user.companyId, kind), authorizeUrl: null };
  }
  // Fresh state per attempt: random, bound to this company and connector, single use, expires in 15 minutes.
  const state = `${kind}.${user.companyId}.${randomBytes(24).toString("hex")}`;
  upsert(deps, user.companyId, kind, { mode: "live", status: "pending", oauth_state: state, connected_by: user.id, last_error: null });
  const params = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    redirect_uri: config.redirectUri,
    state,
    scope: kind === "quickbooks" ? "com.intuit.quickbooks.accounting" : WAVE_SCOPES,
  });
  return { connector: present(deps, user.companyId, kind), authorizeUrl: `${kind === "quickbooks" ? QBO_AUTHORIZE : WAVE_AUTHORIZE}?${params.toString()}` };
}

export function disconnectAccounting(deps: AppDeps, user: SessionUser, kindRaw: string) {
  assertFinance(deps.db, user);
  const kind = provider(kindRaw);
  requireProviderVisible(deps, user, kind);
  upsert(deps, user.companyId, kind, { status: "disconnected", tokens_enc: null, token_expires_at: null, oauth_state: null, external_company_id: null, external_company_name: null, connected_at: null });
  return { connector: present(deps, user.companyId, kind) };
}

/** Compare secrets without leaking length or position through timing. */
function sameSecret(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

async function tokenRequest(kind: AccountingProvider, body: Record<string, string>): Promise<Tokens> {
  const config = liveConfig(kind);
  if (!config) throw new ApiError(409, "NOT_LIVE", "This connector is not configured.");
  const form = new URLSearchParams(body);
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  if (kind === "quickbooks") headers.authorization = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`;
  else {
    form.set("client_id", config.clientId);
    form.set("client_secret", config.clientSecret);
  }
  let response: Response;
  try {
    response = await fetch(kind === "quickbooks" ? QBO_TOKEN : WAVE_TOKEN, { method: "POST", headers, body: form, signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new ApiError(502, "TOKEN_FAILED", `${PROVIDER_INFO[kind].name} could not be reached.`);
  }
  const data = (await response.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!response.ok || !data.access_token) {
    // A refused refresh token (expired after ~100 days idle, revoked, or already rotated) can only be fixed by reconnecting.
    if (body.grant_type === "refresh_token" && (response.status === 400 || response.status === 401)) throw new ApiError(409, "TOKEN_REVOKED", `${PROVIDER_INFO[kind].name} access expired or was revoked. Reconnect it.`);
    throw new ApiError(502, "TOKEN_FAILED", `${PROVIDER_INFO[kind].name} did not issue a token (${response.status}${data.error ? ` ${String(data.error).slice(0, 40)}` : ""}).`);
  }
  // Intuit rotates the refresh token on use; keep whichever one came back, falling back to the one we sent.
  return { access_token: data.access_token, refresh_token: data.refresh_token || body.refresh_token || "", expires_at: Date.now() + (data.expires_in ?? 3600) * 1000 };
}

/** OAuth redirect target (public). Validates state, exchanges the code once, stores sealed tokens. */
export async function finishAccountingOAuth(deps: AppDeps, kindRaw: string, query: Record<string, string | undefined>): Promise<string> {
  const kind = provider(kindRaw);
  const web = deps.publicWebUrl ?? "";
  const back = (result: string) => `${web}/settings/accounting?${new URLSearchParams({ provider: kind, result }).toString()}`;
  const state = (query.state ?? "").slice(0, 300);
  const parts = state.split(".");
  const companyId = parts[0] === kind ? parts[1] ?? "" : "";
  const row = companyId ? connection(deps.db, companyId, kind) : undefined;
  if (!row || !row.oauth_state || !sameSecret(row.oauth_state, state)) return back("bad_state");
  // From here the state is spent whatever happens: a replayed redirect finds no state and is refused.
  if (deps.now().getTime() - Date.parse(row.updated_at) > OAUTH_STATE_TTL_MS) {
    upsert(deps, companyId, kind, { status: "error", oauth_state: null, last_error: "The sign-in link expired. Start the connection again." });
    return back("expired");
  }
  if (query.error || !query.code) {
    upsert(deps, companyId, kind, { status: "error", oauth_state: null, last_error: String(query.error ?? "No authorization code.").slice(0, 200) });
    return back("denied");
  }
  if (kind === "quickbooks" && !/^\d{4,20}$/.test(query.realmId ?? "")) {
    upsert(deps, companyId, kind, { status: "error", oauth_state: null, last_error: "QuickBooks did not return a company (realmId)." });
    return back("no_company");
  }
  try {
    const config = liveConfig(kind);
    const tokens = await tokenRequest(kind, { grant_type: "authorization_code", code: query.code, redirect_uri: config?.redirectUri ?? "" });
    let externalId = query.realmId ?? null;
    let externalName: string | null = null;
    if (kind === "quickbooks" && externalId) {
      const info = (await qbo({ token: tokens.access_token }, externalId, "GET", `companyinfo/${externalId}`)) as { CompanyInfo?: { CompanyName?: string } };
      externalName = info.CompanyInfo?.CompanyName ?? null;
    } else if (kind === "wave") {
      const data = (await wave(tokens.access_token, `query { businesses(page: 1, pageSize: 20) { edges { node { id name isClassicAccounting } } } }`)) as { businesses?: { edges: { node: { id: string; name: string; isClassicAccounting?: boolean } }[] } };
      // Prefer a business on Wave's current accounting (classic can't take expenses over the API).
      const nodes = data.businesses?.edges?.map((edge) => edge.node) ?? [];
      const business = nodes.find((node) => !node.isClassicAccounting) ?? nodes[0];
      externalId = business?.id ?? null;
      externalName = business?.name ?? null;
    }
    // Links point at records in one specific company. A different company (or a leftover mock link) must start clean,
    // otherwise those records would be skipped as "already synced" and never reach the new books.
    if (row.link_realm && externalId && row.link_realm !== externalId) run(deps.db, `DELETE FROM accounting_links WHERE company_id = ? AND provider = ?`, companyId, kind);
    upsert(deps, companyId, kind, {
      mode: "live",
      status: "connected",
      oauth_state: null,
      tokens_enc: seal(deps, tokens),
      token_expires_at: new Date(tokens.expires_at).toISOString(),
      external_company_id: externalId,
      external_company_name: externalName,
      link_realm: externalId,
      connected_at: deps.now().toISOString(),
      last_error: null,
    });
    return back("connected");
  } catch (error) {
    upsert(deps, companyId, kind, { status: "error", oauth_state: null, last_error: error instanceof Error ? error.message.slice(0, 300) : "Connect failed." });
    return back("error");
  }
}

/* One refresh at a time per connection: refresh tokens rotate, so two parallel refreshes would burn each other. */
const refreshing = new Map<string, Promise<string>>();

/** A usable access token. Pass the token the API just rejected (401) to force a refresh unless someone already did. */
async function accessToken(deps: AppDeps, row: ConnectionRow, rejected?: string): Promise<string> {
  const id = `${row.company_id}:${row.provider}`;
  const running = refreshing.get(id);
  if (running) return running;
  const job = (async () => {
    const current = connection(deps.db, row.company_id, row.provider) ?? row;
    const tokens = unseal<Tokens>(deps, current);
    if (!tokens) throw new ApiError(409, "RECONNECT", "Reconnect this connector.");
    if (tokens.expires_at - 120_000 > Date.now() && tokens.access_token !== rejected) return tokens.access_token;
    let fresh: Tokens;
    try {
      fresh = await tokenRequest(row.provider, { grant_type: "refresh_token", refresh_token: tokens.refresh_token });
    } catch (error) {
      if (error instanceof ApiError && error.code === "TOKEN_REVOKED") upsert(deps, row.company_id, row.provider, { status: "error", tokens_enc: null, token_expires_at: null, last_error: error.message });
      throw error;
    }
    upsert(deps, row.company_id, row.provider, { tokens_enc: seal(deps, fresh), token_expires_at: new Date(fresh.expires_at).toISOString() });
    return fresh.access_token;
  })();
  refreshing.set(id, job);
  try {
    return await job;
  } finally {
    refreshing.delete(id);
  }
}

/* ---------------- API clients ---------------- */

/** Test seam: lets tests skip real waiting between retries. */
export const accountingHooks = { sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) };

const QBO_MINOR_VERSION = 75;

export class QboError extends Error {
  constructor(message: string, readonly status: number, readonly faultCode: string | null) {
    super(message);
  }
}

type QboSession = { token: string; refresh?: (rejected: string) => Promise<string> };

function qboHost(): string {
  return (process.env.QBO_ENVIRONMENT ?? "").trim().toLowerCase() === "production" ? "https://quickbooks.api.intuit.com" : "https://sandbox-quickbooks.api.intuit.com";
}

/** Stable idempotency key (Intuit `requestid`, 50 chars max): the same record and payload always map to the same key. */
function requestId(kind: string, localId: string, body: unknown): string {
  return createHash("sha256").update(`${kind}:${localId}:${JSON.stringify(body)}`).digest("hex").slice(0, 40);
}

async function qbo(session: QboSession, realmId: string, method: "GET" | "POST", path: string, body?: unknown, idempotencyKey?: string): Promise<unknown> {
  if (!/^\d{4,20}$/.test(realmId)) throw new Error("QuickBooks company id is missing or invalid. Reconnect QuickBooks.");
  const join = path.includes("?") ? "&" : "?";
  const url = `${qboHost()}/v3/company/${realmId}/${path}${join}minorversion=${QBO_MINOR_VERSION}${idempotencyKey ? `&requestid=${encodeURIComponent(idempotencyKey)}` : ""}`;
  const safeToRepeat = method === "GET" || Boolean(idempotencyKey);
  let refreshed = false;
  for (let attempt = 0; ; attempt += 1) {
    const backoff = Math.min(1000 * 2 ** attempt, 8000);
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: { authorization: `Bearer ${session.token}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      if (safeToRepeat && attempt < 3) {
        await accountingHooks.sleep(backoff);
        continue;
      }
      throw new QboError("QuickBooks could not be reached.", 0, null);
    }
    if (response.status === 401 && session.refresh && !refreshed) {
      refreshed = true;
      session.token = await session.refresh(session.token);
      continue;
    }
    const throttled = response.status === 429;
    const flaky = response.status === 502 || response.status === 503 || response.status === 504;
    if ((throttled || (flaky && safeToRepeat)) && attempt < 3) {
      const wait = Number(response.headers.get("retry-after"));
      await accountingHooks.sleep(Number.isFinite(wait) && wait > 0 ? Math.min(wait * 1000, 30_000) : backoff);
      continue;
    }
    const data = (await response.json().catch(() => ({}))) as { Fault?: { Error?: { Message?: string; Detail?: string; code?: string }[] } };
    if (!response.ok || data.Fault) {
      const fault = data.Fault?.Error?.[0];
      const tid = response.headers.get("intuit_tid");
      throw new QboError(`QuickBooks ${response.status}: ${fault?.Detail ?? fault?.Message ?? (throttled ? "rate limited" : "request failed")}${fault?.code ? ` (code ${fault.code})` : ""}${tid ? ` [tid ${tid}]` : ""}`, response.status, fault?.code ?? null);
    }
    return data;
  }
}

async function qboQuery<T>(session: QboSession, realmId: string, sql: string): Promise<T[]> {
  const data = (await qbo(session, realmId, "GET", `query?query=${encodeURIComponent(sql)}`)) as { QueryResponse?: Record<string, unknown> };
  const response = data.QueryResponse ?? {};
  const list = Object.values(response).find((value) => Array.isArray(value));
  return (list as T[] | undefined) ?? [];
}


async function wave(token: string, query: string, variables?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch(WAVE_GRAPHQL, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await response.json().catch(() => ({}))) as { data?: Record<string, unknown>; errors?: { message: string }[] };
  if (!response.ok || data.errors?.length) throw new Error(`Wave ${response.status}: ${data.errors?.[0]?.message ?? "request failed"}`);
  return data.data ?? {};
}


/* ---------------- what to sync ---------------- */

function linked(db: DB, companyId: string, kind: AccountingProvider, entity: Entity): Map<string, string> {
  return new Map(many<{ local_id: string; external_id: string }>(db, `SELECT local_id, external_id FROM accounting_links WHERE company_id = ? AND provider = ? AND entity = ?`, companyId, kind, entity).map((row) => [row.local_id, row.external_id]));
}

function link(deps: AppDeps, companyId: string, kind: AccountingProvider, entity: Entity, localId: string, externalId: string, payloadHash: string | null = null): void {
  run(
    deps.db,
    `INSERT INTO accounting_links (company_id, provider, entity, local_id, external_id, synced_at, payload_hash) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(company_id, provider, entity, local_id) DO UPDATE SET external_id = excluded.external_id, synced_at = excluded.synced_at, payload_hash = COALESCE(excluded.payload_hash, accounting_links.payload_hash)`,
    companyId,
    kind,
    entity,
    localId,
    externalId,
    deps.now().toISOString(),
    payloadHash,
  );
  if (entity === "expense") {
    const row = one<{ external_json: string }>(deps.db, `SELECT external_json FROM expenses WHERE id = ?`, localId);
    const value = row ? (JSON.parse(row.external_json || "{}") as Record<string, string>) : {};
    value[kind] = externalId;
    run(deps.db, `UPDATE expenses SET external_json = ? WHERE id = ? AND company_id = ?`, JSON.stringify(value), localId, companyId);
  }
}


function syncSet(db: DB, companyId: string) {
  const invoices = many<{ id: string; number: string; customer_id: string; title: string | null; lines_json: string; total: number; tax: number; due_date: string | null; created_at: string }>(
    db,
    `SELECT id, number, customer_id, title, lines_json, total, tax, due_date, created_at FROM invoices WHERE company_id = ? ORDER BY created_at`,
    companyId,
  );
  const customerIds = [...new Set(invoices.map((invoice) => invoice.customer_id))];
  const customers = customerIds.length
    ? many<{ id: string; first_name: string; last_name: string; email: string | null; phone: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null }>(
        db,
        `SELECT id, first_name, last_name, email, phone, address1, city, state, postal_code FROM customers WHERE id IN (${customerIds.map(() => "?").join(",")})`,
        ...customerIds,
      )
    : [];
  const payments = many<{ id: string; invoice_id: string | null; amount: number; method: string; created_at: string }>(
    db,
    // Money in only: refunds (negative) have no push yet, and a deposit paid on the estimate counts toward the invoice made from it.
    `SELECT p.id, MIN(i.id) AS invoice_id, p.amount, p.method, p.created_at FROM payments p
       JOIN invoices i ON i.company_id = p.company_id AND (i.id = p.invoice_id OR (p.invoice_id IS NULL AND p.purpose = 'deposit' AND p.estimate_id IS NOT NULL AND p.estimate_id = i.estimate_id))
      WHERE p.company_id = ? AND p.status = 'succeeded' AND p.amount > 0 AND COALESCE(p.purpose, '') <> 'refund'
      GROUP BY p.id ORDER BY p.created_at`,
    companyId,
  );
  const expenses = many<{ id: string; spent_on: string; vendor: string; category: string; amount: number; description: string | null; payment_method: string | null }>(
    db,
    `SELECT id, spent_on, vendor, category, amount, description, payment_method FROM expenses WHERE company_id = ? ORDER BY spent_on`,
    companyId,
  );
  const refunds = many<{ n: number }>(db, `SELECT COUNT(*) AS n FROM payments WHERE company_id = ? AND status = 'succeeded' AND (amount < 0 OR purpose = 'refund')`, companyId)[0]?.n ?? 0;
  return { invoices, customers, payments, expenses, refunds };
}


const syncing = new Set<string>();

export async function syncAccounting(deps: AppDeps, user: SessionUser, kindRaw: string, retryOf?: string | null) {
  assertFinance(deps.db, user);
  const kind = provider(kindRaw);
  requireProviderVisible(deps, user, kind);
  const row = connection(deps.db, user.companyId, kind);
  if (!row || row.status !== "connected") throw new ApiError(409, "NOT_CONNECTED", `Connect ${PROVIDER_INFO[kind].name} first.`);
  // One sync at a time per connection: two at once would both see a record as "not yet sent" and create it twice.
  const lock = `${user.companyId}:${kind}`;
  if (syncing.has(lock)) throw new ApiError(409, "SYNC_RUNNING", `A ${PROVIDER_INFO[kind].name} sync is already running.`);
  syncing.add(lock);
  try {
    // Connected back when this server had no keys: a live server must not keep writing pretend links; sign in for real first.
    if (row.mode === "mock" && liveConfig(kind)) throw new ApiError(409, "RECONNECT", `Connect ${PROVIDER_INFO[kind].name} again to link your real books.`);
    const live = row.mode !== "mock" && Boolean(liveConfig(kind));
    // Links written while this was a mock connector are pretend ids. In live mode they must not count as "already sent".
    if (live) run(deps.db, `DELETE FROM accounting_links WHERE company_id = ? AND provider = ? AND external_id LIKE 'mock\\_%' ESCAPE '\\'`, user.companyId, kind);
    const set = syncSet(deps.db, user.companyId);
    const result = { customers: 0, invoices: 0, payments: 0, expenses: 0, matched: 0, updated: 0, conflicts: 0, skipped: 0, refundsNotPushed: 0, errors: [] as string[], mode: row.mode };
    const done = { customer: linked(deps.db, user.companyId, kind, "customer"), invoice: linked(deps.db, user.companyId, kind, "invoice"), payment: linked(deps.db, user.companyId, kind, "payment"), expense: linked(deps.db, user.companyId, kind, "expense") };

    if (!live) {
      const fake = (entity: Entity, localId: string) => `mock_${kind}_${entity}_${localId.slice(-6)}`;
      for (const item of set.customers) if (!done.customer.has(item.id)) (link(deps, user.companyId, kind, "customer", item.id, fake("customer", item.id)), (result.customers += 1));
      for (const item of set.invoices) if (!done.invoice.has(item.id)) (link(deps, user.companyId, kind, "invoice", item.id, fake("invoice", item.id)), (result.invoices += 1));
      for (const item of set.payments) {
        if (done.payment.has(item.id)) continue;
        if (kind === "wave") result.skipped += 1;
        else (link(deps, user.companyId, kind, "payment", item.id, fake("payment", item.id)), (result.payments += 1));
      }
      for (const item of set.expenses) if (!done.expense.has(item.id)) (link(deps, user.companyId, kind, "expense", item.id, fake("expense", item.id)), (result.expenses += 1));
    } else if (kind === "quickbooks") {
      await syncQuickBooks(deps, row, set, done, result);
    } else {
      await syncWave(deps, row, set, done, result);
    }
    // Refunds have no push yet (QuickBooks records them as refund receipts). Say so instead of silently leaving the books overstated.
    if (live && kind === "quickbooks") result.refundsNotPushed = set.refunds;
    if (live && kind === "quickbooks") {
      try {
        const inbound = await pullQuickBooksStatus(deps, row);
        (result as Result & { inbound?: typeof inbound }).inbound = inbound;
      } catch (error) {
        result.errors.push(error instanceof Error ? error.message : "QuickBooks inbound check failed.");
      }
    }
    upsert(deps, user.companyId, kind, { last_sync_at: deps.now().toISOString(), last_sync_json: JSON.stringify(result), last_error: result.errors[0] ?? null });
    recordSyncRun(deps, user.companyId, kind, result.errors.length ? "error" : "ok", result, result.errors[0] ?? null, retryOf);
    return { connector: present(deps, user.companyId, kind), result };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Sync failed.";
    recordSyncRun(deps, user.companyId, kind, "error", null, message, retryOf);
    throw error;
  } finally {
    syncing.delete(lock);
  }
}

async function pullQuickBooksStatus(deps: AppDeps, row: ConnectionRow) {
  const session: QboSession = {
    token: await accessToken(deps, row),
    refresh: (rejected) => accessToken(deps, row, rejected),
  };
  const realm = row.external_company_id ?? "";
  const invoices = await qboQuery<{ Id: string; Balance?: number; TotalAmt?: number; DocNumber?: string }>(session, realm, "select Id, Balance, TotalAmt, DocNumber from Invoice maxresults 50");
  const payments = await qboQuery<{ Id: string; TotalAmt?: number }>(session, realm, "select Id, TotalAmt from Payment maxresults 50");
  return { invoices: invoices.length, payments: payments.length, openBalance: invoices.reduce((sum, invoice) => sum + (Number(invoice.Balance) || 0), 0) };
}

export async function retryAccountingSync(deps: AppDeps, user: SessionUser, kindRaw: string) {
  const last = one<{ id: string }>(deps.db, `SELECT id FROM accounting_sync_runs WHERE company_id = ? AND provider = ? ORDER BY started_at DESC LIMIT 1`, user.companyId, provider(kindRaw));
  return syncAccounting(deps, user, kindRaw, last?.id ?? null);
}

type SyncSet = ReturnType<typeof syncSet>;
type Done = Record<Exclude<Entity, "product">, Map<string, string>>;
type Result = { customers: number; invoices: number; payments: number; expenses: number; matched: number; updated: number; conflicts: number; skipped: number; refundsNotPushed: number; errors: string[] };


function linkHashes(db: DB, companyId: string, kind: AccountingProvider, entity: Entity): Map<string, string | null> {
  return new Map(many<{ local_id: string; payload_hash: string | null }>(db, `SELECT local_id, payload_hash FROM accounting_links WHERE company_id = ? AND provider = ? AND entity = ?`, companyId, kind, entity).map((row) => [row.local_id, row.payload_hash]));
}

type QboInvoice = { Id: string; SyncToken: string; TotalAmt?: number; DocNumber?: string; TxnDate?: string; DueDate?: string; CustomerRef?: { value?: string }; Line?: { Amount?: number; Description?: string; DetailType?: string; SalesItemLineDetail?: { ItemRef?: { value?: string }; Qty?: number; UnitPrice?: number } }[] };

/** Does the QuickBooks copy already say what we would send? Compared on the fields we own. */
function sameInvoice(remote: QboInvoice, body: { CustomerRef: { value: string }; DocNumber: string; DueDate?: string; Line: { Amount: number; Description: string; SalesItemLineDetail: { ItemRef: { value: string }; Qty: number; UnitPrice: number } }[] }): boolean {
  if (remote.CustomerRef?.value !== body.CustomerRef.value || (remote.DocNumber ?? "") !== body.DocNumber) return false;
  if ((remote.DueDate ?? undefined) !== (body.DueDate ?? undefined)) return false;
  const theirs = (remote.Line ?? []).filter((line) => line.DetailType === "SalesItemLineDetail");
  if (theirs.length !== body.Line.length) return false;
  return theirs.every((line, index) => {
    const ours = body.Line[index];
    return money(Number(line.Amount)) === money(ours.Amount) && (line.Description ?? "") === ours.Description && Number(line.SalesItemLineDetail?.Qty ?? 1) === ours.SalesItemLineDetail.Qty && money(Number(line.SalesItemLineDetail?.UnitPrice ?? line.Amount)) === money(ours.SalesItemLineDetail.UnitPrice) && line.SalesItemLineDetail?.ItemRef?.value === ours.SalesItemLineDetail.ItemRef.value;
  });
}

/**
 * Push a local edit to the QuickBooks invoice that is already linked. Sparse update with the current SyncToken
 * (retried once if someone saved it in QuickBooks at the same moment). Never touches an invoice that has payments
 * applied in QuickBooks: that is reported as a conflict for a person to settle.
 */
async function updateQboInvoice(session: QboSession, realm: string, invoiceRef: string, body: any, number: string): Promise<"updated" | "unchanged" | "missing" | "conflict"> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let remote: QboInvoice;
    try {
      remote = ((await qbo(session, realm, "GET", `invoice/${encodeURIComponent(invoiceRef)}`)) as { Invoice: QboInvoice }).Invoice;
    } catch (error) {
      if (error instanceof QboError && (error.status === 400 || error.status === 404) && /not found|does not exist|Object Not Found/i.test(error.message)) return "missing";
      throw error;
    }
    if (sameInvoice(remote, body)) return "unchanged";
    const paid = money(Number(remote.TotalAmt ?? 0)) - money(Number((remote as QboInvoice & { Balance?: number }).Balance ?? remote.TotalAmt ?? 0));
    const wanted = money(body.Line.reduce((sum: number, line: { Amount: number }) => sum + line.Amount, 0));
    if (paid > 0.004 && wanted < paid - 0.004) throw new Error(`Invoice ${number} was edited below the ${paid.toFixed(2)} already paid in QuickBooks. Fix it in QuickBooks.`);
    try {
      await qbo(session, realm, "POST", "invoice", { ...body, Id: remote.Id, SyncToken: remote.SyncToken, sparse: true }, requestId("invoice-update", invoiceRef, { ...body, sync: remote.SyncToken }));
      return "updated";
    } catch (error) {
      // 5010: stale object (edited in QuickBooks between our read and write). Read again once.
      if (error instanceof QboError && error.faultCode === "5010" && attempt === 0) continue;
      throw error;
    }
  }
  return "conflict";
}

const quote = (value: string) => value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const money = (value: number) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
/** QuickBooks names cannot hold colons, tabs or line breaks and have length limits. */
const qboText = (value: string | null | undefined, max: number) => (value ?? "").replace(/[:\t\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function syncQuickBooks(deps: AppDeps, row: ConnectionRow, set: SyncSet, done: Done, result: Result): Promise<void> {
  const session: QboSession = {
    token: await accessToken(deps, row),
    // QuickBooks said 401 mid-sync: refresh once (rotating the refresh token) and carry on.
    refresh: (rejected) => accessToken(deps, row, rejected),
  };
  const realm = row.external_company_id ?? "";
  const companyId = row.company_id;

  for (const customer of set.customers) {
    if (done.customer.has(customer.id)) continue;
    try {
      const name = qboText(`${customer.first_name} ${customer.last_name}`, 100) || "Customer";
      const build = (displayName: string) => ({
        DisplayName: displayName,
        GivenName: qboText(customer.first_name, 25) || undefined,
        FamilyName: qboText(customer.last_name, 25) || undefined,
        PrimaryEmailAddr: customer.email && EMAIL.test(customer.email.trim()) ? { Address: customer.email.trim().slice(0, 100) } : undefined,
        PrimaryPhone: customer.phone ? { FreeFormNumber: customer.phone.slice(0, 21) } : undefined,
        BillAddr: customer.address1 ? { Line1: customer.address1.slice(0, 500), City: customer.city ?? undefined, CountrySubDivisionCode: customer.state ?? undefined, PostalCode: customer.postal_code?.slice(0, 30) ?? undefined } : undefined,
      });
      const existing = await qboQuery<{ Id: string }>(session, realm, `select Id from Customer where DisplayName = '${quote(name)}'`);
      let id = existing[0]?.Id;
      if (!id) {
        const create = async (displayName: string) => {
          const body = build(displayName);
          return ((await qbo(session, realm, "POST", "customer", body, requestId("customer", customer.id, body))) as { Customer: { Id: string } }).Customer.Id;
        };
        try {
          id = await create(name);
        } catch (error) {
          // 6240: the name is already used by a vendor, employee or inactive customer. Keep the books unique, not blocked.
          if (error instanceof QboError && error.faultCode === "6240") id = await create(`${name} (${customer.id.slice(-6)})`.slice(0, 100));
          else throw error;
        }
      }
      link(deps, companyId, "quickbooks", "customer", customer.id, id);
      done.customer.set(customer.id, id);
      result.customers += 1;
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : "Customer failed.");
    }
  }

  let itemId: string | null = null;
  const serviceItem = async () => {
    if (itemId) return itemId;
    const found = await qboQuery<{ Id: string }>(session, realm, `select Id from Item where Name = 'ServiceProLink Services'`);
    if (found[0]) return (itemId = found[0].Id);
    const income = await qboQuery<{ Id: string }>(session, realm, `select Id from Account where AccountType = 'Income' maxresults 1`);
    if (!income[0]?.Id) throw new Error("QuickBooks has no Income account to post invoices to. Add one in QuickBooks, then sync again.");
    const body = { Name: "ServiceProLink Services", Type: "Service", IncomeAccountRef: { value: income[0].Id } };
    const created = (await qbo(session, realm, "POST", "item", body, requestId("item", "services", body))) as { Item: { Id: string } };
    return (itemId = created.Item.Id);
  };

  const hashes = linkHashes(deps.db, companyId, "quickbooks", "invoice");
  for (const invoice of set.invoices) {
    const linkedRef = done.invoice.get(invoice.id);
    const customerRef = done.customer.get(invoice.customer_id);
    if (!customerRef) {
      if (!linkedRef) result.skipped += 1;
      continue;
    }
    try {
      const item = await serviceItem();
      type SourceLine = { name?: string; description?: string; qty?: number; unitPrice?: number; total?: number };
      const source = (JSON.parse(invoice.lines_json || "[]") as SourceLine[]).filter((line) => money(Number(line.total)) !== 0);
      const entries = (source.length ? source : [{ name: invoice.title ?? invoice.number, total: money(invoice.total - invoice.tax) } as SourceLine]).map((line) => {
        const total = money(Number(line.total));
        const qty = Number(line.qty);
        const unit = Number(line.unitPrice);
        const exact = qty > 0 && money(qty * unit) === total;
        return { description: [line.name, line.description].filter(Boolean).join(" - ").slice(0, 4000) || "Service", total, qty: exact ? qty : 1, unit: exact ? unit : total };
      });
      // Sales tax is a plain line (its own total, not taxed again) so the QuickBooks total equals what the customer owes.
      if (invoice.tax > 0) entries.push({ description: "Sales tax", total: money(invoice.tax), qty: 1, unit: money(invoice.tax) });
      const drift = money(invoice.total - entries.reduce((sum, entry) => sum + entry.total, 0));
      if (drift !== 0) entries.push({ description: "Adjustment", total: drift, qty: 1, unit: drift });
      const body = {
        CustomerRef: { value: customerRef },
        DocNumber: invoice.number.slice(0, 21),
        TxnDate: invoice.created_at.slice(0, 10),
        DueDate: invoice.due_date ?? undefined,
        Line: entries.map((entry) => ({
          Amount: entry.total,
          DetailType: "SalesItemLineDetail",
          Description: entry.description,
          SalesItemLineDetail: { ItemRef: { value: item }, Qty: entry.qty, UnitPrice: entry.unit, TaxCodeRef: { value: "NON" } },
        })),
      };
      const hash = createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 32);

      if (linkedRef) {
        // Already sent. Push an edit only when the local invoice changed since it was last sent.
        if (hashes.get(invoice.id) === hash) continue;
        const outcome = await updateQboInvoice(session, realm, linkedRef, body, invoice.number);
        if (outcome === "updated") result.updated += 1;
        if (outcome === "unchanged" || outcome === "updated") link(deps, companyId, "quickbooks", "invoice", invoice.id, linkedRef, hash);
        if (outcome === "missing") result.errors.push(`Invoice ${invoice.number} was deleted in QuickBooks. Restore it there, or remove the link, before syncing again.`);
        if (outcome === "conflict") result.conflicts += 1;
        continue;
      }

      // Already in QuickBooks (a lost response, or links cleared)? Link it instead of creating a second invoice.
      const twin = await qboQuery<{ Id: string; SyncToken: string; TotalAmt?: number; CustomerRef?: { value?: string } }>(session, realm, `select * from Invoice where DocNumber = '${quote(body.DocNumber)}'`);
      const same = twin.find((candidate) => candidate.CustomerRef?.value === customerRef);
      let invoiceRef = same?.Id;
      if (invoiceRef) {
        result.matched += 1;
        // The linked copy may be older than the local invoice (edited while the link was missing).
        const outcome = await updateQboInvoice(session, realm, invoiceRef, body, invoice.number);
        if (outcome === "updated") {
          result.updated += 1;
          result.matched -= 1;
        }
        if (outcome === "conflict") result.conflicts += 1;
      } else {
        const created = (await qbo(session, realm, "POST", "invoice", body, requestId("invoice", invoice.id, body))) as { Invoice: { Id: string } };
        invoiceRef = created.Invoice.Id;
        result.invoices += 1;
      }
      link(deps, companyId, "quickbooks", "invoice", invoice.id, invoiceRef, hash);
      done.invoice.set(invoice.id, invoiceRef);
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : "Invoice failed.");
    }
  }

  for (const payment of set.payments) {
    if (done.payment.has(payment.id) || !payment.invoice_id) continue;
    const invoiceRef = done.invoice.get(payment.invoice_id);
    const invoice = set.invoices.find((entry) => entry.id === payment.invoice_id);
    const customerRef = invoice ? done.customer.get(invoice.customer_id) : undefined;
    if (!invoiceRef || !customerRef) {
      result.skipped += 1;
      continue;
    }
    try {
      const amount = money(payment.amount);
      const body = {
        CustomerRef: { value: customerRef },
        TotalAmt: amount,
        TxnDate: payment.created_at.slice(0, 10),
        PaymentRefNum: payment.id.slice(-21),
        PrivateNote: `ServiceProLink payment ${payment.id} (${payment.method})`.slice(0, 4000),
        Line: [{ Amount: amount, LinkedTxn: [{ TxnId: invoiceRef, TxnType: "Invoice" }] }],
      };
      const created = (await qbo(session, realm, "POST", "payment", body, requestId("payment", payment.id, body))) as { Payment: { Id: string } };
      link(deps, companyId, "quickbooks", "payment", payment.id, created.Payment.Id);
      done.payment.set(payment.id, created.Payment.Id);
      result.payments += 1;
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : "Payment failed.");
    }
  }

  if (set.expenses.some((expense) => !done.expense.has(expense.id))) {
    try {
      const bank = await qboQuery<{ Id: string }>(session, realm, `select Id from Account where AccountType = 'Bank' maxresults 1`);
      const cards = await qboQuery<{ Id: string }>(session, realm, `select Id from Account where AccountType = 'Credit Card' maxresults 1`);
      const expenseAccounts = await qboQuery<{ Id: string; Name: string }>(session, realm, `select Id, Name from Account where AccountType = 'Expense' maxresults 200`);
      const pick = (category: string) => expenseAccounts.find((account) => account.Name.toLowerCase().includes(category.toLowerCase().split(" ")[0]))?.Id ?? expenseAccounts[0]?.Id;
      for (const expense of set.expenses) {
        if (done.expense.has(expense.id)) continue;
        const method = (expense.payment_method ?? "").toLowerCase();
        const wantsCard = method.includes("card");
        const paidFrom = wantsCard && cards[0] ? cards[0].Id : bank[0]?.Id;
        const category = pick(expense.category);
        if (!paidFrom || !category || !(money(expense.amount) > 0)) {
          result.skipped += 1;
          continue;
        }
        try {
          const body = {
            // A credit-card Purchase must be paid from a Credit Card account; without one it is booked as cash from the bank.
            PaymentType: wantsCard && cards[0] ? "CreditCard" : method.includes("check") ? "Check" : "Cash",
            AccountRef: { value: paidFrom },
            TxnDate: expense.spent_on,
            PrivateNote: `${expense.vendor}${expense.description ? ` - ${expense.description}` : ""} (ServiceProLink)`.slice(0, 4000),
            Line: [{ Amount: money(expense.amount), DetailType: "AccountBasedExpenseLineDetail", Description: `${expense.category}: ${expense.vendor}`.slice(0, 4000), AccountBasedExpenseLineDetail: { AccountRef: { value: category } } }],
          };
          const created = (await qbo(session, realm, "POST", "purchase", body, requestId("purchase", expense.id, body))) as { Purchase: { Id: string } };
          link(deps, companyId, "quickbooks", "expense", expense.id, created.Purchase.Id);
          done.expense.set(expense.id, created.Purchase.Id);
          result.expenses += 1;
        } catch (error) {
          result.errors.push(error instanceof Error ? error.message : "Expense failed.");
        }
      }
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : "Expenses failed.");
    }
  }
}


async function syncWave(deps: AppDeps, row: ConnectionRow, set: SyncSet, done: Done, result: Result): Promise<void> {
  const token = await accessToken(deps, row);
  const businessId = row.external_company_id ?? "";
  const companyId = row.company_id;
  const check = (output: unknown, label: string) => {
    const value = output as { didSucceed?: boolean; inputErrors?: { message: string }[] };
    if (!value?.didSucceed) throw new Error(`Wave ${label}: ${value?.inputErrors?.[0]?.message ?? "failed"}`);
  };
  for (const customer of set.customers) {
    if (done.customer.has(customer.id)) continue;
    try {
      const data = await wave(token, `mutation ($input: CustomerCreateInput!) { customerCreate(input: $input) { didSucceed inputErrors { message } customer { id } } }`, {
        input: { businessId, name: `${customer.first_name} ${customer.last_name}`.trim(), firstName: customer.first_name, lastName: customer.last_name || undefined, email: customer.email ?? undefined, phone: customer.phone ?? undefined },
      });
      const output = data.customerCreate as { customer?: { id: string } };
      check(output, "customer");
      link(deps, companyId, "wave", "customer", customer.id, output.customer?.id ?? "");
      done.customer.set(customer.id, output.customer?.id ?? "");
      result.customers += 1;
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : "Customer failed.");
    }
  }
  // One "ServiceProLink Services" product per Wave business, remembered across syncs (each sync used to create another one).
  let productId: string | null = linked(deps.db, companyId, "wave", "product").get(`spl-services:${businessId}`) ?? null;
  const product = async () => {
    if (productId) return productId;
    const accounts = (await wave(token, `query ($id: ID!) { business(id: $id) { accounts(types: [INCOME], page: 1, pageSize: 20) { edges { node { id name } } } } }`, { id: businessId })) as { business?: { accounts?: { edges: { node: { id: string } }[] } } };
    const income = accounts.business?.accounts?.edges?.[0]?.node.id;
    const data = await wave(token, `mutation ($input: ProductCreateInput!) { productCreate(input: $input) { didSucceed inputErrors { message } product { id } } }`, {
      input: { businessId, name: "ServiceProLink Services", unitPrice: "0", incomeAccountId: income },
    });
    const output = data.productCreate as { product?: { id: string } };
    check(output, "product");
    productId = output.product?.id ?? "";
    if (productId) link(deps, companyId, "wave", "product", `spl-services:${businessId}`, productId);
    return productId;
  };
  for (const invoice of set.invoices) {
    if (done.invoice.has(invoice.id)) continue;
    const customerId = done.customer.get(invoice.customer_id);
    if (!customerId) {
      result.skipped += 1;
      continue;
    }
    try {
      // Positive lines are items; discount lines (negative) become Wave's one FIXED discount (Wave allows max 1 and no negative items);
      // sales tax is a plain item (Wave sales taxes need tax ids per business), so the Wave total equals what the customer owes.
      type SourceLine = { name?: string; description?: string; qty?: number; unitPrice?: number; total?: number };
      const source = (JSON.parse(invoice.lines_json || "[]") as SourceLine[]).filter((line) => money(Number(line.total)) !== 0);
      const label = (line: SourceLine) => [line.name, line.description].filter(Boolean).join(" - ").slice(0, 1000) || "Service";
      const positive = source.filter((line) => Number(line.total) > 0);
      const items = (positive.length ? positive : [{ name: invoice.title ?? invoice.number, total: money(invoice.total - invoice.tax) } as SourceLine]).map((line) => {
        const total = money(Number(line.total));
        const qty = Number(line.qty);
        const unit = Number(line.unitPrice);
        const exact = qty > 0 && money(qty * unit) === total;
        return { description: label(line), qty: exact ? qty : 1, unit: exact ? unit : total, total };
      });
      if (invoice.tax > 0) items.push({ description: "Sales tax", qty: 1, unit: money(invoice.tax), total: money(invoice.tax) });
      const negatives = source.filter((line) => Number(line.total) < 0);
      let discount = money(-negatives.reduce((sum, line) => sum + Number(line.total), 0));
      const drift = money(invoice.total - (items.reduce((sum, item) => sum + item.total, 0) - discount));
      if (drift > 0) items.push({ description: "Adjustment", qty: 1, unit: drift, total: drift });
      else if (drift < 0) discount = money(discount - drift);
      const productRef = await product();
      const data = await wave(token, `mutation ($input: InvoiceCreateInput!) { invoiceCreate(input: $input) { didSucceed inputErrors { message } invoice { id } } }`, {
        input: {
          businessId,
          customerId,
          invoiceNumber: invoice.number,
          invoiceDate: invoice.created_at.slice(0, 10),
          dueDate: invoice.due_date ?? undefined,
          items: items.map((item) => ({ productId: productRef, description: item.description, quantity: String(item.qty), unitPrice: String(item.unit) })),
          ...(discount > 0 ? { discounts: [{ discountType: "FIXED", amount: String(discount), name: (negatives.map((line) => line.name).filter(Boolean).join(", ") || "Discount").slice(0, 200) }] } : {}),
        },
      });
      const output = data.invoiceCreate as { invoice?: { id: string } };
      check(output, "invoice");
      link(deps, companyId, "wave", "invoice", invoice.id, output.invoice?.id ?? "");
      result.invoices += 1;
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : "Invoice failed.");
    }
  }
  result.skipped += set.payments.filter((payment) => !done.payment.has(payment.id)).length;
  const pending = set.expenses.filter((expense) => !done.expense.has(expense.id));
  if (pending.length) {
    const accounts = (await wave(token, `query ($id: ID!) { business(id: $id) { isClassicAccounting accounts(page: 1, pageSize: 200) { edges { node { id name type { value } subtype { value } } } } } }`, { id: businessId })) as {
      business?: { isClassicAccounting?: boolean; accounts?: { edges: { node: { id: string; name: string; type: { value: string }; subtype: { value: string } } }[] } };
    };
    if (accounts.business?.isClassicAccounting) {
      result.skipped += pending.length;
      result.errors.push("Wave classic accounting cannot take expenses over the API. Use the CSV export.");
      return;
    }
    const nodes = accounts.business?.accounts?.edges.map((edge) => edge.node) ?? [];
    const anchor = nodes.find((node) => node.subtype.value === "CASH_AND_BANK")?.id;
    const expenseAccounts = nodes.filter((node) => node.type.value === "EXPENSE");
    for (const expense of pending) {
      const line = expenseAccounts.find((node) => node.name.toLowerCase().includes(expense.category.toLowerCase().split(" ")[0]))?.id ?? expenseAccounts[0]?.id;
      if (!anchor || !line) {
        result.skipped += 1;
        continue;
      }
      try {
        const data = await wave(token, `mutation ($input: MoneyTransactionCreateInput!) { moneyTransactionCreate(input: $input) { didSucceed inputErrors { message } transaction { id } } }`, {
          input: {
            businessId,
            externalId: `spl-${expense.id}`,
            date: expense.spent_on,
            description: `${expense.vendor}${expense.description ? ` - ${expense.description}` : ""}`.slice(0, 250),
            anchor: { accountId: anchor, amount: expense.amount, direction: "WITHDRAWAL" },
            lineItems: [{ accountId: line, amount: expense.amount, balance: "INCREASE" }],
          },
        });
        const output = data.moneyTransactionCreate as { transaction?: { id: string } };
        check(output, "expense");
        link(deps, companyId, "wave", "expense", expense.id, output.transaction?.id ?? "");
        result.expenses += 1;
      } catch (error) {
        result.errors.push(error instanceof Error ? error.message : "Expense failed.");
      }
    }
  }
}

/* ---------------- CSV export ---------------- */

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Owner-only CSV for bookkeepers and free-Wave users. format=bookkeeper (all columns) or bank (Date, Description, Amount). */
export function exportCsv(deps: AppDeps, user: SessionUser, query: { period?: string | null; type?: string | null; format?: string | null }): { filename: string; body: string } {
  assertFinance(deps.db, user);
  const period = resolvePeriod(deps.db, user.companyId, query.period ?? "this_year", deps.now());
  const type = ["invoices", "payments", "expenses"].includes(String(query.type)) ? String(query.type) : "all";
  const bank = query.format === "bank";
  const inside = (iso: string) => (!period.from || iso >= period.from) && (!period.to || iso < period.to);
  const rows: { date: string; type: string; reference: string; name: string; category: string; description: string; amount: number; job: string; method: string; status: string }[] = [];
  const jobs = new Map(many<{ id: string; number: string }>(deps.db, `SELECT id, number FROM jobs WHERE company_id = ?`, user.companyId).map((job) => [job.id, job.number]));
  if (type === "all" || type === "invoices") {
    for (const invoice of invoiceBalances(deps.db, user.companyId)) {
      if (!inside(invoice.createdAt)) continue;
      rows.push({ date: invoice.createdAt.slice(0, 10), type: "Invoice", reference: invoice.number, name: invoice.customerName, category: "Sales", description: `Invoice ${invoice.number}`, amount: invoice.total, job: invoice.jobId ? jobs.get(invoice.jobId) ?? "" : "", method: "", status: invoice.status });
    }
  }
  if (type === "all" || type === "payments") {
    const payments = many<{ id: string; invoice_number: string | null; estimate_number: string | null; job_id: string | null; amount: number; method: string; created_at: string; first_name: string | null; last_name: string | null; purpose: string }>(
      deps.db,
      `SELECT p.id, i.number AS invoice_number, e.number AS estimate_number, p.job_id, p.amount, p.method, p.created_at, p.purpose, c.first_name, c.last_name
       FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id LEFT JOIN estimates e ON e.id = p.estimate_id
       LEFT JOIN customers c ON c.id = COALESCE(i.customer_id, e.customer_id)
       WHERE p.company_id = ? AND p.status = 'succeeded' ORDER BY p.created_at`,
      user.companyId,
    );
    for (const payment of payments) {
      if (!inside(payment.created_at)) continue;
      const refund = payment.purpose === "refund" || payment.amount < 0;
      rows.push({ date: payment.created_at.slice(0, 10), type: refund ? "Refund" : "Payment", reference: payment.invoice_number ?? payment.estimate_number ?? "", name: `${payment.first_name ?? ""} ${payment.last_name ?? ""}`.trim(), category: refund ? "Refund" : payment.purpose === "deposit" ? "Deposit" : "Invoice payment", description: `${refund ? "Refund" : payment.purpose === "deposit" ? "Deposit" : "Payment"} ${payment.invoice_number ?? payment.estimate_number ?? ""}`.trim(), amount: payment.amount, job: payment.job_id ? jobs.get(payment.job_id) ?? "" : "", method: payment.method, status: "succeeded" });
    }
  }
  if (type === "all" || type === "expenses") {
    for (const expense of many<{ spent_on: string; vendor: string; category: string; description: string | null; amount: number; job_id: string | null; payment_method: string | null; id: string }>(deps.db, `SELECT * FROM expenses WHERE company_id = ? ORDER BY spent_on`, user.companyId)) {
      if (!inside(`${expense.spent_on}T12:00:00.000Z`)) continue;
      rows.push({ date: expense.spent_on, type: "Expense", reference: expense.id, name: expense.vendor, category: expense.category, description: expense.description ?? expense.vendor, amount: -Math.abs(expense.amount), job: expense.job_id ? jobs.get(expense.job_id) ?? "" : "", method: expense.payment_method ?? "", status: "" });
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  const lines = bank
    ? [["Date", "Description", "Amount"], ...rows.filter((row) => row.type !== "Invoice").map((row) => [row.date, `${row.name} - ${row.description}`, row.amount.toFixed(2)])]
    : [["Date", "Type", "Reference", "Customer or vendor", "Category", "Description", "Amount", "Job", "Method", "Status"], ...rows.map((row) => [row.date, row.type, row.reference, row.name, row.category, row.description, row.amount.toFixed(2), row.job, row.method, row.status])];
  const body = lines.map((line) => line.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return { filename: `serviceprolink-${type}-${period.key}${bank ? "-bank" : ""}.csv`, body };
}

