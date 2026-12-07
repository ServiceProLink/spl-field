/**
 * Ask helper (Dec 5, 2026): estimate drafts from notes, lead reply drafts, the daily cap, and company isolation.
 * Everything Ask drafts stays inside the signed-in user's company, prices come only from that company's price book,
 * and nothing is ever sent.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { DEFAULT_PRICE_BOOK, seedPriceBook } from "../src/services/priceBook";
import { getAiProvider } from "../src/services/ai/provider";
import { dayStartIso, rulesEstimate } from "../src/services/ai/assist";
import { allowedWhenReadOnly } from "../src/services/platform";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;

async function req(ctx: Ctx, token: string, method: string, path: string, body?: unknown) {
  const res = await ctx.app.request(path, { method, headers: auth(token), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

function addLead(ctx: Ctx, companyId: string, first: string, last: string, notes: string) {
  const now = ctx.now.value.toISOString();
  const leadId = `lead_${first.toLowerCase()}_${companyId.slice(-4)}`;
  run(ctx.db, `INSERT INTO leads (id, company_id, number, first_name, last_name, phone, source, notes, status, created_at, updated_at, last_activity_at) VALUES (?, ?, ?, ?, ?, '(850) 555-0111', 'Facebook', ?, 'new', ?, ?, ?)`, leadId, companyId, `LD-${Math.floor(Math.random() * 9000) + 1000}`, first, last, notes, now, now, now);
  return leadId;
}

async function setup() {
  delete process.env.AI_DAILY_QUESTION_CAP;
  const ctx = createContext();
  if (!one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM price_book_items WHERE company_id = ?`, IDS.company)?.n) seedPriceBook(ctx.db, IDS.company, DEFAULT_PRICE_BOOK);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const sb = (await signup.json()) as any;
  assert.equal(signup.status, 201, JSON.stringify(sb));
  const bItem = await req(ctx, sb.token, "POST", "/price-book/items", { name: "Bayou Metallic System", unit: "sq ft", unitPrice: 9.75, unitCost: 3.1, kind: "service" });
  assert.ok(bItem.status < 300, bItem.text);
  return { ctx, A: { token: dawn.token, companyId: IDS.company }, B: { token: sb.token as string, companyId: sb.companyId as string } };
}

const itemIds = (ctx: Ctx, companyId: string) => new Set(many<{ id: string }>(ctx.db, `SELECT id FROM price_book_items WHERE company_id = ?`, companyId).map((row) => row.id));

test("GET /ask reports AI status by env var name only, with the daily cap", async () => {
  const { ctx, A } = await setup();
  const r = await req(ctx, A.token, "GET", "/ask");
  assert.equal(r.status, 200);
  assert.equal(r.data.ai.connected, false);
  assert.ok(r.data.ai.envNeeded.includes("AI_API_KEY"));
  assert.equal(r.data.ai.dailyCap, 50);
  assert.ok(!/sk-|xai-/.test(r.text));
});

test("draft an estimate from notes: preview from the company's price book, then save as an unsent draft", async () => {
  const { ctx, A } = await setup();
  const messagesBefore = ctx.ghl.messages.length;
  const preview = await req(ctx, A.token, "POST", "/ask", { question: "Draft an estimate for a 2-car garage, 480 sq ft, flake, 2 cracks" });
  assert.equal(preview.status, 200, preview.text);
  const table = preview.data.blocks.find((block: any) => block.type === "table");
  assert.ok(table, preview.text);
  assert.ok(table.rows.some((row: string[]) => /garage/i.test(row[0]) && /480/.test(row[1])), JSON.stringify(table.rows));
  assert.ok(table.rows.some((row: string[]) => /crack/i.test(row[0]) && /^2 /.test(row[1])), JSON.stringify(table.rows));
  const action = preview.data.actions.find((item: any) => item.id === "save-estimate-draft");
  assert.equal(action.path, "/ask/estimate-draft");

  const saved = await req(ctx, A.token, "POST", action.path, action.body);
  assert.equal(saved.status, 201, saved.text);
  const est = one<{ company_id: string; status: string; sent_at?: string | null }>(ctx.db, `SELECT * FROM estimates WHERE id = ?`, saved.data.estimateId)!;
  assert.equal(est.company_id, A.companyId);
  assert.equal(est.status, "unscheduled");
  const lines = many<{ item_id: string; qty: number; unit_price: number }>(ctx.db, `SELECT l.* FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id WHERE o.estimate_id = ?`, saved.data.estimateId);
  assert.ok(lines.length >= 2);
  const own = itemIds(ctx, A.companyId);
  for (const line of lines) assert.ok(own.has(line.item_id), "every line comes from this company's price book");
  assert.equal(ctx.ghl.messages.length, messagesBefore, "nothing was texted");
});

test("draft a reply to a lead: shows the text, never sends", async () => {
  const { ctx, A } = await setup();
  addLead(ctx, A.companyId, "Hank", "Porter", "Wants his garage floor done");
  const before = ctx.ghl.messages.length;
  const outboxBefore = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM messages`)?.n ?? 0;
  const r = await req(ctx, A.token, "POST", "/ask", { question: "Draft a reply to Hank Porter" });
  assert.equal(r.status, 200, r.text);
  const draft = r.data.blocks.find((block: any) => block.type === "draft");
  assert.ok(draft, r.text);
  assert.match(draft.text, /^Hi Hank/);
  assert.match(draft.text, /garage floor/);
  assert.ok(!/\$\d/.test(draft.text), "no prices in a lead reply");
  assert.equal(ctx.ghl.messages.length, before);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM messages`)?.n ?? 0, outboxBefore);
});

test("isolation: Ask never reads or drafts across companies", async () => {
  const { ctx, A, B } = await setup();
  addLead(ctx, B.companyId, "Zelda", "Bayou", "patio");
  addLead(ctx, A.companyId, "Hank", "Porter", "garage");
  // Fortress can't draft for Bayou's lead, and Bayou can't draft for Fortress's.
  const aAsk = await req(ctx, A.token, "POST", "/ask", { question: "Draft a reply to Zelda Bayou" });
  assert.ok(!aAsk.data.blocks.some((block: any) => block.type === "draft"), aAsk.text);
  assert.match(aAsk.data.answer, /couldn't find/);
  const bAsk = await req(ctx, B.token, "POST", "/ask", { question: "Draft a reply to Hank Porter" });
  assert.ok(!bAsk.data.blocks.some((block: any) => block.type === "draft"), bAsk.text);
  // Bayou's estimate draft uses only Bayou's price book, and "for <a Fortress customer>" doesn't link to Fortress's customer.
  const fortressCustomer = one<{ first_name: string; last_name: string; id: string }>(ctx.db, `SELECT id, first_name, last_name FROM customers WHERE company_id = ? AND last_name <> '' LIMIT 1`, A.companyId)!;
  const saved = await req(ctx, B.token, "POST", "/ask/estimate-draft", { notes: `metallic floor 300 sq ft for ${fortressCustomer.first_name} ${fortressCustomer.last_name}` });
  assert.equal(saved.status, 201, saved.text);
  const est = one<{ company_id: string; customer_id: string }>(ctx.db, `SELECT company_id, customer_id FROM estimates WHERE id = ?`, saved.data.estimateId)!;
  assert.equal(est.company_id, B.companyId);
  assert.notEqual(est.customer_id, fortressCustomer.id);
  assert.equal(one<{ company_id: string }>(ctx.db, `SELECT company_id FROM customers WHERE id = ?`, est.customer_id)?.company_id, B.companyId);
  const own = itemIds(ctx, B.companyId);
  const lines = many<{ item_id: string }>(ctx.db, `SELECT l.item_id FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id WHERE o.estimate_id = ?`, saved.data.estimateId);
  assert.ok(lines.length >= 1);
  for (const line of lines) assert.ok(own.has(line.item_id));
  // Fortress can't open Bayou's draft.
  const peek = await req(ctx, A.token, "GET", `/estimates/${saved.data.estimateId}`);
  assert.equal(peek.status, 404);
  // Ordinary questions still work after the draft checks.
  const ask = await req(ctx, A.token, "POST", "/ask", { question: "What's on the schedule today?" });
  assert.equal(ask.status, 200);
});

test("a connected model can only pick this company's price book items; foreign ids are dropped", async () => {
  const { ctx, A, B } = await setup();
  const fortressItem = [...itemIds(ctx, A.companyId)][0];
  const bayouItem = [...itemIds(ctx, B.companyId)].find((id) => one<{ name: string }>(ctx.db, `SELECT name FROM price_book_items WHERE id = ?`, id)?.name === "Bayou Metallic System")!;
  const saved = { ...process.env };
  const realFetch = globalThis.fetch;
  process.env.AI_PROVIDER = "openai_compatible";
  process.env.AI_API_KEY = "test-key-not-real";
  process.env.AI_MODEL = "test-model";
  globalThis.fetch = (async () => new Response(JSON.stringify({ usage: { prompt_tokens: 500, completion_tokens: 40 }, choices: [{ message: { role: "assistant", content: JSON.stringify({ lines: [{ itemId: fortressItem, qty: 400 }, { itemId: bayouItem, qty: 300 }] }) } }] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    assert.equal(getAiProvider().live, true);
    const r = await req(ctx, B.token, "POST", "/ask/estimate-draft", { notes: "metallic 300 sq ft" });
    assert.equal(r.status, 201, r.text);
    const lines = many<{ item_id: string; unit_price: number }>(ctx.db, `SELECT l.item_id, l.unit_price FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id WHERE o.estimate_id = ?`, r.data.estimateId);
    assert.deepEqual(lines.map((line) => line.item_id), [bayouItem]);
    assert.equal(lines[0].unit_price, 9.75, "price from the price book, not the model");
    const usage = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM ai_usage_events WHERE company_id = ? AND source = 'estimate_draft'`, B.companyId)?.n ?? 0;
    assert.equal(usage, 1, "token usage logged against the right company");
    // The public demo stays on the free engine unless AI_LIVE_IN_DEMO=1.
    process.env.DEMO_MODE = "1";
    assert.equal(getAiProvider().live, false);
    process.env.AI_LIVE_IN_DEMO = "1";
    assert.equal(getAiProvider().live, true);
  } finally {
    globalThis.fetch = realFetch;
    for (const key of ["AI_PROVIDER", "AI_API_KEY", "AI_MODEL", "DEMO_MODE", "AI_LIVE_IN_DEMO"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

test("per-company daily cap: stops at the cap, other companies unaffected", async () => {
  const { ctx, A, B } = await setup();
  process.env.AI_DAILY_QUESTION_CAP = "3";
  try {
    for (let i = 0; i < 3; i += 1) {
      const r = await req(ctx, A.token, "POST", "/ask", { question: "Which jobs are open?" });
      assert.ok(!r.data.capped, `question ${i + 1} allowed`);
    }
    const capped = await req(ctx, A.token, "POST", "/ask", { question: "Which jobs are open?" });
    assert.equal(capped.data.capped, true);
    assert.match(capped.data.answer, /today's 3 Ask questions/);
    const save = await req(ctx, A.token, "POST", "/ask/estimate-draft", { notes: "garage 400 sq ft" });
    assert.equal(save.status, 429);
    const other = await req(ctx, B.token, "POST", "/ask", { question: "How do I add my crew?" });
    assert.ok(!other.data.capped);
    const status = await req(ctx, A.token, "GET", "/ask");
    assert.equal(status.data.ai.usedToday, 3);
  } finally {
    delete process.env.AI_DAILY_QUESTION_CAP;
  }
});

test("rules engine and day boundary helpers", () => {
  const items = [
    { id: "a", kind: "service", category: "flake", name: "Garage floor coating", unit: "sq ft", unit_price: 6.5 },
    { id: "b", kind: "service", category: "crack_repair", name: "Crack and spall repair", unit: "each", unit_price: 150 },
    { id: "c", kind: "service", category: "cove_base", name: "4 in. cove base", unit: "linear ft", unit_price: 12 },
  ];
  const lines = rulesEstimate(items, "3 car garage flake with 60 ft of cove base");
  assert.deepEqual(lines.map((line) => [line.itemId, line.qty]), [["a", 720], ["c", 60]]);
  const withDupes = [...items, { id: "d", kind: "service", category: "crack_repair", name: "Crack repair, per linear ft", unit: "linear ft", unit_price: 0 }];
  assert.deepEqual(rulesEstimate(withDupes, "2 car garage, 2 cracks").map((line) => [line.itemId, line.qty]), [["a", 480], ["b", 2]]);
  assert.equal(dayStartIso(new Date("2026-12-06T03:30:00.000Z"), "America/Chicago"), "2026-12-05T06:00:00.000Z");
});

test("read-only companies (card wall, trial over) can still ask, but can't save drafts", () => {
  assert.equal(allowedWhenReadOnly("POST", "/ask"), true);
  assert.equal(allowedWhenReadOnly("POST", "/ask/estimate-draft"), false);
  assert.equal(allowedWhenReadOnly("POST", "/estimates"), false);
});
