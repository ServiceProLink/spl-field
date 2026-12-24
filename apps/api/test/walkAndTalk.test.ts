/**
 * Walk & Talk voice-to-estimate: company price book matching, local parser without OPENAI_API_KEY,
 * review-then-populate, and isolation. Nothing is sent to the customer.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { many, one } from "../src/db";
import { WALK_AND_TALK_SAMPLE, parseWalkTranscript } from "../src/services/walkAndTalk";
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
  delete process.env.OPENAI_API_KEY;
  delete process.env.AI_API_KEY;
  return createContext();
}

test("local parser reads the sample walkthrough against Fortress's price book without a live key", () => {
  const ctx = setup();
  const parsed = parseWalkTranscript(ctx.db, IDS.company, WALK_AND_TALK_SAMPLE);
  assert.equal(parsed.parser, "rules");
  assert.equal(parsed.usedModel, false);
  assert.equal(parsed.sqFt, 440);
  assert.equal(parsed.surface, "Two-car garage");
  assert.ok(parsed.flakeColor && /Cappuccino/i.test(parsed.flakeColor));
  assert.ok(parsed.options.length >= 1);
  const good = parsed.options[0];
  const coating = good.lines.find((line) => line.matched && /sq/.test(line.unit) && /garage|flake|patio|pool/i.test(line.name));
  assert.ok(coating, "a coating from the company price book");
  assert.equal(coating!.qty, 440);
  const book = new Map(many<{ id: string; unit_price: number; name: string }>(ctx.db, `SELECT id, unit_price, name FROM price_book_items WHERE company_id = ?`, IDS.company).map((row) => [row.id, row]));
  for (const line of good.lines.filter((entry) => entry.matched)) {
    assert.ok(line.itemId && book.has(line.itemId), `${line.name} must come from this company`);
    assert.equal(line.unitPrice, book.get(line.itemId!)!.unit_price);
  }
  assert.ok(good.lines.some((line) => /stem wall/i.test(line.name)), "stem walls are kept as a line");
  assert.ok(parsed.notes.includes("Walk & Talk"));
  assert.ok(!/franchise/i.test(JSON.stringify(parsed)));
  assert.ok(!/expansion joint|control joint/i.test(JSON.stringify(parsed)));
});

test("POST parse uses the rules engine when OPENAI_API_KEY is unset, and never writes an estimate", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const before = many(ctx.db, `SELECT id FROM estimates`).length;
  const status = await req(ctx, dawn.token, "GET", "/estimates/walk-and-talk");
  assert.equal(status.status, 200, status.text);
  assert.equal(status.data.audio.configured, false);
  const parsed = await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/parse", { transcript: WALK_AND_TALK_SAMPLE });
  assert.equal(parsed.status, 200, parsed.text);
  assert.equal(parsed.data.proposal.parser, "rules");
  assert.equal(parsed.data.proposal.sqFt, 440);
  assert.equal(parsed.data.proposal.needsTranscript, false);
  assert.equal(many(ctx.db, `SELECT id FROM estimates`).length, before);
});

test("audio without a key asks the estimator to paste; pasted text still parses", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const audio = await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/parse", { audioBase64: Buffer.from("fake-audio").toString("base64"), contentType: "audio/webm" });
  assert.equal(audio.status, 200, audio.text);
  assert.equal(audio.data.proposal.needsTranscript, true);
  const pasted = await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/parse", { transcript: WALK_AND_TALK_SAMPLE, pasted: true });
  assert.equal(pasted.status, 200, pasted.text);
  assert.equal(pasted.data.proposal.source, "paste");
  assert.equal(pasted.data.proposal.sqFt, 440);
});

test("multipart audio upload is accepted for Expo and browsers", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const form = new FormData();
  form.append("audio", new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm" }), "walk.webm");
  const res = await ctx.app.request("/estimates/walk-and-talk/audio", { method: "POST", headers: { authorization: `Bearer ${dawn.token}` }, body: form });
  const data = await res.json() as any;
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.proposal.needsTranscript, true);
});

test("populate writes reviewed lines and notes onto the estimate, re-reads price book prices, and sends nothing", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const customer = many<{ id: string }>(ctx.db, `SELECT id FROM customers WHERE company_id = ? LIMIT 1`, IDS.company)[0];
  const created = await req(ctx, dawn.token, "POST", "/estimates", { customerId: customer.id, firstName: "Pat" });
  const estimateId = created.data.estimate.id as string;
  const proposal = (await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/parse", { transcript: WALK_AND_TALK_SAMPLE, estimateId })).data.proposal;
  const option = proposal.options[0];
  const lines = option.lines.map((line: any) => ({ ...line, unitPrice: line.matched ? 0.01 : 25 }));
  const outboxBefore = many(ctx.db, `SELECT id FROM outbox_messages`).length;
  const applied = await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/apply", {
    estimateId,
    jobDescription: proposal.jobDescription,
    notes: proposal.notes,
    options: [{ name: option.name, lines }],
  });
  assert.equal(applied.status, 200, applied.text);
  const estimate = applied.data.estimate;
  assert.ok(estimate.privateNotes.includes("Walk & Talk"));
  assert.ok(estimate.options[0].lines.length >= 1);
  const book = new Map(many<{ id: string; unit_price: number }>(ctx.db, `SELECT id, unit_price FROM price_book_items WHERE company_id = ?`, IDS.company).map((row) => [row.id, row]));
  for (const line of estimate.options[0].lines) {
    if (line.itemId) assert.equal(line.unitPrice, book.get(line.itemId)!.unit_price, "client prices are ignored for price book lines");
  }
  const custom = estimate.options[0].lines.find((line: any) => !line.itemId);
  if (custom) assert.equal(custom.unitPrice, 25);
  assert.equal(many(ctx.db, `SELECT id FROM outbox_messages`).length, outboxBefore);
  assert.ok(!["customer_approved", "pro_approved", "awaiting_approval"].includes(estimate.status));
});

test("good better best writes three options from this company's coatings", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const customer = many<{ id: string }>(ctx.db, `SELECT id FROM customers WHERE company_id = ? LIMIT 1`, IDS.company)[0];
  const created = await req(ctx, dawn.token, "POST", "/estimates", { customerId: customer.id, firstName: "Pat" });
  const proposal = (await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/parse", { transcript: WALK_AND_TALK_SAMPLE })).data.proposal;
  assert.deepEqual(proposal.options.map((option: any) => option.name), ["Good", "Better", "Best"]);
  const applied = await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/apply", {
    estimateId: created.data.estimate.id,
    notes: proposal.notes,
    jobDescription: proposal.jobDescription,
    options: proposal.options.map((option: any) => ({ name: option.name, lines: option.lines })),
  });
  assert.equal(applied.status, 200, applied.text);
  assert.deepEqual(applied.data.estimate.options.map((option: any) => option.name), ["Good", "Better", "Best"]);
});

test("another company's price book never appears, and a foreign item id is refused on populate", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const sb = (await signup.json()) as any;
  assert.equal(signup.status, 201, JSON.stringify(sb));
  const added = await req(ctx, sb.token, "POST", "/price-book/items", { name: "Bayou Metallic System", unit: "sq ft", unitPrice: 9.75, unitCost: 3.1, kind: "service" });
  const foreignId = (added.data.item ?? added.data).id as string;
  const own = (await req(ctx, sb.token, "POST", "/estimates/walk-and-talk/parse", { transcript: "400 sq ft metallic garage" })).data.proposal;
  const ownIds = new Set(many<{ id: string }>(ctx.db, `SELECT id FROM price_book_items WHERE company_id = ?`, sb.companyId).map((row) => row.id));
  for (const option of own.options) {
    for (const line of option.lines) if (line.itemId) assert.ok(ownIds.has(line.itemId));
  }
  const fortressIds = many<{ id: string }>(ctx.db, `SELECT id FROM price_book_items WHERE company_id = ?`, IDS.company).map((row) => row.id);
  for (const id of fortressIds) assert.ok(!JSON.stringify(own).includes(id));
  const customer = many<{ id: string }>(ctx.db, `SELECT id FROM customers WHERE company_id = ? LIMIT 1`, IDS.company)[0];
  const created = await req(ctx, dawn.token, "POST", "/estimates", { customerId: customer.id, firstName: "Pat" });
  const refused = await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/apply", {
    estimateId: created.data.estimate.id,
    lines: [{ itemId: foreignId, name: "Bayou Metallic System", qty: 100, unitPrice: 9.75 }],
  });
  assert.equal(refused.status, 400);
  assert.equal(refused.data.error.code, "NOT_IN_PRICE_BOOK");
});

test("lead and job populate create an estimate for that record; foreign ids 404", async () => {
  const ctx = setup();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const lead = await req(ctx, dawn.token, "POST", "/leads", { firstName: "Walk", lastName: "Lead", phone: "8505550199", notes: "garage" });
  assert.equal(lead.status, 201, lead.text);
  const leadId = lead.data.lead.id as string;
  const proposal = (await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/parse", { transcript: "440 sq ft garage flake", leadId })).data.proposal;
  const fromLead = await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/apply", { leadId, notes: proposal.notes, jobDescription: proposal.jobDescription, options: proposal.options });
  assert.equal(fromLead.status, 200, fromLead.text);
  assert.ok(fromLead.data.estimate.id);
  const job = many<{ id: string }>(ctx.db, `SELECT id FROM jobs WHERE company_id = ? LIMIT 1`, IDS.company)[0];
  const fromJob = await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/apply", { jobId: job.id, notes: proposal.notes, options: [{ name: "Option #1", lines: proposal.options[0].lines }] });
  assert.equal(fromJob.status, 200, fromJob.text);
  assert.equal((await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/parse", { transcript: "garage", estimateId: "est_missing" })).status, 404);
  assert.equal((await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/apply", { estimateId: "est_missing", lines: proposal.options[0].lines })).status, 404);
});

test("roles: field techs 403, signed-out 401, owner can parse", async () => {
  const ctx = setup();
  const adam = await login(ctx.app, ADAM);
  const owner = await login(ctx.app, OWNER);
  const body = { transcript: WALK_AND_TALK_SAMPLE };
  assert.equal((await req(ctx, adam.token, "POST", "/estimates/walk-and-talk/parse", body)).status, 403);
  assert.equal((await req(ctx, adam.token, "GET", "/estimates/walk-and-talk")).status, 403);
  assert.equal((await req(ctx, null, "POST", "/estimates/walk-and-talk/parse", body)).status, 401);
  assert.equal((await req(ctx, owner.token, "POST", "/estimates/walk-and-talk/parse", body)).status, 200);
  assert.equal((await req(ctx, owner.token, "POST", "/estimates/walk-and-talk/parse", { transcript: "   " })).status, 400);
});

test("with OPENAI_API_KEY, transcription and parse call the configured host and still re-read company prices", async () => {
  const realFetch = globalThis.fetch;
  process.env.OPENAI_API_KEY = "test-key-not-real";
  process.env.OPENAI_TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";
  const calls: string[] = [];
  try {
    const ctx = setup();
    process.env.OPENAI_API_KEY = "test-key-not-real";
    const dawn = await login(ctx.app, DAWN_EMAIL);
    await req(ctx, dawn.token, "GET", "/price-book");
    const coating = many<{ id: string; unit_price: number }>(ctx.db, `SELECT id, unit_price FROM price_book_items WHERE company_id = ? AND name LIKE '%Garage%'`, IDS.company)[0]
      ?? many<{ id: string; unit_price: number }>(ctx.db, `SELECT id, unit_price FROM price_book_items WHERE company_id = ? AND unit = 'sq ft' LIMIT 1`, IDS.company)[0];
    assert.ok(coating, "Fortress price book has an area coating");
    globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
      calls.push(String(url));
      if (String(url).includes("/audio/transcriptions")) {
        return new Response(JSON.stringify({ text: WALK_AND_TALK_SAMPLE }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ sqFt: 440, surface: "Two-car garage", flakeColor: "Cappuccino", goodBetterBest: true, lines: [{ itemId: coating.id, qty: 440 }] }) } }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const parsed = await req(ctx, dawn.token, "POST", "/estimates/walk-and-talk/parse", { audioBase64: Buffer.from("abc").toString("base64"), contentType: "audio/webm" });
    assert.equal(parsed.status, 200, parsed.text);
    assert.equal(parsed.data.proposal.transcribed, true);
    assert.equal(parsed.data.proposal.parser, "model");
    assert.ok(calls.some((url) => url.includes("/audio/transcriptions")));
    const line = parsed.data.proposal.options[0].lines.find((entry: any) => entry.itemId === coating.id);
    assert.ok(line);
    assert.equal(line.unitPrice, coating.unit_price);
    const status = await req(ctx, dawn.token, "GET", "/estimates/walk-and-talk");
    assert.equal(status.data.audio.configured, true);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_TRANSCRIBE_MODEL;
  }
});
