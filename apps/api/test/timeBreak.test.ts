import assert from "node:assert/strict";
import test from "node:test";
import { many, run } from "../src/db";
import { auth, createAssignedJob, createContext, login } from "./helpers";

const CREW_LEAD = "lukekeenum@gmail.com";
const minutes = (n: number) => n * 60_000;

async function json<T = any>(response: Response): Promise<T> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`not json (${response.status}): ${text.slice(0, 200)}`);
  }
}

type Ctx = ReturnType<typeof createContext>;
const post = (ctx: Ctx, token: string, path: string, body: unknown = {}) => ctx.app.request(path, { method: "POST", headers: auth(token), body: JSON.stringify(body) });

test("break after a job switch: the break lands on the new entry, and end break / clock out on break work", async () => {
  const ctx = createContext();
  const { jobId } = await createAssignedJob(ctx);
  const owner = await login(ctx.app, CREW_LEAD);
  const start = ctx.now.value;

  const shop = await json(await post(ctx, owner.token, "/time/clock-in", { jobId: null }));
  const shopId = shop.current.id;
  // Switch within the same minute, exactly like the bug report (12:24 shop -> 12:24 FT job).
  ctx.now.value = new Date(start.getTime() + 30_000);
  const switched = await json(await post(ctx, owner.token, "/time/clock-in", { jobId, lat: 30.4, lng: -87.2, accuracy: 15 }));
  assert.equal(switched.current.job.id, jobId);
  assert.notEqual(switched.current.id, shopId, "switch opens a new entry");

  ctx.now.value = new Date(start.getTime() + minutes(3));
  const onBreak = await post(ctx, owner.token, "/time/break/start");
  assert.equal(onBreak.status, 200, await onBreak.clone().text());
  const breakBody = await json(onBreak);
  assert.equal(breakBody.current.id, switched.current.id);
  assert.equal(breakBody.current.onBreak, true);
  const breaks = many<{ shift_id: string; ended_at: string | null }>(ctx.db, `SELECT shift_id, ended_at FROM time_breaks`);
  assert.deepEqual(breaks.map((row) => row.shift_id), [switched.current.id], "nothing attached to the closed shop entry");

  // Pressing Start break twice is harmless.
  assert.equal((await post(ctx, owner.token, "/time/break/start")).status, 200);
  assert.equal(many(ctx.db, `SELECT id FROM time_breaks`).length, 1);

  ctx.now.value = new Date(start.getTime() + minutes(18));
  const ended = await json(await post(ctx, owner.token, "/time/break/end"));
  assert.equal(ended.current.onBreak, false);
  assert.equal(ended.current.breakMinutes, 15);

  // Second break, then clock out while still on it: the break is closed with the shift.
  ctx.now.value = new Date(start.getTime() + minutes(60));
  assert.equal((await json(await post(ctx, owner.token, "/time/break/start"))).current.onBreak, true);
  ctx.now.value = new Date(start.getTime() + minutes(70));
  const out = await json(await post(ctx, owner.token, "/time/clock-out"));
  assert.equal(out.current, null);
  assert.equal(many(ctx.db, `SELECT id FROM time_breaks WHERE ended_at IS NULL`).length, 0);
  assert.equal((await post(ctx, owner.token, "/time/break/start")).status, 409, "no break once clocked out");
});

test("break right after a plain clock-in, after an 'Add missed time' request, and switching back to shop", async () => {
  const ctx = createContext();
  const { jobId } = await createAssignedJob(ctx);
  const dawn = await login(ctx.app, CREW_LEAD);
  const start = ctx.now.value;

  assert.equal((await post(ctx, dawn.token, "/time/break/start")).status, 409, "can't break before clocking in");
  await post(ctx, dawn.token, "/time/clock-in", {});
  const asked = await post(ctx, dawn.token, "/time/requests", {
    kind: "add",
    clockIn: new Date(start.getTime() - minutes(24 * 60)).toISOString(),
    clockOut: new Date(start.getTime() - minutes(20 * 60)).toISOString(),
    breakMinutes: 0,
    reason: "Forgot yesterday",
  });
  assert.equal(asked.status, 201, await asked.clone().text());
  ctx.now.value = new Date(start.getTime() + minutes(10));
  assert.equal((await json(await post(ctx, dawn.token, "/time/break/start"))).current.onBreak, true);

  // Switching while on break closes that break on the old entry and starts the new entry off break.
  ctx.now.value = new Date(start.getTime() + minutes(20));
  const switched = await json(await post(ctx, dawn.token, "/time/clock-in", { jobId }));
  assert.equal(switched.current.onBreak, false);
  assert.equal(many(ctx.db, `SELECT id FROM time_breaks WHERE ended_at IS NULL`).length, 0);
  ctx.now.value = new Date(start.getTime() + minutes(30));
  assert.equal((await json(await post(ctx, dawn.token, "/time/break/start"))).current.onBreak, true);
  ctx.now.value = new Date(start.getTime() + minutes(40));
  const back = await json(await post(ctx, dawn.token, "/time/clock-in", { jobId: null }));
  assert.equal(back.current.job, null);
  ctx.now.value = new Date(start.getTime() + minutes(45));
  assert.equal((await json(await post(ctx, dawn.token, "/time/break/start"))).current.onBreak, true);
});

test("break is scoped to the signed-in company: a shift in one company doesn't count in another", async () => {
  const ctx = createContext();
  const signup = async (name: string) => {
    const res = await ctx.app.request("/public/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ companyName: name, ownerName: "Pat Example", email: "pat.break@multi.example", password: "correct horse battery", phone: "(850) 555-0177", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true }),
    });
    assert.equal(res.status, 201);
    return json<{ token: string; companyId: string }>(res);
  };
  const a = await signup("Alpha Break Co");
  const b = await signup("Beta Break Co");
  await post(ctx, a.token, "/time/clock-in", {});
  const switched = await json<{ token: string }>(await post(ctx, a.token, "/auth/switch", { companyId: b.companyId, password: "correct horse battery" }));
  const inB = await post(ctx, switched.token, "/time/break/start");
  assert.equal(inB.status, 409, "not clocked in at Beta");
  assert.equal((await json(await ctx.app.request("/time/clock", { headers: auth(switched.token) }))).current, null);
  assert.equal((await json(await post(ctx, a.token, "/time/break/start"))).current.onBreak, true, "Alpha's shift still takes the break");
});

test("if the open entry disappears (closed elsewhere or the demo re-seeded), break start says so and status reflects it", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, CREW_LEAD);
  await post(ctx, owner.token, "/time/clock-in", {});
  run(ctx.db, `DELETE FROM time_shifts WHERE status = 'open'`);
  const res = await post(ctx, owner.token, "/time/break/start");
  assert.equal(res.status, 409);
  assert.match((await json(res)).error.message, /Clock in before taking a break/);
  assert.equal((await json(await ctx.app.request("/time/clock", { headers: auth(owner.token) }))).current, null);
});
