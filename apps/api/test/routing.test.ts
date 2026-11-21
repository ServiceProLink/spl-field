import assert from "node:assert/strict";
import test from "node:test";
import { DAWN_EMAIL } from "../src/seed";
import { geocodeAddress } from "../src/services/geocode";
import { driveMiles, offlinePlace } from "../src/services/places";
import { auth, createContext, login } from "./helpers";

const OWNER = "rickmauro1@hotmail.com";
const CREW_LEAD = "lukekeenum@gmail.com";

async function json<T = any>(response: Response): Promise<T> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`not json (${response.status}): ${text.slice(0, 200)}`);
  }
}

// Test clock: Thu 2026-10-22 10:00 CT. Tue Oct 27 10:00 CT = 15:00Z.
const TUE_10 = "2026-10-27T15:00:00.000Z";
const TUE_11 = "2026-10-27T16:00:00.000Z";

async function setup(routing: Record<string, unknown> = {}) {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  const settings = await ctx.app.request("/ai/rep/settings", {
    method: "PATCH",
    headers: auth(owner.token),
    body: JSON.stringify({
      enabled: true,
      replyMode: "auto",
      estimatorUserId: "usr_rick",
      routing: {
        enabled: true,
        maxDriveMiles: 40,
        estimators: [
          { userId: "usr_rick", homeBase: "Gulf Breeze 32561", territory: "Gulf Breeze, Pensacola Beach, Pensacola" },
          { userId: "usr_kyle", homeBase: "Milton 32570", territory: "Milton, Pace, Navarre" },
        ],
        ...routing,
      },
    }),
  });
  assert.equal(settings.status, 200);
  const estimate = async (token: string, body: Record<string, unknown>) =>
    json(await ctx.app.request("/estimates", { method: "POST", headers: auth(token), body: JSON.stringify({ firstName: "Route", lastName: "Sample", ...body }) }));
  const start = async (message: string) =>
    (await json(await ctx.app.request("/ai/simulate-lead", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ channel: "text", firstName: "Testy", message }) }))).conversation;
  const say = async (id: string, body: string) =>
    (await json(await ctx.app.request(`/ai/conversations/${id}/simulate`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ body }) }))).conversation;
  return { ctx, owner, dawn, crew, estimate, start, say };
}

test("offline geocoder: Pensacola-area towns and ZIPs, no network in demo/test", async () => {
  assert.equal(offlinePlace("Navarre 32566")?.place, "Navarre");
  assert.equal(offlinePlace("455 Jubilee Pkwy, Gulf Breeze, FL, 32563")?.place, "Gulf Breeze");
  assert.equal(offlinePlace("Somewhere, TX"), null);
  const miles = driveMiles(offlinePlace("Gulf Breeze")!, offlinePlace("Navarre")!);
  assert.ok(miles > 18 && miles < 30, `Gulf Breeze to Navarre is ${miles} mi`);
  const ctx = createContext();
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response("[]");
  }) as typeof fetch;
  const point = await geocodeAddress(ctx.db, "12 Sample Rd, Navarre, FL, 32566", fetchImpl);
  assert.equal(point.source, "offline");
  assert.equal(calls, 0, "no geocoding call outside live");
});

test("ranking: the estimator already near the lead that day comes first, with the reason", async () => {
  const { ctx, dawn, crew, estimate, start, say } = await setup();
  await estimate(dawn.token, { address1: "12 Sample Rd", city: "Navarre", state: "FL", postalCode: "32566", scheduledStart: TUE_10, scheduledEnd: TUE_11, assigneeUserId: "usr_kyle" });

  assert.equal((await ctx.app.request("/ai/routing/suggest?q=Navarre%2032566", { headers: auth(crew.token) })).status, 403);
  const suggest = await json(await ctx.app.request("/ai/routing/suggest?q=Navarre%2032566", { headers: auth(dawn.token) }));
  assert.equal(suggest.target.place, "Navarre");
  const best = suggest.slots[0];
  assert.equal(best.estimatorId, "usr_kyle");
  assert.equal(best.start.slice(0, 10), "2026-10-27");
  assert.match(best.reason, /already in Navarre Tuesday/);
  assert.ok(best.nearby.length >= 1);
  assert.ok(suggest.slots.every((slot: { start: string; estimatorId: string }) => !(slot.estimatorId === "usr_kyle" && slot.start === TUE_10)), "never offers a busy time");

  // The AI rep offers that time first and holds it with Kelly; the reason goes on the estimate.
  const convo = await start("Garage floor in Navarre 32566");
  await say(convo.id, "2 car garage");
  const offered = await say(convo.id, "next couple weeks");
  const offerText = offered.messages.filter((message: { author: string }) => message.author === "ai").at(-1).body as string;
  assert.match(offerText, /1\) Tue Oct 27/);
  const held = await say(convo.id, "1");
  assert.equal(held.status, "pending_confirmation");
  const row = ctx.db.prepare(`SELECT assignee_user_id, route_note, booking_hold FROM estimates WHERE id = ?`).get(held.estimate.id) as { assignee_user_id: string; route_note: string; booking_hold: string };
  assert.equal(row.assignee_user_id, "usr_kyle");
  assert.equal(row.booking_hold, "pending");
  assert.match(JSON.parse(row.route_note).reason, /already in Navarre/);
  const overview = await json(await ctx.app.request("/ai/rep", { headers: auth(dawn.token) }));
  const hold = overview.holds.find((item: { estimateId: string }) => item.estimateId === held.estimate.id);
  assert.match(hold.route.reason, /Navarre/);
  assert.equal(hold.estimatorId, "usr_kyle");
  const detail = await json(await ctx.app.request(`/estimates/${held.estimate.id}`, { headers: auth(dawn.token) }));
  assert.match(detail.estimate.route.reason, /Navarre/);

  // Map data for Kelly's Tuesday: the Navarre stop and the held estimate, with coordinates.
  const day = await json(await ctx.app.request(`/ai/routing/day?estimateId=${held.estimate.id}`, { headers: auth(dawn.token) }));
  assert.equal(day.estimator.id, "usr_kyle");
  assert.equal(day.date, "2026-10-27");
  assert.ok(day.stops.some((stop: { lat: number | null; place: string }) => typeof stop.lat === "number" && stop.place === "Navarre"));
  assert.equal(day.planned.place, "Navarre");
  assert.ok(day.estimator.home);
});

test("territory and max drive distance: out-of-range estimators are skipped; empty days use home base", async () => {
  const { ctx, dawn } = await setup({ estimators: [
    { userId: "usr_rick", homeBase: "Gulf Breeze 32561", territory: "Gulf Breeze" },
    { userId: "usr_kyle", homeBase: "Milton 32570", territory: "Milton", maxDriveMiles: 5 },
  ] });
  const suggest = await json(await ctx.app.request("/ai/routing/suggest?q=Pensacola%2032503", { headers: auth(dawn.token) }));
  assert.ok(suggest.slots.length > 0);
  assert.ok(suggest.slots.every((slot: { estimatorId: string }) => slot.estimatorId === "usr_rick"));
  assert.equal(suggest.estimators.find((item: { id: string }) => item.id === "usr_kyle").outOfRange, true);
  assert.ok(suggest.slots.some((slot: { reason: string }) => /home base \(Gulf Breeze\)|already in/.test(slot.reason)));
  const bad = await ctx.app.request("/ai/rep/settings", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ routing: { estimators: [{ userId: "usr_rick", homeBase: "Atlantis" }] } }) });
  assert.equal(bad.status, 400);
});

test("reschedule and confirm check the estimator's conflicts; office booking by route", async () => {
  const { ctx, dawn, estimate, start, say } = await setup();
  const convo = await start("Garage floor, Gulf Breeze 32561");
  await say(convo.id, "2 car garage");
  await say(convo.id, "next couple weeks");
  const held = await say(convo.id, "1");
  const holdId = held.estimate.id as string;
  const holder = (ctx.db.prepare(`SELECT assignee_user_id FROM estimates WHERE id = ?`).get(holdId) as { assignee_user_id: string }).assignee_user_id;
  const busy = await estimate(dawn.token, { city: "Pensacola", postalCode: "32501", scheduledStart: "2026-10-29T19:00:00.000Z", scheduledEnd: "2026-10-29T20:00:00.000Z", assigneeUserId: holder });

  const clash = await ctx.app.request(`/ai/holds/${holdId}/reschedule`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ start: "2026-10-29T19:30:00.000Z" }) });
  assert.equal(clash.status, 409);
  assert.match((await json(clash)).error.message, new RegExp(busy.estimate.number));
  const moved = await json(await ctx.app.request(`/ai/holds/${holdId}/reschedule`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ start: "2026-10-29T15:00:00.000Z", estimatorUserId: "usr_kyle" }) }));
  assert.equal(moved.status, "confirmed");
  const after = ctx.db.prepare(`SELECT assignee_user_id FROM estimates WHERE id = ?`).get(holdId) as { assignee_user_id: string };
  assert.equal(after.assignee_user_id, "usr_kyle");

  // Confirm refuses when something landed on the held time since.
  const convo2 = await start("Patio, Gulf Breeze 32561");
  await say(convo2.id, "400 sq ft");
  await say(convo2.id, "next couple weeks");
  const held2 = await say(convo2.id, "1");
  const hold2 = ctx.db.prepare(`SELECT assignee_user_id, scheduled_start, scheduled_end FROM estimates WHERE id = ?`).get(held2.estimate.id) as { assignee_user_id: string; scheduled_start: string; scheduled_end: string };
  await estimate(dawn.token, { city: "Gulf Breeze", scheduledStart: hold2.scheduled_start, scheduledEnd: hold2.scheduled_end, assigneeUserId: hold2.assignee_user_id });
  assert.equal((await ctx.app.request(`/ai/holds/${held2.estimate.id}/confirm`, { method: "POST", headers: auth(dawn.token), body: "{}" })).status, 409);

  // Office books an unscheduled estimate from the ranked list; double-booking is refused.
  const open = await estimate(dawn.token, { address1: "5 Sample Ln", city: "Pace", state: "FL", postalCode: "32571" });
  const ranked = await json(await ctx.app.request(`/ai/routing/suggest?estimateId=${open.estimate.id}`, { headers: auth(dawn.token) }));
  const pick = ranked.slots[0];
  const booked = await json(await ctx.app.request(`/ai/routing/book/${open.estimate.id}`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ start: pick.start, estimatorUserId: pick.estimatorId }) }));
  assert.equal(booked.ok, true);
  assert.ok(booked.route.reason);
  const other = await estimate(dawn.token, { city: "Pace", postalCode: "32571" });
  assert.equal((await ctx.app.request(`/ai/routing/book/${other.estimate.id}`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ start: pick.start, estimatorUserId: pick.estimatorId }) })).status, 409);
});

test("phase 2 gate: route planning is 404 when phase 2 is off", async () => {
  const saved = { NODE_ENV: process.env.NODE_ENV, DEMO_MODE: process.env.DEMO_MODE, FEATURE_PHASE2: process.env.FEATURE_PHASE2 };
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  try {
    process.env.NODE_ENV = "production";
    delete process.env.DEMO_MODE;
    delete process.env.FEATURE_PHASE2;
    assert.equal((await ctx.app.request("/ai/routing/suggest?q=Pace", { headers: auth(owner.token) })).status, 404);
  } finally {
    process.env.NODE_ENV = saved.NODE_ENV;
    if (saved.DEMO_MODE !== undefined) process.env.DEMO_MODE = saved.DEMO_MODE;
    if (saved.FEATURE_PHASE2 !== undefined) process.env.FEATURE_PHASE2 = saved.FEATURE_PHASE2;
  }
});
