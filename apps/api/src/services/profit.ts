import { assigneeMatchSql } from "./assignees";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { canDispatch, dateKeyInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { assertJobAccess } from "./access";
import { ApiError } from "./errors";
import { loadCompany } from "./office";
import { invoiceBalances } from "./payments";
import { canSeeCosts } from "./priceBook";
import { approvedLabor } from "./timeclock";
import type { AppDeps, SessionUser } from "./types";

/**
 * GB-8 profit and expense tracker. Not bookkeeping: no tax, payroll or bank reconciliation.
 *
 * Revenue for a job = its invoice total, or the job value when it has no invoice yet.
 * A job counts in the period it was completed. Overhead expenses (no job) count on their date.
 * Profit = revenue - materials - labor - job expenses - overhead.
 *
 * Every number here is internal. Owners (and roles granted "see margins") see profit and costs.
 * Anyone can log an expense with a receipt; non-finance roles only ever see the ones they logged.
 * None of this is on a customer page, PDF, email, text or the public pay page.
 */

export const EXPENSE_CATEGORIES = [
  "Materials",
  "Subcontractor",
  "Fuel",
  "Vehicle",
  "Equipment",
  "Equipment rental",
  "Tools",
  "Marketing",
  "Insurance",
  "Office",
  "Software",
  "Permits and fees",
  "Meals",
  "Other",
] as const;
const MATERIAL_CATEGORIES = new Set(["Materials"]);
const LABOR_CATEGORIES = new Set(["Subcontractor"]);
const RECEIPT_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "application/pdf": "pdf" };

const round2 = (value: number) => Math.round(value * 100) / 100;

export function assertFinance(db: DB, user: SessionUser): void {
  if (!canSeeCosts(db, user)) throw new ApiError(403, "FORBIDDEN", "Profit and costs are owner/admin only.");
}

/* ---------------- periods ---------------- */

export type Period = { key: string; label: string; from: string | null; to: string | null };

export function resolvePeriod(db: DB, companyId: string, key: string | null | undefined, now: Date): Period {
  const zone = loadCompany(db, companyId).timezone || "America/Chicago";
  const [y, m, d] = dateKeyInZone(now, zone).split("-").map(Number);
  const at = (year: number, month: number, day: number) => zonedTimeToUtc({ year, month, day, hour: 0, minute: 0, second: 0 }, zone).toISOString();
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const mondayOffset = (weekday + 6) % 7;
  const name = (year: number, month: number) => new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));
  const value = (key || "this_month").toLowerCase();
  const explicit = value.match(/^(\d{4})-(\d{2})$/);
  if (explicit) {
    const year = Number(explicit[1]);
    const month = Number(explicit[2]);
    return { key: value, label: name(year, month), from: at(year, month, 1), to: at(year, month + 1, 1) };
  }
  switch (value) {
    case "today":
      return { key: value, label: "Today", from: at(y, m, d), to: at(y, m, d + 1) };
    case "tomorrow":
      return { key: value, label: "Tomorrow", from: at(y, m, d + 1), to: at(y, m, d + 2) };
    case "next_week":
      return { key: value, label: "Next week", from: at(y, m, d - mondayOffset + 7), to: at(y, m, d - mondayOffset + 14) };
    case "yesterday":
      return { key: value, label: "Yesterday", from: at(y, m, d - 1), to: at(y, m, d) };
    case "this_week":
      return { key: value, label: "This week", from: at(y, m, d - mondayOffset), to: at(y, m, d - mondayOffset + 7) };
    case "last_week":
      return { key: value, label: "Last week", from: at(y, m, d - mondayOffset - 7), to: at(y, m, d - mondayOffset) };
    case "last_month":
      return { key: value, label: name(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1), from: at(y, m - 1, 1), to: at(y, m, 1) };
    case "this_year":
      return { key: value, label: String(y), from: at(y, 1, 1), to: at(y + 1, 1, 1) };
    case "last_year":
      return { key: value, label: String(y - 1), from: at(y - 1, 1, 1), to: at(y, 1, 1) };
    case "last_30":
      return { key: value, label: "Last 30 days", from: at(y, m, d - 29), to: at(y, m, d + 1) };
    case "all":
      return { key: value, label: "All time", from: null, to: null };
    default:
      return { key: "this_month", label: name(y, m), from: at(y, m, 1), to: at(y, m + 1, 1) };
  }
}

function inPeriod(iso: string | null, period: Period): boolean {
  if (!iso) return false;
  if (period.from && iso < period.from) return false;
  if (period.to && iso >= period.to) return false;
  return true;
}

/* ---------------- job financials ---------------- */

type JobFin = {
  jobId: string;
  number: string;
  title: string;
  status: string;
  customerName: string;
  earnedAt: string | null;
  revenue: number;
  revenueSource: "invoice" | "job value";
  materials: number;
  labor: number;
  clockHours: number;
  clockLabor: number;
  otherCosts: number;
  totalCost: number;
  profit: number;
  margin: number | null;
  collected: number;
};

/**
 * When a completed job counts as earned.
 * Prefer the real finish time, then the appointment, then when the job was created.
 * `updated_at` is only a last resort: a Housecall Pro import stamps it with the import clock, which would
 * dump years of history into the month of the import. Imported rows never use that clock. If an import also
 * had no created date, `created_at` is that same clock and is ignored too.
 */
export function completedJobEarnedAt(job: {
  status: string;
  source?: string | null;
  completed_at: string | null;
  scheduled_end: string | null;
  scheduled_start: string | null;
  created_at: string | null;
  updated_at: string | null;
}): string | null {
  if (job.status !== "complete") return null;
  const dated = job.completed_at ?? job.scheduled_end ?? job.scheduled_start ?? null;
  if (dated) return dated;
  const imported = job.source === "hcp_import";
  const createdIsImportClock = imported && !!job.created_at && job.created_at === job.updated_at;
  if (job.created_at && !createdIsImportClock) return job.created_at;
  if (imported) return null;
  return job.updated_at ?? null;
}

export function jobFinancials(db: DB, companyId: string): JobFin[] {
  const jobs = many<{ id: string; number: string; title: string; status: string; source: string | null; monetary_value: number | null; completed_at: string | null; scheduled_end: string | null; scheduled_start: string | null; created_at: string | null; updated_at: string; first_name: string; last_name: string }>(
    db,
    `SELECT j.id, j.number, j.title, j.status, j.source, j.monetary_value, j.completed_at, j.scheduled_end, j.scheduled_start, j.created_at, j.updated_at, c.first_name, c.last_name
     FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.company_id = ?`,
    companyId,
  );
  const invoices = new Map<string, { total: number; paid: number }>();
  for (const invoice of invoiceBalances(db, companyId)) {
    if (!invoice.jobId) continue;
    const prior = invoices.get(invoice.jobId) ?? { total: 0, paid: 0 };
    invoices.set(invoice.jobId, { total: prior.total + invoice.total, paid: prior.paid + invoice.paid });
  }
  const costs = new Map<string, { materials: number; labor: number }>();
  for (const row of many<{ job_id: string; kind: string; amount: number }>(db, `SELECT job_id, kind, SUM(amount) AS amount FROM job_costs WHERE company_id = ? GROUP BY job_id, kind`, companyId)) {
    const prior = costs.get(row.job_id) ?? { materials: 0, labor: 0 };
    if (row.kind === "labor") prior.labor += Number(row.amount);
    else prior.materials += Number(row.amount);
    costs.set(row.job_id, prior);
  }
  const expenses = new Map<string, { materials: number; labor: number; other: number }>();
  for (const row of many<{ job_id: string; category: string; amount: number }>(db, `SELECT job_id, category, SUM(amount) AS amount FROM expenses WHERE company_id = ? AND job_id IS NOT NULL GROUP BY job_id, category`, companyId)) {
    const prior = expenses.get(row.job_id) ?? { materials: 0, labor: 0, other: 0 };
    if (MATERIAL_CATEGORIES.has(row.category)) prior.materials += Number(row.amount);
    else if (LABOR_CATEGORIES.has(row.category)) prior.labor += Number(row.amount);
    else prior.other += Number(row.amount);
    expenses.set(row.job_id, prior);
  }
  const clock = approvedLabor(db, companyId, new Date()).byJob;
  return jobs.map((job) => {
    const invoice = invoices.get(job.id);
    const timeClock = clock.get(job.id);
    const revenue = round2(invoice ? invoice.total : Number(job.monetary_value) || 0);
    const cost = costs.get(job.id) ?? { materials: 0, labor: 0 };
    const spent = expenses.get(job.id) ?? { materials: 0, labor: 0, other: 0 };
    const materials = round2(cost.materials + spent.materials);
    const clockLabor = round2(timeClock?.amount ?? 0);
    const labor = round2(cost.labor + spent.labor + clockLabor);
    const otherCosts = round2(spent.other);
    const totalCost = round2(materials + labor + otherCosts);
    const profit = round2(revenue - totalCost);
    return {
      jobId: job.id,
      number: job.number,
      title: job.title,
      status: job.status,
      customerName: `${job.first_name} ${job.last_name}`.trim(),
      earnedAt: completedJobEarnedAt(job),
      revenue,
      revenueSource: invoice ? "invoice" : "job value",
      materials,
      labor,
      clockHours: round2(timeClock?.hours ?? 0),
      clockLabor,
      otherCosts,
      totalCost,
      profit,
      margin: revenue > 0 ? Math.round((profit / revenue) * 1000) / 10 : null,
      collected: round2(invoice?.paid ?? 0),
    };
  });
}

export function profitSummary(db: DB, companyId: string, period: Period) {
  const jobs = jobFinancials(db, companyId).filter((job) => job.earnedAt && inPeriod(job.earnedAt, period));
  const overheadRows = many<{ spent_on: string; category: string; amount: number }>(db, `SELECT spent_on, category, amount FROM expenses WHERE company_id = ? AND job_id IS NULL`, companyId).filter((row) => inPeriod(`${row.spent_on}T12:00:00.000Z`, period));
  const allExpenseRows = many<{ spent_on: string; category: string; amount: number }>(db, `SELECT spent_on, category, amount FROM expenses WHERE company_id = ?`, companyId).filter((row) => inPeriod(`${row.spent_on}T12:00:00.000Z`, period));
  const sum = (values: number[]) => round2(values.reduce((total, value) => total + value, 0));
  const revenue = sum(jobs.map((job) => job.revenue));
  const materials = sum(jobs.map((job) => job.materials));
  const labor = sum(jobs.map((job) => job.labor));
  const jobExpenses = sum(jobs.map((job) => job.otherCosts));
  // Approved time-clock hours not on a job (shop time, travel, training) are overhead labor on the day worked.
  const shopLabor = sum(approvedLabor(db, companyId, new Date()).unassigned.filter((row) => inPeriod(row.day, period)).map((row) => row.amount));
  const overhead = round2(sum(overheadRows.map((row) => Number(row.amount))) + shopLabor);
  const profit = round2(revenue - materials - labor - jobExpenses - overhead);
  const collected = sum(
    many<{ amount: number; created_at: string }>(db, `SELECT amount, created_at FROM payments WHERE company_id = ? AND status = 'succeeded'`, companyId)
      .filter((row) => inPeriod(row.created_at, period))
      .map((row) => Number(row.amount)),
  );
  const unpaid = invoiceBalances(db, companyId).filter((invoice) => invoice.balance > 0);
  const byCategory = new Map<string, number>();
  for (const row of allExpenseRows) byCategory.set(row.category, (byCategory.get(row.category) ?? 0) + Number(row.amount));
  return {
    period,
    revenue,
    materials,
    labor,
    jobExpenses,
    overhead,
    shopLabor,
    totalCosts: round2(materials + labor + jobExpenses + overhead),
    profit,
    margin: revenue > 0 ? Math.round((profit / revenue) * 1000) / 10 : null,
    jobsCompleted: jobs.length,
    collected,
    unpaidBalance: sum(unpaid.map((invoice) => invoice.balance)),
    unpaidCount: unpaid.length,
    expensesByCategory: [...byCategory.entries()].map(([category, amount]) => ({ category, amount: round2(amount) })).sort((a, b) => b.amount - a.amount),
    jobs: jobs.sort((a, b) => (b.earnedAt ?? "").localeCompare(a.earnedAt ?? "")),
  };
}

export function profitReport(deps: AppDeps, user: SessionUser, periodKey: string | null) {
  assertFinance(deps.db, user);
  const now = deps.now();
  const period = resolvePeriod(deps.db, user.companyId, periodKey, now);
  const summary = profitSummary(deps.db, user.companyId, period);
  const zone = loadCompany(deps.db, user.companyId).timezone || "America/Chicago";
  const [y, m] = dateKeyInZone(now, zone).split("-").map(Number);
  const months = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(Date.UTC(y, m - 1 - (5 - index), 1));
    const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    const month = profitSummary(deps.db, user.companyId, resolvePeriod(deps.db, user.companyId, key, now));
    return { key, label: new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(date), revenue: month.revenue, costs: month.totalCosts, profit: month.profit };
  });
  const overall = profitSummary(deps.db, user.companyId, resolvePeriod(deps.db, user.companyId, "all", now));
  const openJobs = jobFinancials(deps.db, user.companyId).filter((job) => job.status !== "complete" && job.status !== "canceled");
  return {
    ...summary,
    months,
    overall: { revenue: overall.revenue, totalCosts: overall.totalCosts, profit: overall.profit, margin: overall.margin, jobsCompleted: overall.jobsCompleted },
    openJobs: openJobs.slice(0, 50),
    note: "Revenue is invoiced (or job value) for completed jobs. Not bookkeeping: no tax, payroll or bank reconciliation.",
  };
}

export function jobProfit(deps: AppDeps, user: SessionUser, jobId: string) {
  assertFinance(deps.db, user);
  assertJobAccess(deps.db, user, jobId);
  const fin = jobFinancials(deps.db, user.companyId).find((job) => job.jobId === jobId);
  const costs = many<{ id: string; kind: string; description: string; qty: number; unit_cost: number; amount: number; created_at: string }>(deps.db, `SELECT * FROM job_costs WHERE job_id = ? AND company_id = ? ORDER BY created_at`, jobId, user.companyId);
  const expenses = listExpenses(deps, user, { jobId }).expenses;
  const timeClock = approvedLabor(deps.db, user.companyId, deps.now()).byJob.get(jobId);
  const pendingHours = many<{ n: number }>(deps.db, `SELECT COUNT(*) AS n FROM time_shifts WHERE job_id = ? AND company_id = ? AND status IN ('open', 'closed')`, jobId, user.companyId)[0]?.n ?? 0;
  return {
    financials: fin ?? null,
    expected: expectedJobCosts(deps.db, user.companyId, jobId),
    timeClock: { lines: timeClock?.lines ?? [], hours: timeClock?.hours ?? 0, amount: timeClock?.amount ?? 0, unapprovedEntries: Number(pendingHours) },
    costs: costs.map((row) => ({ id: row.id, kind: row.kind, description: row.description, qty: row.qty, unitCost: row.unit_cost, amount: row.amount, createdAt: row.created_at })),
    expenses,
  };
}

/**
 * Expected costs from the price book (Dec 9 2026): for each job line item linked to a price book item, qty x that item's
 * unit cost (materials; the Fortress price book unit costs are material costs, labor not included). Expected labor is only
 * filled when the scheduled time and the assigned crew's hourly pay rates are known: scheduled hours x sum of rates.
 */
export function expectedJobCosts(db: DB, companyId: string, jobId: string) {
  const lines = many<{ name: string; qty: number; unit: string | null; unit_price: number; unit_cost: number | null; item_id: string | null }>(
    db,
    `SELECT l.name, l.qty, l.unit, l.unit_price, l.item_id, p.unit_cost FROM job_lines l LEFT JOIN price_book_items p ON p.id = l.item_id WHERE l.job_id = ? ORDER BY l.position`,
    jobId,
  );
  const materials = lines.map((line) => {
    const qty = Number(line.qty) || 0;
    const unitCost = Number(line.unit_cost) || 0;
    return { name: line.name, qty, unit: line.unit, unitCost, amount: round2(qty * unitCost), fromPriceBook: Boolean(line.item_id) && unitCost > 0 };
  });
  const revenueFromLines = round2(lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.unit_price) || 0), 0));
  const expectedMaterials = round2(materials.reduce((sum, line) => sum + line.amount, 0));

  const job = one<{ scheduled_start: string | null; scheduled_end: string | null; assignee_user_id: string | null }>(db, `SELECT scheduled_start, scheduled_end, assignee_user_id FROM jobs WHERE id = ? AND company_id = ?`, jobId, companyId);
  let labor: { hours: number; people: { name: string; hourlyRate: number }[]; amount: number } | null = null;
  if (job?.scheduled_start && job.scheduled_end) {
    const hours = (new Date(job.scheduled_end).getTime() - new Date(job.scheduled_start).getTime()) / 3_600_000;
    const people = many<{ name: string; hourly_rate: number | null }>(
      db,
      `SELECT u.name, u.hourly_rate * (1 + COALESCE(u.burden_percent, 0) / 100.0) AS hourly_rate FROM job_assignees a JOIN users u ON u.id = a.user_id WHERE a.job_id = ?
       UNION SELECT u.name, u.hourly_rate * (1 + COALESCE(u.burden_percent, 0) / 100.0) AS hourly_rate FROM users u WHERE u.id = ? AND NOT EXISTS (SELECT 1 FROM job_assignees a WHERE a.job_id = ?)`,
      jobId,
      job.assignee_user_id ?? "",
      jobId,
    ).filter((person) => person.hourly_rate != null && Number(person.hourly_rate) > 0);
    if (hours > 0 && hours <= 24 * 14 && people.length) {
      const rateSum = people.reduce((sum, person) => sum + Number(person.hourly_rate), 0);
      labor = { hours: round2(hours), people: people.map((person) => ({ name: person.name, hourlyRate: Number(person.hourly_rate) })), amount: round2(hours * rateSum) };
    }
  }
  const expectedLabor = labor?.amount ?? 0;
  const expectedProfit = round2(revenueFromLines - expectedMaterials - expectedLabor);
  return {
    revenue: revenueFromLines,
    materials,
    expectedMaterials,
    labor,
    expectedLabor: labor ? expectedLabor : null,
    expectedProfit,
    expectedMargin: revenueFromLines > 0 ? Math.round((expectedProfit / revenueFromLines) * 1000) / 10 : null,
    hasLines: lines.length > 0,
  };
}

export function addJobCost(deps: AppDeps, user: SessionUser, jobId: string, input: Record<string, unknown>) {
  assertFinance(deps.db, user);
  assertJobAccess(deps.db, user, jobId);
  const kind = input.kind === "labor" ? "labor" : "materials";
  const description = String(input.description ?? "").trim().slice(0, 160) || (kind === "labor" ? "Labor" : "Materials");
  const qty = Number(input.qty ?? 1);
  const unitCost = Number(input.unitCost ?? input.amount ?? 0);
  if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(unitCost) || unitCost < 0) throw new ApiError(400, "BAD_COST", "Enter a quantity and a cost.");
  if (qty > 1_000_000 || qty * unitCost > 1_000_000) throw new ApiError(400, "BAD_COST", "That cost is over $1,000,000. Check the quantity and unit cost.");
  run(
    deps.db,
    `INSERT INTO job_costs (id, company_id, job_id, kind, description, qty, unit_cost, amount, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id("jc"),
    user.companyId,
    jobId,
    kind,
    description,
    qty,
    unitCost,
    round2(qty * unitCost),
    user.id,
    deps.now().toISOString(),
  );
  return jobProfit(deps, user, jobId);
}

export function deleteJobCost(deps: AppDeps, user: SessionUser, jobId: string, costId: string) {
  assertFinance(deps.db, user);
  run(deps.db, `DELETE FROM job_costs WHERE id = ? AND job_id = ? AND company_id = ?`, costId, jobId, user.companyId);
  return jobProfit(deps, user, jobId);
}

/** Pull material cost from the estimate this job came from (price book unit cost x qty). */
export function importEstimateMaterials(deps: AppDeps, user: SessionUser, jobId: string) {
  assertFinance(deps.db, user);
  assertJobAccess(deps.db, user, jobId);
  const estimate = one<{ id: string; number: string }>(deps.db, `SELECT id, number FROM estimates WHERE job_id = ? AND company_id = ?`, jobId, user.companyId);
  if (!estimate) throw new ApiError(404, "NO_ESTIMATE", "This job has no estimate to pull material costs from.");
  const lines = many<{ name: string; qty: number; unit_cost: number }>(
    deps.db,
    `SELECT l.name, l.qty, l.unit_cost FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id WHERE o.estimate_id = ? AND o.position = 1 AND l.unit_cost > 0 ORDER BY l.position`,
    estimate.id,
  );
  if (!lines.length) throw new ApiError(404, "NO_COSTS", `Estimate ${estimate.number} has no unit costs.`);
  for (const line of lines) addJobCost(deps, user, jobId, { kind: "materials", description: `${line.name} (from ${estimate.number})`, qty: line.qty, unitCost: line.unit_cost });
  return jobProfit(deps, user, jobId);
}

/* ---------------- expenses ---------------- */

type ExpenseRow = {
  id: string;
  company_id: string;
  job_id: string | null;
  spent_on: string;
  vendor: string;
  category: string;
  amount: number;
  description: string | null;
  payment_method: string | null;
  receipt_path: string | null;
  receipt_content_type: string | null;
  created_by: string | null;
  external_json: string;
  created_at: string;
  job_number?: string | null;
  creator_name?: string | null;
};

function presentExpense(row: ExpenseRow) {
  let synced: Record<string, string> = {};
  try {
    synced = JSON.parse(row.external_json || "{}") as Record<string, string>;
  } catch {
    synced = {};
  }
  return {
    id: row.id,
    jobId: row.job_id,
    jobNumber: row.job_number ?? null,
    spentOn: row.spent_on,
    vendor: row.vendor,
    category: row.category,
    amount: round2(row.amount),
    description: row.description,
    paymentMethod: row.payment_method,
    hasReceipt: Boolean(row.receipt_path),
    receiptContentType: row.receipt_content_type,
    createdBy: row.creator_name ?? null,
    syncedTo: Object.keys(synced),
    createdAt: row.created_at,
  };
}

export function listExpenses(deps: AppDeps, user: SessionUser, filters: { from?: string | null; to?: string | null; jobId?: string | null; category?: string | null }) {
  const finance = canSeeCosts(deps.db, user);
  const where = ["e.company_id = ?"];
  const params: string[] = [user.companyId];
  if (!finance) {
    where.push("e.created_by = ?");
    params.push(user.id);
  }
  if (filters.from) {
    where.push("e.spent_on >= ?");
    params.push(filters.from);
  }
  if (filters.to) {
    where.push("e.spent_on <= ?");
    params.push(filters.to);
  }
  if (filters.jobId) {
    where.push("e.job_id = ?");
    params.push(filters.jobId);
  }
  if (filters.category) {
    where.push("e.category = ?");
    params.push(filters.category);
  }
  const rows = many<ExpenseRow>(
    deps.db,
    `SELECT e.*, j.number AS job_number, u.name AS creator_name FROM expenses e LEFT JOIN jobs j ON j.id = e.job_id LEFT JOIN users u ON u.id = e.created_by
     WHERE ${where.join(" AND ")} ORDER BY e.spent_on DESC, e.created_at DESC LIMIT 500`,
    ...params,
  );
  const expenses = rows.map(presentExpense);
  const jobs = canDispatch(user.role)
    ? many<{ id: string; number: string; title: string }>(deps.db, `SELECT id, number, title FROM jobs WHERE company_id = ? ORDER BY number DESC LIMIT 200`, user.companyId)
    : many<{ id: string; number: string; title: string }>(
        deps.db,
        `SELECT id, number, title FROM jobs WHERE company_id = ? AND (crew_id IN (${user.crewIds.map(() => "?").join(",") || "''"}) OR ${assigneeMatchSql("jobs")}) ORDER BY number DESC LIMIT 200`,
        user.companyId,
        ...user.crewIds,
        user.id,
        user.id,
      );
  return {
    expenses,
    total: round2(expenses.reduce((sum, item) => sum + item.amount, 0)),
    categories: EXPENSE_CATEGORIES,
    canSeeAll: finance,
    jobs,
  };
}

function saveReceipt(deps: AppDeps, companyId: string, expenseId: string, receipt: unknown): { path: string; type: string } | null {
  if (!receipt || typeof receipt !== "object") return null;
  const { contentType, dataBase64 } = receipt as { contentType?: string; dataBase64?: string };
  const type = String(contentType ?? "").toLowerCase();
  const ext = RECEIPT_TYPES[type];
  if (!ext) throw new ApiError(400, "BAD_FILE", "Receipts can be a JPEG, PNG, WebP, HEIC photo or a PDF.");
  const bytes = Buffer.from(String(dataBase64 ?? "").replace(/^data:[^;]+;base64,/, ""), "base64");
  if (!bytes.length || bytes.length > 8_000_000) throw new ApiError(413, "FILE_TOO_LARGE", "Receipts need to be under 8 MB.");
  const dir = path.join(deps.uploadDir, companyId, "receipts");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${expenseId}.${ext}`);
  writeFileSync(file, bytes);
  return { path: file, type };
}

function expenseInput(deps: AppDeps, user: SessionUser, input: Record<string, unknown>, current?: ExpenseRow) {
  const vendor = input.vendor === undefined ? current?.vendor ?? "" : String(input.vendor).trim().slice(0, 120);
  if (!vendor) throw new ApiError(400, "VENDOR_REQUIRED", "Add the vendor or store.");
  const amount = input.amount === undefined ? Number(current?.amount) : Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) throw new ApiError(400, "BAD_AMOUNT", "Enter the amount.");
  const category = input.category === undefined ? current?.category ?? "Other" : String(input.category);
  if (!(EXPENSE_CATEGORIES as readonly string[]).includes(category)) throw new ApiError(400, "BAD_CATEGORY", "Pick a category.");
  const spentOn = input.spentOn === undefined ? current?.spent_on ?? dateKeyInZone(deps.now(), "America/Chicago") : String(input.spentOn);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(spentOn)) throw new ApiError(400, "BAD_DATE", "Use a date like 2026-11-20.");
  const jobId = input.jobId === undefined ? current?.job_id ?? null : input.jobId ? String(input.jobId) : null;
  if (jobId) assertJobAccess(deps.db, user, jobId);
  return {
    vendor,
    amount: round2(amount),
    category,
    spentOn,
    jobId,
    description: input.description === undefined ? current?.description ?? null : String(input.description ?? "").trim().slice(0, 500) || null,
    paymentMethod: input.paymentMethod === undefined ? current?.payment_method ?? null : String(input.paymentMethod ?? "").trim().slice(0, 40) || null,
  };
}

export function createExpense(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  const value = expenseInput(deps, user, input);
  const expenseId = id("exp");
  const receipt = saveReceipt(deps, user.companyId, expenseId, input.receipt);
  const stamp = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO expenses (id, company_id, job_id, spent_on, vendor, category, amount, description, payment_method, receipt_path, receipt_content_type, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    expenseId,
    user.companyId,
    value.jobId,
    value.spentOn,
    value.vendor,
    value.category,
    value.amount,
    value.description,
    value.paymentMethod,
    receipt?.path ?? null,
    receipt?.type ?? null,
    user.id,
    stamp,
    stamp,
  );
  return getExpense(deps, user, expenseId);
}

function loadExpense(deps: AppDeps, user: SessionUser, expenseId: string): ExpenseRow {
  const row = one<ExpenseRow>(deps.db, `SELECT * FROM expenses WHERE id = ? AND company_id = ?`, expenseId, user.companyId);
  if (!row || (!canSeeCosts(deps.db, user) && row.created_by !== user.id)) throw new ApiError(404, "NOT_FOUND", "Expense not found.");
  return row;
}

export function getExpense(deps: AppDeps, user: SessionUser, expenseId: string) {
  loadExpense(deps, user, expenseId);
  const row = one<ExpenseRow>(
    deps.db,
    `SELECT e.*, j.number AS job_number, u.name AS creator_name FROM expenses e LEFT JOIN jobs j ON j.id = e.job_id LEFT JOIN users u ON u.id = e.created_by WHERE e.id = ?`,
    expenseId,
  ) as ExpenseRow;
  return presentExpense(row);
}

export function updateExpense(deps: AppDeps, user: SessionUser, expenseId: string, input: Record<string, unknown>) {
  const current = loadExpense(deps, user, expenseId);
  const value = expenseInput(deps, user, input, current);
  const receipt = input.receipt ? saveReceipt(deps, user.companyId, expenseId, input.receipt) : null;
  run(
    deps.db,
    `UPDATE expenses SET job_id = ?, spent_on = ?, vendor = ?, category = ?, amount = ?, description = ?, payment_method = ?,
       receipt_path = COALESCE(?, receipt_path), receipt_content_type = COALESCE(?, receipt_content_type), updated_at = ? WHERE id = ? AND company_id = ?`,
    value.jobId,
    value.spentOn,
    value.vendor,
    value.category,
    value.amount,
    value.description,
    value.paymentMethod,
    receipt?.path ?? null,
    receipt?.type ?? null,
    deps.now().toISOString(),
    expenseId, user.companyId,
  );
  return getExpense(deps, user, expenseId);
}

export function deleteExpense(deps: AppDeps, user: SessionUser, expenseId: string) {
  loadExpense(deps, user, expenseId);
  run(deps.db, `DELETE FROM accounting_links WHERE company_id = ? AND entity = 'expense' AND local_id = ?`, user.companyId, expenseId);
  run(deps.db, `DELETE FROM expenses WHERE id = ? AND company_id = ?`, expenseId, user.companyId);
  return { deleted: true };
}

export function readReceipt(deps: AppDeps, user: SessionUser, expenseId: string): { path: string; contentType: string } {
  const row = loadExpense(deps, user, expenseId);
  if (!row.receipt_path || !row.receipt_content_type) throw new ApiError(404, "NO_RECEIPT", "No receipt on this expense.");
  return { path: row.receipt_path, contentType: row.receipt_content_type };
}
