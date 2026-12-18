import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { homePageModel, type HomeSummary } from "./homeDashboard";

test("Home renders month-to-date, open counts, and current employee status from GET /home", () => {
  const home: HomeSummary = {
    today: "2026-12-18",
    cards: {
      estimates: { count: 4, label: "Open estimates" },
      jobs: { count: 2, label: "Unscheduled jobs" },
      invoices: { count: 3, label: "Open invoices" },
    },
    monthToDate: [
      { key: "revenue", label: "Job revenue earned", value: 640, money: true, delta: null },
      { key: "jobsCompleted", label: "Jobs completed", value: 1, money: false, delta: null },
      { key: "avgJobSize", label: "Average job size", value: 640, money: true, delta: null },
    ],
    boardCount: 8,
    employeeStatus: [
      { id: "job_today", number: "TODAY-1", status: "scheduled", scheduledStart: "2026-12-18T15:00:00.000Z", crewName: null, assigneeName: "Adam Keenum", customerName: "Pat Sample" },
    ],
  };
  const model = homePageModel(home);
  assert.equal(model.openEstimates, "4 Open estimates");
  assert.equal(model.unscheduledJobs, "2 Unscheduled jobs");
  assert.equal(model.openInvoices, "3 Open invoices");
  assert.equal(model.monthToDate.find((item) => item.key === "revenue")?.value, "$640.00");
  assert.notEqual(model.monthToDate.find((item) => item.key === "revenue")?.value, "$2,998,163.95");
  assert.equal(model.monthToDate.find((item) => item.key === "jobsCompleted")?.value, "1");
  assert.equal(model.employeeStatus[0]?.number, "TODAY-1");
  assert.equal(model.employeeStatus[0]?.who, "Adam Keenum");
  assert.equal(model.employeeStatus.some((job) => job.number.startsWith("HCP-")), false);

  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /api<HomeSummary>\("\/home"\)/);
  assert.match(page, /homePageModel/);
  assert.doesNotMatch(page, /status === "complete"/);
  assert.doesNotMatch(page, /jobs\.slice\(0,\s*6\)/);
});
