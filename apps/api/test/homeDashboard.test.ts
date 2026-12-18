import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { one, run } from "../src/db";
import { IDS } from "../src/seed";
import { importedCompletedAt, runHcpImport } from "../src/services/hcp/importer";
import { emptyDataset, type HcpJob } from "../src/services/hcp/types";
import { selectEmployeeStatus, type EmployeeStatusJob } from "../src/services/home";
import { completedJobEarnedAt, jobFinancials, resolvePeriod } from "../src/services/profit";
import { homePageModel, type HomeSummary } from "../../web/src/lib/homeDashboard";
import { auth, createContext, login } from "./helpers";

const IMPORT_NOW = "2026-12-18T16:00:00.000Z";
const SCHEDULED_2022 = "2022-04-15T14:00:00.000Z";
const CREATED_2022 = "2022-08-01T14:00:00.000Z";
const DECEMBER_DONE = "2026-12-10T18:00:00.000Z";
const TODAY_START = "2026-12-18T15:00:00.000Z";
const SOON_START = "2026-12-20T15:00:00.000Z";

type HomeBody = {
  cards: { estimates: { count: number; label: string }; jobs: { count: number; label: string }; invoices: { count: number; label: string } | null };
  monthToDate: { key: string; label: string; value: number | null; money: boolean }[] | null;
  boardCount: number;
  employeeStatus: { id: string; number: string; customerName: string }[];
};

function kpi(home: HomeBody, key: string): number {
  const item = home.monthToDate?.find((row) => row.key === key);
  assert.ok(item, `missing month-to-date ${key}`);
  return Number(item.value);
}

function person(partial: Partial<EmployeeStatusJob> & Pick<EmployeeStatusJob, "id" | "number" | "status">): EmployeeStatusJob {
  return {
    scheduledStart: null,
    scheduledEnd: null,
    updatedAt: IMPORT_NOW,
    crewName: null,
    assigneeName: null,
    customerName: "Pat Sample",
    ...partial,
  };
}

function hcpJob(partial: Partial<HcpJob> & { number: string }): HcpJob {
  return {
    hcpId: partial.hcpId ?? `hcp_${partial.number}`,
    number: partial.number,
    customer: partial.customer ?? {
      hcpId: `cus_${partial.number}`,
      firstName: "Historical",
      lastName: `Job${partial.number}`,
      company: null,
      phones: [`85055501${partial.number.padStart(2, "0")}`],
      email: null,
      tags: [],
      leadSource: null,
      address: null,
    },
    name: partial.name ?? `Imported ${partial.number}`,
    description: null,
    jobType: "Garage",
    status: partial.status ?? "Completed",
    tags: [],
    leadSource: null,
    employees: [],
    createdAt: partial.createdAt === undefined ? CREATED_2022 : partial.createdAt,
    scheduledStart: partial.scheduledStart === undefined ? null : partial.scheduledStart,
    scheduledEnd: partial.scheduledEnd === undefined ? null : partial.scheduledEnd,
    completedAt: partial.completedAt === undefined ? null : partial.completedAt,
    notes: [],
    lines: [],
    total: partial.total ?? 100,
    address: { street: "1 Old St", street2: "", city: "Pace", state: "FL", zip: "32571" },
    deleted: false,
    originalEstimateId: null,
    attachments: 0,
    attachmentNames: [],
  };
}

test("completed-job dating ignores the import clock and keeps a real finish date", () => {
  assert.equal(importedCompletedAt({ completedAt: null, scheduledEnd: null, scheduledStart: SCHEDULED_2022, createdAt: CREATED_2022 }, "complete"), SCHEDULED_2022);
  assert.equal(importedCompletedAt({ completedAt: null, scheduledEnd: null, scheduledStart: null, createdAt: CREATED_2022 }, "complete"), CREATED_2022);
  assert.equal(importedCompletedAt({ completedAt: "2026-11-02T19:30:00.000Z", scheduledEnd: null, scheduledStart: SCHEDULED_2022, createdAt: CREATED_2022 }, "complete"), "2026-11-02T19:30:00.000Z");
  assert.equal(importedCompletedAt({ completedAt: null, scheduledEnd: null, scheduledStart: TODAY_START, createdAt: CREATED_2022 }, "scheduled"), null);

  const base = { status: "complete" as const, scheduled_end: null, scheduled_start: null, created_at: CREATED_2022, updated_at: IMPORT_NOW, completed_at: null };
  assert.equal(completedJobEarnedAt({ ...base, source: "hcp_import", scheduled_start: SCHEDULED_2022 }), SCHEDULED_2022);
  assert.equal(completedJobEarnedAt({ ...base, source: "hcp_import" }), CREATED_2022);
  assert.equal(completedJobEarnedAt({ ...base, source: "hcp_import", created_at: IMPORT_NOW, updated_at: IMPORT_NOW }), null, "a dateless import is not earned on the import day");
  assert.equal(completedJobEarnedAt({ ...base, source: "office", created_at: "2026-11-02T14:00:00.000Z", updated_at: IMPORT_NOW }), "2026-11-02T14:00:00.000Z");
  assert.equal(completedJobEarnedAt({ ...base, source: "office", completed_at: DECEMBER_DONE, created_at: "2026-11-02T14:00:00.000Z" }), DECEMBER_DONE);
  assert.equal(completedJobEarnedAt({ ...base, status: "scheduled", source: "hcp_import" }), null);
});

test("employee status is today's and upcoming work, not the oldest imported jobs", () => {
  const picked = selectEmployeeStatus(
    [
      person({ id: "old_done", number: "HCP-3", status: "complete", scheduledStart: "2022-01-03T15:00:00.000Z" }),
      person({ id: "old_open", number: "HCP-4", status: "scheduled", scheduledStart: "2022-02-04T15:00:00.000Z" }),
      person({ id: "today", number: "TODAY-1", status: "scheduled", scheduledStart: TODAY_START, crewName: "Gulf Breeze" }),
      person({ id: "soon", number: "SOON-1", status: "scheduled", scheduledStart: SOON_START }),
      person({ id: "active", number: "ACTIVE-1", status: "in_progress", scheduledStart: "2026-12-01T15:00:00.000Z" }),
    ],
    "2026-12-18",
    "America/Chicago",
  );
  assert.deepEqual(picked.map((job) => job.number), ["TODAY-1", "SOON-1", "ACTIVE-1", "HCP-4"]);
});

test("Home page model uses the home summary, not an all-time job count", () => {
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
      { id: "job_today", number: "TODAY-1", status: "scheduled", scheduledStart: TODAY_START, crewName: "Gulf Breeze", assigneeName: "Adam Keenum", customerName: "Pat Sample" },
    ],
  };
  const model = homePageModel(home);
  assert.equal(model.openEstimates, "4 Open estimates");
  assert.equal(model.unscheduledJobs, "2 Unscheduled jobs");
  assert.equal(model.openInvoices, "3 Open invoices");
  assert.equal(model.monthToDate.find((item) => item.key === "revenue")?.value, "$640.00");
  assert.equal(model.monthToDate.find((item) => item.key === "jobsCompleted")?.value, "1");
  assert.equal(model.monthToDate.find((item) => item.key === "board")?.value, "8");
  assert.deepEqual(model.employeeStatus.map((job) => job.number), ["TODAY-1"]);
  assert.equal(model.employeeStatus[0].who, "Gulf Breeze");
  assert.equal(homePageModel({ ...home, cards: { ...home.cards, invoices: null } }).openInvoices, null);

  const page = readFileSync(new URL("../../web/src/app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /\/home/);
  assert.match(page, /homePageModel/);
  assert.doesNotMatch(page, /status === "complete"/);
  assert.doesNotMatch(page, /jobs\.slice\(0,\s*6\)/);
});

test("imported historical jobs do not inflate December month-to-date or the home board", async () => {
  const ctx = createContext();
  ctx.now.value = new Date(IMPORT_NOW);
  const owner = await login(ctx.app, "rickmauro1@hotmail.com");
  const before = (await (await ctx.app.request("/home", { headers: auth(owner.token) })).json()) as HomeBody;
  assert.ok(before.monthToDate);

  const stamp = IMPORT_NOW;
  const insertJob = (id: string, number: string, status: string, source: string, value: number | null, start: string | null, end: string | null, completed: string | null, created: string, updated: string) => {
    run(
      ctx.db,
      `INSERT INTO jobs (id, company_id, number, customer_id, title, status, monetary_value, scheduled_start, scheduled_end, completed_at, source, created_at, updated_at)
       VALUES (?, ?, ?, 'cus_sample_garage', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      IDS.company,
      number,
      number,
      status,
      value,
      start,
      end,
      completed,
      source,
      created,
      updated,
    );
  };
  insertJob("job_hcp_old_sched", "HCP-OLD-SCHED", "complete", "hcp_import", 10000, SCHEDULED_2022, null, null, "2022-04-01T14:00:00.000Z", stamp);
  insertJob("job_hcp_old_created", "HCP-OLD-CREATED", "complete", "hcp_import", 900, null, null, null, CREATED_2022, stamp);
  insertJob("job_hcp_nodate", "HCP-NODATE", "complete", "hcp_import", 5000, null, null, null, stamp, stamp);
  insertJob("job_dec", "DEC-1", "complete", "office", 640, "2026-12-10T15:00:00.000Z", "2026-12-10T20:00:00.000Z", DECEMBER_DONE, "2026-12-01T15:00:00.000Z", stamp);
  insertJob("job_native_nov", "NOV-EDIT", "complete", "office", 50, null, null, null, "2026-11-02T14:00:00.000Z", stamp);
  insertJob("job_today", "TODAY-1", "scheduled", "office", 400, TODAY_START, "2026-12-18T19:00:00.000Z", null, stamp, stamp);
  insertJob("job_soon", "SOON-1", "scheduled", "office", 400, SOON_START, "2026-12-20T19:00:00.000Z", null, stamp, stamp);
  insertJob("job_unsched", "UNSCHED-1", "scheduled", "office", 100, null, null, null, stamp, stamp);
  insertJob("job_hcp4", "HCP-4", "scheduled", "hcp_import", 100, "2022-02-04T15:00:00.000Z", null, null, "2022-02-01T15:00:00.000Z", stamp);
  run(
    ctx.db,
    `INSERT INTO invoices (id, company_id, number, customer_id, title, lines_json, subtotal, tax, total, public_token, created_at, updated_at)
     VALUES ('inv_dash_open', ?, 'INV-DASH-1', 'cus_sample_garage', 'Open balance', '[]', 250, 0, 250, 'tok-dash-open', ?, ?)`,
    IDS.company,
    stamp,
    stamp,
  );
  run(
    ctx.db,
    `INSERT INTO estimates (id, company_id, number, customer_id, status, expiration_date, customer_can_approve, layout, tax_rate, discount_amount, deposit_amount, public_token, created_at, updated_at)
     VALUES ('est_dash_open', ?, 'EST-DASH-9', 'cus_sample_garage', 'awaiting_approval', '2027-12-01', 'one', 'simple', 0, 0, 0, 'tok-est-dash-9', ?, ?)`,
    IDS.company,
    stamp,
    stamp,
  );

  const dataset = emptyDataset("csv");
  dataset.jobs = [
    hcpJob({ number: "3", scheduledStart: SCHEDULED_2022, scheduledEnd: null, completedAt: null, createdAt: "2022-04-01T14:00:00.000Z", total: 1800 }),
    hcpJob({ number: "9", scheduledStart: null, scheduledEnd: null, completedAt: null, createdAt: null, total: 5000 }),
  ];
  runHcpImport(ctx.db, { companyId: IDS.company, dataset, dryRun: false, actorId: IDS.rick, now: ctx.now.value });

  const imported = (number: string) => {
    const row = one<{ completed_at: string | null; created_at: string; updated_at: string; source: string }>(ctx.db, `SELECT completed_at, created_at, updated_at, source FROM jobs WHERE company_id = ? AND number = ?`, IDS.company, number);
    assert.ok(row, number);
    return row;
  };
  assert.equal(imported("HCP-3").completed_at, SCHEDULED_2022);
  assert.equal(imported("HCP-3").source, "hcp_import");
  assert.equal(imported("HCP-9").completed_at, null);
  assert.equal(imported("HCP-9").created_at, stamp);
  assert.equal(imported("HCP-9").updated_at, stamp);

  const earned = new Map(jobFinancials(ctx.db, IDS.company).map((job) => [job.number, job.earnedAt]));
  assert.equal(earned.get("HCP-OLD-SCHED"), SCHEDULED_2022);
  assert.equal(earned.get("HCP-OLD-CREATED"), CREATED_2022);
  assert.equal(earned.get("HCP-NODATE"), null);
  assert.equal(earned.get("HCP-3"), SCHEDULED_2022);
  assert.equal(earned.get("HCP-9"), null);
  assert.equal(earned.get("DEC-1"), DECEMBER_DONE);
  assert.equal(earned.get("NOV-EDIT"), "2026-11-02T14:00:00.000Z");

  const december = resolvePeriod(ctx.db, IDS.company, "this_month", ctx.now.value);
  assert.equal(december.key, "this_month");
  const inDecember = jobFinancials(ctx.db, IDS.company).filter((job) => job.earnedAt && job.earnedAt >= december.from! && job.earnedAt < december.to!);
  assert.deepEqual(inDecember.map((job) => job.number).sort(), ["DEC-1"]);

  const home = (await (await ctx.app.request("/home", { headers: auth(owner.token) })).json()) as HomeBody;
  const report = (await (await ctx.app.request("/reports?period=this_month", { headers: auth(owner.token) })).json()) as { kpis: { key: string; value: number | null }[] };
  const profit = (await (await ctx.app.request("/profit?period=this_month", { headers: auth(owner.token) })).json()) as { jobsCompleted: number; revenue: number };
  const april = (await (await ctx.app.request("/reports?period=2022-04", { headers: auth(owner.token) })).json()) as { kpis: { key: string; value: number | null }[] };
  const revenueOf = (body: { kpis: { key: string; value: number | null }[] }) => Number(body.kpis.find((item) => item.key === "revenue")?.value);
  const completedOf = (body: { kpis: { key: string; value: number | null }[] }) => Number(body.kpis.find((item) => item.key === "jobsCompleted")?.value);

  assert.equal(kpi(home, "revenue"), kpi(before, "revenue") + 640);
  assert.equal(kpi(home, "jobsCompleted"), kpi(before, "jobsCompleted") + 1);
  assert.equal(revenueOf(report), kpi(home, "revenue"));
  assert.equal(completedOf(report), kpi(home, "jobsCompleted"));
  assert.equal(profit.revenue, kpi(home, "revenue"));
  assert.equal(profit.jobsCompleted, kpi(home, "jobsCompleted"));
  assert.equal(revenueOf(april), 10000 + 1800);
  assert.equal(completedOf(april), 2);

  assert.equal(home.cards.estimates.count, before.cards.estimates.count + 1);
  assert.equal(home.cards.estimates.label, "Open estimates");
  assert.equal(home.cards.jobs.count, before.cards.jobs.count + 1);
  assert.equal(home.cards.jobs.label, "Unscheduled jobs");
  assert.ok(home.cards.invoices);
  assert.equal(home.cards.invoices.count, (before.cards.invoices?.count ?? 0) + 1);
  assert.equal(home.cards.invoices.label, "Open invoices");
  assert.equal(home.boardCount, before.boardCount + 4, "today, upcoming, unscheduled, and the old open import — not the completed history");

  const numbers = home.employeeStatus.map((job) => job.number);
  assert.equal(numbers[0], "TODAY-1");
  assert.ok(numbers.includes("SOON-1"));
  assert.ok(numbers.indexOf("TODAY-1") < numbers.indexOf("SOON-1"));
  for (const historical of ["HCP-3", "HCP-9", "HCP-OLD-SCHED", "HCP-OLD-CREATED", "HCP-NODATE", "DEC-1"]) {
    assert.equal(numbers.includes(historical), false, historical);
  }
  assert.ok(!numbers.includes("HCP-4") || numbers.indexOf("HCP-4") > numbers.indexOf("SOON-1"));
});
