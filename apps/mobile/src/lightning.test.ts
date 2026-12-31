import assert from "node:assert/strict";
import test from "node:test";
import { countdownLabel, statusForJob } from "./lightning";

test("statusForJob matches primary job id and multi-visit calendar ids (~visitId)", () => {
  const board = {
    enabled: true,
    jobs: [
      { jobId: "job_101", status: "stop_work" as const, label: "Stop work", countdownSeconds: 1500, watchReasons: ["Strike 4 mi away"], nearestStrikeMiles: 4.1 },
      { jobId: "job_202", status: "watch" as const, label: "Watch", countdownSeconds: null, watchReasons: ["Storm approaching"], nearestStrikeMiles: 14.2 },
    ],
  };

  assert.equal(statusForJob(board, "job_101")?.status, "stop_work");
  assert.equal(statusForJob(board, "job_101~vis_9")?.status, "stop_work");
  assert.equal(statusForJob(board, "job_202~vis_3")?.status, "watch");
  assert.equal(statusForJob(board, "job_missing"), null);
  assert.equal(statusForJob({ enabled: false, jobs: board.jobs }, "job_101"), null);
  assert.equal(statusForJob(null, "job_101"), null);
});

test("countdownLabel rounds up to whole minutes and hides zero/negative/null", () => {
  assert.equal(countdownLabel(null), null);
  assert.equal(countdownLabel(undefined), null);
  assert.equal(countdownLabel(0), null);
  assert.equal(countdownLabel(-10), null);
  assert.equal(countdownLabel(1), "1 min");
  assert.equal(countdownLabel(61), "2 min");
  assert.equal(countdownLabel(1800), "30 min");
});
