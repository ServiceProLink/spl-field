import assert from "node:assert/strict";
import test from "node:test";
import { clockTime, dayLabel, fromZonedInput, hoursLabel, toZonedInput } from "./zoned";

test("toZonedInput and fromZonedInput round-trip in standard time and daylight saving time", () => {
  // Winter (CST = UTC-6): 2026-01-15T15:30:00.000Z -> 09:30 in America/Chicago
  const winterIso = "2026-01-15T15:30:00.000Z";
  const winterLocal = toZonedInput(winterIso, "America/Chicago");
  assert.equal(winterLocal, "2026-01-15T09:30");
  assert.equal(fromZonedInput(winterLocal, "America/Chicago"), winterIso);

  // Summer (CDT = UTC-5): 2026-07-15T14:30:00.000Z -> 09:30 in America/Chicago
  const summerIso = "2026-07-15T14:30:00.000Z";
  const summerLocal = toZonedInput(summerIso, "America/Chicago");
  assert.equal(summerLocal, "2026-07-15T09:30");
  assert.equal(fromZonedInput(summerLocal, "America/Chicago"), summerIso);

  // Different timezone (America/New_York EDT = UTC-4)
  assert.equal(toZonedInput(summerIso, "America/New_York"), "2026-07-15T10:30");
});

test("zoned helpers handle empty and invalid inputs gracefully", () => {
  assert.equal(toZonedInput(null, "America/Chicago"), "");
  assert.equal(toZonedInput(undefined, "America/Chicago"), "");
  assert.equal(fromZonedInput("", "America/Chicago"), null);
  assert.equal(fromZonedInput("not-a-date", "America/Chicago"), null);
  assert.equal(clockTime(null, "America/Chicago"), "–");
  assert.match(clockTime("2026-01-15T15:30:00.000Z", "America/Chicago"), /9:30\s*AM/i);
  assert.match(dayLabel("2026-01-15T15:30:00.000Z", "America/Chicago"), /Thu.*Jan.*15/);
});

test("hoursLabel formats whole and fractional hours", () => {
  assert.equal(hoursLabel(0), "0h 00m");
  assert.equal(hoursLabel(2.5), "2h 30m");
  assert.equal(hoursLabel(8.25), "8h 15m");
});
