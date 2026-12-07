import assert from "node:assert/strict";
import test from "node:test";
import { one, run } from "../src/db";
import { IDS } from "../src/seed";
import { estimateCostMicros, recordAiUsage, summarizeAiUsage } from "../src/services/ai/usage";
import { auth, createContext, login } from "./helpers";

const json = async <T>(response: Response) => (await response.json()) as T;

test("cost estimate uses token counts and default rates (not invented usage)", () => {
  // Default $0.15 / $0.60 per million tokens: 1M in + 1M out = $0.75 = 750_000 micros.
  assert.equal(estimateCostMicros(1_000_000, 1_000_000), 750_000);
  assert.equal(estimateCostMicros(0, 0), 0);
  assert.equal(estimateCostMicros(0, 1_000_000), 600_000);
});

test("recordAiUsage ignores empty usage; summarize is zero until real rows exist", () => {
  const ctx = createContext();
  const before = summarizeAiUsage(ctx.db, IDS.company, ctx.now.value);
  assert.deepEqual(before, {
    requests: 0, promptTokens: 0, completionTokens: 0, estimatedCostMicros: 0,
    monthRequests: 0, monthPromptTokens: 0, monthCompletionTokens: 0, monthEstimatedCostMicros: 0,
  });
  recordAiUsage(ctx.db, IDS.company, "ask", { promptTokens: 0, completionTokens: 0, model: "gpt-4o-mini", provider: "openai_compatible" }, ctx.now.value);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT count(*) AS n FROM ai_usage_events WHERE company_id = ?`, IDS.company)?.n, 0);
  recordAiUsage(ctx.db, IDS.company, "ask", { promptTokens: 1000, completionTokens: 200, model: "gpt-4o-mini", provider: "openai_compatible" }, ctx.now.value);
  const after = summarizeAiUsage(ctx.db, IDS.company, ctx.now.value);
  assert.equal(after.requests, 1);
  assert.equal(after.promptTokens, 1000);
  assert.equal(after.completionTokens, 200);
  assert.equal(after.estimatedCostMicros, estimateCostMicros(1000, 200));
  assert.equal(after.monthRequests, 1);
  // Another company is not included.
  const other = one<{ id: string }>(ctx.db, `SELECT id FROM companies WHERE id != ? LIMIT 1`, IDS.company);
  if (other) {
    const isolated = summarizeAiUsage(ctx.db, other.id, ctx.now.value);
    assert.equal(isolated.requests, 0);
  }
});

test("platform list shows AI usage only for free (Partner) companies, from recorded events", async () => {
  const ctx = createContext();
  run(ctx.db, `UPDATE users SET platform_admin = 1 WHERE id = ?`, IDS.rick);
  const rick = await login(ctx.app, one<{ email: string }>(ctx.db, `SELECT email FROM users WHERE id = ?`, IDS.rick)!.email);
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Usage Floors", ownerName: "Usage Owner", email: "usage@floors.example", password: "correct horse battery", acceptTerms: true, city: "Mobile", state: "AL", postalCode: "36602" }),
  });
  assert.equal(signup.status, 201);
  const created = (await signup.json()) as { companyId: string };
  const grant = await ctx.app.request(`/platform/companies/${created.companyId}/grant-free`, { method: "POST", headers: auth(rick.token), body: JSON.stringify({ note: "Pilot" }) });
  assert.equal(grant.status, 200);
  recordAiUsage(ctx.db, created.companyId, "ask", { promptTokens: 500, completionTokens: 50, model: "gpt-4o-mini", provider: "openai_compatible" }, ctx.now.value);
  const list = await json<{ companies: { id: string; plan: string; aiUsage: { requests: number; promptTokens: number; estimatedCostMicros: number } | null }[] }>(
    await ctx.app.request("/platform/companies", { headers: auth(rick.token) }),
  );
  const free = list.companies.find((item) => item.id === created.companyId)!;
  assert.equal(free.plan, "partner");
  assert.equal(free.aiUsage?.requests, 1);
  assert.equal(free.aiUsage?.promptTokens, 500);
  assert.ok((free.aiUsage?.estimatedCostMicros ?? 0) > 0);
  // Paid/trial companies do not get an AI usage block on this view; no invented rows.
  const trial = list.companies.find((item) => item.plan === "standard");
  if (trial) assert.equal(trial.aiUsage, null);
});
