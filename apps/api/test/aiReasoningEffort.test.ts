/** AI_REASONING_EFFORT: OpenAI reasoning models (gpt-6-luna) vs. providers that expect temperature (xAI grok). */
import assert from "node:assert/strict";
import test from "node:test";
import { chatRequestBody, getAiProvider } from "../src/services/ai/provider";

const tool = { name: "lookup", description: "x", parameters: { type: "object" } };

test("unset: temperature 0.2 and max_tokens, no reasoning_effort (xAI grok and other OpenAI-style providers)", () => {
  delete process.env.AI_REASONING_EFFORT;
  const body = chatRequestBody("grok-4.3", [{ role: "user", content: "hi" }], [tool], 300);
  assert.equal(body.temperature, 0.2);
  assert.equal(body.max_tokens, 300);
  assert.ok(!("reasoning_effort" in body));
  assert.ok(!("max_completion_tokens" in body));
  assert.equal(body.tool_choice, "auto");
});

test("set to none: reasoning_effort sent, temperature omitted, max_completion_tokens used", () => {
  process.env.AI_REASONING_EFFORT = " None ";
  try {
    const body = chatRequestBody("gpt-6-luna", [{ role: "user", content: "hi" }], [tool], 300);
    assert.equal(body.reasoning_effort, "none");
    assert.ok(!("temperature" in body));
    assert.equal(body.max_completion_tokens, 300);
    assert.ok(!("max_tokens" in body));
    assert.equal(body.model, "gpt-6-luna");
  } finally {
    delete process.env.AI_REASONING_EFFORT;
  }
});

test("the live provider's request carries the setting (and never when empty)", async () => {
  const realFetch = globalThis.fetch;
  const saved = { ...process.env };
  Object.assign(process.env, { AI_PROVIDER: "openai_compatible", AI_API_KEY: "test-key-not-real", AI_MODEL: "gpt-6-luna" });
  delete process.env.DEMO_MODE;
  const bodies: Record<string, unknown>[] = [];
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    process.env.AI_REASONING_EFFORT = "none";
    assert.equal(await getAiProvider().complete({ system: "s", user: "u", maxTokens: 100 }), "ok");
    process.env.AI_REASONING_EFFORT = "";
    await getAiProvider().complete({ system: "s", user: "u", maxTokens: 100 });
    assert.equal(bodies[0].reasoning_effort, "none");
    assert.ok(!("temperature" in bodies[0]));
    assert.equal(bodies[1].temperature, 0.2);
    assert.ok(!("reasoning_effort" in bodies[1]));
  } finally {
    globalThis.fetch = realFetch;
    for (const key of ["AI_PROVIDER", "AI_API_KEY", "AI_MODEL", "AI_REASONING_EFFORT", "DEMO_MODE"]) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
});
