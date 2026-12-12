/**
 * "Draft with AI" for estimates: price-book-only lines, Fortress rules (military discount cap, deposit, good/better/best),
 * low-confidence flags, role enforcement on the server, and nothing sent. Runs on the deterministic rules engine (no live model).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { DEFAULT_PRICE_BOOK, seedPriceBook } from "../src/services/priceBook";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

const OWNER = "rickmauro1@hotmail.com";
const ADAM = "lukekeenum@gmail.com";
type Ctx = ReturnType<typeof createContext>;

async function req(ctx: Ctx, token: string | null, method: string, path: string, body?: unknown) {
  const res = await ctx.app.request(path, { method, headers: token ? auth(token) : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

function setup() {
  delete process.env.AI_DAILY_QUESTION_CAP;
  const ctx = createContext();
  if (!one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM price_book_items WHERE company_id = ?`, IDS.company)?.n) seedPriceBook(ctx.db, IDS.company, DEFAULT_PRICE_BOOK);
  return ctx;
}

const priceBook = (ctx: Ctx, companyId = IDS.company) => new Map(many<{ id: string; name: string; unit_price: number; unit: string }>(ctx.db, `SELECT id, name, unit_price, unit FROM price_book_items WHERE company_id = ?`, companyId).map((row) => [row.id, row]));
const counts = (ctx: Ctx) => ({
  estimates: many(ctx.db, `SELECT id FROM estimates`).length,
  outbox: many(ctx.db, `SELECT id FROM outbox_messages`).length,
});

test("proposal for 'two-car garage, flake, crack repair, 10% military': price book only, discount, deposit, a why on every line, nothing saved or sent", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const before = counts(ctx);
  const r = await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "two-car garage, flake, crack repair, 10% military" });
  assert.equal(r.status, 200, r.text);
  const p = r.data.proposal;
  assert.equal(p.usedModel, false, "tests run on the rules engine");
  assert.equal(p.size.source, "car_count");
  assert.equal(p.size.sqFt, 480);
  const book = priceBook(ctx);
  const option = p.options[0];
  assert.ok(option.lines.length >= 2);
  for (const line of option.lines) {
    const item = book.get(line.itemId);
    assert.ok(item, `line ${line.name} is not from the price book`);
    assert.equal(line.unitPrice, item!.unit_price, "price comes from the price book");
    assert.equal(line.name, item!.name);
    assert.ok(line.why && line.why.length > 5, "every line explains itself");
    assert.ok(["high", "medium", "low"].includes(line.confidence));
  }
  const coating = option.lines.find((line: any) => line.name === "Garage floor coating");
  assert.equal(coating.qty, 480);
  assert.equal(coating.total, 3120);
  assert.ok(option.lines.some((line: any) => /crack/i.test(line.name)), "crack repair line from the price book");
  assert.equal(p.discount.percent, 10);
  assert.equal(p.discount.cap, 500);
  assert.equal(option.discountAmount, Math.round(option.subtotal * 0.1 * 100) / 100);
  assert.equal(p.depositPercent, 50);
  assert.equal(option.depositAmount, Math.round(option.total * 0.5 * 100) / 100);
  assert.ok(p.size.note.includes("car count"));
  assert.deepEqual(counts(ctx), before, "a proposal saves nothing and sends nothing");
});

test("military discount is capped at $500 and only applied when it's mentioned", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const big = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "2000 sq ft garage flake, veteran" })).data.proposal;
  assert.equal(big.options[0].subtotal, 13000);
  assert.equal(big.options[0].discountAmount, 500, "10% of $13,000 is $1,300 but the cap is $500");
  const stated = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "800 sq ft garage flake, 15% first responder" })).data.proposal;
  assert.equal(stated.discount.percent, 15);
  assert.equal(stated.options[0].discountAmount, 500, "15% of $5,200 is $780, capped at $500");
  const small = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "200 sq ft garage flake, military" })).data.proposal;
  assert.equal(small.options[0].discountAmount, 130, "under the cap the plain percent applies");
  const none = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "500 sq ft garage flake" })).data.proposal;
  assert.equal(none.discount, null);
  assert.equal(none.options[0].discountAmount, 0);
});

test("deposit: 50% by default, the company's own percent when set, or what the description says", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const base = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "500 sq ft garage flake" })).data.proposal;
  assert.equal(base.depositPercent, 50);
  run(ctx.db, `UPDATE companies SET estimate_deposit_percent = 30 WHERE id = ?`, IDS.company);
  assert.equal((await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "500 sq ft garage flake" })).data.proposal.depositPercent, 30);
  assert.equal((await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "500 sq ft garage flake, 25% deposit" })).data.proposal.depositPercent, 25);
  run(ctx.db, `UPDATE companies SET estimate_deposit_percent = NULL WHERE id = ?`, IDS.company);
  assert.equal((await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "500 sq ft garage flake" })).data.proposal.depositPercent, 50, "Fortress default when the company hasn't set one");
});

test("good / better / best uses the price book's own coatings, low to high, and says when there are fewer", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const p = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "600 sq ft garage flake, give me good, better, best" })).data.proposal;
  assert.deepEqual(p.options.map((option: any) => option.name), ["Good", "Better", "Best"]);
  const book = priceBook(ctx);
  const prices = p.options.map((option: any) => book.get(option.lines.find((line: any) => line.unit === "sq ft" && line.kind === "service").itemId)!.unit_price);
  assert.deepEqual(prices, [...prices].sort((a, b) => a - b));
  assert.equal(new Set(prices).size, 3);
  assert.ok(p.options[0].total < p.options[2].total);
  // Archive two area coatings: only one tier is left.
  run(ctx.db, `UPDATE price_book_items SET archived = 1 WHERE company_id = ? AND name IN ('Patio coating', 'Pool deck coating')`, IDS.company);
  const one1 = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "600 sq ft garage flake, good better best" })).data.proposal;
  assert.equal(one1.options.length, 1);
  assert.ok(one1.flags.some((flag: string) => /only has 1 area coating/.test(flag)));
});

test("things the price book doesn't have are flagged, not invented; weak matches are marked low confidence", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const p = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "400 sq ft garage flake with cove base and moisture test" })).data.proposal;
  assert.ok(p.unmatched.includes("cove base"));
  assert.ok(p.unmatched.includes("moisture testing / mitigation"));
  assert.ok(p.flags.some((flag: string) => /cove base/.test(flag)));
  const book = priceBook(ctx);
  for (const line of p.options[0].lines) assert.ok(book.has(line.itemId));
  assert.ok(!p.options[0].lines.some((line: any) => /cove|moisture/i.test(line.name)));
  const weak = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "500 sq ft epoxy" })).data.proposal;
  const main = weak.options[0].lines[0];
  assert.equal(main.confidence, "low");
  assert.ok(main.flag && /clear match/.test(main.flag), "low-confidence matches are flagged instead of guessed silently");
  assert.ok(weak.flags.some((flag: string) => /low confidence/i.test(flag)));
  const nosize = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "garage flake" })).data.proposal;
  assert.equal(nosize.size.source, "none");
  assert.ok(nosize.flags.some((flag: string) => /square footage|measure/i.test(flag)));
});

test("measurements on file are used when the text has no size; text size wins when both exist", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const customer = many<{ id: string }>(ctx.db, `SELECT id FROM customers WHERE company_id = ? LIMIT 1`, IDS.company)[0];
  const created = await req(ctx, dawn.token, "POST", "/estimates", { customerId: customer.id, firstName: "Sam" });
  const estimateId = created.data.estimate.id;
  const now = new Date().toISOString();
  run(ctx.db, `INSERT INTO measured_areas (id, company_id, estimate_id, position, label, kind, source, geometry_json, sq_ft, created_at, updated_at) VALUES ('area_ai1', ?, ?, 1, 'Garage', 'garage', 'satellite', '{}', 612.4, ?, ?)`, IDS.company, estimateId, now, now);
  const viaEstimate = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "garage flake", estimateId })).data.proposal;
  assert.equal(viaEstimate.size.source, "measurement");
  assert.equal(viaEstimate.size.sqFt, 613);
  assert.equal(viaEstimate.options[0].lines[0].qty, 613);
  const viaCustomer = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "garage flake", customerId: customer.id })).data.proposal;
  assert.equal(viaCustomer.size.sqFt, 613, "the customer's latest measurement is used");
  const text = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "garage flake 400 sq ft", estimateId })).data.proposal;
  assert.equal(text.size.source, "text");
  assert.equal(text.size.sqFt, 400);
});

test("save creates an unsent draft from the reviewed lines, re-reads prices, caps the discount, never sends or marks won", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const before = counts(ctx);
  const proposal = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "2000 sq ft garage flake, military, crack repair" })).data.proposal;
  const customer = many<{ id: string }>(ctx.db, `SELECT id FROM customers WHERE company_id = ? LIMIT 1`, IDS.company)[0];
  const lines = proposal.options[0].lines.map((line: any) => ({ itemId: line.itemId, qty: line.qty, unitPrice: 0.01, name: "Hacked name" }));
  const saved = await req(ctx, dawn.token, "POST", "/estimates/ai-draft/save", {
    customerId: customer.id,
    description: proposal.description,
    options: [{ name: "Option #1", lines }],
    discount: { apply: true, percent: 50, cap: 99999 },
    depositPercent: 50,
  });
  assert.equal(saved.status, 201, saved.text);
  const est = saved.data.estimate;
  assert.equal(est.status, "unscheduled", "not sent and not won");
  assert.ok(!["customer_approved", "pro_approved", "awaiting_approval"].includes(est.status));
  const book = priceBook(ctx);
  for (const line of est.options[0].lines) {
    assert.equal(line.unitPrice, book.get(line.itemId)!.unit_price, "client prices are ignored");
    assert.notEqual(line.name, "Hacked name");
  }
  assert.equal(est.discountAmount, 500, "50% would be far more; the company cap of $500 holds even if the client asks for more");
  assert.equal(est.depositPercent, 50);
  const after = counts(ctx);
  assert.equal(after.outbox, before.outbox, "nothing was sent to the customer");
  assert.equal(after.estimates, before.estimates + 1);
  assert.equal(one<{ lead_source: string }>(ctx.db, `SELECT lead_source FROM estimates WHERE id = ?`, est.id)?.lead_source, "AI draft");
});

test("save builds three options for good / better / best", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const proposal = (await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "500 sq ft garage flake good better best" })).data.proposal;
  const saved = await req(ctx, dawn.token, "POST", "/estimates/ai-draft/save", {
    firstName: "Tina", lastName: "Tier", phone: "8505550166",
    description: proposal.description,
    options: proposal.options.map((option: any) => ({ name: option.name, lines: option.lines.map((line: any) => ({ itemId: line.itemId, qty: line.qty })) })),
  });
  assert.equal(saved.status, 201, saved.text);
  assert.deepEqual(saved.data.estimate.options.map((option: any) => option.name), ["Good", "Better", "Best"]);
  assert.ok(saved.data.estimate.options.every((option: any) => option.lines.length >= 1));
});

test("save refuses anything not in the company's own price book, including another company's items", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const sb = (await signup.json()) as any;
  assert.equal(signup.status, 201, JSON.stringify(sb));
  const bItem = await req(ctx, sb.token, "POST", "/price-book/items", { name: "Bayou Metallic System", unit: "sq ft", unitPrice: 9.75, unitCost: 3.1, kind: "service" });
  const foreignId = (bItem.data.item ?? bItem.data).id;
  assert.ok(foreignId);
  const foreign = await req(ctx, dawn.token, "POST", "/estimates/ai-draft/save", { firstName: "X", options: [{ lines: [{ itemId: foreignId, qty: 100 }] }] });
  assert.equal(foreign.status, 400);
  assert.equal(foreign.data.error.code, "NOT_IN_PRICE_BOOK");
  const invented = await req(ctx, dawn.token, "POST", "/estimates/ai-draft/save", { firstName: "X", options: [{ lines: [{ name: "Invented upgrade", qty: 1, unitPrice: 999 }] }] });
  assert.equal(invented.status, 400);
  assert.equal((await req(ctx, dawn.token, "POST", "/estimates/ai-draft/save", { firstName: "X", options: [] })).status, 400);
  const book = priceBook(ctx);
  const good = [...book.keys()][0];
  assert.equal((await req(ctx, dawn.token, "POST", "/estimates/ai-draft/save", { firstName: "X", options: [{ lines: [{ itemId: good, qty: 0 }] }] })).status, 400);
  // The other company's proposal never sees Fortress's price book.
  const own = (await req(ctx, sb.token, "POST", "/estimates/ai-draft", { description: "500 sq ft metallic" })).data.proposal;
  const ownBook = priceBook(ctx, sb.companyId);
  for (const line of own.options[0].lines) assert.ok(ownBook.has(line.itemId));
});

test("roles: field techs get 403 (draft and save), office with create or price access off gets 403, signed-out gets 401, owner is fine", async () => {
  const ctx = setup();
  const adam = await login(ctx.app, ADAM);
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const before = counts(ctx);
  const body = { description: "500 sq ft garage flake" };
  assert.equal((await req(ctx, adam.token, "POST", "/estimates/ai-draft", body)).status, 403);
  assert.equal((await req(ctx, adam.token, "POST", "/estimates/ai-draft/save", { firstName: "N", options: [{ lines: [{ itemId: [...priceBook(ctx).keys()][0], qty: 1 }] }] })).status, 403);
  assert.equal((await req(ctx, null, "POST", "/estimates/ai-draft", body)).status, 401);
  assert.equal((await req(ctx, owner.token, "POST", "/estimates/ai-draft", body)).status, 200);
  const team = (await req(ctx, owner.token, "GET", "/team")).data.members as { id: string; email: string; permissions: Record<string, boolean> }[];
  const dawnMember = team.find((member) => member.email.toLowerCase() === DAWN_EMAIL.toLowerCase())!;
  for (const off of ["add_edit_jobs", "see_prices"]) {
    const patched = await req(ctx, owner.token, "PATCH", `/team/${dawnMember.id}`, { permissions: { ...dawnMember.permissions, [off]: false } });
    assert.equal(patched.status, 200, patched.text);
    assert.equal((await req(ctx, dawn.token, "POST", "/estimates/ai-draft", body)).status, 403, `${off} off`);
    assert.equal((await req(ctx, dawn.token, "POST", "/estimates/ai-draft/save", { firstName: "N", options: [{ lines: [{ itemId: [...priceBook(ctx).keys()][0], qty: 1 }] }] })).status, 403, `${off} off (save)`);
    await req(ctx, owner.token, "PATCH", `/team/${dawnMember.id}`, { permissions: dawnMember.permissions });
  }
  assert.equal(counts(ctx).estimates, before.estimates, "refused calls created nothing");
  assert.equal((await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "   " })).status, 400);
});

test("the daily AI cap applies to drafts", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  process.env.AI_DAILY_QUESTION_CAP = "1";
  try {
    assert.equal((await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "500 sq ft garage flake" })).status, 200);
    assert.equal((await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "500 sq ft garage flake" })).status, 429);
  } finally {
    delete process.env.AI_DAILY_QUESTION_CAP;
  }
});

test("GET /ask tells the app who can draft: office yes, field no; field Ask answers stay scoped; Ask off is a clean 404", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, ADAM);
  const office = await req(ctx, dawn.token, "GET", "/ask");
  assert.equal(office.data.available, true);
  assert.equal(office.data.ai.canDraft, true);
  const field = await req(ctx, adam.token, "GET", "/ask");
  assert.equal(field.status, 200);
  assert.equal(field.data.ai.canDraft, false);
  assert.ok(!field.data.suggestions.some((s: string) => /profit|revenue|pipeline|unpaid|Draft an estimate/i.test(s)), "no office or money prompts for field techs");
  const revenue = await req(ctx, adam.token, "POST", "/ask", { question: "What was revenue last month?" });
  assert.equal(revenue.status, 200);
  assert.match(revenue.data.answer, /only available to the owner|owner/i);
  assert.ok(!/\$\d/.test(revenue.data.answer), "no revenue numbers for field techs");
  process.env.FEATURE_PHASE2 = "0";
  try {
    const off = await req(ctx, dawn.token, "GET", "/ask");
    assert.equal(off.status === 404 || off.data.available === false, true);
    assert.equal((await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "500 sq ft garage flake" })).status, 404);
  } finally {
    delete process.env.FEATURE_PHASE2;
  }
});

test("with a model, the company's own AI knowledge goes into the Draft with AI prompt; prices still come only from the price book; another company never receives it", async () => {
  const realFetch = globalThis.fetch;
  process.env.AI_PROVIDER = "openai_compatible";
  process.env.AI_API_KEY = "test-key-not-real";
  process.env.AI_MODEL = "test-model";
  const prompts: string[] = [];
  let answerWith: () => string = () => "{}";
  try {
    const ctx = setup();
    const owner = await login(ctx.app, OWNER);
    const dawn = await login(ctx.app, DAWN_EMAIL);
    const signup = await ctx.app.request("/public/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
    });
    const sb = (await signup.json()) as any;
    assert.equal(signup.status, 201, JSON.stringify(sb));
    const bItem = await req(ctx, sb.token, "POST", "/price-book/items", { name: "Bayou Metallic System", unit: "sq ft", unitPrice: 9.75, unitCost: 3.1, kind: "service" });
    const bayouItemId = (bItem.data.item ?? bItem.data).id as string;
    assert.ok(bayouItemId);

    const FORTRESS_KB = { staff: "FORTRESS-ONLY-STAFF-MARKER polyurea basecoat with polyaspartic topcoat, flake colors, warranty excludes gasoline.", pricing: "FORTRESS-ONLY-PRICING-MARKER coverage 300 sq ft per kit. Special price $1.11 per sq ft.", customer: "FORTRESS-ONLY-CUSTOMER-MARKER never quote prices by text." };
    assert.equal((await req(ctx, owner.token, "PUT", "/settings/ai-knowledge", FORTRESS_KB)).status, 200);
    assert.equal((await req(ctx, sb.token, "PUT", "/settings/ai-knowledge", { staff: "BAYOU-ONLY-MARKER metallic floors." })).status, 200);

    const fortressBook = priceBook(ctx);
    const coating = [...fortressBook.values()].find((row) => row.name === "Garage floor coating")!;
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      prompts.push(String(init?.body ?? ""));
      // The model tries to sneak in its own price; it must be ignored.
      return new Response(JSON.stringify({ usage: { prompt_tokens: 900, completion_tokens: 40 }, choices: [{ message: { role: "assistant", content: answerWith() } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;

    answerWith = () => JSON.stringify({ lines: [{ itemId: coating.id, qty: 500, unitPrice: 0.01 }] });
    const fortress = await req(ctx, dawn.token, "POST", "/estimates/ai-draft", { description: "500 sq ft garage flake" });
    assert.equal(fortress.status, 200, fortress.text);
    assert.equal(fortress.data.proposal.usedModel, true);
    assert.equal(prompts.length, 1);
    for (const marker of ["FORTRESS-ONLY-STAFF-MARKER", "FORTRESS-ONLY-PRICING-MARKER", "FORTRESS-ONLY-CUSTOMER-MARKER"]) assert.ok(prompts[0].includes(marker), `${marker} missing from the Fortress prompt`);
    assert.ok(!prompts[0].includes("BAYOU-ONLY"), "Bayou knowledge never goes into Fortress's prompt");
    assert.ok(!prompts[0].includes("Bayou Metallic System"), "Bayou's price book never goes into Fortress's prompt");
    const line = fortress.data.proposal.options[0].lines[0];
    assert.equal(line.itemId, coating.id);
    assert.equal(line.unitPrice, coating.unit_price, "price comes from the price book, not the model or the knowledge text");
    assert.equal(line.total, Math.round(500 * coating.unit_price * 100) / 100);

    answerWith = () => JSON.stringify({ lines: [{ itemId: bayouItemId, qty: 400 }] });
    const bayou = await req(ctx, sb.token, "POST", "/estimates/ai-draft", { description: "400 sq ft metallic" });
    assert.equal(bayou.status, 200, bayou.text);
    assert.equal(prompts.length, 2);
    assert.ok(prompts[1].includes("BAYOU-ONLY-MARKER"), "a company's own knowledge is used");
    assert.ok(!/FORTRESS-ONLY/.test(prompts[1]), "Fortress's knowledge never goes into another company's prompt");
    assert.ok(!prompts[1].includes("polyurea basecoat"), "no Fortress knowledge leaks");
    for (const id of fortressBook.keys()) assert.ok(!prompts[1].includes(id), "no Fortress price book item ids leak into another company's prompt");
    assert.equal(bayou.data.proposal.options[0].lines[0].unitPrice, 9.75);

    // A company with no knowledge saved gets the same prompt as before (no knowledge section).
    run(ctx.db, `DELETE FROM company_ai_knowledge WHERE company_id = ?`, sb.companyId);
    answerWith = () => JSON.stringify({ lines: [{ itemId: bayouItemId, qty: 400 }] });
    assert.equal((await req(ctx, sb.token, "POST", "/estimates/ai-draft", { description: "400 sq ft metallic" })).status, 200);
    assert.ok(!/BAYOU-ONLY|FORTRESS-ONLY|has written about its own products/.test(prompts[2]), "no knowledge section when none is saved");
  } finally {
    globalThis.fetch = realFetch;
    for (const key of ["AI_PROVIDER", "AI_API_KEY", "AI_MODEL"]) delete process.env[key];
  }
});
