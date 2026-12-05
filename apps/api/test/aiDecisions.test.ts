import assert from "node:assert/strict";
import test from "node:test";
import { run } from "../src/db";
import { DAWN_EMAIL } from "../src/seed";
import { ensureAiSettings, loadAiSettings, queueReviewRequests } from "../src/services/ai/rep";
import { auth, createAssignedJob, createContext, login } from "./helpers";

const OWNER = "rickmauro1@hotmail.com";
const CREW_LEAD = "lukekeenum@gmail.com";

type Message = { id: string; author: string; body: string; delivery: string; originalBody: string | null; approvedBy: string | null };
type Conversation = { id: string; status: string; step: string; pendingDrafts: number; estimate: { id: string; hold: string | null; scheduledStart: string | null } | null; messages: Message[] };

async function json<T = any>(response: Response): Promise<T> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`not json (${response.status}): ${text.slice(0, 200)}`);
  }
}

async function setup(replyMode?: "auto" | "approve") {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  await ctx.app.request("/ai/rep/settings", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ enabled: true, estimatorUserId: "usr_rick", ...(replyMode ? { replyMode } : {}) }) });
  const start = async (message: string, channel = "text") =>
    (await json<{ conversation: Conversation }>(await ctx.app.request("/ai/simulate-lead", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ channel, firstName: "Testy", message }) }))).conversation;
  const say = async (id: string, body: string) =>
    (await json<{ conversation: Conversation }>(await ctx.app.request(`/ai/conversations/${id}/simulate`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ body }) }))).conversation;
  const outboxCount = () => (ctx.db.prepare(`SELECT COUNT(*) AS n FROM outbox_messages`).get() as { n: number }).n;
  return { ctx, owner, dawn, crew, start, say, outboxCount };
}

test("defaults: new businesses get 'Office approves each reply' and review requests on", () => {
  const ctx = createContext();
  const settings = loadAiSettings(ctx.db, "co_fortress");
  assert.equal(settings.replyMode, "approve");
  assert.equal(settings.reviewAfterComplete, true);
});

test("live server with outbound off: new companies start with review requests OFF; on once outbound is allowed", () => {
  const ctx = createContext();
  const saved = { node: process.env.NODE_ENV, demo: process.env.DEMO_MODE, out: process.env.GHL_ALLOW_OUTBOUND };
  try {
    process.env.NODE_ENV = "production";
    delete process.env.DEMO_MODE;
    delete process.env.GHL_ALLOW_OUTBOUND;
    ctx.db.prepare(`DELETE FROM ai_rep_settings WHERE company_id = 'co_fortress'`).run();
    ensureAiSettings(ctx.db, "co_fortress");
    let settings = loadAiSettings(ctx.db, "co_fortress");
    assert.equal(settings.reviewAfterComplete, false);
    assert.equal(settings.enabled, false);
    assert.equal(settings.replyMode, "approve");
    process.env.GHL_ALLOW_OUTBOUND = "1";
    ctx.db.prepare(`DELETE FROM ai_rep_settings WHERE company_id = 'co_fortress'`).run();
    ensureAiSettings(ctx.db, "co_fortress");
    settings = loadAiSettings(ctx.db, "co_fortress");
    assert.equal(settings.reviewAfterComplete, true);
  } finally {
    process.env.NODE_ENV = saved.node;
    if (saved.demo === undefined) delete process.env.DEMO_MODE; else process.env.DEMO_MODE = saved.demo;
    if (saved.out === undefined) delete process.env.GHL_ALLOW_OUTBOUND; else process.env.GHL_ALLOW_OUTBOUND = saved.out;
  }
});

test("approve mode: AI replies wait as drafts; approve, edit or discard; only approved ones reach the outbox (blocked)", async () => {
  const { ctx, dawn, crew, start, say, outboxCount } = await setup("approve");
  const before = outboxCount();
  const convo = await start("Want my garage done in flake, Gulf Breeze 32563");
  assert.equal(convo.pendingDrafts, 1);
  const draft = convo.messages.find((message) => message.author === "ai");
  assert.ok(draft);
  assert.equal(draft.delivery, "pending_approval");
  assert.match(draft.body, /Reply STOP/);
  assert.equal(outboxCount(), before, "nothing in the outbox until approved");

  const overview = await json(await ctx.app.request("/ai/rep", { headers: auth(dawn.token) }));
  assert.equal(overview.settings.replyMode, "approve");
  assert.equal(overview.stats.pendingDrafts, 1);

  const path = `/ai/conversations/${convo.id}/drafts/${draft.id}`;
  assert.equal((await ctx.app.request(path, { method: "POST", headers: auth(crew.token), body: JSON.stringify({ action: "approve" }) })).status, 403);
  const edited = await json<{ conversation: Conversation }>(await ctx.app.request(path, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ action: "approve", body: "Hi Testy! How big is the garage, 1, 2 or 3 cars?" }) }));
  const sent = edited.conversation.messages.find((message) => message.id === draft.id)!;
  assert.equal(sent.delivery, "blocked");
  assert.match(sent.body, /^Hi Testy! How big/);
  assert.match(sent.body, /Reply STOP/, "the opt-out line stays on the first text even after an edit");
  assert.ok(sent.originalBody, "the AI's original wording is kept");
  assert.ok(sent.approvedBy);
  assert.equal(outboxCount(), before + 1);
  const row = ctx.db.prepare(`SELECT status, reason FROM outbox_messages ORDER BY rowid DESC LIMIT 1`).get() as { status: string; reason: string };
  assert.equal(row.status, "blocked");
  assert.equal((await ctx.app.request(path, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ action: "approve" }) })).status, 409, "can't approve twice");

  // The next AI reply is a draft too; discard it.
  const next = await say(convo.id, "2 car garage");
  const second = next.messages.filter((message) => message.delivery === "pending_approval");
  assert.equal(second.length, 1);
  const discarded = await json<{ conversation: Conversation }>(await ctx.app.request(`/ai/conversations/${convo.id}/drafts/${second[0].id}`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ action: "discard" }) }));
  assert.equal(discarded.conversation.messages.find((message) => message.id === second[0].id)?.delivery, "discarded");
  assert.equal(outboxCount(), before + 1);

  // Take over clears any waiting draft; STOP does too.
  await say(convo.id, "next couple weeks");
  const taken = await json<{ conversation: Conversation }>(await ctx.app.request(`/ai/conversations/${convo.id}/takeover`, { method: "POST", headers: auth(dawn.token) }));
  assert.equal(taken.conversation.pendingDrafts, 0);
  const other = await start("garage floor");
  const stopped = await say(other.id, "STOP");
  assert.equal(stopped.pendingDrafts, 0);
});

test("auto mode sends straight to the outbox (blocked)", async () => {
  const { start } = await setup("auto");
  const convo = await start("garage floor in Pensacola 32503");
  assert.equal(convo.pendingDrafts, 0);
  assert.equal(convo.messages.find((message) => message.author === "ai")?.delivery, "blocked");
});

test("booking holds: show on the calendar as pending; reschedule confirms the new time; decline frees the slot and hands off", async () => {
  const { ctx, owner, dawn, start, say } = await setup("auto");
  const qualify = async () => {
    const convo = await start("Want my garage done in flake, Gulf Breeze 32563");
    await say(convo.id, "2 car garage");
    await say(convo.id, "next couple weeks");
    return say(convo.id, "1");
  };
  const held = await qualify();
  assert.equal(held.status, "pending_confirmation");
  const calendar = await json(await ctx.app.request("/calendar", { headers: auth(dawn.token) }));
  assert.equal(calendar.estimates.find((item: { id: string }) => item.id === held.estimate?.id).hold, true);
  const overview = await json(await ctx.app.request("/ai/rep", { headers: auth(dawn.token) }));
  assert.ok(overview.holds.some((item: { estimateId: string }) => item.estimateId === held.estimate?.id));
  assert.equal(overview.stats.pendingConfirmation, 1);
  const detail = await json(await ctx.app.request(`/estimates/${held.estimate?.id}`, { headers: auth(dawn.token) }));
  assert.equal(detail.estimate.bookingHold, "pending");

  const newStart = new Date(ctx.now.value.getTime() + 5 * 24 * 3_600_000).toISOString();
  assert.equal((await ctx.app.request(`/ai/holds/${held.estimate?.id}/reschedule`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ start: "2020-01-01T15:00:00.000Z" }) })).status, 400);
  const moved = await json(await ctx.app.request(`/ai/holds/${held.estimate?.id}/reschedule`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ start: newStart }) }));
  assert.equal(moved.status, "confirmed");
  const row = ctx.db.prepare(`SELECT scheduled_start, booking_hold, pipeline_stage FROM estimates WHERE id = ?`).get(held.estimate?.id ?? "") as { scheduled_start: string; booking_hold: string; pipeline_stage: string };
  assert.equal(row.scheduled_start, newStart);
  assert.equal(row.booking_hold, "confirmed");
  assert.equal(row.pipeline_stage, "Scheduled");

  const second = await qualify();
  const declined = await json(await ctx.app.request(`/ai/holds/${second.estimate?.id}/decline`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ reason: "Estimator out sick" }) }));
  assert.equal(declined.status, "declined");
  const after = (await json<{ conversation: Conversation }>(await ctx.app.request(`/ai/conversations/${second.id}`, { headers: auth(dawn.token) }))).conversation;
  assert.equal(after.status, "handed_off");
  const freed = ctx.db.prepare(`SELECT scheduled_start, booking_hold FROM estimates WHERE id = ?`).get(second.estimate?.id ?? "") as { scheduled_start: string | null; booking_hold: string };
  assert.equal(freed.scheduled_start, null);
  assert.equal(freed.booking_hold, "declined");
  const lead = ctx.db.prepare(`SELECT l.status FROM leads l JOIN ai_conversations a ON a.lead_id = l.id WHERE a.id = ?`).get(second.id) as { status: string };
  assert.notEqual(lead.status, "Won");
});

test("review requests: the app sends one per job completed after the setting is on (outbox, blocked); off means none; opted-out texts go by email", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const lead = await login(ctx.app, CREW_LEAD);
  const reviews = () => ctx.db.prepare(`SELECT channel, status, to_address, body FROM outbox_messages WHERE reason LIKE 'Review request%'`).all() as { channel: string; status: string; to_address: string; body: string }[];

  // A job completed before the setting existed never gets one.
  const { jobId: oldJob } = await createAssignedJob(ctx);
  run(ctx.db, `UPDATE jobs SET status = 'complete', completed_at = '2026-01-05T15:00:00.000Z' WHERE id = ?`, oldJob);
  loadAiSettings(ctx.db, "co_fortress");
  run(ctx.db, `UPDATE ai_rep_settings SET review_since = ? WHERE company_id = 'co_fortress'`, ctx.now.value.toISOString());
  assert.equal(queueReviewRequests({ db: ctx.db, now: () => ctx.now.value } as any, "co_fortress"), 0);

  // Completing a job through the app queues it (AI rep itself can be off).
  ctx.now.value = new Date(ctx.now.value.getTime() + 3_600_000);
  run(ctx.db, `UPDATE jobs SET status = 'in_progress', review_requested_at = NULL, completed_at = NULL WHERE id = ?`, oldJob);
  const done = await ctx.app.request(`/jobs/${oldJob}/complete`, { method: "POST", headers: auth(owner.token), body: JSON.stringify({ override: true }) });
  assert.equal(done.status, 200, await done.clone().text());
  let rows = reviews();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "blocked");
  assert.equal(rows[0].channel, "text");
  assert.match(rows[0].body, /how the floor turned out/);
  // Once per job.
  await ctx.app.request("/ai/rep", { headers: auth(owner.token) });
  assert.equal(reviews().length, 1);

  // Opted out of texts: email instead.
  const created = await json(await ctx.app.request("/jobs", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ firstName: "Opt", lastName: "Out", phone: "(850) 555-0199", address1: "1 Test St", city: "Gulf Breeze", state: "FL", areaType: "garage" }) }));
  const second = created.job.id as string;
  run(ctx.db, `UPDATE customers SET sms_opted_out = 1, email = 'sam@example.com' WHERE id = (SELECT customer_id FROM jobs WHERE id = ?)`, second);
  run(ctx.db, `UPDATE jobs SET status = 'complete', completed_at = ? WHERE id = ?`, ctx.now.value.toISOString(), second);
  queueReviewRequests({ db: ctx.db, now: () => ctx.now.value } as any, "co_fortress");
  rows = reviews();
  assert.equal(rows.at(-1)?.channel, "email");

  // Turned off: nothing.
  await ctx.app.request("/ai/rep/settings", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ reviewAfterComplete: false }) });
  run(ctx.db, `UPDATE jobs SET review_requested_at = NULL WHERE id = ?`, second);
  assert.equal(queueReviewRequests({ db: ctx.db, now: () => ctx.now.value } as any, "co_fortress"), 0);
});
