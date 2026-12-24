import { addDaysKey, canDispatch, coversDate, dateKeyInZone, isEstimateExpired, zonedTimeToUtc } from "@serviceprolink/shared";
import { many, type DB } from "../db";
import { aiFeaturesAvailable } from "./ai/rep";
import { requireDispatch } from "./access";
import { listJobs } from "./jobs";
import { matchesCustomerSearch, normalizeSearch } from "./search";
import { fieldScheduleFilter, hasPermission, listEstimates, loadCompany } from "./office";
import { invoiceBalances } from "./payments";
import { canSeeCosts } from "./priceBook";
import { reports } from "./reports";
import { unopenedQueue } from "./unopenedEstimates";
import type { AppDeps, SessionUser } from "./types";

/**
 * Office Home (structure modeled on Housecall Pro's Home: Estimates / Jobs / Invoices cards, Month to date, recent activity).
 * Real data only. Counts are for every office role; dollar amounts only with "Take payments and see prices";
 * revenue and average job size only with cost access (same rule as Reporting). Nothing here reaches a customer.
 */
const round2 = (value: number) => Math.round(value * 100) / 100;
const SENT = new Set(["awaiting_approval"]);
const NOT_SENT = new Set(["unscheduled", "needs_scheduling", "scheduled", "on_my_way", "finished"]);
const ACTIVE_JOB = new Set(["en_route", "in_progress", "needs_attention"]);
const EMPLOYEE_STATUS_LIMIT = 6;

export type EmployeeStatusJob = {
  id: string;
  number: string;
  status: string;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  updatedAt: string;
  crewName: string | null;
  assigneeName: string | null;
  customerName: string;
};

/**
 * Who is on the board: today's work, then upcoming, then active jobs, then the most recently scheduled open jobs.
 * Completed history (imported 2022 jobs sorted oldest-first) is left off.
 */
export function selectEmployeeStatus(jobs: EmployeeStatusJob[], today: string, timeZone: string, limit = EMPLOYEE_STATUS_LIMIT): EmployeeStatusJob[] {
  const [y, m, d] = addDaysKey(today, 1).split("-").map(Number);
  const upcomingFrom = zonedTimeToUtc({ year: y, month: m, day: d, hour: 0, minute: 0, second: 0 }, timeZone).toISOString();
  const bucket = (job: EmployeeStatusJob): number | null => {
    if (job.status === "canceled" || job.status === "cancelled") return null;
    const todayWork = coversDate(job.scheduledStart, job.scheduledEnd, today, timeZone);
    if (job.status === "complete" && !todayWork) return null;
    if (todayWork) return 0;
    if (job.scheduledStart && job.scheduledStart >= upcomingFrom) return 1;
    if (ACTIVE_JOB.has(job.status)) return 2;
    return 3;
  };
  return jobs
    .map((job) => ({ job, rank: bucket(job) }))
    .filter((item): item is { job: EmployeeStatusJob; rank: number } => item.rank !== null)
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      const aStart = a.job.scheduledStart ?? "";
      const bStart = b.job.scheduledStart ?? "";
      if (a.rank <= 1) return aStart.localeCompare(bStart);
      if (aStart !== bStart) {
        if (!aStart) return 1;
        if (!bStart) return -1;
        return bStart.localeCompare(aStart);
      }
      return (b.job.updatedAt ?? "").localeCompare(a.job.updatedAt ?? "");
    })
    .slice(0, limit)
    .map((item) => item.job);
}

const ACTIVITY_LABEL: Record<string, string> = {
  created: "Estimate created",
  sent: "Estimate sent",
  draft: "Estimate message saved as draft",
  send_blocked: "Estimate message held (sending off)",
  copied: "Estimate copied to a job",
  approved: "Estimate approved",
  declined: "Estimate declined",
};

export function homeSummary(deps: AppDeps, user: SessionUser) {
  requireDispatch(user);
  const db: DB = deps.db;
  const prices = hasPermission(db, user, "see_prices");
  const finance = canSeeCosts(db, user);
  const now = deps.now();
  const tz = loadCompany(db, user.companyId).timezone || "America/Chicago";
  const today = dateKeyInZone(now, tz);

  const estimates = listEstimates(db, user);
  const isExpired = (e: { status: string; expirationDate?: string | null }) => isEstimateExpired(e, today);
  const open = estimates.filter((e) => (NOT_SENT.has(e.status) || SENT.has(e.status)) && !isExpired(e));
  const jobs = many<{ id: string; status: string; scheduled_start: string | null; monetary_value: number | null }>(
    db,
    `SELECT id, status, scheduled_start, monetary_value FROM jobs WHERE company_id = ? AND status NOT IN ('complete', 'canceled')`,
    user.companyId,
  );
  const unscheduled = jobs.filter((job) => !job.scheduled_start);
  const invoices = prices ? invoiceBalances(db, user.companyId).filter((inv) => inv.balance > 0.004) : [];
  const [ty, tm, td] = today.split("-").map(Number);
  const startToday = zonedTimeToUtc({ year: ty, month: tm, day: td, hour: 0, minute: 0, second: 0 }, tz).toISOString();
  const employeeStatus = selectEmployeeStatus(
    many<{ id: string; number: string; status: string; scheduled_start: string | null; scheduled_end: string | null; updated_at: string; first_name: string; last_name: string; crew_name: string | null; assignee_name: string | null }>(
      db,
      `SELECT j.id, j.number, j.status, j.scheduled_start, j.scheduled_end, j.updated_at, c.first_name, c.last_name, cr.name AS crew_name,
              (SELECT name FROM users WHERE id = j.assignee_user_id) AS assignee_name
       FROM jobs j
       JOIN customers c ON c.id = j.customer_id
       LEFT JOIN crews cr ON cr.id = j.crew_id
       WHERE j.company_id = ? AND j.status NOT IN ('canceled', 'cancelled')
         AND (j.status <> 'complete' OR j.scheduled_start >= ? OR COALESCE(j.scheduled_end, '') >= ?)`,
      user.companyId,
      startToday,
      startToday,
    ).map((row) => ({
      id: row.id,
      number: row.number,
      status: row.status,
      scheduledStart: row.scheduled_start,
      scheduledEnd: row.scheduled_end,
      updatedAt: row.updated_at,
      crewName: row.crew_name,
      assigneeName: row.assignee_name,
      customerName: `${row.first_name} ${row.last_name}`.trim(),
    })),
    today,
    tz,
  );

  const cards = {
    estimates: { count: open.length, ...(prices ? { amount: round2(open.reduce((sum, e) => sum + (Number(e.total) || 0), 0)) } : {}), label: "Open estimates" },
    jobs: { count: unscheduled.length, ...(prices ? { amount: round2(unscheduled.reduce((sum, job) => sum + (Number(job.monetary_value) || 0), 0)) } : {}), label: "Unscheduled jobs" },
    invoices: prices ? { count: invoices.length, amount: round2(invoices.reduce((sum, inv) => sum + inv.balance, 0)), label: "Open invoices" } : null,
  };

  // Month to date reuses Reporting's numbers (Phase 2 only: Reporting is off on live until Michael turns it on).
  type Kpi = { key: string; label: string; value: number | null; money: boolean; percent?: boolean; delta: number | null; note?: string };
  let monthToDate: Kpi[] | null = null;
  if (aiFeaturesAvailable()) {
    try {
      const report = reports(deps, user, "this_month") as unknown as { kpis: Kpi[] };
      monthToDate = (report.kpis ?? []).filter((kpi) => !kpi.money || finance);
    } catch {
      monthToDate = null;
    }
  }

  const activity = [
    ...many<{ type: string; created_at: string; number: string; id: string; actor: string | null }>(
      db,
      `SELECT a.type, a.created_at, e.number, e.id, u.name AS actor FROM estimate_activity a JOIN estimates e ON e.id = a.estimate_id LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.company_id = ? ORDER BY a.created_at DESC LIMIT 15`,
      user.companyId,
    ).map((row) => ({ kind: "estimate" as const, id: row.id, number: row.number, label: ACTIVITY_LABEL[row.type] ?? "Estimate updated", actor: row.actor, at: row.created_at })),
    ...many<{ type: string; to_status: string | null; created_at: string; number: string; id: string; actor: string | null }>(
      db,
      `SELECT ev.type, ev.to_status, ev.created_at, j.number, j.id, u.name AS actor FROM job_events ev JOIN jobs j ON j.id = ev.job_id LEFT JOIN users u ON u.id = ev.actor_id
       WHERE ev.company_id = ? ORDER BY ev.created_at DESC LIMIT 15`,
      user.companyId,
    ).map((row) => ({ kind: "job" as const, id: row.id, number: row.number, label: jobEventLabel(row.type, row.to_status), actor: row.actor, at: row.created_at })),
  ]
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, 12);

  const unopened = unopenedQueue(deps, user);
  return { today, cards, monthToDate, boardCount: jobs.length, employeeStatus, activity, canSeePrices: prices, canSeeRevenue: finance, unopenedEstimates: unopened };
}

export function jobEventLabel(type: string, toStatus: string | null): string {
  if (toStatus === "en_route") return "On my way";
  if (toStatus === "in_progress") return "Job started";
  if (toStatus === "complete") return "Job finished";
  if (toStatus === "scheduled") return "Job scheduled";
  const named: Record<string, string> = { created: "Job created", signature: "Customer signed", estimate_approved: "Booked from an approved estimate", completed: "Job finished", complete: "Job finished", started: "Job started", en_route: "On my way", scheduled: "Job scheduled" };
  if (named[type]) return named[type];
  const words = type.replaceAll("_", " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Job updated";
}

/**
 * Global search (HCP's "Search records"): customers, jobs, estimates and invoices in one box.
 * Every list is scoped the same way as its own screen: field techs only get their own jobs and the estimates they
 * may see, and never customers or invoices here. Invoices need "Take payments and see prices".
 */
export function globalSearch(deps: AppDeps, user: SessionUser, rawQuery: unknown) {
  const db: DB = deps.db;
  const q = normalizeSearch(rawQuery);
  if (q.length < 2) return { query: q, customers: [], jobs: [], estimates: [], invoices: [] };
  const office = canDispatch(user.role);
  const prices = hasPermission(db, user, "see_prices");
  const LIMIT = 8;
  const customers = office
    ? many<{ id: string; first_name: string; last_name: string; phone: string | null; email: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null; company_name: string | null }>(
        db,
        `SELECT id, first_name, last_name, phone, email, address1, city, state, postal_code, company_name FROM customers WHERE company_id = ? ORDER BY last_name, first_name`,
        user.companyId,
      )
        .map((c) => ({ id: c.id, firstName: c.first_name, lastName: c.last_name, phone: c.phone, email: c.email, address1: c.address1, city: c.city, state: c.state, postalCode: c.postal_code, companyName: c.company_name }))
        .filter((c) => matchesCustomerSearch(c, q, [c.companyName ?? ""]))
        .slice(0, LIMIT)
    : [];
  const onlyToday = office ? null : fieldScheduleFilter(db, user, deps.now());
  const jobs = listJobs(db, user, { q, mine: !office })
    .filter((job) => !onlyToday || onlyToday({ scheduledStart: job.scheduledStart, status: job.status }))
    .slice(0, LIMIT)
    .map((job) => ({ id: job.id, number: job.number, title: job.title, status: job.status, scheduledStart: job.scheduledStart, customerName: `${job.customer.firstName} ${job.customer.lastName}`.trim(), address: [job.address1, job.city].filter(Boolean).join(", ") }));
  const estimates = listEstimates(db, user, { q })
    .slice(0, LIMIT)
    .map((e) => ({ id: e.id, number: e.number, status: e.status, customerName: e.customer ? `${e.customer.firstName} ${e.customer.lastName}`.trim() : "", ...(prices ? { total: e.total } : {}) }));
  const invoices =
    office && prices
      ? invoiceBalances(db, user.companyId)
          .filter((inv) => {
            const needle = q.toLowerCase();
            return inv.number.toLowerCase().includes(needle) || inv.customerName.toLowerCase().includes(needle);
          })
          .slice(0, LIMIT)
          .map((inv) => ({ id: inv.id, number: inv.number, customerName: inv.customerName, status: inv.status, total: inv.total, balance: inv.balance }))
      : [];
  return { query: q, customers, jobs, estimates, invoices };
}
