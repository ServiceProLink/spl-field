import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import { DAWN_EMAIL } from "../src/seed";
import { getAiProvider } from "../src/services/ai/provider";
import { repDailyModelCap } from "../src/services/ai/rep";
import { auth, createContext, login } from "./helpers";

// Connector go-live (Dec 9 2026): AI helper. Demo engine by default; a fake OpenAI-style model when testing the live path.
// No real model is called in tests.
const OWNER = "rickmauro1@hotmail.com";
const KEYS = ["AI_PROVIDER", "AI_API_KEY", "AI_MODEL", "AI_BASE_URL", "AI_REP_DAILY_MODEL_CAP", "AI_DAILY_QUESTION_CAP", "DEMO_MODE", "AI_LIVE_IN_DEMO"] as const;

test("AI go-live: demo engine without keys or in the demo; AI rep model rewrites stop at AI_REP_DAILY_MODEL_CAP and the rep keeps working for free", async () => {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  const realFetch = globalThis.fetch;
  let modelCalls = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = String(url instanceof Request ? url.url : url);
    if (!href.startsWith("http://llm.fake/v1/")) throw new Error(`unexpected network call in test: ${href}`);
    modelCalls += 1;
    return Response.json({ model: "fake-model", usage: { prompt_tokens: 300, completion_tokens: 30 }, choices: [{ message: { role: "assistant", content: `Reworded reply #${modelCalls}` } }] });
  }) as typeof fetch;
  try {
    for (const k of KEYS) delete process.env[k];
    assert.equal(getAiProvider().name, "demo", "no keys: free built-in engine");
    process.env.AI_PROVIDER = "openai_compatible";
    process.env.AI_API_KEY = "fake-key-not-real";
    process.env.AI_MODEL = "fake-model";
    process.env.AI_BASE_URL = "http://llm.fake/v1";
    process.env.DEMO_MODE = "1";
    assert.equal(getAiProvider().name, "demo", "a key on the demo by mistake never costs money");
    delete process.env.DEMO_MODE;
    assert.equal(getAiProvider().live, true);
    assert.equal(repDailyModelCap(), 200, "default rep cap");
    process.env.AI_REP_DAILY_MODEL_CAP = "2";

    const ctx = createContext();
    const owner = await login(ctx.app, OWNER);
    const dawn = await login(ctx.app, DAWN_EMAIL);
    await ctx.app.request("/ai/rep/settings", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ enabled: true, estimatorUserId: "usr_rick" }) });
    const started = await ctx.app.request("/ai/simulate-lead", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ channel: "text", firstName: "Capper", message: "Garage floor quote please" }) });
    assert.equal(started.status, 201, await started.clone().text());
    const convo = ((await started.json()) as { conversation: { id: string } }).conversation;
    const sayIt = async (body: string) => {
      const r = await ctx.app.request(`/ai/conversations/${convo.id}/simulate`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ body }) });
      assert.equal(r.status, 200, await r.clone().text());
      return ((await r.json()) as { conversation: { messages: { author: string; body: string }[] } }).conversation;
    };
    for (const text of ["It's about 400 sq ft", "Pensacola 32503", "Is Tuesday ok?", "Thanks", "One more question"]) await sayIt(text);
    const used = one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM ai_usage_events WHERE source = 'ai_rep'`)!.n;
    assert.equal(modelCalls, 2, "only 2 model rewrites today");
    assert.equal(used, 2, "usage logged for each paid call");
    const last = await sayIt("Still there?");
    const aiReplies = last.messages.filter((m) => m.author === "ai");
    assert.ok(aiReplies.length >= 3, "the rep still answers after the cap");
    assert.ok(!/Reworded reply #3/.test(JSON.stringify(aiReplies)), "no third paid rewrite");
    // Next day (company time zone) the count starts over.
    ctx.now.value = new Date(ctx.now.value.getTime() + 86_400_000);
    await sayIt("New day question");
    assert.equal(modelCalls, 3);
  } finally {
    globalThis.fetch = realFetch;
    for (const k of KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});
