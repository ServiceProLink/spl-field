import assert from "node:assert/strict";
import test from "node:test";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { SUMMARY_MISMATCH_LABEL, summaryDollarsGrounded } from "../src/dealsteward/dashboard";
import { REASONING_TOKEN_FLOOR, dealstewardTokenBudget } from "../src/dealsteward/modelGate";
import { auth, createContext } from "./helpers";

const FACTS = "Paid agent net $41,820 on gross $72,300. Pending agent net $18,400. Volume in this period $2,410,000. Forecast $0 / $950.";

test("dashboard summary dollar check compares amounts as numbers", () => {
  assert.equal(summaryDollarsGrounded("You earned $41,820 on $72,300 gross.", FACTS), true);
  assert.equal(summaryDollarsGrounded("Volume was $2,410,000 and $18,400 is pending.", FACTS), true);
  assert.equal(summaryDollarsGrounded("About $41.8K paid and $2.41M in volume.", FACTS), true);
  assert.equal(summaryDollarsGrounded("About $2.41 million in volume.", FACTS), true);
  assert.equal(summaryDollarsGrounded("Nothing is forecast yet ($0).", FACTS), true);
  assert.equal(summaryDollarsGrounded("No dollars at all.", FACTS), true);
  assert.equal(summaryDollarsGrounded("You earned $55,000.", FACTS), false);
  assert.equal(summaryDollarsGrounded("About $45K paid.", FACTS), false);
});

test("reasoning models get room to answer; other providers keep the requested budget", () => {
  const before = process.env.AI_REASONING_EFFORT;
  try {
    delete process.env.AI_REASONING_EFFORT;
    assert.equal(dealstewardTokenBudget(220), 220);
    process.env.AI_REASONING_EFFORT = "none";
    assert.equal(dealstewardTokenBudget(220), 220);
    process.env.AI_REASONING_EFFORT = "medium";
    assert.equal(dealstewardTokenBudget(220), REASONING_TOKEN_FLOOR);
    assert.equal(dealstewardTokenBudget(5000), 5000);
  } finally {
    if (before === undefined) delete process.env.AI_REASONING_EFFORT;
    else process.env.AI_REASONING_EFFORT = before;
  }
});

async function session(ctx: ReturnType<typeof createContext>, persona: string) {
  const opened = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona }) });
  return ((await opened.json()) as { token: string }).token;
}

test("live AI dashboard summary uses the model reply when its dollars match", async () => {
  const keys = ["AI_PROVIDER", "AI_API_KEY", "AI_MODEL", "AI_BASE_URL", "AI_REASONING_EFFORT", "DEMO_MODE", "AI_LIVE_IN_DEMO", "DEALSTEWARD_AI_LIVE_IN_DEMO"] as const;
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const realFetch = globalThis.fetch;
  const bodies: Record<string, unknown>[] = [];
  let reply = (facts: string) => {
    const amounts = facts.match(/\$[\d,]+/g) ?? [];
    return `Paid agent net is ${amounts[1] ?? "$0"} so far. ${amounts[3] ?? "$0"} is still pending.`;
  };
  try {
    process.env.AI_PROVIDER = "openai_compatible";
    process.env.AI_API_KEY = "sk-test";
    process.env.AI_MODEL = "gpt-test";
    process.env.AI_BASE_URL = "http://model.test/v1";
    process.env.AI_REASONING_EFFORT = "medium";
    delete process.env.DEMO_MODE;
    delete process.env.AI_LIVE_IN_DEMO;
    process.env.DEALSTEWARD_AI_LIVE_IN_DEMO = "1";
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("http://model.test/")) return realFetch(input, init);
      const body = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] } & Record<string, unknown>;
      bodies.push(body);
      const facts = body.messages.find((message) => message.role === "user")?.content ?? "";
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: reply(facts) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;

    const ctx = createContext();
    ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
    const jordan = await session(ctx, "jordan");
    const good = await (await ctx.app.request("/dealsteward/dashboard?period=year", { headers: auth(jordan) })).json() as { summary: { text: string; sourceLabel: string } };
    assert.equal(good.summary.sourceLabel, "From the configured model");
    assert.match(good.summary.text, /Paid agent net is \$[\d,]+/);
    assert.ok(bodies.length >= 1);
    assert.ok(Number(bodies.at(-1)!.max_completion_tokens) >= REASONING_TOKEN_FLOOR, "reasoning models get a usable token budget");

    reply = () => "You made $987,654 this year.";
    const invented = await (await ctx.app.request("/dealsteward/dashboard?period=year", { headers: auth(jordan) })).json() as { summary: { text: string; sourceLabel: string } };
    assert.equal(invented.summary.sourceLabel, SUMMARY_MISMATCH_LABEL);
    assert.equal(invented.summary.text.includes("987,654"), false);
  } finally {
    globalThis.fetch = realFetch;
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});
