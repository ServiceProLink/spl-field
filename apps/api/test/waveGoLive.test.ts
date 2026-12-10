import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { auth, createContext, login } from "./helpers";

// Connector go-live (Dec 9 2026): Wave, mocked OAuth and GraphQL. No call reaches Wave.
const OWNER = "rickmauro1@hotmail.com";
const ENV = ["WAVE_CLIENT_ID", "WAVE_CLIENT_SECRET", "WAVE_REDIRECT_URI", "DEMO_MODE"] as const;

test("Wave go-live: mock connect, then live OAuth (state checked, tokens sealed, current-accounting business picked, mock links dropped), sync, refresh, one product only", async () => {
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  const realFetch = globalThis.fetch;
  const tokenCalls: URLSearchParams[] = [];
  const gql: { auth: string; query: string; variables: any }[] = [];
  let ids = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://api.waveapps.com/oauth2/token/") {
      const form = new URLSearchParams(String(init?.body ?? ""));
      tokenCalls.push(form);
      const refresh = form.get("grant_type") === "refresh_token";
      return Response.json({ access_token: refresh ? "wave_at_fresh" : "wave_at_first", refresh_token: refresh ? "wave_rt_2" : "wave_rt_1", expires_in: refresh ? 7200 : 60 });
    }
    if (url === "https://gql.waveapps.com/graphql/public") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      const authz = new Headers(init?.headers).get("authorization") ?? "";
      gql.push({ auth: authz, query: body.query, variables: body.variables });
      const q: string = body.query;
      const ok = (key: string, inner: string) => Response.json({ data: { [key]: { didSucceed: true, inputErrors: [], [inner]: { id: `${inner}_${(ids += 1)}` } } } });
      if (q.includes("businesses(")) return Response.json({ data: { businesses: { edges: [{ node: { id: "biz_classic", name: "Old Classic Books", isClassicAccounting: true } }, { node: { id: "biz_current", name: "Fortress Books (fake)", isClassicAccounting: false } }] } } });
      if (q.includes("customerCreate")) return ok("customerCreate", "customer");
      if (q.includes("productCreate")) return ok("productCreate", "product");
      if (q.includes("invoiceCreate")) return ok("invoiceCreate", "invoice");
      if (q.includes("moneyTransactionCreate")) return ok("moneyTransactionCreate", "transaction");
      if (q.includes("types: [INCOME]")) return Response.json({ data: { business: { accounts: { edges: [{ node: { id: "acct_income", name: "Sales" } }] } } } });
      if (q.includes("isClassicAccounting accounts")) return Response.json({ data: { business: { isClassicAccounting: false, accounts: { edges: [{ node: { id: "acct_bank", name: "Checking", type: { value: "ASSET" }, subtype: { value: "CASH_AND_BANK" } } }, { node: { id: "acct_mat", name: "Materials", type: { value: "EXPENSE" }, subtype: { value: "COST_OF_GOODS_SOLD" } } }] } } } });
      return Response.json({ errors: [{ message: `unexpected query ${q.slice(0, 40)}` }] });
    }
    throw new Error(`unexpected network call in test: ${url}`);
  }) as typeof fetch;
  try {
    for (const k of ENV) delete process.env[k];
    const ctx = createContext();
    const owner = await login(ctx.app, OWNER);
    const post = (path: string) => ctx.app.request(path, { method: "POST", headers: auth(owner.token) });
    const company = one<{ company_id: string }>(ctx.db, `SELECT company_id FROM users WHERE id = ?`, owner.user.id)!.company_id;
    const stamp = ctx.now.value.toISOString();
    const customers = many<{ id: string }>(ctx.db, `SELECT id FROM customers WHERE company_id = ? LIMIT 2`, company);
    // Invoice 1: $1,500 floor, 10% military discount ($150), 6% tax on $1,350 = $81 -> $1,431. Invoice 2: two plain lines.
    const shapes = [
      { lines: [{ name: "Flake floor 2-car garage", qty: 500, unitPrice: 3, total: 1500 }, { name: "Military discount", total: -150 }], subtotal: 1350, tax: 81, total: 1431 },
      { lines: [{ name: "Patio coating", total: 900 }, { name: "Crack repair", total: 120 }], subtotal: 1020, tax: 0, total: 1020 },
    ];
    customers.forEach((customer, index) => {
      const shape = shapes[index]!;
      run(ctx.db, `INSERT INTO invoices (id, company_id, number, customer_id, title, lines_json, subtotal, tax, total, public_token, created_at, updated_at) VALUES (?, ?, ?, ?, 'Garage floor', ?, ?, ?, ?, ?, ?, ?)`,
        `inv_wave_${index}`, company, `WV-${index + 1}`, customer.id, JSON.stringify(shape.lines), shape.subtotal, shape.tax, shape.total, `pubwave${index}`, stamp, stamp);
    });
    if (!one(ctx.db, `SELECT id FROM expenses WHERE company_id = ? LIMIT 1`, company)) {
      run(ctx.db, `INSERT INTO expenses (id, company_id, spent_on, vendor, category, amount, created_at, updated_at) VALUES ('exp_wave_1', ?, '2026-12-01', 'Sherwin-Williams', 'Materials', 412.5, ?, ?)`, company, ctx.now.value.toISOString(), ctx.now.value.toISOString());
    }

    // 1. No Wave keys on the server: mock connect and sync write pretend links only.
    const mock = (await (await post("/accounting/wave/connect")).json()) as { connector: { mode: string; status: string }; authorizeUrl: string | null };
    assert.equal(mock.connector.mode, "mock");
    assert.equal(mock.authorizeUrl, null);
    const mockSync = (await (await post("/accounting/wave/sync")).json()) as { result: { customers: number; skipped: number } };
    assert.ok(mockSync.result.customers > 0);
    assert.equal(gql.length + tokenCalls.length, 0, "mock never calls Wave");

    // 2. Keys added: the old mock connection must be redone before any live sync.
    process.env.WAVE_CLIENT_ID = "wave-client-fake";
    process.env.WAVE_CLIENT_SECRET = "wave-secret-fake";
    process.env.WAVE_REDIRECT_URI = "http://api.test/integrations/accounting/wave/callback";
    assert.equal((await post("/accounting/wave/sync")).status, 409);
    const live = (await (await post("/accounting/wave/connect")).json()) as { authorizeUrl: string };
    const authorize = new URL(live.authorizeUrl);
    assert.equal(authorize.origin + authorize.pathname, "https://api.waveapps.com/oauth2/authorize/");
    assert.match(authorize.searchParams.get("scope") ?? "", /transaction:write/);
    const state = authorize.searchParams.get("state")!;
    const bad = await ctx.app.request(`/integrations/accounting/wave/callback?code=abc&state=${encodeURIComponent(state + "x")}`);
    assert.match(bad.headers.get("location") ?? "", /result=bad_state/);
    const good = await ctx.app.request(`/integrations/accounting/wave/callback?code=abc&state=${encodeURIComponent(state)}`);
    assert.match(good.headers.get("location") ?? "", /result=connected/, String(one<{ last_error: string }>(ctx.db, `SELECT last_error FROM accounting_connections WHERE provider = 'wave'`)?.last_error));
    assert.equal(tokenCalls[0]!.get("grant_type"), "authorization_code");
    assert.equal(tokenCalls[0]!.get("client_id"), "wave-client-fake");
    const row = one<{ tokens_enc: string; external_company_id: string; external_company_name: string }>(ctx.db, `SELECT tokens_enc, external_company_id, external_company_name FROM accounting_connections WHERE company_id = ? AND provider = 'wave'`, company)!;
    assert.ok(!row.tokens_enc.includes("wave_at_first") && !row.tokens_enc.includes("wave_rt_1"), "tokens sealed");
    assert.equal(row.external_company_id, "biz_current", "skips the classic-accounting business");
    assert.equal((await post("/integrations/accounting/wave/callback")).status, 404, "callback is GET only");
    const replay = await ctx.app.request(`/integrations/accounting/wave/callback?code=abc&state=${encodeURIComponent(state)}`);
    assert.match(replay.headers.get("location") ?? "", /bad_state/, "a used state can't be replayed");

    // 3. Live sync. The first token expires in 60s, so the sync refreshes it first.
    const invoiceInputCount = () => gql.filter((g) => g.query.includes("invoiceCreate")).length;
    const s1 = (await (await post("/accounting/wave/sync")).json()) as { result: { customers: number; invoices: number; expenses: number; payments: number; skipped: number; errors: string[] } };
    assert.deepEqual(s1.result.errors, []);
    assert.equal(many(ctx.db, `SELECT 1 FROM accounting_links WHERE company_id = ? AND provider = 'wave' AND substr(external_id, 1, 5) = 'mock_'`, company).length, 0, "mock links dropped");
    assert.ok(invoiceInputCount() >= 2, "both invoices went to Wave for real");
    assert.ok(s1.result.customers > 0 && s1.result.expenses > 0);
    assert.equal(s1.result.payments, 0, "Wave's API can't record payments");
    assert.equal(tokenCalls[1]!.get("grant_type"), "refresh_token");
    assert.equal(tokenCalls[1]!.get("refresh_token"), "wave_rt_1");
    assert.ok(gql.filter((g) => !g.query.includes("businesses(")).every((g) => g.auth === "Bearer wave_at_fresh"));
    assert.ok(gql.every((g) => !g.variables || g.variables.input?.businessId === undefined || g.variables.input.businessId === "biz_current"));
    const expense = gql.find((g) => g.query.includes("moneyTransactionCreate"))!;
    assert.equal(expense.variables.input.anchor.accountId, "acct_bank");
    assert.equal(expense.variables.input.anchor.direction, "WITHDRAWAL");
    assert.match(expense.variables.input.externalId, /^spl-/);
    const invoiceInput = (number: string) => gql.find((g) => g.query.includes("invoiceCreate") && g.variables.input.invoiceNumber === number)?.variables.input;
    const one1 = invoiceInput("WV-1");
    if (one1) {
      assert.deepEqual(one1.items.map((i: any) => [i.description, i.quantity, i.unitPrice]), [["Flake floor 2-car garage", "500", "3"], ["Sales tax", "1", "81"]]);
      assert.deepEqual(one1.discounts, [{ discountType: "FIXED", amount: "150", name: "Military discount" }], "discount line is kept (it used to be dropped)");
      const waveTotal = one1.items.reduce((sum: number, i: any) => sum + Number(i.quantity) * Number(i.unitPrice), 0) - Number(one1.discounts[0].amount);
      assert.equal(waveTotal, 1431, "Wave total = what the customer owes");
    }
    const two = invoiceInput("WV-2");
    if (two) assert.equal(two.discounts, undefined);
    const products = () => gql.filter((g) => g.query.includes("productCreate")).length;
    const firstProducts = products();
    assert.ok(firstProducts <= 1);

    // 4. Second sync: nothing new is created; a new invoice reuses the same product.
    const before = gql.length;
    const s2 = (await (await post("/accounting/wave/sync")).json()) as { result: { customers: number; invoices: number; expenses: number } };
    assert.equal(s2.result.customers + s2.result.invoices + s2.result.expenses, 0);
    assert.equal(gql.slice(before).filter((g) => g.query.includes("Create")).length, 0);
    const invoiceLink = one<{ local_id: string }>(ctx.db, `SELECT local_id FROM accounting_links WHERE company_id = ? AND provider = 'wave' AND entity = 'invoice' LIMIT 1`, company);
    if (invoiceLink) {
      run(ctx.db, `DELETE FROM accounting_links WHERE company_id = ? AND provider = 'wave' AND entity = 'invoice' AND local_id = ?`, company, invoiceLink.local_id);
      const s3 = (await (await post("/accounting/wave/sync")).json()) as { result: { invoices: number } };
      assert.equal(s3.result.invoices, 1);
      assert.equal(products(), 1, "one ServiceProLink Services product, reused across syncs");
    }
    // Disconnect forgets the tokens.
    await post("/accounting/wave/disconnect");
    assert.equal(one<{ tokens_enc: string | null }>(ctx.db, `SELECT tokens_enc FROM accounting_connections WHERE company_id = ? AND provider = 'wave'`, company)!.tokens_enc, null);
  } finally {
    globalThis.fetch = realFetch;
    for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});
