import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { invoiceBalances } from "./payments";
import { assertFinance, resolvePeriod } from "./profit";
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
type Entity = "customer" | "invoice" | "payment" | "expense";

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

function key(deps: AppDeps): Buffer {
  return createHash("sha256").update(process.env.ACCOUNTING_TOKEN_KEY || `${deps.authSecret}:accounting-tokens`).digest();
}

function seal(deps: AppDeps, value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(deps), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((part) => part.toString("base64url")).join(".");
}

function unseal<T>(deps: AppDeps, sealed: string | null): T | null {
  if (!sealed) return null;
  try {
    const [iv, tag, body] = sealed.split(".").map((part) => Buffer.from(part, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", key(deps), iv);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8")) as T;
  } catch {
    return null;
  }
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

export function listAccounting(deps: AppDeps, user: SessionUser) {
  assertFinance(deps.db, user);
  return { connectors: ACCOUNTING_PROVIDERS.map((kind) => present(deps, user.companyId, kind)) };
}

export function connectAccounting(deps: AppDeps, user: SessionUser, kindRaw: string) {
  assertFinance(deps.db, user);
  const kind = provider(kindRaw);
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
  const state = `${kind}.${user.companyId}.${randomBytes(16).toString("hex")}`;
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
  upsert(deps, user.companyId, kind, { status: "disconnected", tokens_enc: null, token_expires_at: null, oauth_state: null, external_company_id: null, external_company_name: null, connected_at: null });
  return { connector: present(deps, user.companyId, kind) };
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
  const response = await fetch(kind === "quickbooks" ? QBO_TOKEN : WAVE_TOKEN, { method: "POST", headers, body: form, signal: AbortSignal.timeout(15_000) });
  const data = (await response.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; businessId?: string };
  if (!response.ok || !data.access_token) throw new ApiError(502, "TOKEN_FAILED", `${PROVIDER_INFO[kind].name} did not issue a token (${response.status}).`);
  return { access_token: data.access_token, refresh_token: data.refresh_token ?? body.refresh_token ?? "", expires_at: Date.now() + (data.expires_in ?? 3600) * 1000 };
}

/** OAuth redirect target (public). Validates state, exchanges the code once, stores sealed tokens. */
export async function finishAccountingOAuth(deps: AppDeps, kindRaw: string, query: Record<string, string | undefined>): Promise<string> {
  const kind = provider(kindRaw);
  const web = deps.publicWebUrl ?? "";
  const back = (result: string) => `${web}/settings/accounting?${new URLSearchParams({ provider: kind, result }).toString()}`;
  const state = query.state ?? "";
  const companyId = state.split(".")[1] ?? "";
  const row = companyId ? connection(deps.db, companyId, kind) : undefined;
  if (!row || !row.oauth_state || row.oauth_state !== state) return back("bad_state");
  if (query.error || !query.code) {
    upsert(deps, companyId, kind, { status: "error", oauth_state: null, last_error: query.error ?? "No authorization code." });
    return back("denied");
  }
  if (kind === "quickbooks" && !query.realmId) {
    upsert(deps, companyId, kind, { status: "error", oauth_state: null, last_error: "QuickBooks did not return a company (realmId)." });
    return back("no_company");
  }
  try {
    const config = liveConfig(kind);
    const tokens = await tokenRequest(kind, { grant_type: "authorization_code", code: query.code, redirect_uri: config?.redirectUri ?? "" });
    let externalId = query.realmId ?? null;
    let externalName: string | null = null;
    if (kind === "quickbooks" && externalId) {
      const info = (await qbo(tokens.access_token, externalId, "GET", `companyinfo/${externalId}`)) as { CompanyInfo?: { CompanyName?: string } };
      externalName = info.CompanyInfo?.CompanyName ?? null;
    } else if (kind === "wave") {
      const data = (await wave(tokens.access_token, `query { businesses(page: 1, pageSize: 20) { edges { node { id name isClassicAccounting } } } }`)) as { businesses?: { edges: { node: { id: string; name: string } }[] } };
      const business = data.businesses?.edges?.[0]?.node;
      externalId = business?.id ?? null;
      externalName = business?.name ?? null;
    }
    upsert(deps, companyId, kind, {
      mode: "live",
      status: "connected",
      oauth_state: null,
      tokens_enc: seal(deps, tokens),
      token_expires_at: new Date(tokens.expires_at).toISOString(),
      external_company_id: externalId,
      external_company_name: externalName,
      connected_at: deps.now().toISOString(),
      last_error: null,
    });
    return back("connected");
  } catch (error) {
    upsert(deps, companyId, kind, { status: "error", oauth_state: null, last_error: error instanceof Error ? error.message : "Connect failed." });
    return back("error");
  }
}

async function accessToken(deps: AppDeps, row: ConnectionRow): Promise<string> {
  const tokens = unseal<Tokens>(deps, row.tokens_enc);
  if (!tokens) throw new ApiError(409, "RECONNECT", "Reconnect this connector.");
  if (tokens.expires_at - 120_000 > Date.now()) return tokens.access_token;
  // Refresh tokens rotate (QuickBooks roughly daily). Always store the newest one.
  const fresh = await tokenRequest(row.provider, { grant_type: "refresh_token", refresh_token: tokens.refresh_token });
  upsert(deps, row.company_id, row.provider, { tokens_enc: seal(deps, fresh), token_expires_at: new Date(fresh.expires_at).toISOString() });
  return fresh.access_token;
}

/* ---------------- API clients ---------------- */

async function qbo(token: string, realmId: string, method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
  const host = process.env.QBO_ENVIRONMENT === "production" ? "https://quickbooks.api.intuit.com" : "https://sandbox-quickbooks.api.intuit.com";
  const join = path.includes("?") ? "&" : "?";
  const response = await fetch(`${host}/v3/company/${realmId}/${path}${join}minorversion=75`, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await response.json().catch(() => ({}))) as { Fault?: { Error?: { Message?: string; Detail?: string }[] } };
  if (!response.ok || data.Fault) throw new Error(`QuickBooks ${response.status}: ${data.Fault?.Error?.[0]?.Detail ?? data.Fault?.Error?.[0]?.Message ?? "request failed"}`);
  return data;
}

async function qboQuery<T>(token: string, realmId: string, sql: string): Promise<T[]> {
  const data = (await qbo(token, realmId, "GET", `query?query=${encodeURIComponent(sql)}`)) as { QueryResponse?: Record<string, unknown> };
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

function link(deps: AppDeps, companyId: string, kind: AccountingProvider, entity: Entity, localId: string, externalId: string): void {
  run(
    deps.db,
    `INSERT INTO accounting_links (company_id, provider, entity, local_id, external_id, synced_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(company_id, provider, entity, local_id) DO UPDATE SET external_id = excluded.external_id, synced_at = excluded.synced_at`,
    companyId,
    kind,
    entity,
    localId,
    externalId,
    deps.now().toISOString(),
  );
  if (entity === "expense") {
    const row = one<{ external_json: string }>(deps.db, `SELECT external_json FROM expenses WHERE id = ?`, localId);
    const value = row ? (JSON.parse(row.external_json || "{}") as Record<string, string>) : {};
    value[kind] = externalId;
    run(deps.db, `UPDATE expenses SET external_json = ? WHERE id = ?`, JSON.stringify(value), localId);
  }
}

function syncSet(db: DB, companyId: string) {
  const invoices = many<{ id: string; number: string; customer_id: string; title: string | null; lines_json: string; total: number; due_date: string | null; created_at: string }>(
    db,
    `SELECT id, number, customer_id, title, lines_json, total, due_date, created_at FROM invoices WHERE company_id = ? ORDER BY created_at`,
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
    `SELECT id, invoice_id, amount, method, created_at FROM payments WHERE company_id = ? AND status = 'succeeded' AND invoice_id IS NOT NULL ORDER BY created_at`,
    companyId,
  );
  const expenses = many<{ id: string; spent_on: string; vendor: string; category: string; amount: number; description: string | null; payment_method: string | null }>(
    db,
    `SELECT id, spent_on, vendor, category, amount, description, payment_method FROM expenses WHERE company_id = ? ORDER BY spent_on`,
    companyId,
  );
  return { invoices, customers, payments, expenses };
}

export async function syncAccounting(deps: AppDeps, user: SessionUser, kindRaw: string) {
  assertFinance(deps.db, user);
  const kind = provider(kindRaw);
  const row = connection(deps.db, user.companyId, kind);
  if (!row || row.status !== "connected") throw new ApiError(409, "NOT_CONNECTED", `Connect ${PROVIDER_INFO[kind].name} first.`);
  const set = syncSet(deps.db, user.companyId);
  const result = { customers: 0, invoices: 0, payments: 0, expenses: 0, skipped: 0, errors: [] as string[], mode: row.mode };
  const done = { customer: linked(deps.db, user.companyId, kind, "customer"), invoice: linked(deps.db, user.companyId, kind, "invoice"), payment: linked(deps.db, user.companyId, kind, "payment"), expense: linked(deps.db, user.companyId, kind, "expense") };

  if (row.mode === "mock" || !liveConfig(kind)) {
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
  upsert(deps, user.companyId, kind, { last_sync_at: deps.now().toISOString(), last_sync_json: JSON.stringify(result), last_error: result.errors[0] ?? null });
  return { connector: present(deps, user.companyId, kind), result };
}

type SyncSet = ReturnType<typeof syncSet>;
type Done = Record<Entity, Map<string, string>>;
type Result = { customers: number; invoices: number; payments: number; expenses: number; skipped: number; errors: string[] };

const quote = (value: string) => value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

async function syncQuickBooks(deps: AppDeps, row: ConnectionRow, set: SyncSet, done: Done, result: Result): Promise<void> {
  const token = await accessToken(deps, row);
  const realm = row.external_company_id ?? "";
  const companyId = row.company_id;
  for (const customer of set.customers) {
    if (done.customer.has(customer.id)) continue;
    try {
      const name = `${customer.first_name} ${customer.last_name}`.trim() || "Customer";
      const existing = await qboQuery<{ Id: string }>(token, realm, `select Id from Customer where DisplayName = '${quote(name)}'`);
      const created = existing[0]?.Id
        ? existing[0].Id
        : ((await qbo(token, realm, "POST", "customer", {
            DisplayName: name,
            GivenName: customer.first_name,
            FamilyName: customer.last_name || undefined,
            PrimaryEmailAddr: customer.email ? { Address: customer.email } : undefined,
            PrimaryPhone: customer.phone ? { FreeFormNumber: customer.phone } : undefined,
            BillAddr: customer.address1 ? { Line1: customer.address1, City: customer.city ?? undefined, CountrySubDivisionCode: customer.state ?? undefined, PostalCode: customer.postal_code ?? undefined } : undefined,
          })) as { Customer: { Id: string } }).Customer.Id;
      link(deps, companyId, "quickbooks", "customer", customer.id, created);
      done.customer.set(customer.id, created);
      result.customers += 1;
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : "Customer failed.");
    }
  }
  let itemId: string | null = null;
  const serviceItem = async () => {
    if (itemId) return itemId;
    const found = await qboQuery<{ Id: string }>(token, realm, `select Id from Item where Name = 'ServiceProLink Services'`);
    if (found[0]) return (itemId = found[0].Id);
    const income = await qboQuery<{ Id: string }>(token, realm, `select Id from Account where AccountType = 'Income' maxresults 1`);
    const created = (await qbo(token, realm, "POST", "item", { Name: "ServiceProLink Services", Type: "Service", IncomeAccountRef: { value: income[0]?.Id } })) as { Item: { Id: string } };
    return (itemId = created.Item.Id);
  };
  for (const invoice of set.invoices) {
    if (done.invoice.has(invoice.id)) continue;
    const customerRef = done.customer.get(invoice.customer_id);
    if (!customerRef) {
      result.skipped += 1;
      continue;
    }
    try {
      const lines = (JSON.parse(invoice.lines_json || "[]") as { name?: string; description?: string; total?: number }[]).filter((line) => Number(line.total) > 0);
      const item = await serviceItem();
      const created = (await qbo(token, realm, "POST", "invoice", {
        CustomerRef: { value: customerRef },
        DocNumber: invoice.number,
        TxnDate: invoice.created_at.slice(0, 10),
        DueDate: invoice.due_date ?? undefined,
        Line: (lines.length ? lines : [{ name: invoice.title ?? invoice.number, total: invoice.total }]).map((line) => ({
          Amount: Number(line.total),
          DetailType: "SalesItemLineDetail",
          Description: [line.name, line.description].filter(Boolean).join(" - ").slice(0, 4000),
          SalesItemLineDetail: { ItemRef: { value: item }, Qty: 1, UnitPrice: Number(line.total) },
        })),
      })) as { Invoice: { Id: string } };
      link(deps, companyId, "quickbooks", "invoice", invoice.id, created.Invoice.Id);
      done.invoice.set(invoice.id, created.Invoice.Id);
      result.invoices += 1;
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : "Invoice failed.");
    }
  }
  for (const payment of set.payments) {
    if (done.payment.has(payment.id) || !payment.invoice_id) continue;
    const invoiceRef = done.invoice.get(payment.invoice_id);
    const invoice = set.invoices.find((item) => item.id === payment.invoice_id);
    const customerRef = invoice ? done.customer.get(invoice.customer_id) : undefined;
    if (!invoiceRef || !customerRef) {
      result.skipped += 1;
      continue;
    }
    try {
      const created = (await qbo(token, realm, "POST", "payment", {
        CustomerRef: { value: customerRef },
        TotalAmt: payment.amount,
        TxnDate: payment.created_at.slice(0, 10),
        Line: [{ Amount: payment.amount, LinkedTxn: [{ TxnId: invoiceRef, TxnType: "Invoice" }] }],
      })) as { Payment: { Id: string } };
      link(deps, companyId, "quickbooks", "payment", payment.id, created.Payment.Id);
      result.payments += 1;
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : "Payment failed.");
    }
  }
  if (set.expenses.some((expense) => !done.expense.has(expense.id))) {
    const bank = await qboQuery<{ Id: string }>(token, realm, `select Id from Account where AccountType = 'Bank' maxresults 1`);
    const expenseAccounts = await qboQuery<{ Id: string; Name: string }>(token, realm, `select Id, Name from Account where AccountType = 'Expense' maxresults 200`);
    const pick = (category: string) => expenseAccounts.find((account) => account.Name.toLowerCase().includes(category.toLowerCase().split(" ")[0]))?.Id ?? expenseAccounts[0]?.Id;
    for (const expense of set.expenses) {
      if (done.expense.has(expense.id)) continue;
      if (!bank[0] || !pick(expense.category)) {
        result.skipped += 1;
        continue;
      }
      try {
        const created = (await qbo(token, realm, "POST", "purchase", {
          PaymentType: expense.payment_method?.toLowerCase().includes("card") ? "CreditCard" : expense.payment_method?.toLowerCase().includes("check") ? "Check" : "Cash",
          AccountRef: { value: bank[0].Id },
          TxnDate: expense.spent_on,
          PrivateNote: `${expense.vendor}${expense.description ? ` - ${expense.description}` : ""} (ServiceProLink)`.slice(0, 4000),
          Line: [{ Amount: expense.amount, DetailType: "AccountBasedExpenseLineDetail", Description: `${expense.category}: ${expense.vendor}`, AccountBasedExpenseLineDetail: { AccountRef: { value: pick(expense.category) } } }],
        })) as { Purchase: { Id: string } };
        link(deps, companyId, "quickbooks", "expense", expense.id, created.Purchase.Id);
        result.expenses += 1;
      } catch (error) {
        result.errors.push(error instanceof Error ? error.message : "Expense failed.");
      }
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
  let productId: string | null = null;
  const product = async () => {
    if (productId) return productId;
    const accounts = (await wave(token, `query ($id: ID!) { business(id: $id) { accounts(types: [INCOME], page: 1, pageSize: 20) { edges { node { id name } } } } }`, { id: businessId })) as { business?: { accounts?: { edges: { node: { id: string } }[] } } };
    const income = accounts.business?.accounts?.edges?.[0]?.node.id;
    const data = await wave(token, `mutation ($input: ProductCreateInput!) { productCreate(input: $input) { didSucceed inputErrors { message } product { id } } }`, {
      input: { businessId, name: "ServiceProLink Services", unitPrice: "0", incomeAccountId: income },
    });
    const output = data.productCreate as { product?: { id: string } };
    check(output, "product");
    return (productId = output.product?.id ?? "");
  };
  for (const invoice of set.invoices) {
    if (done.invoice.has(invoice.id)) continue;
    const customerId = done.customer.get(invoice.customer_id);
    if (!customerId) {
      result.skipped += 1;
      continue;
    }
    try {
      const lines = (JSON.parse(invoice.lines_json || "[]") as { name?: string; total?: number }[]).filter((line) => Number(line.total) > 0);
      const productRef = await product();
      const data = await wave(token, `mutation ($input: InvoiceCreateInput!) { invoiceCreate(input: $input) { didSucceed inputErrors { message } invoice { id } } }`, {
        input: {
          businessId,
          customerId,
          invoiceNumber: invoice.number,
          invoiceDate: invoice.created_at.slice(0, 10),
          dueDate: invoice.due_date ?? undefined,
          items: (lines.length ? lines : [{ name: invoice.title ?? invoice.number, total: invoice.total }]).map((line) => ({ productId: productRef, description: line.name, quantity: "1", unitPrice: String(line.total) })),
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
      rows.push({ date: payment.created_at.slice(0, 10), type: "Payment", reference: payment.invoice_number ?? payment.estimate_number ?? "", name: `${payment.first_name ?? ""} ${payment.last_name ?? ""}`.trim(), category: payment.purpose === "deposit" ? "Deposit" : "Invoice payment", description: `${payment.purpose === "deposit" ? "Deposit" : "Payment"} ${payment.invoice_number ?? payment.estimate_number ?? ""}`.trim(), amount: payment.amount, job: payment.job_id ? jobs.get(payment.job_id) ?? "" : "", method: payment.method, status: "succeeded" });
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
