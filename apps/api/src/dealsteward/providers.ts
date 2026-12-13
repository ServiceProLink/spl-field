import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { canSeeEveryDeal } from "@serviceprolink/shared";
import { one, run, type DB } from "../db";
import { ApiError } from "../services/errors";
import { decryptSecret, encryptSecret } from "../services/ghlConnect";
import type { AppDeps, SessionUser } from "../services/types";

export const SIGNATURE_PROVIDERS = ["docusign", "dotloop"] as const;
export const CALENDAR_PROVIDERS = ["google_calendar", "outlook"] as const;
export type ConnectProvider = (typeof SIGNATURE_PROVIDERS)[number] | (typeof CALENDAR_PROVIDERS)[number];

export const PROVIDER_ENV: Record<ConnectProvider, { keys: string[]; label: string }> = {
  docusign: { label: "DocuSign", keys: ["DOCUSIGN_CLIENT_ID", "DOCUSIGN_CLIENT_SECRET", "DOCUSIGN_REDIRECT_URI"] },
  dotloop: { label: "Dotloop", keys: ["DOTLOOP_CLIENT_ID", "DOTLOOP_CLIENT_SECRET", "DOTLOOP_REDIRECT_URI"] },
  google_calendar: { label: "Google Calendar", keys: ["GOOGLE_CALENDAR_CLIENT_ID", "GOOGLE_CALENDAR_CLIENT_SECRET", "GOOGLE_CALENDAR_REDIRECT_URI"] },
  outlook: { label: "Outlook", keys: ["OUTLOOK_CLIENT_ID", "OUTLOOK_CLIENT_SECRET", "OUTLOOK_REDIRECT_URI"] },
};

export type ProviderCall = { method: string; url: string; headers: Record<string, string>; body?: string };
export type ProviderResult = { status: number; body: string; bytes?: Buffer };
export type ProviderTransport = (call: ProviderCall) => Promise<ProviderResult>;

const defaultTransport: ProviderTransport = async (call) => {
  const response = await fetch(call.url, { method: call.method, headers: call.headers, body: call.body });
  const bytes = Buffer.from(await response.arrayBuffer());
  const type = response.headers.get("content-type") || "";
  if (type.includes("pdf") || type.includes("octet-stream")) return { status: response.status, body: "", bytes };
  return { status: response.status, body: bytes.toString("utf8") };
};

let transport: ProviderTransport = defaultTransport;
const calls: ProviderCall[] = [];

export function setProviderTransport(next: ProviderTransport | null): void {
  transport = next ?? defaultTransport;
  calls.length = 0;
}

export function providerCalls(): ProviderCall[] {
  return calls;
}

async function request(call: ProviderCall): Promise<ProviderResult> {
  calls.push(call);
  return transport(call);
}

export function providerConfigured(provider: ConnectProvider): boolean {
  return PROVIDER_ENV[provider].keys.every((key) => Boolean(process.env[key]?.trim()));
}

function env(name: string): string {
  return process.env[name]?.trim() || "";
}

function brokerOnly(user: SessionUser): void {
  if (!canSeeEveryDeal(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the managing broker can connect a brokerage account.");
}

type Conn = {
  company_id: string;
  provider: string;
  access_token_enc: string;
  refresh_token_enc: string | null;
  expires_at: string | null;
  account_id: string | null;
  account_label: string | null;
  base_uri: string | null;
  connected_by: string;
  updated_at: string;
};

function connection(db: DB, companyId: string, provider: string): Conn | undefined {
  return one<Conn>(db, `SELECT * FROM brokerage_provider_connections WHERE company_id = ? AND provider = ?`, companyId, provider);
}

export function connectionStatus(db: DB, companyId: string) {
  return (Object.keys(PROVIDER_ENV) as ConnectProvider[]).map((provider) => {
    const row = connection(db, companyId, provider);
    return {
      provider,
      label: PROVIDER_ENV[provider].label,
      configured: providerConfigured(provider),
      connected: Boolean(row),
      accountLabel: row?.account_label ?? null,
      env: PROVIDER_ENV[provider].keys,
      webhookSecret: provider === "docusign" ? "DOCUSIGN_CONNECT_SECRET" : provider === "dotloop" ? "DOTLOOP_WEBHOOK_SECRET" : null,
    };
  });
}

function oauthBase(provider: ConnectProvider): { auth: string; token: string; scope: string } {
  if (provider === "docusign") {
    const base = env("DOCUSIGN_OAUTH_BASE") || "https://account.docusign.com";
    return { auth: `${base}/oauth/auth`, token: `${base}/oauth/token`, scope: "signature" };
  }
  if (provider === "dotloop") return { auth: "https://auth.dotloop.com/oauth/authorize", token: "https://auth.dotloop.com/oauth/token", scope: "public" };
  if (provider === "google_calendar") return { auth: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token", scope: "https://www.googleapis.com/auth/calendar" };
  return { auth: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize", token: "https://login.microsoftonline.com/common/oauth2/v2.0/token", scope: "offline_access https://graph.microsoft.com/Calendars.ReadWrite" };
}

function client(provider: ConnectProvider): { id: string; secret: string; redirect: string } {
  if (provider === "docusign") return { id: env("DOCUSIGN_CLIENT_ID"), secret: env("DOCUSIGN_CLIENT_SECRET"), redirect: env("DOCUSIGN_REDIRECT_URI") };
  if (provider === "dotloop") return { id: env("DOTLOOP_CLIENT_ID"), secret: env("DOTLOOP_CLIENT_SECRET"), redirect: env("DOTLOOP_REDIRECT_URI") };
  if (provider === "google_calendar") return { id: env("GOOGLE_CALENDAR_CLIENT_ID"), secret: env("GOOGLE_CALENDAR_CLIENT_SECRET"), redirect: env("GOOGLE_CALENDAR_REDIRECT_URI") };
  return { id: env("OUTLOOK_CLIENT_ID"), secret: env("OUTLOOK_CLIENT_SECRET"), redirect: env("OUTLOOK_REDIRECT_URI") };
}

export function startConnect(deps: AppDeps, user: SessionUser, provider: ConnectProvider): { url: string } {
  brokerOnly(user);
  if (!providerConfigured(provider)) throw new ApiError(404, "NOT_CONFIGURED", `${PROVIDER_ENV[provider].label} is not configured on this server.`);
  const spec = oauthBase(provider);
  const creds = client(provider);
  const state = randomBytes(24).toString("base64url");
  const expires = new Date(deps.now().getTime() + 15 * 60_000).toISOString();
  run(deps.db, `INSERT INTO provider_oauth_states (state, company_id, user_id, provider, expires_at) VALUES (?, ?, ?, ?, ?)`, state, user.companyId, user.id, provider, expires);
  const url = new URL(spec.auth);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", creds.id);
  url.searchParams.set("redirect_uri", creds.redirect);
  url.searchParams.set("scope", spec.scope);
  url.searchParams.set("state", state);
  if (provider === "google_calendar" || provider === "outlook") url.searchParams.set("access_type", "offline");
  return { url: url.toString() };
}

async function tokenRequest(provider: ConnectProvider, body: URLSearchParams): Promise<{ access_token: string; refresh_token?: string; expires_in?: number }> {
  const creds = client(provider);
  const spec = oauthBase(provider);
  body.set("client_id", creds.id);
  body.set("client_secret", creds.secret);
  const result = await request({
    method: "POST",
    url: spec.token,
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${creds.id}:${creds.secret}`).toString("base64")}` },
    body: body.toString(),
  });
  if (result.status >= 400) throw new ApiError(502, "PROVIDER", `${PROVIDER_ENV[provider].label} did not accept the token exchange.`);
  return JSON.parse(result.body) as { access_token: string; refresh_token?: string; expires_in?: number };
}

async function identify(provider: ConnectProvider, accessToken: string): Promise<{ accountId: string; label: string; baseUri: string | null }> {
  if (provider === "docusign") {
    const base = env("DOCUSIGN_OAUTH_BASE") || "https://account.docusign.com";
    const result = await request({ method: "GET", url: `${base}/oauth/userinfo`, headers: { authorization: `Bearer ${accessToken}` } });
    const body = JSON.parse(result.body) as { accounts?: { account_id: string; account_name?: string; base_uri?: string; is_default?: boolean }[] };
    const account = body.accounts?.find((item) => item.is_default) ?? body.accounts?.[0];
    if (!account) throw new ApiError(502, "PROVIDER", "DocuSign did not return an account for this brokerage.");
    return { accountId: account.account_id, label: account.account_name || "DocuSign", baseUri: account.base_uri || null };
  }
  if (provider === "dotloop") {
    const result = await request({ method: "GET", url: "https://api-gateway.dotloop.com/public/v2/profile", headers: { authorization: `Bearer ${accessToken}` } });
    const body = JSON.parse(result.body) as { data?: { id?: string | number; name?: string }; id?: string; name?: string };
    const idValue = body.data?.id ?? body.id;
    if (idValue == null) throw new ApiError(502, "PROVIDER", "Dotloop did not return a profile for this brokerage.");
    return { accountId: String(idValue), label: body.data?.name || body.name || "Dotloop", baseUri: null };
  }
  return { accountId: provider, label: PROVIDER_ENV[provider].label, baseUri: null };
}

export async function finishConnect(deps: AppDeps, provider: ConnectProvider, code: string, state: string): Promise<{ companyId: string }> {
  if (!providerConfigured(provider)) throw new ApiError(404, "NOT_CONFIGURED", `${PROVIDER_ENV[provider].label} is not configured on this server.`);
  const saved = one<{ company_id: string; user_id: string; provider: string; expires_at: string }>(deps.db, `SELECT company_id, user_id, provider, expires_at FROM provider_oauth_states WHERE state = ?`, state);
  if (!saved || saved.provider !== provider || saved.expires_at < deps.now().toISOString()) throw new ApiError(400, "BAD_STATE", "That connection link expired. Start again from Integrations.");
  run(deps.db, `DELETE FROM provider_oauth_states WHERE state = ?`, state);
  const creds = client(provider);
  const form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: creds.redirect });
  const tokens = await tokenRequest(provider, form);
  const who = await identify(provider, tokens.access_token);
  const expires = tokens.expires_in ? new Date(deps.now().getTime() + tokens.expires_in * 1000).toISOString() : null;
  run(
    deps.db,
    `INSERT INTO brokerage_provider_connections (
      company_id, provider, access_token_enc, refresh_token_enc, expires_at, account_id, account_label, base_uri, connected_by, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(company_id, provider) DO UPDATE SET
      access_token_enc = excluded.access_token_enc,
      refresh_token_enc = COALESCE(excluded.refresh_token_enc, brokerage_provider_connections.refresh_token_enc),
      expires_at = excluded.expires_at,
      account_id = excluded.account_id,
      account_label = excluded.account_label,
      base_uri = excluded.base_uri,
      connected_by = excluded.connected_by,
      updated_at = excluded.updated_at`,
    saved.company_id,
    provider,
    encryptSecret(tokens.access_token),
    tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null,
    expires,
    who.accountId,
    who.label,
    who.baseUri,
    saved.user_id,
    deps.now().toISOString(),
  );
  return { companyId: saved.company_id };
}

export function disconnectProvider(deps: AppDeps, user: SessionUser, provider: ConnectProvider): { disconnected: true } {
  brokerOnly(user);
  run(deps.db, `DELETE FROM brokerage_provider_connections WHERE company_id = ? AND provider = ?`, user.companyId, provider);
  return { disconnected: true };
}

export async function accessToken(deps: AppDeps, companyId: string, provider: ConnectProvider): Promise<Conn & { token: string }> {
  const row = connection(deps.db, companyId, provider);
  if (!row) throw new ApiError(409, "NOT_CONNECTED", `Connect this brokerage's own ${PROVIDER_ENV[provider].label} account first.`);
  const fresh = row.expires_at && Date.parse(row.expires_at) > deps.now().getTime() + 60_000;
  if (fresh || !row.refresh_token_enc) return { ...row, token: decryptSecret(row.access_token_enc) };
  const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: decryptSecret(row.refresh_token_enc) });
  const tokens = await tokenRequest(provider, form);
  const expires = tokens.expires_in ? new Date(deps.now().getTime() + tokens.expires_in * 1000).toISOString() : null;
  run(
    deps.db,
    `UPDATE brokerage_provider_connections SET access_token_enc = ?, refresh_token_enc = COALESCE(?, refresh_token_enc), expires_at = ?, updated_at = ? WHERE company_id = ? AND provider = ?`,
    encryptSecret(tokens.access_token),
    tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null,
    expires,
    deps.now().toISOString(),
    companyId,
    provider,
  );
  const next = connection(deps.db, companyId, provider);
  if (!next) throw new ApiError(409, "NOT_CONNECTED", "The brokerage connection disappeared during refresh.");
  return { ...next, token: tokens.access_token };
}

export async function docusignCreate(deps: AppDeps, companyId: string, input: { subject: string; name: string; pdf: Buffer; signers: { name: string; email: string }[] }): Promise<string> {
  const conn = await accessToken(deps, companyId, "docusign");
  const url = `${conn.base_uri}/restapi/v2.1/accounts/${conn.account_id}/envelopes`;
  const result = await request({
    method: "POST",
    url,
    headers: { authorization: `Bearer ${conn.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      emailSubject: input.subject,
      status: "sent",
      documents: [{ documentBase64: input.pdf.toString("base64"), name: input.name, documentId: "1", fileExtension: "pdf" }],
      recipients: { signers: input.signers.map((signer, index) => ({ email: signer.email, name: signer.name, recipientId: String(index + 1) })) },
    }),
  });
  if (result.status >= 400) throw new ApiError(502, "PROVIDER", "DocuSign did not create the envelope on this brokerage's account.");
  const body = JSON.parse(result.body) as { envelopeId?: string };
  if (!body.envelopeId) throw new ApiError(502, "PROVIDER", "DocuSign did not return an envelope id.");
  return body.envelopeId;
}

export async function docusignStatus(deps: AppDeps, companyId: string, envelopeId: string): Promise<{ status: string; completedAt: string | null }> {
  const conn = await accessToken(deps, companyId, "docusign");
  const result = await request({ method: "GET", url: `${conn.base_uri}/restapi/v2.1/accounts/${conn.account_id}/envelopes/${envelopeId}`, headers: { authorization: `Bearer ${conn.token}` } });
  const body = JSON.parse(result.body || "{}") as { status?: string; completedDateTime?: string };
  return { status: body.status || "unknown", completedAt: body.completedDateTime || null };
}

export async function docusignDownload(deps: AppDeps, companyId: string, envelopeId: string): Promise<{ pdf: Buffer; certificate: Buffer }> {
  const conn = await accessToken(deps, companyId, "docusign");
  const headers = { authorization: `Bearer ${conn.token}` };
  const pdf = await request({ method: "GET", url: `${conn.base_uri}/restapi/v2.1/accounts/${conn.account_id}/envelopes/${envelopeId}/documents/combined`, headers });
  const certificate = await request({ method: "GET", url: `${conn.base_uri}/restapi/v2.1/accounts/${conn.account_id}/envelopes/${envelopeId}/documents/certificate`, headers });
  if (!pdf.bytes || !certificate.bytes) throw new ApiError(502, "PROVIDER", "DocuSign did not return the signed PDF and certificate. The envelope stays in the brokerage's DocuSign account.");
  return { pdf: pdf.bytes, certificate: certificate.bytes };
}

export async function docusignCompleted(deps: AppDeps, companyId: string): Promise<{ id: string; title: string; completedAt: string | null }[]> {
  const conn = await accessToken(deps, companyId, "docusign");
  const result = await request({
    method: "GET",
    url: `${conn.base_uri}/restapi/v2.1/accounts/${conn.account_id}/envelopes?from_date=2020-01-01&status=completed`,
    headers: { authorization: `Bearer ${conn.token}` },
  });
  const body = JSON.parse(result.body || "{}") as { envelopes?: { envelopeId: string; emailSubject?: string; completedDateTime?: string }[] };
  return (body.envelopes ?? []).map((item) => ({ id: item.envelopeId, title: item.emailSubject || "DocuSign envelope", completedAt: item.completedDateTime || null }));
}

export async function dotloopCreate(deps: AppDeps, companyId: string, name: string): Promise<string> {
  const conn = await accessToken(deps, companyId, "dotloop");
  const result = await request({
    method: "POST",
    url: `https://api-gateway.dotloop.com/public/v2/profile/${conn.account_id}/loop`,
    headers: { authorization: `Bearer ${conn.token}`, "content-type": "application/json" },
    body: JSON.stringify({ name, status: "UNDER_CONTRACT" }),
  });
  if (result.status >= 400) throw new ApiError(502, "PROVIDER", "Dotloop did not create the loop on this brokerage's account.");
  const body = JSON.parse(result.body) as { data?: { id?: string | number } };
  if (body.data?.id == null) throw new ApiError(502, "PROVIDER", "Dotloop did not return a loop id.");
  return String(body.data.id);
}

export async function dotloopStatus(deps: AppDeps, companyId: string, loopId: string): Promise<{ status: string; completedAt: string | null }> {
  const conn = await accessToken(deps, companyId, "dotloop");
  const result = await request({ method: "GET", url: `https://api-gateway.dotloop.com/public/v2/profile/${conn.account_id}/loop/${loopId}`, headers: { authorization: `Bearer ${conn.token}` } });
  const body = JSON.parse(result.body || "{}") as { data?: { status?: string; updated?: string; completed?: boolean } };
  const status = body.data?.completed || body.data?.status === "SOLD" || body.data?.status === "ARCHIVED" ? "completed" : body.data?.status || "unknown";
  return { status, completedAt: status === "completed" ? body.data?.updated || null : null };
}

export async function dotloopDownload(deps: AppDeps, companyId: string, loopId: string): Promise<{ pdf: Buffer; name: string }> {
  const conn = await accessToken(deps, companyId, "dotloop");
  const headers = { authorization: `Bearer ${conn.token}` };
  const list = await request({ method: "GET", url: `https://api-gateway.dotloop.com/public/v2/profile/${conn.account_id}/loop/${loopId}/document`, headers });
  const body = JSON.parse(list.body || "{}") as { data?: { id: string | number; name?: string }[] };
  const doc = body.data?.[0];
  if (!doc) throw new ApiError(502, "PROVIDER", "Dotloop did not list a signed document. The loop stays in the brokerage's Dotloop account.");
  const file = await request({ method: "GET", url: `https://api-gateway.dotloop.com/public/v2/profile/${conn.account_id}/loop/${loopId}/document/${doc.id}/pdf`, headers });
  if (!file.bytes) throw new ApiError(502, "PROVIDER", "Dotloop did not return the signed PDF.");
  return { pdf: file.bytes, name: doc.name || "Dotloop document" };
}

export async function dotloopCompleted(deps: AppDeps, companyId: string): Promise<{ id: string; title: string; completedAt: string | null }[]> {
  const conn = await accessToken(deps, companyId, "dotloop");
  const result = await request({ method: "GET", url: `https://api-gateway.dotloop.com/public/v2/profile/${conn.account_id}/loop?batch_size=20`, headers: { authorization: `Bearer ${conn.token}` } });
  const body = JSON.parse(result.body || "{}") as { data?: { id: string | number; name?: string; status?: string; updated?: string; completed?: boolean }[] };
  return (body.data ?? [])
    .filter((item) => item.completed || item.status === "SOLD" || item.status === "ARCHIVED")
    .map((item) => ({ id: String(item.id), title: item.name || "Dotloop loop", completedAt: item.updated || null }));
}

export function verifyWebhook(provider: "docusign" | "dotloop", raw: string, signature: string | null): void {
  const secretName = provider === "docusign" ? "DOCUSIGN_CONNECT_SECRET" : "DOTLOOP_WEBHOOK_SECRET";
  const secret = env(secretName);
  if (!providerConfigured(provider)) throw new ApiError(404, "NOT_CONFIGURED", `${PROVIDER_ENV[provider].label} is not configured on this server.`);
  if (!secret) throw new ApiError(503, "NOT_CONFIGURED", `Set ${secretName} before accepting ${PROVIDER_ENV[provider].label} webhooks. Polling still works.`);
  const digest = createHmac("sha256", secret).update(raw).digest("base64");
  const left = Buffer.from(digest);
  const right = Buffer.from(signature || "");
  if (left.length !== right.length || !timingSafeEqual(left, right)) throw new ApiError(401, "BAD_SIGNATURE", "The webhook signature did not match.");
}

export function companyForAccount(db: DB, provider: string, accountId: string): string | null {
  return one<{ company_id: string }>(db, `SELECT company_id FROM brokerage_provider_connections WHERE provider = ? AND account_id = ?`, provider, accountId)?.company_id ?? null;
}

export async function pushCalendar(deps: AppDeps, companyId: string, provider: "google_calendar" | "outlook", events: { title: string; start: string }[]): Promise<{ pushed: number; pulled: number }> {
  if (!providerConfigured(provider)) return { pushed: 0, pulled: 0 };
  const conn = await accessToken(deps, companyId, provider);
  const headers = { authorization: `Bearer ${conn.token}`, "content-type": "application/json" };
  if (provider === "google_calendar") {
    for (const event of events.slice(0, 20)) {
      await request({ method: "POST", url: "https://www.googleapis.com/calendar/v3/calendars/primary/events", headers, body: JSON.stringify({ summary: event.title, start: { dateTime: event.start }, end: { dateTime: event.start } }) });
    }
    const pulled = await request({ method: "GET", url: "https://www.googleapis.com/calendar/v3/calendars/primary/events", headers: { authorization: `Bearer ${conn.token}` } });
    const count = (JSON.parse(pulled.body || "{}") as { items?: unknown[] }).items?.length ?? 0;
    return { pushed: Math.min(events.length, 20), pulled: count };
  }
  for (const event of events.slice(0, 20)) {
    await request({ method: "POST", url: "https://graph.microsoft.com/v1.0/me/events", headers, body: JSON.stringify({ subject: event.title, start: { dateTime: event.start, timeZone: "UTC" }, end: { dateTime: event.start, timeZone: "UTC" } }) });
  }
  const pulled = await request({ method: "GET", url: "https://graph.microsoft.com/v1.0/me/events", headers: { authorization: `Bearer ${conn.token}` } });
  const count = (JSON.parse(pulled.body || "{}") as { value?: unknown[] }).value?.length ?? 0;
  return { pushed: Math.min(events.length, 20), pulled: count };
}

export function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
