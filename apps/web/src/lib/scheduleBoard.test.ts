import assert from "node:assert/strict";
import test from "node:test";
import {
  blocksOnDay,
  blocksOverlappingRange,
  dayBlocksSorted,
  hourOfIso,
  indexScheduleBlocks,
  scheduleStepDays,
  shiftScheduleDate,
  type ScheduleBlockLike,
} from "./scheduleBoard";

const TZ = "America/Chicago";

function job(id: string, start: string | null, extra: Partial<ScheduleBlockLike> = {}): ScheduleBlockLike {
  return { id, kind: "job", start, end: extra.end ?? (start ? new Date(Date.parse(start) + 3_600_000).toISOString() : null), assigneeUserId: extra.assigneeUserId ?? "u1", ...extra };
}

test("next/prev/today steps match each Schedule view, including Dec 19 to Dec 20", () => {
  assert.equal(shiftScheduleDate("2026-12-19", "timeline", 1, 1), "2026-12-20");
  assert.equal(shiftScheduleDate("2026-12-20", "timeline", 1, -1), "2026-12-19");
  assert.equal(shiftScheduleDate("2026-12-19", "timeline", 3, 1), "2026-12-22");
  assert.equal(shiftScheduleDate("2026-12-19", "timeline", 7, 1), "2026-12-26");
  assert.equal(scheduleStepDays("month", 1), 28);
  assert.equal(shiftScheduleDate("2026-12-19", "month", 1, 1), "2027-01-16");
  assert.equal(shiftScheduleDate("2026-12-19", "week", 1, 1), "2026-12-26");
  assert.equal(shiftScheduleDate("2026-12-19", "workweek", 1, -1), "2026-12-12");
  assert.equal(shiftScheduleDate("2026-12-19", "threeday", 1, 1), "2026-12-22");
  assert.equal(shiftScheduleDate("2026-12-19", "day", 1, 1), "2026-12-20");
  assert.equal(shiftScheduleDate("2026-12-19", "schedule", 1, 1), "2026-12-20");
});

test("indexScheduleBlocks groups ~1,000 visits by company-local day and keeps unscheduled jobs", () => {
  const blocks: ScheduleBlockLike[] = [];
  for (let i = 0; i < 876; i += 1) blocks.push(job(`uns-${i}`, null));
  for (let i = 0; i < 1200; i += 1) {
    const day = 1 + (i % 27);
    blocks.push(job(`hist-${i}`, `2025-03-${String(day).padStart(2, "0")}T15:00:00.000Z`));
  }
  blocks.push(job("dec19-late", "2026-12-20T05:30:00.000Z")); // 11:30 PM CT Dec 19
  blocks.push(job("dec20", "2026-12-20T15:00:00.000Z"));
  blocks.push({ id: "evt", kind: "event", start: "2026-12-19T16:00:00.000Z", end: "2026-12-19T17:00:00.000Z", assigneeUserId: null });

  const started = Date.now();
  const index = indexScheduleBlocks(blocks, TZ);
  const elapsed = Date.now() - started;
  assert.equal(index.unscheduled.length, 876);
  assert.equal(blocksOnDay(index, "2026-12-19").map((block) => block.id).sort().join(","), "dec19-late,evt");
  assert.deepEqual(blocksOnDay(index, "2026-12-20").map((block) => block.id), ["dec20"]);
  assert.deepEqual(dayBlocksSorted(index, "2026-12-19").map((block) => block.id), ["evt", "dec19-late"]);
  assert.equal(hourOfIso("2026-12-20T05:30:00.000Z", TZ), 23);
  assert.ok(elapsed < 400, `indexing ${blocks.length} jobs took ${elapsed}ms`);
});

test("timeline overlap keeps overnight visits and drops other days", () => {
  const overnight = job("night", "2026-12-19T23:00:00.000Z", { end: "2026-12-20T14:00:00.000Z" });
  const other = job("other", "2026-12-21T15:00:00.000Z");
  const open = Date.parse("2026-12-19T12:00:00.000Z"); // 6 AM CT
  const close = Date.parse("2026-12-20T02:00:00.000Z"); // 8 PM CT
  const visible = blocksOverlappingRange([overnight, other, job("none", null)], open, close);
  assert.deepEqual(visible.map((block) => block.id), ["night"]);
});
