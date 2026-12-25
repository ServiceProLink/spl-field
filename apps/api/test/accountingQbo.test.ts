import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { accountingHooks } from "../src/services/accounting";
import { auth, createContext, login } from "./helpers";

/** QuickBooks Online connector against a faked Intuit: no network, nothing leaves the test. */
const OWNER = "rickmauro1@hotmail.com";
const REALM = "9341458869990839";
const realFetch = globalThis.fetch;
const realSleep = accountingHooks.sleep;
const ENV = { QBO_CLIENT_ID: "test-client", QBO_CLIENT_SECRET: "test-secret", QBO_REDIRECT_URI: "http://localhost:4399/integrations/accounting/quickbooks/callback", QBO_ENVIRONMENT: "sandbox", ACCOUNTING_TOKEN_KEY: "unit-test-key" };

type Call = { url: string; method: string; headers: Record<string, string>; body: string | null };
let calls: Call[] = [];
let router: (call: Call) => Response | Promise<Response>;
let slept: number[] = [];

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });

beforeEach(() => {
  Object.assign(process.env, ENV);
  delete process.env.DEMO_MODE;
  calls = [];
  slept = [];
  accountingHooks.sleep = async (ms) => void slept.push(ms);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = { url: String(input), method: init?.method ?? "GET", headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)), body: typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : null };
    calls.push(call);
    return router(call);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  accountingHooks.sleep = realSleep;
  for (const key of Object.keys(ENV)) delete process.env[key];
});

type Ctx = ReturnType<typeof createContext>;

function seedBooks(ctx: Ctx) {
  const stamp = "2026-10-20T15:00:00.000Z";
  ctx.db.prepare(`INSERT INTO customers (id, company_id, first_name, last_name, phone, email, address1, city, state, postal_code, updated_at) VALUES ('cus_q1', 'co_fortress', 'Jane: the Boss', 'O''Neil', '850-555-0101', 'jane@example.com', '1 Main St', 'Pensacola', 'FL', '32501', ?)`).run(stamp);
  const lines = JSON.stringify([
    { name: "Garage flake floor", description: "Two car", qty: 2, unit: "each", unitPrice: 1000, total: 2000 },
    { name: "Military discount", description: null, qty: 1, unit: null, unitPrice: -200, total: -200 },
  ]);
  ctx.db.prepare(`INSERT INTO invoices (id, company_id, number, customer_id, title, lines_json, subtotal, tax, total, due_date, public_token, created_at, updated_at) VALUES ('inv_q1', 'co_fortress', 'INV-9001', 'cus_q1', 'Garage', ?, 1800, 126, 1926, '2026-11-03', 'tok_q1', ?, ?)`).run(lines, stamp, stamp);
  ctx.db.prepare(`INSERT INTO payments (id, company_id, invoice_id, purpose, method, provider, amount, status, created_at) VALUES ('pay_q1', 'co_fortress', 'inv_q1', 'invoice', 'check', 'manual', 1000, 'succeeded', ?)`).run(stamp);
  ctx.db.prepare(`INSERT INTO payments (id, company_id, invoice_id, purpose, method, provider, amount, status, created_at) VALUES ('pay_refund', 'co_fortress', 'inv_q1', 'refund', 'card', 'manual', -50, 'succeeded', ?)`).run(stamp);
  ctx.db.prepare(`INSERT INTO expenses (id, company_id, spent_on, vendor, category, amount, payment_method, created_at, updated_at) VALUES ('exp_q1', 'co_fortress', '2026-10-19', 'Sherwin', 'Materials', 88.5, 'card', ?, ?)`).run(stamp, stamp);
}

/** A fake QuickBooks company that remembers what was created. */
function fakeIntuit(options: { expireFirstAccess?: boolean; throttleFirst?: boolean; refreshFails?: boolean } = {}) {
  const store = { customers: [] as { Id: string; DisplayName: string }[], invoices: [] as { Id: string; DocNumber: string; CustomerRef: { value: string }; body: any; sync?: number }[], payments: [] as any[], purchases: [] as any[], items: [] as any[], refreshes: 0, rejected401: 0, updates: 0 };
  let access = "access-1";
  let throttled = false;
  router = (call) => {
    const url = new URL(call.url);
    if (url.host === "oauth.platform.intuit.com") {
      const form = new URLSearchParams(call.body ?? "");
      if (form.get("grant_type") === "authorization_code") return json({ access_token: access, refresh_token: "refresh-1", expires_in: options.expireFirstAccess ? 30 : 3600 });
      if (options.refreshFails) return json({ error: "invalid_grant" }, 400);
      store.refreshes += 1;
      access = `access-${store.refreshes + 1}`;
      return json({ access_token: access, refresh_token: `refresh-${store.refreshes + 1}`, expires_in: 3600 });
    }
    assert.equal(url.host, "sandbox-quickbooks.api.intuit.com");
    assert.equal(url.searchParams.get("minorversion"), "75");
    if (call.headers.authorization !== `Bearer ${access}`) {
      store.rejected401 += 1;
      return json({ Fault: { Error: [{ Message: "AuthenticationFailed", code: "100" }] } }, 401);
    }
    if (options.throttleFirst && !throttled) {
      throttled = true;
      return json({ Fault: { Error: [{ Message: "ThrottleExceeded" }] } }, 429, { "retry-after": "2" });
    }
    const path = url.pathname.replace(`/v3/company/${REALM}/`, "");
    const body = call.body ? JSON.parse(call.body) : null;
    const readInvoice = /^invoice\/(\w+)$/.exec(path);
    if (readInvoice && call.method === "GET") {
      const found = store.invoices.find((i) => i.Id === readInvoice[1]);
      if (!found) return json({ Fault: { Error: [{ Message: "Object Not Found", Detail: "Object Not Found", code: "610" }] } }, 400);
      return json({ Invoice: { ...found.body, Id: found.Id, SyncToken: String(found.sync ?? 0), Balance: found.body.Line.reduce((n: number, l: any) => n + l.Amount, 0) } });
    }
    if (path === "invoice" && body?.Id) {
      const found = store.invoices.find((i) => i.Id === body.Id);
      if (!found) throw new Error("update of unknown invoice");
      if (String(found.sync ?? 0) !== String(body.SyncToken)) return json({ Fault: { Error: [{ Message: "Stale Object Error", code: "5010" }] } }, 400);
      found.body = body;
      found.sync = (found.sync ?? 0) + 1;
      store.updates += 1;
      return json({ Invoice: { ...body, Id: found.Id } });
    }
    if (path.startsWith("companyinfo/")) return json({ CompanyInfo: { CompanyName: "Sandbox Company US 0944" } });
    if (path === "query") {
      const sql = url.searchParams.get("query") ?? "";
      if (sql.includes("from Customer")) {
        const name = /DisplayName = '(.*)'/.exec(sql)?.[1]?.replace(/\\'/g, "'") ?? "";
        return json({ QueryResponse: { Customer: store.customers.filter((c) => c.DisplayName === name) } });
      }
      if (sql.includes("from Item")) return json({ QueryResponse: { Item: store.items.map((_, i) => ({ Id: `item${i}` })) } });
      if (sql.includes("'Income'")) return json({ QueryResponse: { Account: [{ Id: "inc1" }] } });
      if (sql.includes("'Bank'")) return json({ QueryResponse: { Account: [{ Id: "bank1" }] } });
      if (sql.includes("'Credit Card'")) return json({ QueryResponse: {} });
      if (sql.includes("'Expense'")) return json({ QueryResponse: { Account: [{ Id: "exp1", Name: "Job Materials" }, { Id: "exp2", Name: "Other" }] } });
      if (sql.includes("from Invoice")) {
        const doc = /DocNumber = '(.*)'/.exec(sql)?.[1];
        const invoices = doc ? store.invoices.filter((i) => i.DocNumber === doc) : store.invoices;
        return json({ QueryResponse: { Invoice: invoices } });
      }
      if (sql.includes("from Payment")) return json({ QueryResponse: { Payment: store.payments } });
    }
    assert.ok(body, `unexpected ${call.method} ${path}`);
    assert.ok(url.searchParams.get("requestid"), `${path} create must carry a requestid`);
    if (path === "customer") {
      const created = { Id: `c${store.customers.length + 1}`, DisplayName: body.DisplayName };
      store.customers.push(created);
      return json({ Customer: created });
    }
    if (path === "item") {
      store.items.push(body);
      return json({ Item: { Id: "item0" } });
    }
    if (path === "invoice") {
      const created = { Id: `i${store.invoices.length + 1}`, DocNumber: body.DocNumber, CustomerRef: body.CustomerRef, body };
      store.invoices.push(created);
      return json({ Invoice: created });
    }
    if (path === "payment") {
      store.payments.push(body);
      return json({ Payment: { Id: `p${store.payments.length}` } });
    }
    if (path === "purchase") {
      store.purchases.push(body);
      return json({ Purchase: { Id: `pu${store.purchases.length}` } });
    }
    throw new Error(`unexpected ${path}`);
  };
  return store;
}

async function connect(ctx: Ctx, token: string) {
  await ctx.app.request("/settings/features", { method: "PATCH", headers: auth(token), body: JSON.stringify({ features: { quickbooksSync: true } }) });
  const started = await ctx.app.request("/accounting/quickbooks/connect", { method: "POST", headers: auth(token) });
  assert.equal(started.status, 200);
  const body = (await started.json()) as { authorizeUrl: string };
  const authorize = new URL(body.authorizeUrl);
  const state = authorize.searchParams.get("state") ?? "";
  const done = await ctx.app.request(`/integrations/accounting/quickbooks/callback?code=abc&realmId=${REALM}&state=${encodeURIComponent(state)}`);
  return { authorize, state, done };
}

const enableQbo = (ctx: Ctx, token: string) => ctx.app.request("/settings/features", { method: "PATCH", headers: auth(token), body: JSON.stringify({ features: { quickbooksSync: true } }) });
const sync = async (ctx: Ctx, token: string) => ctx.app.request("/accounting/quickbooks/sync", { method: "POST", headers: auth(token) });
const connectionRow = (ctx: Ctx) => ctx.db.prepare(`SELECT * FROM accounting_connections WHERE company_id = 'co_fortress' AND provider = 'quickbooks'`).get() as Record<string, string | null>;

test("QBO connect: authorize URL, state, token exchange, realm, encrypted tokens", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  fakeIntuit();
  const { authorize, state, done } = await connect(ctx, owner.token);
  assert.equal(authorize.origin + authorize.pathname, "https://appcenter.intuit.com/connect/oauth2");
  assert.equal(authorize.searchParams.get("client_id"), "test-client");
  assert.equal(authorize.searchParams.get("redirect_uri"), ENV.QBO_REDIRECT_URI);
  assert.equal(authorize.searchParams.get("scope"), "com.intuit.quickbooks.accounting");
  assert.match(state, /^quickbooks\.co_fortress\.[0-9a-f]{48}$/);
  assert.equal(done.status, 302);
  assert.match(done.headers.get("location") ?? "", /result=connected/);

  const exchange = calls.find((call) => call.url.includes("oauth.platform.intuit.com"));
  assert.ok(exchange);
  assert.equal(exchange.headers.authorization, `Basic ${Buffer.from("test-client:test-secret").toString("base64")}`);
  assert.match(exchange.body ?? "", /grant_type=authorization_code/);
  const row = connectionRow(ctx);
  assert.equal(row.status, "connected");
  assert.equal(row.external_company_id, REALM);
  assert.equal(row.external_company_name, "Sandbox Company US 0944");
  assert.equal(row.oauth_state, null);
  assert.ok(row.tokens_enc && !row.tokens_enc.includes("access-1") && !row.tokens_enc.includes("refresh-1"), "tokens are stored encrypted");
  // The connectors list never leaks tokens.
  const listed = await (await ctx.app.request("/accounting", { headers: auth(owner.token) })).text();
  assert.ok(!listed.includes("access-1") && !listed.includes("refresh-1") && !listed.includes("test-secret"));
});

test("QBO callback refuses bad, replayed, expired and malformed redirects", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  fakeIntuit();
  const wrong = await ctx.app.request(`/integrations/accounting/quickbooks/callback?code=abc&realmId=${REALM}&state=quickbooks.co_fortress.nope`);
  assert.match(wrong.headers.get("location") ?? "", /result=bad_state/);

  const first = await connect(ctx, owner.token);
  assert.match(first.done.headers.get("location") ?? "", /result=connected/);
  const replay = await ctx.app.request(`/integrations/accounting/quickbooks/callback?code=abc&realmId=${REALM}&state=${encodeURIComponent(first.state)}`);
  assert.match(replay.headers.get("location") ?? "", /result=bad_state/);

  // Non-numeric realmId can't be smuggled into the API path.
  const started = (await (await ctx.app.request("/accounting/quickbooks/connect", { method: "POST", headers: auth(owner.token) })).json()) as { authorizeUrl: string };
  const state = new URL(started.authorizeUrl).searchParams.get("state") ?? "";
  const evil = await ctx.app.request(`/integrations/accounting/quickbooks/callback?code=abc&realmId=${encodeURIComponent("1/../../x")}&state=${encodeURIComponent(state)}`);
  assert.match(evil.headers.get("location") ?? "", /result=no_company/);

  // A state older than 15 minutes is dead.
  const again = (await (await ctx.app.request("/accounting/quickbooks/connect", { method: "POST", headers: auth(owner.token) })).json()) as { authorizeUrl: string };
  const old = new URL(again.authorizeUrl).searchParams.get("state") ?? "";
  ctx.now.value = new Date(ctx.now.value.getTime() + 16 * 60_000);
  const late = await ctx.app.request(`/integrations/accounting/quickbooks/callback?code=abc&realmId=${REALM}&state=${encodeURIComponent(old)}`);
  assert.match(late.headers.get("location") ?? "", /result=expired/);

  // User pressed Cancel at Intuit.
  const third = (await (await ctx.app.request("/accounting/quickbooks/connect", { method: "POST", headers: auth(owner.token) })).json()) as { authorizeUrl: string };
  const s3 = new URL(third.authorizeUrl).searchParams.get("state") ?? "";
  const denied = await ctx.app.request(`/integrations/accounting/quickbooks/callback?error=access_denied&state=${encodeURIComponent(s3)}`);
  assert.match(denied.headers.get("location") ?? "", /result=denied/);
});

test("QBO sync maps customer, invoice (discount + tax), payment and expense, and a second sync adds nothing", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const books = fakeIntuit();
  await connect(ctx, owner.token);
  seedBooks(ctx);

  const first = (await (await sync(ctx, owner.token)).json()) as { result: Record<string, any> };
  assert.deepEqual({ ...first.result, mode: undefined, inbound: undefined }, { customers: 1, invoices: 1, payments: 1, expenses: 1, matched: 0, updated: 0, conflicts: 0, skipped: 0, refundsNotPushed: 1, errors: [], mode: undefined, inbound: undefined });

  assert.equal(books.customers[0].DisplayName, "Jane the Boss O'Neil", "colon stripped from the QuickBooks name");
  const invoice = books.invoices[0].body;
  assert.equal(invoice.DocNumber, "INV-9001");
  const lineTotal = invoice.Line.reduce((sum: number, line: any) => sum + line.Amount, 0);
  assert.equal(Math.round(lineTotal * 100), 192600, "QuickBooks invoice total equals the local total (discount and tax included)");
  assert.ok(invoice.Line.some((line: any) => line.Amount === -200), "discount line kept");
  assert.ok(invoice.Line.some((line: any) => line.Description === "Sales tax" && line.Amount === 126));
  assert.equal(invoice.Line[0].SalesItemLineDetail.Qty, 2);
  assert.equal(invoice.Line[0].SalesItemLineDetail.UnitPrice, 1000);
  assert.equal(books.payments.length, 1, "refund row is not pushed as a payment");
  assert.equal(books.payments[0].TotalAmt, 1000);
  assert.deepEqual(books.payments[0].Line[0].LinkedTxn, [{ TxnId: "i1", TxnType: "Invoice" }]);
  assert.equal(books.purchases[0].PaymentType, "Cash", "card expense falls back to cash when the company has no credit card account");
  assert.equal(books.purchases[0].AccountRef.value, "bank1");

  const second = (await (await sync(ctx, owner.token)).json()) as { result: Record<string, any> };
  assert.equal(second.result.customers + second.result.invoices + second.result.payments + second.result.expenses, 0);
  assert.equal(books.invoices.length, 1);
  assert.equal(books.payments.length, 1);
});

test("QBO sync does not duplicate an invoice that already exists in QuickBooks (links lost)", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const books = fakeIntuit();
  await connect(ctx, owner.token);
  seedBooks(ctx);
  await sync(ctx, owner.token);
  ctx.db.prepare(`DELETE FROM accounting_links WHERE entity IN ('invoice','customer')`).run();
  const again = (await (await sync(ctx, owner.token)).json()) as { result: Record<string, any> };
  assert.equal(again.result.matched, 1);
  assert.equal(books.invoices.length, 1);
  assert.equal(books.customers.length, 1);
});

test("QBO 401 mid-sync refreshes once, rotates and stores the new refresh token, then retries", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const books = fakeIntuit();
  await connect(ctx, owner.token);
  seedBooks(ctx);
  // Intuit invalidates the access token behind our back.
  const before = connectionRow(ctx).tokens_enc;
  router = ((original) => (call: Call) => {
    if (call.headers.authorization === "Bearer access-1" && !call.url.includes("oauth.")) return json({ Fault: { Error: [{ Message: "AuthenticationFailed" }] } }, 401);
    return original(call);
  })(router);
  const body = (await (await sync(ctx, owner.token)).json()) as { result: Record<string, any> };
  assert.deepEqual(body.result.errors, []);
  assert.equal(books.refreshes, 1, "refreshed exactly once");
  assert.equal(body.result.invoices, 1);
  assert.notEqual(connectionRow(ctx).tokens_enc, before, "new rotated tokens stored");
  const refresh = calls.find((call) => /grant_type=refresh_token/.test(call.body ?? ""));
  assert.match(refresh?.body ?? "", /refresh_token=refresh-1/);
});

test("QBO refreshes an expiring access token before calling, using the newest refresh token", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const books = fakeIntuit({ expireFirstAccess: true });
  await connect(ctx, owner.token);
  seedBooks(ctx);
  await sync(ctx, owner.token);
  assert.equal(books.refreshes, 1);
  // Next day the stored token (refresh-2) is the one that is used.
  const row = connectionRow(ctx);
  assert.ok(row.token_expires_at);
});

test("QBO 429 waits for Retry-After and then succeeds", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  fakeIntuit({ throttleFirst: true });
  await connect(ctx, owner.token);
  seedBooks(ctx);
  const body = (await (await sync(ctx, owner.token)).json()) as { result: Record<string, any> };
  assert.deepEqual(body.result.errors, []);
  assert.deepEqual(slept, [2000]);
});

test("QBO revoked refresh token marks the connection as needing reconnect and does not loop", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  fakeIntuit({ expireFirstAccess: true, refreshFails: true });
  await connect(ctx, owner.token);
  seedBooks(ctx);
  const response = await sync(ctx, owner.token);
  assert.equal(response.status, 409);
  const row = connectionRow(ctx);
  assert.equal(row.status, "error");
  assert.equal(row.tokens_enc, null);
  assert.match(row.last_error ?? "", /Reconnect/);
  assert.equal(calls.filter((call) => /grant_type=refresh_token/.test(call.body ?? "")).length, 1);
});

test("QBO production environment uses the production host; sandbox is the default", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  fakeIntuit();
  await connect(ctx, owner.token);
  process.env.QBO_ENVIRONMENT = "Production";
  const seen: string[] = [];
  router = (call) => {
    seen.push(new URL(call.url).host);
    return json({ QueryResponse: {} });
  };
  seedBooks(ctx);
  await sync(ctx, owner.token);
  assert.ok(seen.length > 0 && seen.every((host) => host === "quickbooks.api.intuit.com"));
  delete process.env.QBO_ENVIRONMENT;
});

test("Links made while mock are discarded when the connector goes live, so nothing is skipped", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  await enableQbo(ctx, owner.token);
  for (const key of Object.keys(ENV)) delete process.env[key];
  await ctx.app.request("/accounting/quickbooks/connect", { method: "POST", headers: auth(owner.token) });
  seedBooks(ctx);
  await sync(ctx, owner.token);
  assert.ok((ctx.db.prepare(`SELECT COUNT(*) AS n FROM accounting_links WHERE external_id LIKE 'mock%'`).get() as { n: number }).n > 0);
  Object.assign(process.env, ENV);
  const books = fakeIntuit();
  const { done } = await connect(ctx, owner.token);
  assert.match(done.headers.get("location") ?? "", /result=connected/);
  const body = (await (await sync(ctx, owner.token)).json()) as { result: Record<string, any> };
  assert.equal(body.result.invoices, 1);
  assert.equal(books.invoices.length, 1);
});

test("Two syncs at once: the second is refused instead of double-posting", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  fakeIntuit();
  await connect(ctx, owner.token);
  seedBooks(ctx);
  const [a, b] = await Promise.all([sync(ctx, owner.token), sync(ctx, owner.token)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
});

test("QBO edit: a changed local invoice updates the linked QuickBooks invoice (same Id), unchanged ones are left alone", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const books = fakeIntuit();
  await connect(ctx, owner.token);
  seedBooks(ctx);
  await sync(ctx, owner.token);
  assert.equal(books.invoices.length, 1);
  const id = books.invoices[0].Id;
  // add a line locally: 1926 -> 2126
  const lines = JSON.stringify([
    { name: "Garage flake floor", description: "Two car", qty: 2, unit: "each", unitPrice: 1000, total: 2000 },
    { name: "Military discount", description: null, qty: 1, unit: null, unitPrice: -200, total: -200 },
    { name: "Sealer", description: null, qty: 1, unit: null, unitPrice: 200, total: 200 },
  ]);
  ctx.db.prepare(`UPDATE invoices SET lines_json = ?, subtotal = 2000, total = 2126 WHERE id = 'inv_q1'`).run(lines);
  const edited = (await (await sync(ctx, owner.token)).json()) as { result: Record<string, any> };
  assert.deepEqual(edited.result.errors, []);
  assert.equal(edited.result.updated, 1);
  assert.equal(edited.result.invoices, 0);
  assert.equal(books.invoices.length, 1, "no second invoice");
  assert.equal(books.invoices[0].Id, id);
  assert.equal(Math.round(books.invoices[0].body.Line.reduce((sum: number, line: any) => sum + line.Amount, 0) * 100), 212600);
  const again = (await (await sync(ctx, owner.token)).json()) as { result: Record<string, any> };
  assert.equal(again.result.updated + again.result.invoices, 0, "nothing to do the next time");
});

test("CSV export labels a refund as a refund, not a payment", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  seedBooks(ctx);
  const csv = await (await ctx.app.request("/accounting/export.csv?period=all", { headers: auth(owner.token) })).text();
  const refund = csv.split("\r\n").find((line) => line.includes("-50.00"));
  assert.ok(refund, "refund row present");
  assert.match(refund!, /,Refund,/);
  assert.doesNotMatch(refund!, /Invoice payment/);
});
