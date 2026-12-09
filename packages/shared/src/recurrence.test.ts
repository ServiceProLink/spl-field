import assert from "node:assert/strict";
import test from "node:test";
import { cleanRecurrence, recurrenceDates, recurrenceLabel } from "./recurrence";

const TZ = "America/Chicago";

test("weekly keeps 9 AM Chicago across the DST change", () => {
  const rule = cleanRecurrence({ frequency: "weekly", interval: 1, occurrences: 4 })!;
  const dates = recurrenceDates("2026-10-26T14:00:00.000Z", rule, TZ); // Mon 9 AM CDT
  assert.equal(dates.length, 4);
  assert.equal(dates[0], "2026-10-26T14:00:00.000Z");
  assert.equal(dates[2], "2026-11-09T15:00:00.000Z"); // 9 AM CST
});

test("monthly clamps month-end and stops at until", () => {
  const rule = cleanRecurrence({ frequency: "monthly", interval: 1, until: "2027-04-15" })!;
  const dates = recurrenceDates("2027-01-31T15:00:00.000Z", rule, TZ);
  assert.deepEqual(dates.map((d) => d.slice(0, 10)), ["2027-01-31", "2027-02-28", "2027-03-31"]);
});

test("weekly on chosen weekdays, every 2 weeks", () => {
  const rule = cleanRecurrence({ frequency: "weekly", interval: 2, weekdays: [1, 4], occurrences: 4 })!;
  const dates = recurrenceDates("2026-12-07T15:00:00.000Z", rule, TZ); // Mon Dec 7
  assert.deepEqual(dates.map((d) => d.slice(0, 10)), ["2026-12-07", "2026-12-10", "2026-12-21", "2026-12-24"]);
  assert.equal(recurrenceLabel(rule), "Every 2 weeks on Mon, Thu, 4 times");
});

test("bad input is rejected, default is 12 visits", () => {
  assert.equal(cleanRecurrence({ frequency: "hourly" }), null);
  assert.equal(cleanRecurrence({ frequency: "daily" })!.occurrences, 12);
});
