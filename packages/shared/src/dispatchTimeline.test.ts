import assert from "node:assert/strict";
import test from "node:test";
import {
  belongsToRow,
  blockColor,
  blockDurationMs,
  blockOverlapsTimelineDays,
  calendarToBlocks,
  colorForName,
  dayStartMs,
  timelineDayBounds,
  dropTimes,
  hourIsClosed,
  hourLabel,
  initials,
  isTimelineColorBy,
  layoutTimeline,
  nowX,
  rowIdAtY,
  timeAtX,
  TIMELINE_LANE_HEIGHT,
  TIMELINE_UNASSIGNED_COLOR,
  TIMELINE_UNASSIGNED_ID,
  xForMs,
  type TimelineBlock,
  type TimelinePerson,
} from "./dispatchTimeline";

const TZ = "America/Chicago";
// 2026-12-07 is a Monday. 8:00 AM CT = 14:00 UTC (CST, UTC-6).
const EIGHT = "2026-12-07T14:00:00.000Z";
const NOON = "2026-12-07T18:00:00.000Z";
const ONE = "2026-12-07T19:00:00.000Z";
const TWO = "2026-12-07T20:00:00.000Z";

const people: TimelinePerson[] = [
  { id: "u1", name: "Adam Menke", color: "#0297A7" },
  { id: "u2", name: "Kris", color: null },
];

const block = (over: Partial<TimelineBlock> = {}): TimelineBlock => ({
  id: "j1",
  kind: "job",
  name: "Sam",
  number: "FT-1",
  assigneeUserId: "u1",
  start: EIGHT,
  end: NOON,
  status: "scheduled",
  ...over,
});

test("hour labels, initials, and a stable color for a name", () => {
  assert.equal(hourLabel(6), "6 AM");
  assert.equal(hourLabel(12), "12 PM");
  assert.equal(hourLabel(17), "5 PM");
  assert.equal(initials("Adam Menke"), "AM");
  assert.equal(initials("Kris"), "KR");
  assert.equal(initials(""), "?");
  assert.equal(colorForName("Adam Menke"), colorForName("Adam Menke"));
  assert.equal(isTimelineColorBy("employee"), true);
  assert.equal(isTimelineColorBy("team"), false);
});

test("timeAtX snaps to 15 minutes and xForMs inverts for an on-grid time", () => {
  const hourWidth = 60;
  const days = ["2026-12-07"];
  const eight = Date.parse(EIGHT);
  assert.equal(dayStartMs("2026-12-07", 8, TZ), eight);
  assert.equal(xForMs(eight, days, hourWidth, TZ), 2 * hourWidth);
  assert.equal(timeAtX(2 * hourWidth, days, hourWidth, TZ), eight);
  // 8 minutes into the 8 AM column rounds to 8:15
  const snapped = timeAtX(2 * hourWidth + (8 / 60) * hourWidth, days, hourWidth, TZ);
  assert.equal(snapped, eight + 15 * 60_000);
  // A 3-day track places Tuesday 8 AM after Monday's 14 hours
  const three = ["2026-12-07", "2026-12-08", "2026-12-09"];
  const tueEight = dayStartMs("2026-12-08", 8, TZ);
  assert.equal(xForMs(tueEight, three, hourWidth, TZ), 14 * hourWidth + 2 * hourWidth);
  assert.equal(timeAtX(16 * hourWidth, three, hourWidth, TZ), tueEight);
});

test("layoutTimeline puts Unassigned first, stacks overlapping visits, and drops canceled ones", () => {
  const blocks = [
    block({ id: "a", start: EIGHT, end: NOON, assigneeUserId: "u1" }),
    block({ id: "b", start: "2026-12-07T16:00:00.000Z", end: ONE, assigneeUserId: "u1", kind: "estimate", name: "Pat", status: "awaiting_approval" }),
    block({ id: "c", start: ONE, end: TWO, assigneeUserId: null, kind: "estimate", name: "Lee" }),
    block({ id: "d", start: EIGHT, end: NOON, status: "canceled", assigneeUserId: "u2" }),
    block({ id: "e", start: null, end: null, assigneeUserId: "u1" }),
    block({ id: "f", kind: "event", name: "Lunch", start: NOON, end: ONE, assigneeUserId: "u2" }),
  ];
  const { rows, trackWidth } = layoutTimeline(blocks, people, ["2026-12-07"], TZ, 60);
  assert.equal(trackWidth, 14 * 60);
  assert.deepEqual(rows.map((row) => row.person.id), [TIMELINE_UNASSIGNED_ID, "u1", "u2"]);
  const unassigned = rows[0]!;
  const adam = rows[1]!;
  const kris = rows[2]!;
  assert.deepEqual(unassigned.segments.map((s) => s.block.id), ["c"]);
  assert.deepEqual(adam.segments.map((s) => s.block.id).sort(), ["a", "b"]);
  assert.equal(adam.lanes, 2);
  assert.equal(adam.height, 2 * TIMELINE_LANE_HEIGHT);
  const lanes = Object.fromEntries(adam.segments.map((s) => [s.block.id, s.lane]));
  assert.notEqual(lanes.a, lanes.b);
  assert.deepEqual(kris.segments.map((s) => s.block.id), ["f"]);
  assert.equal(kris.lanes, 1);
  assert.equal(belongsToRow(block({ assigneeUserId: "gone" }), TIMELINE_UNASSIGNED_ID, people), true);
});

test("block colors follow employee, type, and status, and dropTimes keeps the visit length", () => {
  const job = block({ status: "in_progress" });
  const adam = people[0]!;
  const unassigned = { id: TIMELINE_UNASSIGNED_ID, name: "Unassigned", color: TIMELINE_UNASSIGNED_COLOR };
  assert.equal(blockColor(job, adam, "employee"), "#0297A7");
  assert.equal(blockColor(job, unassigned, "employee"), TIMELINE_UNASSIGNED_COLOR);
  assert.equal(blockColor(job, adam, "type"), "#0057FF");
  assert.equal(blockColor({ ...job, kind: "estimate" }, adam, "type"), "#7c3aed");
  assert.equal(blockColor(job, adam, "status"), "#0891b2");
  const moved = dropTimes(job, Date.parse(ONE));
  assert.equal(moved.startsAt, ONE);
  assert.equal(Date.parse(moved.endsAt) - Date.parse(moved.startsAt), Date.parse(NOON) - Date.parse(EIGHT));
  assert.equal(blockDurationMs({ kind: "estimate", start: null, end: null }), 3_600_000);
  assert.equal(blockDurationMs({ kind: "job", start: null, end: null }), 4 * 3_600_000);
});

test("outside-hours shading, the now line, and rowIdAtY", () => {
  const hours = {
    mon: { open: "07:00", close: "17:00", closed: false },
    sun: { open: "07:00", close: "17:00", closed: true },
  };
  assert.equal(hourIsClosed("2026-12-07", 6, hours), true);
  assert.equal(hourIsClosed("2026-12-07", 7, hours), false);
  assert.equal(hourIsClosed("2026-12-07", 17, hours), true);
  assert.equal(hourIsClosed("2026-12-06", 10, hours), true);
  const x = nowX(new Date(EIGHT), ["2026-12-07"], 60, TZ);
  assert.equal(x, 2 * 60);
  assert.equal(nowX(new Date("2026-12-08T14:00:00.000Z"), ["2026-12-07"], 60, TZ), null);
  const { rows } = layoutTimeline([block()], people, ["2026-12-07"], TZ, 60);
  assert.equal(rowIdAtY(0, rows), TIMELINE_UNASSIGNED_ID);
  assert.equal(rowIdAtY(rows[0]!.height, rows), "u1");
});

test("layoutTimeline stays cheap with 1,000+ visits and only places the visible day", () => {
  const peopleMany: TimelinePerson[] = Array.from({ length: 12 }, (_, i) => ({ id: `u${i}`, name: `Tech ${i}`, color: null }));
  const blocks: TimelineBlock[] = [];
  for (let i = 0; i < 1200; i += 1) {
    const day = 1 + (i % 27);
    const start = `2025-06-${String(day).padStart(2, "0")}T14:00:00.000Z`;
    const end = `2025-06-${String(day).padStart(2, "0")}T17:00:00.000Z`;
    blocks.push(block({ id: `h${i}`, start, end, assigneeUserId: `u${i % 12}` }));
  }
  for (let i = 0; i < 900; i += 1) {
    blocks.push(block({ id: `u${i}`, start: null, end: null, assigneeUserId: `u${i % 12}` }));
  }
  blocks.push(block({ id: "visible", start: "2026-12-19T15:00:00.000Z", end: "2026-12-19T17:00:00.000Z", assigneeUserId: "u1" }));
  blocks.push(block({ id: "next-day", start: "2026-12-20T15:00:00.000Z", end: "2026-12-20T17:00:00.000Z", assigneeUserId: "u1" }));
  const bounds = timelineDayBounds(["2026-12-19"], TZ);
  assert.equal(blockOverlapsTimelineDays(blocks[blocks.length - 2]!, bounds), true);
  assert.equal(blockOverlapsTimelineDays(blocks[blocks.length - 1]!, bounds), false);
  const started = Date.now();
  const first = layoutTimeline(blocks, peopleMany, ["2026-12-19"], TZ, 120);
  const second = layoutTimeline(blocks, peopleMany, ["2026-12-20"], TZ, 120);
  const elapsed = Date.now() - started;
  const firstIds = first.rows.flatMap((row) => row.segments.map((segment) => segment.block.id));
  const secondIds = second.rows.flatMap((row) => row.segments.map((segment) => segment.block.id));
  assert.deepEqual(firstIds, ["visible"]);
  assert.deepEqual(secondIds, ["next-day"]);
  assert.ok(elapsed < 500, `layout of 2,100 visits across two days took ${elapsed}ms`);
});

test("calendarToBlocks maps jobs, estimates, and events", () => {
  const blocks = calendarToBlocks({
    jobs: [{ id: "j", number: "FT-1", customerName: "Sam", status: "scheduled", scheduledStart: EIGHT, scheduledEnd: NOON, assigneeUserId: "u1" }],
    estimates: [{ id: "e", number: "E-1", customerName: "Pat", status: "unscheduled", scheduledStart: null, scheduledEnd: null, assigneeUserId: null }],
    events: [{ id: "v", name: "Lunch", assigneeUserId: "u2", startsAt: NOON, endsAt: ONE }],
  });
  assert.deepEqual(blocks.map((item) => [item.kind, item.id, item.name]), [
    ["job", "j", "Sam"],
    ["estimate", "e", "Pat"],
    ["event", "v", "Lunch"],
  ]);
});
