/**
 * AI knowledge (Dec 10 2026): shared app + billing knowledge, per-company business knowledge, price gating and isolation.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { many, one, run } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { APP_BILLING_KNOWLEDGE } from "../src/services/ai/appKnowledgeText";
import { askKnowledgePrompt, customerGuide, livePriceBookText, loadCompanyKnowledge } from "../src/services/ai/companyKnowledge";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
const OWNER = "rickmauro1@hotmail.com";
const CREW_LEAD = "lukekeenum@gmail.com";

async function req(ctx: Ctx, token: string, method: string, path: string, body?: unknown) {
  const res = await ctx.app.request(path, { method, headers: auth(token), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

async function setup() {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const lead = await login(ctx.app, CREW_LEAD);
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const sb = (await signup.json()) as any;
  assert.equal(signup.status, 201, JSON.stringify(sb));
  const fortressId = one<{ company_id: string }>(ctx.db, `SELECT company_id FROM users WHERE email = ?`, OWNER)!.company_id;
  return { ctx, owner, dawn, lead, bea: { token: sb.token as string, companyId: sb.companyId as string }, fortressId };
}

const FORTRESS = { staff: "FORTRESS-ONLY-STAFF-MARKER polyurea basecoat with polyaspartic topcoat.", pricing: "FORTRESS-ONLY-PRICING-MARKER internal price note.", customer: "FORTRESS-ONLY-CUSTOMER-MARKER no specific prices; the floor must be measured." };

test("the generated app knowledge file matches knowledge/app-billing.md and holds no company data", () => {
  const md = readFileSync(new URL("../knowledge/app-billing.md", import.meta.url), "utf8").trim() + "\n";
  assert.equal(APP_BILLING_KNOWLEDGE, md, "run: node scripts/gen-app-knowledge.mjs");
  assert.ok(!/support@serviceprolink\.io/i.test(APP_BILLING_KNOWLEDGE), "the unmonitored support address must never appear");
  assert.ok(/admin@serviceprolink\.io/.test(APP_BILLING_KNOWLEDGE));
  assert.ok(/\(844\) 484-3800/.test(APP_BILLING_KNOWLEDGE));
});

test("only the owner can read or save AI knowledge; fields left out keep their value; size is capped", async () => {
  const { ctx, owner, dawn, lead } = await setup();
  for (const who of [dawn, lead]) {
    assert.equal((await req(ctx, who.token, "GET", "/settings/ai-knowledge")).status, 403);
    assert.equal((await req(ctx, who.token, "PUT", "/settings/ai-knowledge", FORTRESS)).status, 403);
  }
  const saved = await req(ctx, owner.token, "PUT", "/settings/ai-knowledge", FORTRESS);
  assert.equal(saved.status, 200, saved.text);
  const partial = await req(ctx, owner.token, "PUT", "/settings/ai-knowledge", { customer: "Only this changed." });
  assert.equal(partial.data.staff, FORTRESS.staff);
  assert.equal(partial.data.customer, "Only this changed.");
  const tooLong = await req(ctx, owner.token, "PUT", "/settings/ai-knowledge", { staff: "x".repeat(60_001) });
  assert.equal(tooLong.status, 400);
  assert.equal((await req(ctx, owner.token, "PUT", "/settings/ai-knowledge", { staff: 5 })).status, 400);
});

test("isolation: another company's prompt never contains Fortress's knowledge, price book or customer guide", async () => {
  const { ctx, owner, bea, fortressId } = await setup();
  await req(ctx, owner.token, "PUT", "/settings/ai-knowledge", FORTRESS);
  const bayouKnowledge = await req(ctx, bea.token, "PUT", "/settings/ai-knowledge", { staff: "BAYOU-ONLY-MARKER metallic floors." });
  assert.equal(bayouKnowledge.status, 200, bayouKnowledge.text);
  const fortressPrompt = askKnowledgePrompt(ctx.db, fortressId, "Fortress Floor Coatings of NWFL", true);
  const bayouPrompt = askKnowledgePrompt(ctx.db, bea.companyId, "Bayou Epoxy Pros", true);
  assert.ok(fortressPrompt.includes("FORTRESS-ONLY-STAFF-MARKER") && fortressPrompt.includes("FORTRESS-ONLY-PRICING-MARKER") && fortressPrompt.includes("FORTRESS-ONLY-CUSTOMER-MARKER"));
  assert.ok(bayouPrompt.includes("BAYOU-ONLY-MARKER"));
  assert.ok(bayouPrompt.includes("SERVICEPROLINK APP AND BILLING KNOWLEDGE"), "everyone gets the app and billing knowledge");
  assert.ok(!/FORTRESS-ONLY/.test(bayouPrompt), "no Fortress text leaks to Bayou");
  assert.ok(!fortressPrompt.includes("BAYOU-ONLY"));
  for (const item of many<{ name: string }>(ctx.db, `SELECT name FROM price_book_items WHERE company_id = ? AND archived = 0`, fortressId)) assert.ok(!bayouPrompt.includes(item.name), `Fortress item ${item.name} leaked`);
  assert.equal(customerGuide(ctx.db, bea.companyId), "");
  assert.equal(loadCompanyKnowledge(ctx.db, "co_nobody").staff, "");
});

test("pricing is only for people who can see prices, and unit cost never appears", async () => {
  const { ctx, owner, fortressId } = await setup();
  await req(ctx, owner.token, "PUT", "/settings/ai-knowledge", FORTRESS);
  run(ctx.db, `INSERT INTO price_book_items (id, company_id, kind, category, name, unit, unit_price, unit_cost, options_json, position, archived, created_at, updated_at) VALUES ('pb_t1', ?, 'service', 'coating', 'Zed Test Coating', 'sq ft', 6.25, 3.14159, '["Red","Blue"]', 1, 0, ?, ?)`, fortressId, ctx.now.value.toISOString(), ctx.now.value.toISOString());
  run(ctx.db, `INSERT INTO price_book_items (id, company_id, kind, category, name, unit, unit_price, unit_cost, options_json, position, archived, created_at, updated_at) VALUES ('pb_t2', ?, 'service', 'coating', 'Zed Archived Coating', 'sq ft', 9.99, 1, '[]', 2, 1, ?, ?)`, fortressId, ctx.now.value.toISOString(), ctx.now.value.toISOString());
  const crewPrompt = askKnowledgePrompt(ctx.db, fortressId, "Fortress", false);
  assert.ok(crewPrompt.includes("FORTRESS-ONLY-STAFF-MARKER"));
  assert.ok(!crewPrompt.includes("FORTRESS-ONLY-PRICING-MARKER"));
  assert.ok(!crewPrompt.includes("Zed Test Coating") && !crewPrompt.includes("LIVE PRICE BOOK"), "crew without price access gets no price book");
  const officePrompt = askKnowledgePrompt(ctx.db, fortressId, "Fortress", true);
  assert.ok(officePrompt.includes("Zed Test Coating: $6.25 per sq ft"));
  assert.ok(officePrompt.includes("Options: Red, Blue"));
  assert.ok(!officePrompt.includes("3.14159") && !officePrompt.includes("Zed Archived Coating"), "no unit cost, no archived items");
  assert.ok(!/source_note|unit_cost/.test(livePriceBookText(ctx.db, fortressId)));
});

test("Ask, text suggest and lead replies send this company's knowledge to the model, and only that company's", async () => {
  const { ctx, owner, bea, fortressId } = await setup();
  await req(ctx, owner.token, "PUT", "/settings/ai-knowledge", FORTRESS);
  const saved = { ...process.env };
  const realFetch = globalThis.fetch;
  Object.assign(process.env, { AI_PROVIDER: "openai_compatible", AI_API_KEY: "test-key-not-real", AI_MODEL: "gpt-6-luna" });
  delete process.env.DEMO_MODE;
  const prompts: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    const body = JSON.parse(String(init?.body));
    prompts.push(body.messages.map((m: { content?: string }) => m.content ?? "").join("\n"));
    return new Response(JSON.stringify({ usage: { prompt_tokens: 100, completion_tokens: 10 }, choices: [{ message: { role: "assistant", content: "ok" } }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const f = await req(ctx, owner.token, "POST", "/ask", { question: "What is the warranty on a residential garage floor?" });
    assert.equal(f.status, 200, f.text);
    const fortressPrompt = prompts.at(-1)!;
    assert.ok(fortressPrompt.includes("FORTRESS-ONLY-STAFF-MARKER") && fortressPrompt.includes("FORTRESS-ONLY-CUSTOMER-MARKER") && fortressPrompt.includes("SERVICEPROLINK APP AND BILLING KNOWLEDGE"));
    const b = await req(ctx, bea.token, "POST", "/ask", { question: "How does ServiceProLink billing work?" });
    assert.equal(b.status, 200, b.text);
    const bayouPrompt = prompts.at(-1)!;
    assert.ok(bayouPrompt.includes("SERVICEPROLINK APP AND BILLING KNOWLEDGE"));
    assert.ok(!/FORTRESS-ONLY/.test(bayouPrompt), "Bayou's Ask prompt has no Fortress knowledge");
    // Text suggestions carry the company's customer guide.
    const before = prompts.length;
    const job = (await req(ctx, owner.token, "POST", "/jobs", { firstName: "Una", lastName: "Signed", phone: "(850) 555-0171", ghlContactId: "contact_una", address1: "1 Fort St", city: "Pensacola", state: "FL", title: "Garage floor" })).data.job;
    const customerId = one<{ customer_id: string }>(ctx.db, `SELECT customer_id FROM jobs WHERE id = ?`, job.id)!.customer_id;
    run(ctx.db, `INSERT INTO messages (id, company_id, job_id, customer_id, direction, body, automated, status, created_at) VALUES ('msg_k1', ?, ?, ?, 'inbound', 'How much for a garage?', 0, 'received', ?)`, fortressId, job.id, customerId, ctx.now.value.toISOString());
    const s = await req(ctx, owner.token, "POST", `/customers/${customerId}/conversation/suggest`, {});
    assert.equal(s.status, 200, s.text);
    assert.ok(prompts.length > before);
    assert.ok(prompts.at(-1)!.includes("FORTRESS-ONLY-CUSTOMER-MARKER"), "suggest prompt includes the customer guide");
    assert.ok(!prompts.at(-1)!.includes("FORTRESS-ONLY-PRICING-MARKER") && !prompts.at(-1)!.includes("FORTRESS-ONLY-STAFF-MARKER"), "customer-facing prompts never get staff or pricing text");
    assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM outbox_messages`)!.n, 0, "nothing was sent");
  } finally {
    globalThis.fetch = realFetch;
    for (const key of ["AI_PROVIDER", "AI_API_KEY", "AI_MODEL", "DEMO_MODE"]) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
});
