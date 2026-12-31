import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import test, { afterEach, beforeEach } from "node:test";
import { one, run } from "../src/db";
import { IDS } from "../src/seed";
import { warnIfAccountingTokenKeyMissing } from "../src/services/accounting";
import { auth, createContext, login } from "./helpers";

const names = ["QBO_CLIENT_ID", "QBO_CLIENT_SECRET", "QBO_REDIRECT_URI", "QBO_ENVIRONMENT", "ACCOUNTING_TOKEN_KEY", "DEMO_MODE"] as const;
let saved: Record<string, string | undefined>;
const realFetch = globalThis.fetch;
const LEGACY = "test-secret:accounting-tokens";
const DEDICATED = "dedicated-accounting-test-key";

beforeEach(() => {
  saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  Object.assign(process.env, {
    QBO_CLIENT_ID: "test-client",
    QBO_CLIENT_SECRET: "test-secret",
    QBO_REDIRECT_URI: "http://localhost:4399/integrations/accounting/quickbooks/callback",
    QBO_ENVIRONMENT: "sandbox",
    ACCOUNTING_TOKEN_KEY: DEDICATED,
  });
  delete process.env.DEMO_MODE;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const n of names) {
    if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n];
  }
});

const derive = (secret: string) => createHash("sha256").update(secret).digest();
function seal(value: unknown, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derive(secret), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((p) => p.toString("base64url")).join(".");
}
function open(value: string, secret: string): { access_token: string; refresh_token: string } | null {
  try {
    const [iv, tag, data] = value.split(".").map((p) => Buffer.from(p, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", derive(secret), iv!);
    decipher.setAuthTag(tag!);
    return JSON.parse(Buffer.concat([decipher.update(data!), decipher.final()]).toString());
  } catch {
    return null;
  }
}

async function fixture(expired = false) {
  const ctx = createContext();
  const owner = await login(ctx.app, "rickmauro1@hotmail.com");
  const enabled = await ctx.app.request("/settings/features", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ features: { quickbooksSync: true } }) });
  assert.equal(enabled.status, 200);
  let refreshes = 0;
  const authorizations: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "oauth.platform.intuit.com") {
      refreshes++;
      return Response.json({ access_token: "refreshed-access", refresh_token: "refreshed-refresh", expires_in: 3600 });
    }
    authorizations.push(new Headers(init?.headers).get("authorization") ?? "");
    return Response.json({ QueryResponse: {}, CompanyInfo: {} });
  }) as typeof fetch;

  const tokens = { access_token: "stored-access", refresh_token: "stored-refresh", expires_at: expired ? Date.now() - 1000 : Date.now() + 3_600_000 };
  const legacy = seal(tokens, LEGACY);
  const stamp = new Date().toISOString();
  run(ctx.db,
    "INSERT INTO accounting_connections (company_id, provider, mode, status, external_company_id, tokens_enc, token_expires_at, connected_at, updated_at) VALUES (?, 'quickbooks', 'live', 'connected', '9341458869990839', ?, ?, ?, ?)",
    IDS.company, legacy, new Date(tokens.expires_at).toISOString(), stamp, stamp);
  const read = () => one<{ status: string; tokens_enc: string | null }>(ctx.db, "SELECT status, tokens_enc FROM accounting_connections WHERE company_id = ? AND provider = 'quickbooks'", IDS.company)!;
  const set = (value: string) => run(ctx.db, "UPDATE accounting_connections SET tokens_enc = ? WHERE company_id = ? AND provider = 'quickbooks'", value, IDS.company);
  const sync = () => ctx.app.request("/accounting/quickbooks/sync", { method: "POST", headers: auth(owner.token) });
  return { ctx, owner, legacy, tokens, read, set, sync, authorizations, refreshes: () => refreshes };
}

test("stored QuickBooks tokens sealed with the old key are opened and re-sealed with ACCOUNTING_TOKEN_KEY", async () => {
  const f = await fixture();
  const response = await f.sync();
  assert.equal(response.status, 200, await response.text());
  const migrated = f.read();
  assert.equal(migrated.status, "connected");
  assert.notEqual(migrated.tokens_enc, f.legacy);
  assert.deepEqual(open(migrated.tokens_enc!, DEDICATED), f.tokens);
  assert.equal(open(migrated.tokens_enc!, LEGACY), null);

  const again = await f.sync();
  assert.equal(again.status, 200);
  assert.equal(f.read().tokens_enc, migrated.tokens_enc, "already migrated tokens are not rewritten");
  assert.equal(f.refreshes(), 0);
});

test("expired legacy tokens migrate and refreshed tokens are sealed with the dedicated key", async () => {
  const f = await fixture(true);
  const response = await f.sync();
  assert.equal(response.status, 200, await response.text());
  assert.equal(f.refreshes(), 1);
  assert.equal(open(f.read().tokens_enc!, DEDICATED)?.access_token, "refreshed-access");
  assert.equal(open(f.read().tokens_enc!, LEGACY), null);
});

test("new OAuth connections seal tokens with ACCOUNTING_TOKEN_KEY", async () => {
  const f = await fixture();
  const started = await f.ctx.app.request("/accounting/quickbooks/connect", { method: "POST", headers: auth(f.owner.token) });
  assert.equal(started.status, 200);
  const state = new URL(((await started.json()) as { authorizeUrl: string }).authorizeUrl).searchParams.get("state") ?? "";
  await f.ctx.app.request("/integrations/accounting/quickbooks/callback?code=abc&realmId=9341458869990839&state=" + encodeURIComponent(state));
  const stored = f.read().tokens_enc!;
  assert.equal(open(stored, DEDICATED)?.access_token, "refreshed-access");
  assert.equal(open(stored, LEGACY), null);
});

test("unreadable tokens stay unchanged and require reconnection", async () => {
  const f = await fixture();
  const corrupt = seal(f.tokens, "some-other-key");
  f.set(corrupt);
  const response = await f.sync();
  assert.notEqual(response.status, 200);
  assert.equal(f.read().tokens_enc, corrupt);
  assert.equal(f.authorizations.length, 0);
});

test("without ACCOUNTING_TOKEN_KEY existing connections keep working and production logs a warning", async (t) => {
  const f = await fixture();
  delete process.env.ACCOUNTING_TOKEN_KEY;
  const response = await f.sync();
  assert.equal(response.status, 200, await response.text());
  assert.equal(f.read().tokens_enc, f.legacy);

  const errors: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { errors.push(args.map(String).join(" ")); });
  assert.equal(warnIfAccountingTokenKeyMissing({ NODE_ENV: "production" }), true);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /WARNING: ACCOUNTING_TOKEN_KEY is missing/);
  assert.equal(warnIfAccountingTokenKeyMissing({ FLY_APP_NAME: "serviceprolink-api" }), true);
  assert.equal(warnIfAccountingTokenKeyMissing({ NODE_ENV: "production", ACCOUNTING_TOKEN_KEY: DEDICATED }), false);
  assert.equal(warnIfAccountingTokenKeyMissing({ NODE_ENV: "development" }), false);
  assert.equal(errors.some((e) => e.includes(DEDICATED)), false);
});
