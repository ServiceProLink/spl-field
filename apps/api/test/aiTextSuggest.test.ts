/**
 * "AI suggest" on the texting screen (Dec 9 2026): three reply options for one thread.
 * Scoping (company, field-tech visibility), permission, daily cap, never sends, and the guardrails
 * (no invented prices/dates/promises, retired cure line, no emoji unless the customer used one).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { checkSuggestion, cleanSuggestion, type SuggestFacts } from "../src/services/ai/textSuggest";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;

async function req(ctx: Ctx, token: string, method: string, path: string, body?: unknown) {
  const res = await ctx.app.request(path, { method, headers: auth(token), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}
async function ok(ctx: Ctx, token: string, method: string, path: string, body?: unknown) {
  const r = await req(ctx, token, method, path, body);
  assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${r.text.slice(0, 300)}`);
  return r.data;
}

async function setup() {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const sb = (await signup.json()) as any;
  assert.equal(signup.status, 201, JSON.stringify(sb));
  const bea = { token: sb.token as string, companyId: sb.companyId as string };
  const una = (await ok(ctx, dawn.token, "POST", "/jobs", { firstName: "Una", lastName: "Signed", phone: "(850) 555-0171", ghlContactId: "contact_una", address1: "1 Fort St", city: "Pensacola", state: "FL", title: "Garage floor" })).job;
  const ada = (await ok(ctx, dawn.token, "POST", "/jobs", { firstName: "Ada", lastName: "Mine", phone: "(850) 555-0172", ghlContactId: "contact_ada", address1: "2 Fort St", city: "Pensacola", state: "FL", title: "Patio", assigneeUserIds: [IDS.adam] })).job;
  run(ctx.db, `UPDATE jobs SET crew_id = NULL, assignee_user_id = NULL WHERE id = ?`, una.id);
  run(ctx.db, `DELETE FROM job_assignees WHERE job_id = ?`, una.id);
  run(ctx.db, `UPDATE jobs SET crew_id = NULL WHERE id = ?`, ada.id);
  const yara = (await ok(ctx, bea.token, "POST", "/jobs", { firstName: "Yara", lastName: "Bayou", phone: "(904) 555-0123", ghlContactId: "contact_yara", address1: "8 Bayou Rd", city: "Jacksonville", state: "FL", title: "Patio floor" })).job;
  const cid = (jobId: string) => one<{ customer_id: string }>(ctx.db, `SELECT customer_id FROM jobs WHERE id = ?`, jobId)!.customer_id;
  return { ctx, dawn, adam, bea, una: cid(una.id), ada: cid(ada.id), yara: cid(yara.id), unaJob: una, adaJob: ada };
}

const reply = (ctx: Ctx, customerId: string, body: string) =>
  run(ctx.db, `INSERT INTO messages (id, company_id, job_id, customer_id, direction, body, automated, status, created_at) SELECT 'msg_' || hex(randomblob(6)), c.company_id, (SELECT id FROM jobs WHERE customer_id = c.id LIMIT 1), c.id, 'inbound', ?, 0, 'received', ? FROM customers c WHERE c.id = ?`, body, ctx.now.value.toISOString(), customerId);

async function estimateFor(ctx: Ctx, token: string, customerId: string, first: string) {
  const created = (await ok(ctx, token, "POST", "/estimates", { customerId, firstName: first })).estimate;
  const saved = (await ok(ctx, token, "PATCH", `/estimates/${created.id}`, { optionId: created.options[0].id, lines: [{ kind: "service", name: "Flake floor", qty: 400, unitPrice: 8 }] })).estimate;
  const total = saved.options[0].totals.total as number;
  assert.ok(total > 0);
  return { id: created.id as string, total };
}
const fmt = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
const sentCount = (ctx: Ctx) => one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM messages WHERE direction = 'outbound'`)!.n + one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM outbox_messages`)!.n;

test("suggest: 3 short options from the estimate, never sends, counted in the daily cap and logged", async () => {
  const { ctx, dawn, una } = await setup();
  const est = await estimateFor(ctx, dawn.token, una, "Una");
  reply(ctx, una, "Hi, how much is the estimate going to be?");
  const sentBefore = sentCount(ctx);
  const ghlBefore = ctx.ghl.messages.length;
  const r = await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/suggest`, {});
  assert.equal(r.suggestions.length, 3);
  assert.equal(r.usedModel, false, "no key: built-in engine");
  assert.equal(r.provider, "demo");
  for (const s of r.suggestions) {
    assert.ok(s.text.length > 10 && s.text.length <= 300, s.text);
    assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(s.text));
  }
  assert.ok(r.suggestions.some((s: any) => s.text.includes(fmt(est.total))), `a price option uses the estimate total ${est.total}: ${JSON.stringify(r.suggestions)}`);
  assert.equal(new Set(r.suggestions.map((s: any) => s.text)).size, 3);
  // Never sends: no new messages, nothing in the outbox, nothing through GoHighLevel.
  assert.equal(sentCount(ctx), sentBefore);
  assert.equal(ctx.ghl.messages.length, ghlBefore);
  // Counted against the cap and logged.
  const log = many<{ tools_json: string; provider: string }>(ctx.db, `SELECT tools_json, provider FROM ask_log WHERE company_id = 'co_fortress'`);
  assert.equal(log.filter((row) => row.tools_json.includes("text_suggest")).length, 1);
  assert.equal(r.usedToday, 1);
  // The thread flag tells the app the button exists.
  assert.equal((await ok(ctx, dawn.token, "GET", `/customers/${una}/conversation?peek=1`)).aiSuggest, true);
});

test("suggest: cure question gets the T&C times, never the retired 24/48 line", async () => {
  const { ctx, dawn, una } = await setup();
  reply(ctx, una, "How long until I can walk on it and drive on it?");
  const r = await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/suggest`, {});
  const joined = r.suggestions.map((s: any) => s.text).join(" | ");
  assert.match(joined, /24 hours/);
  assert.doesNotMatch(joined, /12 hours/);
  assert.match(joined, /48 to 72 hours/);
  assert.ok(!/walk on it in 24 hours/i.test(joined));
});

test("suggest: scoping and permission (company, field tech visibility, chat permission, opted out)", async () => {
  const { ctx, dawn, adam, bea, una, ada, yara } = await setup();
  reply(ctx, ada, "Can you come Thursday?");
  // Other company: 404 both ways, and no ask_log row is written for the refusal.
  assert.equal((await req(ctx, bea.token, "POST", `/customers/${una}/conversation/suggest`, {})).status, 404);
  assert.equal((await req(ctx, dawn.token, "POST", `/customers/${yara}/conversation/suggest`, {})).status, 404);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM ask_log`)!.n, 0);
  // Field tech: only customers on their own jobs.
  assert.equal((await req(ctx, adam.token, "POST", `/customers/${una}/conversation/suggest`, {})).status, 404);
  const mine = await ok(ctx, adam.token, "POST", `/customers/${ada}/conversation/suggest`, {});
  assert.equal(mine.suggestions.length, 3);
  // Same permission as texting: turned off for Adam -> 403.
  run(ctx.db, `UPDATE users SET permissions_json = ? WHERE id = ?`, JSON.stringify({ chat_customers: false }), IDS.adam);
  assert.equal((await req(ctx, adam.token, "POST", `/customers/${ada}/conversation/suggest`, {})).status, 403);
  // Unauthenticated.
  assert.equal((await ctx.app.request(`/customers/${ada}/conversation/suggest`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
  // Opted out customers can't be texted, so no suggestions either.
  run(ctx.db, `UPDATE customers SET sms_opted_out = 1 WHERE id = ?`, ada);
  assert.equal((await req(ctx, dawn.token, "POST", `/customers/${ada}/conversation/suggest`, {})).status, 409);
});

test("suggest: daily cap (AI_DAILY_QUESTION_CAP) applies; 429 once it's used", async () => {
  process.env.AI_DAILY_QUESTION_CAP = "2";
  try {
    const { ctx, dawn, una } = await setup();
    await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/suggest`, {});
    await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/suggest`, {});
    const third = await req(ctx, dawn.token, "POST", `/customers/${una}/conversation/suggest`, {});
    assert.equal(third.status, 429);
    assert.equal(third.data.error?.code ?? third.data.code, "ASK_CAP");
    assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM ask_log WHERE tools_json LIKE '%text_suggest%'`)!.n, 2);
  } finally {
    delete process.env.AI_DAILY_QUESTION_CAP;
  }
});

test("suggest with a model: bad output is dropped, usage is logged, only this customer's facts are sent", async () => {
  const realFetch = globalThis.fetch;
  process.env.AI_PROVIDER = "openai_compatible";
  process.env.AI_API_KEY = "test-key-not-real";
  process.env.AI_MODEL = "test-model";
  let prompt = "";
  try {
    const { ctx, dawn, una, yara, bea } = await setup();
    const est = await estimateFor(ctx, dawn.token, una, "Una");
    await estimateFor(ctx, bea.token, yara, "Yara");
    reply(ctx, una, "What's my price? 😀");
    const good = `Hi Una, your estimate comes to ${fmt(est.total)}. Happy to go over it. 😀`;
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      prompt = String(init?.body ?? "");
      const suggestions = [
        { label: "Invented price", text: "Hi Una, I can do it for $4,999 total." },
        { label: "Retired line", text: "You can walk on it in 24 hours, drive on it in 48 hours." },
        { label: "Good", text: good },
        { label: "AI voice", text: "I hope this message finds you well! Feel free to reach out." },
        { label: "Invented date", text: "We'll be there Friday at 3 pm." },
      ];
      return new Response(JSON.stringify({ usage: { prompt_tokens: 700, completion_tokens: 90 }, choices: [{ message: { role: "assistant", content: JSON.stringify({ suggestions }) } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const r = await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/suggest`, {});
    assert.equal(r.usedModel, true);
    assert.equal(r.suggestions.length, 3);
    const texts = r.suggestions.map((s: any) => s.text as string);
    assert.ok(texts.includes(good), "the valid model suggestion is kept (customer used an emoji, so it's allowed)");
    assert.ok(!texts.some((t: string) => /4,999|walk on it|hope this|Friday/.test(t)), JSON.stringify(texts));
    // Only Fortress facts reach the model: nothing from the other company or its customer.
    assert.ok(/Una/.test(prompt));
    assert.ok(!/Yara|Bayou/.test(prompt), "no other company's data in the prompt");
    assert.ok(!/Bea Bayou/.test(prompt));
    assert.ok(!/test-key-not-real/.test(prompt));
    const usage = one<{ n: number; source: string }>(ctx.db, `SELECT COUNT(*) AS n, MAX(source) AS source FROM ai_usage_events WHERE company_id = 'co_fortress'`)!;
    assert.equal(usage.n, 1);
    assert.equal(usage.source, "text_suggest");
    assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM ai_usage_events WHERE company_id <> 'co_fortress'`)!.n, 0);
    // A model outage falls back to the built-in suggestions, still 3.
    globalThis.fetch = (async () => new Response("nope", { status: 500 })) as typeof fetch;
    const fallback = await ok(ctx, dawn.token, "POST", `/customers/${una}/conversation/suggest`, {});
    assert.equal(fallback.suggestions.length, 3);
    assert.equal(fallback.usedModel, false);
  } finally {
    globalThis.fetch = realFetch;
    for (const key of ["AI_PROVIDER", "AI_API_KEY", "AI_MODEL"]) delete process.env[key];
  }
});

test("suggest: a person without 'see prices' gets no amounts in the prompt or the options", async () => {
  const realFetch = globalThis.fetch;
  process.env.AI_PROVIDER = "openai_compatible";
  process.env.AI_API_KEY = "test-key-not-real";
  process.env.AI_MODEL = "test-model";
  let prompt = "";
  try {
    const { ctx, dawn, adam, ada } = await setup();
    const est = await estimateFor(ctx, dawn.token, ada, "Ada");
    run(ctx.db, `UPDATE estimates SET assignee_user_id = ? WHERE id = ?`, IDS.adam, est.id);
    run(ctx.db, `UPDATE users SET permissions_json = ? WHERE id = ?`, JSON.stringify({ see_prices: false }), IDS.adam);
    reply(ctx, ada, "How much is the price?");
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      prompt = String(init?.body ?? "");
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify({ suggestions: [{ label: "x", text: `It's ${fmt(est.total)}.` }] }) } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const r = await ok(ctx, adam.token, "POST", `/customers/${ada}/conversation/suggest`, {});
    assert.equal(r.suggestions.length, 3);
    assert.ok(!r.suggestions.some((s: any) => /\$\d/.test(s.text)), JSON.stringify(r.suggestions));
    assert.ok(!prompt.includes(String(est.total)), "price not in the prompt");
  } finally {
    globalThis.fetch = realFetch;
    for (const key of ["AI_PROVIDER", "AI_API_KEY", "AI_MODEL"]) delete process.env[key];
  }
});

const FACTS: SuggestFacts = {
  today: "Wednesday, Dec 9", sender: "Dawn", customerFirstName: "Una", showMoney: true,
  company: { name: "Fortress", phone: "(850) 555-0100", website: "fortress-flooring.com", reviewUrl: "https://reviewfortress.com", about: null, services: ["Flake floor"], depositPercent: 50, discount: null, accepts: ["card"] },
  estimate: null, job: null, invoice: null, thread: [], customerUsedEmoji: false,
  allowed: { amounts: [2808, 1404], percents: [50], whenPool: "thursday, dec 10 at 2:00 pm | thursday | 2:00 pm | 2 pm | can you do monday?", urls: ["reviewfortress.com", "fortress-flooring.com"], phoneDigits: "8505550100" },
};

test("guardrails: amounts, dates, promises, AI phrases, retired line, emoji, links and phones", () => {
  const pass = (t: string) => assert.equal(checkSuggestion(t, FACTS), null, t);
  const fail = (t: string, re: RegExp) => assert.match(String(checkSuggestion(t, FACTS)), re, t);
  pass("Hi Una, the estimate comes to $2,808 and the deposit is $1,404.");
  pass("Hi Una, you're on for Thursday, Dec 10 at 2:00 PM.");
  pass("Sure, Monday works to talk about it.");
  pass("Light foot traffic is fine after 24 hours, lightweight items after 24 hours, and give it 48 to 72 hours before full use.");
  pass("Here's our review page: https://reviewfortress.com Thanks again!");
  pass("Call us at (850) 555-0100 anytime.");
  pass("The deposit is 50% to get on the schedule.");
  fail("It will be $2,999.", /amount/);
  fail("We can knock 15% off.", /percent|discount/);
  fail("We'll be there Friday.", /date or time/);
  fail("See you at 9 am.", /date or time/);
  fail("We'll be out tomorrow.", /date or time/);
  fail("You can walk on it in 24 hours, drive on it in 48 hours.", /retired|time promise/);
  fail("We'll call you within 24 hours.", /time promise/);
  // Dec 12, 2026: "48-72 hours" / "48–72 hours" is the current full-use wording and must not be treated as the retired 24/48 line.
  pass("You can walk on it in 24 hours and drive on it in 48–72 hours.");
  pass("You can walk on it in 24 hours and drive on it in 48-72 hours.");
  pass("Light foot traffic after 24 hours, then 48 to 72 hours before you drive on it.");
  pass("Walk on it after 24 hours; park on it after 48 — 72 hours.");
  fail("You can walk on it in 24 hours and drive on it in 48 hours.", /retired/);
  fail("Walk on it in 24 hrs, drive on it in 48 hrs.", /retired/);
  fail("Light foot traffic in 24 hours, driving in 48 hours.", /retired/);
  fail("Remember the 24/48 rule for cure times.", /retired/);
  fail("Cure is 24 / 48 as usual.", /retired/);
  fail("I'll be there in 20 minutes.", /time promise/);
  fail("We guarantee it.", /promise/);
  fail("Free estimate for you!", /promise/);
  fail("I hope this message finds you well.", /AI-sounding/);
  fail("Feel free to text us anytime.", /AI-sounding/);
  fail("Thanks for reaching out!", /AI-sounding/);
  fail("Check out evil.com/pay", /link/);
  fail("Call me at 555-867-5309.", /phone/);
  fail("Great 😀", /emoji/);
  fail("x".repeat(301), /too long/);
  fail("My card is 4242 4242 4242 4242", /secret|amount|AI/);
  assert.equal(checkSuggestion("Great 😀", { ...FACTS, customerUsedEmoji: true }), null);
  // Cleanup: em dashes, extra exclamation points and emoji (when not allowed).
  assert.equal(cleanSuggestion("\"Thanks — see you soon!! Great!\" 😀", FACTS), "Thanks, see you soon! Great.");
  const noMoney = { ...FACTS, allowed: { ...FACTS.allowed, amounts: [], percents: [] } };
  assert.match(String(checkSuggestion("It's $2,808.", noMoney)), /amount/);
});
