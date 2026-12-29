import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_ALL_CLEAR_MINUTES,
  DEFAULT_LIGHTNING_RADIUS_MILES,
  evaluateJobStormStatus,
  milesBetween,
  watchRadiusMiles,
} from "./lightning";

const JOB = { lat: 30.357, lng: -87.164 };
const NOW = new Date("2026-10-22T15:00:00.000Z");

function flashAt(milesNorth: number, minutesAgo: number) {
  // ~69 miles per degree of latitude.
  return {
    lat: JOB.lat + milesNorth / 69,
    lng: JOB.lng,
    observedAt: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(),
  };
}

test("haversine: 10 miles north is about 10 miles, 1 degree latitude is about 69", () => {
  const ten = milesBetween(JOB.lat, JOB.lng, JOB.lat + 10 / 69, JOB.lng);
  assert.ok(Math.abs(ten - 10) < 0.15, `expected ~10, got ${ten}`);
  const degree = milesBetween(0, 0, 1, 0);
  assert.ok(Math.abs(degree - 69.1) < 0.3, `expected ~69.1, got ${degree}`);
  assert.equal(milesBetween(JOB.lat, JOB.lng, JOB.lat, JOB.lng), 0);
});

test("radius math: strike inside 10 miles is Stop Work, strike outside is not", () => {
  const inside = evaluateJobStormStatus({
    now: NOW,
    job: JOB,
    radiusMiles: DEFAULT_LIGHTNING_RADIUS_MILES,
    allClearMinutes: DEFAULT_ALL_CLEAR_MINUTES,
    flashes: [flashAt(9.4, 2)],
    nwsAlerts: [],
  });
  assert.equal(inside.status, "stop_work");
  assert.ok((inside.nearestStrikeMiles ?? 99) < 10);

  const outside = evaluateJobStormStatus({
    now: NOW,
    job: JOB,
    radiusMiles: DEFAULT_LIGHTNING_RADIUS_MILES,
    allClearMinutes: DEFAULT_ALL_CLEAR_MINUTES,
    flashes: [flashAt(12, 2)],
    nwsAlerts: [],
  });
  assert.equal(outside.status, "watch");
  assert.ok((outside.nearestStrikeMiles ?? 0) > 10);
  assert.ok((outside.nearestStrikeMiles ?? 99) < watchRadiusMiles(10));
});

test("countdown lasts 30 minutes from the latest strike inside the radius", () => {
  const first = evaluateJobStormStatus({
    now: NOW,
    job: JOB,
    radiusMiles: 10,
    allClearMinutes: 30,
    flashes: [flashAt(3, 0)],
    nwsAlerts: [],
  });
  assert.equal(first.status, "stop_work");
  assert.equal(first.countdownSeconds, 30 * 60);

  const later = evaluateJobStormStatus({
    now: new Date(NOW.getTime() + 29 * 60_000),
    job: JOB,
    radiusMiles: 10,
    allClearMinutes: 30,
    flashes: [flashAt(3, 0)],
    nwsAlerts: [],
  });
  assert.equal(later.status, "stop_work");
  assert.ok((later.countdownSeconds ?? 0) <= 60);

  const cleared = evaluateJobStormStatus({
    now: new Date(NOW.getTime() + 30 * 60_000 + 1000),
    job: JOB,
    radiusMiles: 10,
    allClearMinutes: 30,
    flashes: [flashAt(3, 0)],
    nwsAlerts: [],
  });
  assert.equal(cleared.status, "clear");
  assert.equal(cleared.countdownSeconds, null);
});

test("a new strike inside the radius resets the all-clear countdown", () => {
  const flashes = [flashAt(4, 0)];
  const afterTen = new Date(NOW.getTime() + 10 * 60_000);
  const beforeReset = evaluateJobStormStatus({
    now: afterTen,
    job: JOB,
    radiusMiles: 10,
    allClearMinutes: 30,
    flashes,
    nwsAlerts: [],
  });
  assert.equal(beforeReset.status, "stop_work");
  assert.equal(beforeReset.countdownSeconds, 20 * 60);

  const resetFlash = {
    lat: JOB.lat + 2 / 69,
    lng: JOB.lng,
    observedAt: afterTen.toISOString(),
  };
  const afterReset = evaluateJobStormStatus({
    now: afterTen,
    job: JOB,
    radiusMiles: 10,
    allClearMinutes: 30,
    flashes: [...flashes, resetFlash],
    nwsAlerts: [],
  });
  assert.equal(afterReset.status, "stop_work");
  assert.equal(afterReset.countdownSeconds, 30 * 60);
  assert.equal(afterReset.lastStrikeAt, afterTen.toISOString());

  const stillStopped = evaluateJobStormStatus({
    now: new Date(afterTen.getTime() + 29 * 60_000),
    job: JOB,
    radiusMiles: 10,
    allClearMinutes: 30,
    flashes: [...flashes, resetFlash],
    nwsAlerts: [],
  });
  assert.equal(stillStopped.status, "stop_work");
});

test("NWS Severe Thunderstorm Warning covering the job is Watch, not Stop Work", () => {
  const ring = [
    [JOB.lng - 0.2, JOB.lat - 0.2],
    [JOB.lng + 0.2, JOB.lat - 0.2],
    [JOB.lng + 0.2, JOB.lat + 0.2],
    [JOB.lng - 0.2, JOB.lat + 0.2],
    [JOB.lng - 0.2, JOB.lat - 0.2],
  ];
  const result = evaluateJobStormStatus({
    now: NOW,
    job: JOB,
    radiusMiles: 10,
    allClearMinutes: 30,
    flashes: [],
    nwsAlerts: [{ id: "nws1", event: "Severe Thunderstorm Warning", headline: "Severe Thunderstorm Warning for Santa Rosa County", onset: null, ends: null, polygons: [ring] }],
  });
  assert.equal(result.status, "watch");
  assert.ok(result.watchReasons.some((reason) => /Severe Thunderstorm Warning/.test(reason)));
});
