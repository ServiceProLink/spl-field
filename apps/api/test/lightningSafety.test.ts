import assert from "node:assert/strict";
import test from "node:test";
import { evaluateJobStormStatus, milesBetween } from "@serviceprolink/shared";
import { one } from "../src/db";
import { resetMockStormData, setMockStormData } from "../src/services/lightning/provider";
import { runLightningWatch } from "../src/services/lightning/engine";
import { setPushTestTransport } from "../src/services/push";
import { auth, createContext, login } from "./helpers";

const OWNER = "rickmauro1@hotmail.com";
const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";

type Ctx = ReturnType<typeof createContext>;
const send = (ctx: Ctx, method: string, path: string, token: string, body?: unknown) =>
  ctx.app.request(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const json = async <T>(response: Response) => (await response.json()) as T;
const depsOf = (ctx: Ctx) =>
  ({ db: ctx.db, ghl: ctx.ghl, now: () => ctx.now.value, uploadDir: ctx.uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" }) as never;

async function enable(ctx: Ctx, token: string) {
  assert.equal((await send(ctx, "PATCH", "/settings/features", token, { features: { lightningStormSafety: true } })).status, 200);
}

test("Lightning & Storm Safety is off by default and stays hidden", async () => {
  resetMockStormData();
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const page = await json<{ features: Record<string, boolean> }>(await send(ctx, "GET", "/settings/features", owner.token));
  assert.equal(page.features.lightningStormSafety, false);
  assert.equal((await send(ctx, "GET", "/lightning/settings", owner.token)).status, 403);
  assert.equal((await send(ctx, "GET", "/lightning/status", owner.token)).status, 403);
  const me = await json<{ companyFeatures: Record<string, boolean> }>(await send(ctx, "GET", "/auth/me", owner.token));
  assert.equal(me.companyFeatures.lightningStormSafety, false);
});

test("owner can set radius and all-clear minutes; crew cannot", async () => {
  resetMockStormData();
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const adam = await login(ctx.app, ADAM);
  await enable(ctx, owner.token);
  const defaults = await json<{ radiusMiles: number; allClearMinutes: number; canEdit: boolean }>(await send(ctx, "GET", "/lightning/settings", owner.token));
  assert.equal(defaults.radiusMiles, 10);
  assert.equal(defaults.allClearMinutes, 30);
  assert.equal(defaults.canEdit, true);
  assert.equal((await send(ctx, "PATCH", "/lightning/settings", adam.token, { radiusMiles: 8 })).status, 403);
  const saved = await json<{ radiusMiles: number; allClearMinutes: number }>(
    await send(ctx, "PATCH", "/lightning/settings", owner.token, { radiusMiles: 12, allClearMinutes: 25 }),
  );
  assert.equal(saved.radiusMiles, 12);
  assert.equal(saved.allClearMinutes, 25);
});

test("strike inside the radius is Stop Work, countdown resets, all-clear alerts crew and office, never customers", async () => {
  resetMockStormData();
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  await enable(ctx, owner.token);

  const job = one<{ id: string; address1: string; city: string }>(ctx.db, `SELECT id, address1, city FROM jobs WHERE id = 'job_sample_garage'`)!;
  assert.equal(job.city, "Gulf Breeze");

  setMockStormData({
    flashes: [{ id: "s1", lat: 30.372, lng: -87.164, observedAt: ctx.now.value.toISOString(), source: "mock" }],
  });
  await runLightningWatch(depsOf(ctx), "co_fortress");

  const board = await json<{ enabled: boolean; jobs: { jobId: string; status: string; countdownSeconds: number | null }[] }>(
    await send(ctx, "GET", "/lightning/status", dawn.token),
  );
  const garage = board.jobs.find((row) => row.jobId === "job_sample_garage");
  assert.equal(garage?.status, "stop_work");
  assert.ok((garage?.countdownSeconds ?? 0) > 25 * 60);

  const adamAlerts = await json<{ alerts: { kind: string; title: string; refId: string | null }[] }>(await send(ctx, "GET", "/alerts", adam.token));
  const dawnAlerts = await json<{ alerts: { kind: string; title: string }[] }>(await send(ctx, "GET", "/alerts", dawn.token));
  assert.ok(adamAlerts.alerts.some((alert) => alert.kind === "lightning_stop_work" && alert.refId === "job_sample_garage"));
  assert.ok(dawnAlerts.alerts.some((alert) => alert.kind === "lightning_stop_work"));
  assert.equal(ctx.ghl.messages.filter((message) => /Stop Work|All clear|lightning/i.test(JSON.stringify(message))).length, 0);

  ctx.now.value = new Date(ctx.now.value.getTime() + 10 * 60_000);
  setMockStormData({
    flashes: [
      { id: "s1", lat: 30.372, lng: -87.164, observedAt: new Date(ctx.now.value.getTime() - 10 * 60_000).toISOString(), source: "mock" },
      { id: "s2", lat: 30.37, lng: -87.16, observedAt: ctx.now.value.toISOString(), source: "mock" },
    ],
  });
  await runLightningWatch(depsOf(ctx), "co_fortress");
  const reset = await json<{ jobs: { jobId: string; status: string; countdownSeconds: number | null }[] }>(await send(ctx, "GET", "/lightning/status", dawn.token));
  const afterReset = reset.jobs.find((row) => row.jobId === "job_sample_garage");
  assert.equal(afterReset?.status, "stop_work");
  assert.ok((afterReset?.countdownSeconds ?? 0) > 28 * 60, "new strike resets the 30-minute countdown");

  ctx.now.value = new Date(ctx.now.value.getTime() + 31 * 60_000);
  await runLightningWatch(depsOf(ctx), "co_fortress");
  const cleared = await json<{ jobs: { jobId: string; status: string }[] }>(await send(ctx, "GET", "/lightning/status", dawn.token));
  assert.equal(cleared.jobs.find((row) => row.jobId === "job_sample_garage")?.status, "clear");
  const afterClear = await json<{ alerts: { kind: string }[] }>(await send(ctx, "GET", "/alerts", adam.token));
  assert.ok(afterClear.alerts.some((alert) => alert.kind === "lightning_all_clear"));
  resetMockStormData();
});

test("strike outside the stop radius but inside the watch ring is Watch", async () => {
  resetMockStormData();
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  await enable(ctx, owner.token);
  // ~12 miles north of Gulf Breeze.
  setMockStormData({
    flashes: [{ id: "w1", lat: 30.357 + 12 / 69, lng: -87.164, observedAt: ctx.now.value.toISOString(), source: "mock" }],
  });
  await runLightningWatch(depsOf(ctx), "co_fortress");
  const board = await json<{ jobs: { jobId: string; status: string }[] }>(await send(ctx, "GET", "/lightning/status", owner.token));
  assert.equal(board.jobs.find((row) => row.jobId === "job_sample_garage")?.status, "watch");
  resetMockStormData();
});

test("another company cannot read this company's lightning job state", async () => {
  resetMockStormData();
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  await enable(ctx, owner.token);
  setMockStormData({
    flashes: [{ id: "s1", lat: 30.372, lng: -87.164, observedAt: ctx.now.value.toISOString(), source: "mock" }],
  });
  await runLightningWatch(depsOf(ctx), "co_fortress");

  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Other Storm Co", ownerName: "Pat Other", email: "pat@otherstorm.example", password: "other-storm-1", phone: "+18505550999", acceptTerms: true }),
  });
  assert.ok(signup.status === 200 || signup.status === 201, `signup ${signup.status}`);
  const other = (await signup.json()) as { token?: string };
  assert.ok(other.token);
  const otherOwner = other.token!;
  await send(ctx, "PATCH", "/settings/features", otherOwner, { features: { lightningStormSafety: true } });
  const foreign = await send(ctx, "GET", "/jobs/job_sample_garage/lightning", otherOwner);
  assert.equal(foreign.status, 404);
  const board = await json<{ jobs: { jobId: string }[] }>(await send(ctx, "GET", "/lightning/status", otherOwner));
  assert.equal(board.jobs.some((row) => row.jobId === "job_sample_garage"), false);
  resetMockStormData();
});

test("closed-app crew phone gets Expo push for Stop Work and all-clear from the server watch", async () => {
  resetMockStormData();
  const sent: { to: string; title: string; body: string; data: Record<string, string>; priority?: string; channelId?: string; sound?: string }[][] = [];
  setPushTestTransport(async (url, init) => {
    assert.equal(url, "https://exp.host/--/api/v2/push/send");
    const body = JSON.parse(init.body) as typeof sent[number];
    sent.push(body);
    return Response.json({ data: body.map((_, index) => ({ status: "ok", id: `t${index}` })) });
  });
  const saved = { PUSH_MODE: process.env.PUSH_MODE, DEMO_MODE: process.env.DEMO_MODE, PUSH_DEMO_INTERNAL: process.env.PUSH_DEMO_INTERNAL };
  process.env.PUSH_MODE = "expo";
  delete process.env.DEMO_MODE;
  delete process.env.PUSH_DEMO_INTERNAL;
  try {
    const ctx = createContext();
    const owner = await login(ctx.app, OWNER);
    const adam = await login(ctx.app, ADAM);
    await enable(ctx, owner.token);
    const token = "ExponentPushToken[crewClosedAppAAAA1111]";
    assert.equal((await ctx.app.request("/push/register", { method: "POST", headers: auth(adam.token), body: JSON.stringify({ token, platform: "android" }) })).status, 200);

    setMockStormData({
      flashes: [{ id: "closed-1", lat: 30.372, lng: -87.164, observedAt: ctx.now.value.toISOString(), source: "mock" }],
    });
    // Server watch only. No crew app session, no /alerts poll.
    await runLightningWatch(depsOf(ctx), "co_fortress");

    const stop = sent.flat().filter((message) => message.to === token && message.data.kind === "lightning_stop_work");
    assert.ok(stop.length >= 1, "closed-app crew token received a Stop Work Expo push");
    assert.match(stop[0]!.title, /Stop Work/);
    assert.equal(stop[0]!.priority, "high");
    assert.equal(stop[0]!.channelId, "spl-lightning");
    assert.equal(stop[0]!.sound, "default");
    assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM push_log WHERE user_id = ? AND kind = 'lightning_stop_work' ORDER BY created_at DESC`, adam.user.id)?.status, "sent");

    ctx.now.value = new Date(ctx.now.value.getTime() + 31 * 60_000);
    await runLightningWatch(depsOf(ctx), "co_fortress");
    const clear = sent.flat().filter((message) => message.to === token && message.data.kind === "lightning_all_clear");
    assert.ok(clear.length >= 1, "closed-app crew token received an all-clear Expo push");
    assert.match(clear[0]!.title, /All clear/);
    assert.equal(ctx.ghl.messages.filter((message) => /Stop Work|All clear|lightning/i.test(JSON.stringify(message))).length, 0);
  } finally {
    setPushTestTransport(null);
    resetMockStormData();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("radius math helper matches the shared haversine used by the countdown", () => {
  const miles = milesBetween(30.357, -87.164, 30.372, -87.164);
  assert.ok(miles > 0.8 && miles < 1.3, `demo strike should sit inside 10 miles, got ${miles}`);
  const result = evaluateJobStormStatus({
    now: new Date("2026-10-22T15:00:00.000Z"),
    job: { lat: 30.357, lng: -87.164 },
    radiusMiles: 10,
    allClearMinutes: 30,
    flashes: [{ lat: 30.372, lng: -87.164, observedAt: "2026-10-22T15:00:00.000Z" }],
    nwsAlerts: [],
  });
  assert.equal(result.status, "stop_work");
});
