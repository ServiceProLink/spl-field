import assert from "node:assert/strict";
import test from "node:test";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

async function session(ctx: ReturnType<typeof createContext>, persona: string) {
  const opened = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona }) });
  return ((await opened.json()) as { token: string }).token;
}

async function call(ctx: ReturnType<typeof createContext>, token: string, method: string, path: string, body?: unknown) {
  const response = await ctx.app.request(path, { method, headers: { ...auth(token), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, data: (text ? JSON.parse(text) : {}) as Record<string, any> };
}

test("team chat: brokerage channel, direct messages, groups, unread, and delete rules", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");
  const priya = await session(ctx, "priya");
  const maya = await session(ctx, "maya");

  const first = await call(ctx, jordan, "GET", "/dealsteward/team-chat");
  assert.equal(first.status, 200);
  const team = first.data.channels.find((channel: { kind: string }) => channel.kind === "team");
  assert.ok(team, "every brokerage gets a team channel");
  assert.equal(team.title, "Brokerage team");

  assert.equal((await call(ctx, jordan, "POST", "/dealsteward/team-chat/" + team.id + "/messages", { body: "   " })).status, 400);
  assert.equal((await call(ctx, jordan, "POST", "/dealsteward/team-chat/" + team.id + "/messages", { body: "x".repeat(4001) })).status, 400);
  const posted = await call(ctx, jordan, "POST", "/dealsteward/team-chat/" + team.id + "/messages", { body: "Who can cover the Seagrape showing at 3?" });
  assert.equal(posted.status, 201);
  assert.equal(posted.data.message.authorName, "Jordan Hale");
  assert.equal(posted.data.message.mine, true);

  assert.equal((await call(ctx, priya, "GET", "/dealsteward/team-chat/unread")).data.unread, 1);
  assert.equal((await call(ctx, jordan, "GET", "/dealsteward/team-chat/unread")).data.unread, 0, "your own message is read");
  const priyaView = await call(ctx, priya, "GET", "/dealsteward/team-chat/" + team.id + "/messages");
  assert.equal(priyaView.data.messages.at(-1).body, "Who can cover the Seagrape showing at 3?");
  assert.equal(priyaView.data.messages.at(-1).mine, false);
  await call(ctx, priya, "POST", "/dealsteward/team-chat/" + team.id + "/read");
  assert.equal((await call(ctx, priya, "GET", "/dealsteward/team-chat/unread")).data.unread, 0);

  const people = await call(ctx, jordan, "GET", "/dealsteward/team-chat/people");
  assert.ok(people.data.people.some((person: { name: string; roleLabel: string }) => person.name === "Maya Chen" && person.roleLabel === "Managing broker"));
  assert.equal(people.data.people.some((person: { id: string }) => person.id === "usr_ds_jordan"), false);
  assert.equal("email" in people.data.people[0], false, "the chat directory shows names and roles only");

  const dm = await call(ctx, jordan, "POST", "/dealsteward/team-chat/direct", { userId: "usr_ds_maya" });
  assert.equal(dm.status, 200);
  assert.equal(dm.data.channel.title, "Maya Chen");
  const again = await call(ctx, maya, "POST", "/dealsteward/team-chat/direct", { userId: "usr_ds_jordan" });
  assert.equal(again.data.channel.id, dm.data.channel.id, "one direct conversation per pair");
  await call(ctx, jordan, "POST", "/dealsteward/team-chat/" + dm.data.channel.id + "/messages", { body: "Can you review the Jasmine file today?", dealId: "deal_ds_buyer" });
  const mayaList = await call(ctx, maya, "GET", "/dealsteward/team-chat");
  const mayaDm = mayaList.data.channels.find((channel: { id: string }) => channel.id === dm.data.channel.id);
  assert.equal(mayaDm.title, "Jordan Hale");
  assert.equal(mayaDm.unread, 1);
  const mayaMessages = await call(ctx, maya, "GET", "/dealsteward/team-chat/" + dm.data.channel.id + "/messages");
  assert.equal(mayaMessages.data.messages[0].dealId, "deal_ds_buyer");
  assert.ok(mayaMessages.data.messages[0].dealAddress);

  // Someone outside the conversation cannot read or post in it.
  assert.equal((await call(ctx, priya, "GET", "/dealsteward/team-chat/" + dm.data.channel.id + "/messages")).status, 404);
  assert.equal((await call(ctx, priya, "POST", "/dealsteward/team-chat/" + dm.data.channel.id + "/messages", { body: "hi" })).status, 404);
  assert.equal((await call(ctx, priya, "GET", "/dealsteward/team-chat")).data.channels.some((channel: { id: string }) => channel.id === dm.data.channel.id), false);
  // An agent cannot tag a deal they cannot open.
  assert.equal((await call(ctx, priya, "POST", "/dealsteward/team-chat/" + team.id + "/messages", { body: "see this", dealId: "deal_ds_buyer" })).status, 404);

  assert.equal((await call(ctx, jordan, "POST", "/dealsteward/team-chat/groups", { name: "Closings crew", memberIds: ["usr_nobody"] })).status, 400);
  const group = await call(ctx, maya, "POST", "/dealsteward/team-chat/groups", { name: "Closings crew", memberIds: ["usr_ds_taylor", "usr_ds_jordan"] });
  assert.equal(group.status, 201);
  assert.equal(group.data.channel.memberIds.length, 3);
  assert.equal((await call(ctx, priya, "GET", "/dealsteward/team-chat/" + group.data.channel.id + "/messages")).status, 404);

  // Delete: the sender or a broker. Another agent cannot.
  const teamMessages = await call(ctx, priya, "GET", "/dealsteward/team-chat/" + team.id + "/messages");
  const jordansMessage = teamMessages.data.messages.find((message: { authorId: string }) => message.authorId === "usr_ds_jordan");
  assert.equal((await call(ctx, priya, "DELETE", "/dealsteward/team-chat/" + team.id + "/messages/" + jordansMessage.id)).status, 403);
  assert.equal((await call(ctx, maya, "DELETE", "/dealsteward/team-chat/" + team.id + "/messages/" + jordansMessage.id)).status, 200);
  const afterDelete = await call(ctx, jordan, "GET", "/dealsteward/team-chat/" + team.id + "/messages");
  assert.equal(afterDelete.data.messages.find((message: { id: string }) => message.id === jordansMessage.id).deleted, true);

  // Another company (an SPL Field contractor) never sees the brokerage's chat, and its own channel is separate.
  const dawn = (await login(ctx.app, DAWN_EMAIL)).token;
  assert.equal((await call(ctx, dawn, "GET", "/dealsteward/team-chat/" + team.id + "/messages")).status, 404);
  assert.equal((await call(ctx, dawn, "POST", "/dealsteward/team-chat/direct", { userId: "usr_ds_jordan" })).status, 400);
  const dawnList = await call(ctx, dawn, "GET", "/dealsteward/team-chat");
  assert.equal(dawnList.data.channels.some((channel: { id: string }) => channel.id === team.id), false);
  assert.equal((await ctx.app.request("/jobs", { headers: auth(dawn) })).status, 200, "SPL Field jobs still load");
});

test("brokerage-side booking onto an agent's calendar, the reverse, conflicts, and availability", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const jordan = await session(ctx, "jordan");
  const priya = await session(ctx, "priya");
  const maya = await session(ctx, "maya");
  const taylor = await session(ctx, "taylor");

  const jordanCan = (await call(ctx, jordan, "GET", "/dealsteward/calendar/bookable")).data.people.map((person: { id: string }) => person.id).sort();
  assert.deepEqual(jordanCan, ["usr_ds_maya", "usr_ds_taylor"], "an agent can book a broker or coordinator, not another agent");
  const taylorCan = (await call(ctx, taylor, "GET", "/dealsteward/calendar/bookable")).data.people.map((person: { id: string }) => person.id);
  assert.ok(taylorCan.includes("usr_ds_jordan") && taylorCan.includes("usr_ds_priya"));

  const slot = { eventType: "client_meeting", title: "File review with Taylor", startAt: "2031-03-04T15:00:00.000Z", endAt: "2031-03-04T15:30:00.000Z", reminderEnabled: false };
  const booked = await call(ctx, taylor, "POST", "/dealsteward/calendar/events", { ...slot, agentId: "usr_ds_jordan" });
  assert.equal(booked.status, 201);
  assert.equal(booked.data.event.agentId, "usr_ds_jordan");
  assert.equal(booked.data.event.bookedBy, "usr_ds_taylor");
  const jordanEvents = await call(ctx, jordan, "GET", "/dealsteward/calendar/events?from=2031-03-01T00:00:00.000Z&to=2031-03-08T00:00:00.000Z");
  assert.ok(jordanEvents.data.events.some((event: { id: string }) => event.id === booked.data.event.id));
  const taylorEvents = await call(ctx, taylor, "GET", "/dealsteward/calendar/events?from=2031-03-01T00:00:00.000Z&to=2031-03-08T00:00:00.000Z");
  assert.ok(taylorEvents.data.events.some((event: { id: string }) => event.id === booked.data.event.id), "the coordinator sees what they booked");
  // Jordan gets a booking note in team chat.
  assert.equal((await call(ctx, jordan, "GET", "/dealsteward/team-chat/unread")).data.unread, 1);
  const chats = await call(ctx, jordan, "GET", "/dealsteward/team-chat");
  const note = chats.data.channels.find((channel: { title: string }) => channel.title === "Taylor Brooks");
  assert.match(note.lastMessage.body, /^Booked on your calendar: File review with Taylor/);
  assert.equal(note.lastMessage.kind, "booking");

  const clash = await call(ctx, maya, "POST", "/dealsteward/calendar/events", { ...slot, title: "Overlap", startAt: "2031-03-04T15:15:00.000Z", endAt: "2031-03-04T15:45:00.000Z", agentId: "usr_ds_jordan" });
  assert.equal(clash.status, 409);
  assert.equal(clash.data.error.code, "CALENDAR_CONFLICT");
  const forced = await call(ctx, maya, "POST", "/dealsteward/calendar/events", { ...slot, title: "Overlap", startAt: "2031-03-04T15:15:00.000Z", endAt: "2031-03-04T15:45:00.000Z", agentId: "usr_ds_jordan", allowOverlap: true });
  assert.equal(forced.status, 201);

  // Reverse: an agent books time with the broker.
  const reverse = await call(ctx, jordan, "POST", "/dealsteward/calendar/events", { ...slot, title: "Offer strategy with Maya", startAt: "2031-03-05T16:00:00.000Z", endAt: "2031-03-05T16:30:00.000Z", agentId: "usr_ds_maya" });
  assert.equal(reverse.status, 201);
  assert.equal(reverse.data.event.agentId, "usr_ds_maya");
  assert.equal(reverse.data.event.bookedBy, "usr_ds_jordan");
  const priyaEvents = await call(ctx, priya, "GET", "/dealsteward/calendar/events?from=2031-03-01T00:00:00.000Z&to=2031-03-08T00:00:00.000Z");
  assert.equal(priyaEvents.data.events.some((event: { id: string }) => event.id === reverse.data.event.id || event.id === booked.data.event.id), false);

  // An agent naming another agent still books onto their own calendar, as before.
  const own = await call(ctx, jordan, "POST", "/dealsteward/calendar/events", { ...slot, title: "Self", startAt: "2031-03-06T16:00:00.000Z", endAt: "2031-03-06T16:30:00.000Z", agentId: "usr_ds_priya" });
  assert.equal(own.status, 201);
  assert.equal(own.data.event.agentId, "usr_ds_jordan");
  assert.equal(own.data.event.bookedBy, null);

  // Availability: busy blocks, titles only for what the viewer could already see.
  const mayaBusy = await call(ctx, priya, "GET", "/dealsteward/calendar/availability?userId=usr_ds_maya&from=2031-03-05T00:00:00.000Z&to=2031-03-06T00:00:00.000Z");
  assert.equal(mayaBusy.status, 200);
  assert.equal(mayaBusy.data.busy.length, 1);
  assert.equal(mayaBusy.data.busy[0].title, "Busy");
  const jordanSees = await call(ctx, jordan, "GET", "/dealsteward/calendar/availability?userId=usr_ds_maya&from=2031-03-05T00:00:00.000Z&to=2031-03-06T00:00:00.000Z");
  assert.equal(jordanSees.data.busy[0].title, "Offer strategy with Maya");
  assert.equal((await call(ctx, jordan, "GET", "/dealsteward/calendar/availability?userId=usr_ds_priya&from=2031-03-05T00:00:00.000Z&to=2031-03-06T00:00:00.000Z")).status, 404);

  // A coordinator naming someone outside the brokerage is refused.
  assert.equal((await call(ctx, taylor, "POST", "/dealsteward/calendar/events", { ...slot, agentId: "usr_not_here" })).status, 400);
});
