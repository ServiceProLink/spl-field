import assert from "node:assert/strict";
import test from "node:test";
import { commissionBreakdown } from "@serviceprolink/shared";
import { DAWN_EMAIL } from "../src/seed";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { audioFile, audioModelName } from "../src/dealsteward/modelGate";
import { auth, createContext, login } from "./helpers";

async function session(ctx: ReturnType<typeof createContext>, persona: string) {
  const opened = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona }) });
  return ((await opened.json()) as { token: string }).token;
}

test("dashboard math, forecast, and role scope stay on the signed-in agent", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");
  const priya = await session(ctx, "priya");
  const maya = await session(ctx, "maya");

  const own = await (await ctx.app.request("/dealsteward/dashboard?period=year", { headers: auth(jordan) })).json() as {
    production: { closingsYtd: number; pending: number; underContract: number };
    commissions: { paidNet: number; forecast: { days30: number; days60: number; days90: number } };
    nudges: { reason: string }[];
    readOnly: boolean;
    goals: { gciGoal: number | null; gciOnPace: boolean | null };
  };
  assert.equal(own.readOnly, false);
  assert.ok(own.production.closingsYtd >= 5);
  const prices = [425000, 510000, 380000, 640000, 455000];
  let expected = 0;
  let prior = 0;
  for (const price of prices) {
    const split = commissionBreakdown({ salePrice: price, mode: "percent", grossPercent: 3, agentSplitPercent: 70, franchiseFee: 250, transactionFee: 395, capAmount: 120000, yearToDateBefore: prior });
    expected += split.agentNet;
    prior += split.agentShare;
  }
  assert.equal(own.commissions.paidNet, Math.round((expected + Number.EPSILON) * 100) / 100);
  assert.ok(own.commissions.forecast.days30 > 0);
  assert.ok(own.commissions.forecast.days60 >= own.commissions.forecast.days30);
  assert.ok(own.commissions.forecast.days90 >= own.commissions.forecast.days60);
  assert.ok(own.nudges.some((item) => item.reason === "no_commission"));
  assert.equal(own.goals.gciGoal, 180000);
  assert.equal(typeof own.goals.gciOnPace, "boolean");

  assert.equal((await ctx.app.request("/dealsteward/dashboard?agentId=usr_ds_priya", { headers: auth(jordan) })).status, 403);
  assert.equal((await ctx.app.request("/dealsteward/team-dashboard", { headers: auth(jordan) })).status, 403);
  assert.equal((await ctx.app.request("/dealsteward/team-dashboard", { headers: auth(priya) })).status, 403);

  const team = await (await ctx.app.request("/dealsteward/team-dashboard?period=year", { headers: auth(maya) })).json() as { agents: { agentId: string; name: string; closingsYtd: number }[]; totals: { brokerageIncome: number } };
  assert.ok(team.agents.some((agent) => agent.name === "Avery Cole" && agent.closingsYtd >= 1));
  assert.ok(team.agents.some((agent) => agent.agentId === "usr_ds_jordan"));
  assert.ok(team.totals.brokerageIncome > 0);
  const peeked = await (await ctx.app.request("/dealsteward/dashboard?agentId=usr_ds_jordan", { headers: auth(maya) })).json() as { readOnly: boolean; agent: { name: string }; commissions: { paidNet: number } };
  assert.equal(peeked.readOnly, true);
  assert.equal(peeked.agent.name, "Jordan Hale");
  assert.equal(peeked.commissions.paidNet, own.commissions.paidNet);

  const saved = await ctx.app.request("/dealsteward/goals", { method: "PUT", headers: { ...auth(jordan), "content-type": "application/json" }, body: JSON.stringify({ gciGoal: 200000, closingsGoal: 20 }) });
  assert.equal(saved.status, 200);
});

test("today follows Central time when the clock is just after UTC midnight", async () => {
  const ctx = createContext();
  ctx.now.value = new Date("2026-12-15T05:30:00.000Z");
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  ctx.db.prepare(`UPDATE companies SET timezone = '' WHERE id = 'co_ds_demo'`).run();
  ctx.db.prepare(`UPDATE realtor_settings SET sms_timezone = NULL WHERE company_id = 'co_ds_demo'`).run();
  ctx.db.prepare(`DELETE FROM dealsteward_user_prefs WHERE company_id = 'co_ds_demo'`).run();
  ctx.db.prepare(`INSERT INTO deal_deadlines (id, deal_id, company_id, type, due_date, status, basis) VALUES ('ddl_ds_tz_boundary', 'deal_ds_buyer', 'co_ds_demo', 'escrow', '2026-12-14', 'pending', 'Boundary')`).run();
  const jordan = await session(ctx, "jordan");
  const brief = await (await ctx.app.request("/dealsteward/briefing", { headers: auth(jordan) })).json() as { day: string; digest: string };
  assert.equal(brief.day, "2026-12-14");
  assert.match(brief.digest, /Due today/);
  assert.equal(brief.digest.includes("Nothing is due today"), false);
  const boot = await (await ctx.app.request("/dealsteward/bootstrap", { headers: auth(jordan) })).json() as { today: string; timeZone: string };
  assert.equal(boot.today, "2026-12-14");
  assert.equal(boot.timeZone, "America/Chicago");
});

test("whisper-1 is the audio default and a failed call is not labeled unconfigured", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");
  const previous = {
    provider: process.env.AI_PROVIDER,
    key: process.env.AI_API_KEY,
    model: process.env.AI_MODEL,
    audio: process.env.AI_AUDIO_MODEL,
    base: process.env.AI_BASE_URL,
    live: process.env.AI_LIVE_IN_DEMO,
    demo: process.env.DEMO_MODE,
  };
  try {
    process.env.AI_PROVIDER = "openai-compatible";
    process.env.AI_API_KEY = "sk-test";
    process.env.AI_MODEL = "gpt-test";
    delete process.env.AI_AUDIO_MODEL;
    delete process.env.DEMO_MODE;
    process.env.AI_LIVE_IN_DEMO = "1";
    process.env.AI_BASE_URL = "http://127.0.0.1:9";
    assert.equal(audioModelName(), "whisper-1");
    assert.equal(audioFile("audio/webm;codecs=opus").filename, "note.webm");
    assert.equal(audioFile("audio/mp4").filename, "note.m4a");
    assert.equal(audioFile("audio/x-m4a").mime, "audio/mp4");
    const audio = await (await ctx.app.request("/dealsteward/deals/deal_ds_buyer/voice-notes/preview", {
      method: "POST",
      headers: { ...auth(jordan), "content-type": "application/json" },
      body: JSON.stringify({ audioBase64: Buffer.from("not-a-real-recording-bytes").toString("base64"), contentType: "audio/webm;codecs=opus" }),
    })).json() as { sourceLabel: string; needsTranscript: boolean };
    assert.equal(audio.needsTranscript, true);
    assert.match(audio.sourceLabel, /Paste the note/);
    assert.equal(/No audio transcription is configured/.test(audio.sourceLabel), false);
  } finally {
    const restore = (key: string, value: string | undefined) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };
    restore("AI_PROVIDER", previous.provider);
    restore("AI_API_KEY", previous.key);
    restore("AI_MODEL", previous.model);
    restore("AI_AUDIO_MODEL", previous.audio);
    restore("AI_BASE_URL", previous.base);
    restore("AI_LIVE_IN_DEMO", previous.live);
    restore("DEMO_MODE", previous.demo);
  }
});

test("a real company is not blocked by DEMO_MODE when a model is configured", async () => {
  const ctx = createContext();
  const previous = { provider: process.env.AI_PROVIDER, key: process.env.AI_API_KEY, model: process.env.AI_MODEL, demo: process.env.DEMO_MODE, live: process.env.AI_LIVE_IN_DEMO, base: process.env.AI_BASE_URL };
  try {
    process.env.AI_PROVIDER = "openai_compatible";
    process.env.AI_API_KEY = "sk-test";
    process.env.AI_MODEL = "gpt-test";
    process.env.DEMO_MODE = "1";
    delete process.env.AI_LIVE_IN_DEMO;
    process.env.AI_BASE_URL = "http://127.0.0.1:9";
    const dawn = await login(ctx.app, DAWN_EMAIL);
    const read = await ctx.app.request("/dealsteward/deals", { method: "POST", headers: { ...auth(dawn.token), "content-type": "application/json" }, body: JSON.stringify({ side: "buyer", propertyAddress: "1 Real Street" }) });
    const created = await read.json() as { deal: { id: string } };
    const result = await ctx.app.request(`/dealsteward/deals/${created.deal.id}/contract-read`, {
      method: "POST",
      headers: { ...auth(dawn.token), "content-type": "application/json" },
      body: JSON.stringify({ text: "Buyer: Ada Morales\nSeller: Chris Dalton\nEffective Date: 2026-12-01\n" }),
    });
    const body = await result.json() as { sourceLabel: string; fields: { buyer: string } };
    assert.equal(result.status, 200);
    assert.equal(body.fields.buyer, "Ada Morales");
    assert.match(body.sourceLabel, /model call did not return usable text/);
    assert.equal(/no model configured/.test(body.sourceLabel), false);
    assert.equal(/demo stays/.test(body.sourceLabel), false);
  } finally {
    const restore = (key: string, value: string | undefined) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };
    restore("AI_PROVIDER", previous.provider);
    restore("AI_API_KEY", previous.key);
    restore("AI_MODEL", previous.model);
    restore("DEMO_MODE", previous.demo);
    restore("AI_LIVE_IN_DEMO", previous.live);
    restore("AI_BASE_URL", previous.base);
  }
});

test("demo reset clears a submitted Seagrape file review and an AS IS attachment", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  ctx.db.prepare(`INSERT INTO deal_file_reviews (deal_id, company_id, status, submitted_by, updated_at) VALUES ('deal_ds_buyer', 'co_ds_demo', 'submitted', 'usr_ds_jordan', ?)`).run(ctx.now.value.toISOString());
  ctx.db.prepare(`INSERT INTO deal_documents (id, company_id, deal_id, category, name, version, storage_path, file_url, sha256, content_type, uploaded_by, review_status, created_at) VALUES ('ddoc_ds_asis', 'co_ds_demo', 'deal_ds_buyer', 'contract', 'AS IS sample contract', 1, 'pending', '/file', 'abc', 'application/pdf', 'usr_ds_jordan', 'pending_review', ?)`).run(ctx.now.value.toISOString());
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const review = ctx.db.prepare(`SELECT status FROM deal_file_reviews WHERE deal_id = 'deal_ds_buyer'`).get() as { status: string } | undefined;
  assert.equal(review, undefined);
  const attached = ctx.db.prepare(`SELECT id FROM deal_documents WHERE id = 'ddoc_ds_asis'`).get();
  assert.equal(attached, undefined);
});
