import assert from "node:assert/strict";
import test from "node:test";
import { DISPATCH_TIMES, dispatchDay, movedTimes, routeUrl, visitClock, type DispatchItem } from "./dispatch";

const TZ = "America/Chicago";
const item = (over: Partial<DispatchItem>): DispatchItem => ({ kind: "job", id: "j", number: "FT-1", customerName: "Sam", status: "scheduled", scheduledStart: null, scheduledEnd: null, assigneeUserId: null, ...over });

test("dispatchDay groups the day's visits by person in time order, unassigned last, closed ones dropped", () => {
  const items = [
    item({ id: "b", scheduledStart: "2026-12-07T19:00:00.000Z", scheduledEnd: "2026-12-07T20:00:00.000Z", assigneeUserId: "u1" }),
    item({ id: "a", scheduledStart: "2026-12-07T14:00:00.000Z", scheduledEnd: "2026-12-07T18:00:00.000Z", assigneeUserId: "u1" }),
    item({ id: "c", kind: "estimate", scheduledStart: "2026-12-07T15:00:00.000Z", scheduledEnd: "2026-12-07T16:00:00.000Z" }),
    item({ id: "d", scheduledStart: "2026-12-08T15:00:00.000Z", scheduledEnd: "2026-12-08T16:00:00.000Z", assigneeUserId: "u1" }),
    item({ id: "e", status: "canceled", scheduledStart: "2026-12-07T15:00:00.000Z", scheduledEnd: "2026-12-07T16:00:00.000Z", assigneeUserId: "u2" }),
    item({ id: "f" }),
  ];
  const day = dispatchDay(items, [{ id: "u1", name: "Adam" }, { id: "u2", name: "Kris" }], "2026-12-07", TZ);
  assert.deepEqual(day.groups.map((group) => [group.name, group.items.map((x) => x.id)]), [["Adam", ["a", "b"]], ["Unassigned", ["c"]]]);
  assert.deepEqual(day.unscheduled.map((x) => x.id), ["f"]);
});

test("routeUrl goes through stops in order and ends at the last one", () => {
  const url = routeUrl([{ address1: "1 A St", city: "Pace", state: "FL" }, { address1: null, city: null }, { address1: "2 B St", city: "Milton", state: "FL" }])!;
  assert.ok(url.startsWith("https://www.google.com/maps/dir/?api=1"));
  assert.ok(url.includes(`destination=${encodeURIComponent("2 B St, Milton, FL")}`));
  assert.ok(url.includes(`waypoints=${encodeURIComponent("1 A St, Pace, FL")}`));
  assert.equal(routeUrl([{ address1: null }]), null);
});

test("movedTimes keeps the visit length and uses the company time zone", () => {
  const moved = movedTimes(item({ scheduledStart: "2026-12-07T14:00:00.000Z", scheduledEnd: "2026-12-07T16:30:00.000Z" }), "2026-12-09", 9, 30, TZ);
  assert.equal(moved.startsAt, "2026-12-09T15:30:00.000Z");
  assert.equal(moved.endsAt, "2026-12-09T18:00:00.000Z");
  const fresh = movedTimes(item({ kind: "estimate" }), "2026-12-09", 8, 0, TZ);
  assert.equal(Date.parse(fresh.endsAt) - Date.parse(fresh.startsAt), 3_600_000);
  assert.deepEqual(visitClock("2026-12-09T15:30:00.000Z", TZ), { hour: 9, minute: 30 });
  assert.equal(DISPATCH_TIMES[0]!.label, "7:00 AM");
  assert.equal(DISPATCH_TIMES[DISPATCH_TIMES.length - 1]!.label, "6:00 PM");
});
