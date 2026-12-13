import { dateKeyInZone } from "@serviceprolink/shared";
import { many, type DB } from "../db";
import { requireDispatch } from "./access";
import { loadCompany } from "./office";
import { invoiceBalances } from "./payments";
import { canSeeCosts } from "./priceBook";
import { jobFinancials, resolvePeriod, type Period } from "./profit";
import { classifyService } from "./serviceTypes";
import { companyServiceTypes } from "./tradeConfig";
import { hoursByUser } from "./timeclock";
import type { AppDeps, SessionUser } from "./types";

/**
 * GB-9 reporting (ideas from Housecall Pro's Reporting: KPI strip with change vs last period, monthly revenue and
 * job count charts, average job size, revenue by service type, tech leaderboard, estimates sent vs approved,
 * estimator win rate, lead source conversion, open invoice aging, time tracking).
 *
 * Office (owner/dispatcher) can open it. Every dollar of revenue, job size, labor cost or won value is only in the
 * payload for see_margins (owner/admin). Dispatchers get counts and rates. Nothing here reaches a customer.
 */

const round2 = (value: number) => Math.round(value * 100) / 100;
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

function within(iso: string | null | undefined, period: { from: string | null; to: string | null }): boolean {
  if (!iso) return false;
  if (period.from && iso < period.from) return false;
  if (period.to && iso >= period.to) return false;
  return true;
}

const WON_STAGES = new Set(["Customer approved", "Pro approved", "Won Job", "Created on Job"]);
const SENT_STAGES = new Set(["Sent", "Awaiting approval"]);

type EstimateRow = {
  id: string;
  number: string;
  status: string;
  pipeline_stage: string | null;
  assignee_user_id: string | null;
  lead_source: string | null;
  job_id: string | null;
  created_at: string;
  updated_at: string;
  total: number;
};

export function estimateOutcome(row: Pick<EstimateRow, "status" | "pipeline_stage" | "job_id">): "won" | "lost" | "sent" | "open" {
  if (row.job_id || row.status === "customer_approved" || row.status === "pro_approved" || (row.pipeline_stage && WON_STAGES.has(row.pipeline_stage))) return "won";
  if (row.pipeline_stage === "Lost" || row.status === "lost" || row.status === "declined") return "lost";
  if (row.status === "awaiting_approval" || (row.pipeline_stage && SENT_STAGES.has(row.pipeline_stage))) return "sent";
  return "open";
}

function loadEstimates(db: DB, companyId: string): EstimateRow[] {
  return many<EstimateRow>(
    db,
    `SELECT e.id, e.number, e.status, e.pipeline_stage, e.assignee_user_id, e.lead_source, e.job_id, e.created_at, e.updated_at,
       COALESCE((SELECT SUM(l.qty * l.unit_price) FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id WHERE o.estimate_id = e.id AND o.position = 1), 0) AS total
     FROM estimates e WHERE e.company_id = ?`,
    companyId,
  );
}

function previousPeriod(period: Period): Period | null {
  if (!period.from || !period.to) return null;
  const from = new Date(period.from).getTime();
  const to = new Date(period.to).getTime();
  return { key: `prev_${period.key}`, label: "Previous period", from: new Date(from - (to - from)).toISOString(), to: period.from };
}

export function reports(deps: AppDeps, user: SessionUser, periodKey: string | null) {
  requireDispatch(user);
  const db = deps.db;
  const companyId = user.companyId;
  const finance = canSeeCosts(db, user);
  const now = deps.now();
  const tz = loadCompany(db, companyId).timezone || "America/Chicago";
  const period = resolvePeriod(db, companyId, periodKey || "this_year", now);
  const prev = previousPeriod(period);

  /* ---- base rows ---- */
  const fin = new Map(jobFinancials(db, companyId).map((job) => [job.jobId, job]));
  // The company's own service types (trade preset or Settings > Company). A type saved on a job is kept as is, even if removed later.
  const serviceList = companyServiceTypes(db, companyId);
  const estimates = loadEstimates(db, companyId);
  const estimateByJob = new Map(estimates.filter((row) => row.job_id).map((row) => [row.job_id as string, row]));
  const lineNames = new Map<string, string>();
  for (const row of many<{ job_id: string; names: string }>(
    db,
    `SELECT e.job_id, GROUP_CONCAT(l.name, ' ') AS names FROM estimates e JOIN estimate_options o ON o.estimate_id = e.id JOIN estimate_lines l ON l.option_id = o.id WHERE e.company_id = ? AND e.job_id IS NOT NULL GROUP BY e.job_id`,
    companyId,
  ))
    lineNames.set(row.job_id, row.names);
  const users = new Map(many<{ id: string; name: string; role: string; active: number }>(db, `SELECT id, name, role, active FROM users WHERE company_id = ?`, companyId).map((row) => [row.id, row]));
  const jobs = many<{ id: string; number: string; title: string; status: string; created_at: string; assignee_user_id: string | null; lead_source: string | null; service_type: string | null; source: string }>(
    db,
    `SELECT id, number, title, status, created_at, assignee_user_id, lead_source, service_type, source FROM jobs WHERE company_id = ? AND status <> 'canceled'`,
    companyId,
  ).map((job) => {
    const f = fin.get(job.id);
    const estimate = estimateByJob.get(job.id);
    return {
      ...job,
      leadSource: job.lead_source || estimate?.lead_source || "Unknown",
      serviceType: job.service_type || classifyService(`${job.title} ${lineNames.get(job.id) ?? ""}`, serviceList),
      revenue: f?.revenue ?? 0,
      earnedAt: f?.earnedAt ?? null,
    };
  });
  const leads = many<{ id: string; source: string | null; status: string; created_at: string }>(db, `SELECT id, source, status, created_at FROM leads WHERE company_id = ? AND archived = 0`, companyId);

  /* ---- KPI strip ---- */
  const kpiFor = (p: { from: string | null; to: string | null }) => {
    const completed = jobs.filter((job) => job.status === "complete" && within(job.earnedAt, p));
    const revenue = round2(completed.reduce((sum, job) => sum + job.revenue, 0));
    const created = estimates.filter((row) => within(row.created_at, p));
    const won = created.filter((row) => estimateOutcome(row) === "won").length;
    return {
      revenue,
      jobsCompleted: completed.length,
      avgJobSize: completed.length ? round2(revenue / completed.length) : 0,
      jobsBooked: jobs.filter((job) => within(job.created_at, p)).length,
      leads: leads.filter((lead) => within(lead.created_at, p)).length,
      estimates: created.length,
      estimatesWon: won,
      winRate: pct(won, created.length),
    };
  };
  const current = kpiFor(period);
  const before = prev ? kpiFor(prev) : null;
  const delta = (key: keyof typeof current) => {
    if (!before) return null;
    const a = Number(current[key] ?? 0);
    const b = Number(before[key] ?? 0);
    if (!b) return null;
    return Math.round(((a - b) / b) * 1000) / 10;
  };
  const kpis = [
    ...(finance ? [{ key: "revenue", label: "Job revenue earned", value: current.revenue, money: true, delta: delta("revenue") }] : []),
    { key: "jobsCompleted", label: "Jobs completed", value: current.jobsCompleted, money: false, delta: delta("jobsCompleted") },
    ...(finance ? [{ key: "avgJobSize", label: "Average job size", value: current.avgJobSize, money: true, delta: delta("avgJobSize") }] : []),
    { key: "jobsBooked", label: "New jobs booked", value: current.jobsBooked, money: false, delta: delta("jobsBooked") },
    { key: "leads", label: "New leads", value: current.leads, money: false, delta: delta("leads") },
    { key: "winRate", label: "Estimate win rate", value: current.winRate, percent: true, money: false, delta: null, note: `${current.estimatesWon} of ${current.estimates} estimates won` },
  ];

  /* ---- monthly (last 12 months, regardless of period) ---- */
  const [y, m] = dateKeyInZone(now, tz).split("-").map(Number);
  const months = Array.from({ length: 12 }, (_, index) => {
    const date = new Date(Date.UTC(y, m - 1 - (11 - index), 1));
    const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    const p = resolvePeriod(db, companyId, key, now);
    const completed = jobs.filter((job) => job.status === "complete" && within(job.earnedAt, p));
    const revenue = round2(completed.reduce((sum, job) => sum + job.revenue, 0));
    const created = estimates.filter((row) => within(row.created_at, p));
    return {
      key,
      label: new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(date),
      jobsBooked: jobs.filter((job) => within(job.created_at, p)).length,
      jobsCompleted: completed.length,
      estimatesCreated: created.length,
      estimatesSent: created.filter((row) => estimateOutcome(row) !== "open").length,
      estimatesApproved: created.filter((row) => estimateOutcome(row) === "won").length,
      leads: leads.filter((lead) => within(lead.created_at, p)).length,
      ...(finance ? { revenue, avgJobSize: completed.length ? round2(revenue / completed.length) : 0 } : {}),
    };
  });

  /* ---- revenue by service type ---- */
  const completedInPeriod = jobs.filter((job) => job.status === "complete" && within(job.earnedAt, period));
  const typeMap = new Map<string, { jobs: number; revenue: number }>();
  for (const job of completedInPeriod) {
    const item = typeMap.get(job.serviceType) ?? { jobs: 0, revenue: 0 };
    item.jobs += 1;
    item.revenue = round2(item.revenue + job.revenue);
    typeMap.set(job.serviceType, item);
  }
  const byServiceType = [...typeMap.entries()]
    .map(([type, item]) => ({ type, jobs: item.jobs, ...(finance ? { revenue: item.revenue, avgJobSize: round2(item.revenue / item.jobs) } : {}) }))
    .sort((a, b) => ((b as { revenue?: number }).revenue ?? b.jobs) - ((a as { revenue?: number }).revenue ?? a.jobs));

  /* ---- tech leaderboard (job assignee) + time clock hours ---- */
  const hours = hoursByUser(db, companyId, period.from, period.to, now);
  const team = new Map<string, { jobsCompleted: number; revenue: number }>();
  for (const job of completedInPeriod) {
    const key = job.assignee_user_id ?? "unassigned";
    const item = team.get(key) ?? { jobsCompleted: 0, revenue: 0 };
    item.jobsCompleted += 1;
    item.revenue = round2(item.revenue + job.revenue);
    team.set(key, item);
  }
  const teamIds = new Set([...team.keys(), ...hours.keys()]);
  const byTeamMember = [...teamIds]
    .map((key) => {
      const item = team.get(key) ?? { jobsCompleted: 0, revenue: 0 };
      const h = hours.get(key);
      return {
        userId: key === "unassigned" ? null : key,
        name: key === "unassigned" ? "Unassigned" : users.get(key)?.name ?? "Former member",
        jobsCompleted: item.jobsCompleted,
        hoursWorked: h?.hours ?? 0,
        hoursOnJobs: h?.jobHours ?? 0,
        ...(finance ? { revenue: item.revenue, avgJobSize: item.jobsCompleted ? round2(item.revenue / item.jobsCompleted) : 0 } : {}),
      };
    })
    .sort((a, b) => ((b as { revenue?: number }).revenue ?? b.jobsCompleted) - ((a as { revenue?: number }).revenue ?? a.jobsCompleted) || b.hoursWorked - a.hoursWorked);

  /* ---- estimator conversion (estimates assigned to a person, created in the period) ---- */
  const estimatesInPeriod = estimates.filter((row) => within(row.created_at, period));
  const estMap = new Map<string, { assigned: number; sent: number; won: number; lost: number; open: number; wonValue: number }>();
  for (const row of estimatesInPeriod) {
    const key = row.assignee_user_id ?? "unassigned";
    const item = estMap.get(key) ?? { assigned: 0, sent: 0, won: 0, lost: 0, open: 0, wonValue: 0 };
    const outcome = estimateOutcome(row);
    item.assigned += 1;
    if (outcome !== "open") item.sent += 1;
    if (outcome === "won") {
      item.won += 1;
      item.wonValue = round2(item.wonValue + (row.job_id ? fin.get(row.job_id)?.revenue ?? Number(row.total) : Number(row.total)));
    }
    if (outcome === "lost") item.lost += 1;
    if (outcome === "open" || outcome === "sent") item.open += 1;
    estMap.set(key, item);
  }
  const estimators = [...estMap.entries()]
    .map(([key, item]) => ({
      userId: key === "unassigned" ? null : key,
      name: key === "unassigned" ? "Unassigned" : users.get(key)?.name ?? "Former member",
      assigned: item.assigned,
      sent: item.sent,
      won: item.won,
      lost: item.lost,
      open: item.open,
      winRate: pct(item.won, item.assigned),
      closeRate: pct(item.won, item.won + item.lost),
      ...(finance ? { wonValue: item.wonValue } : {}),
    }))
    .sort((a, b) => b.won - a.won || b.assigned - a.assigned);

  /* ---- lead source conversion: leads -> estimates -> won -> revenue ---- */
  const sourceMap = new Map<string, { leads: number; won_leads: number; estimates: number; won: number; jobs: number; completed: number; revenue: number }>();
  const bucket = (name: string | null | undefined) => {
    const key = (name ?? "").trim() || "Unknown";
    const item = sourceMap.get(key) ?? { leads: 0, won_leads: 0, estimates: 0, won: 0, jobs: 0, completed: 0, revenue: 0 };
    sourceMap.set(key, item);
    return item;
  };
  for (const lead of leads.filter((row) => within(row.created_at, period))) {
    const item = bucket(lead.source);
    item.leads += 1;
    if (lead.status === "Won") item.won_leads += 1;
  }
  for (const row of estimatesInPeriod) {
    const item = bucket(row.lead_source);
    item.estimates += 1;
    if (estimateOutcome(row) === "won") item.won += 1;
  }
  for (const job of jobs.filter((row) => within(row.created_at, period))) bucket(job.leadSource).jobs += 1;
  for (const job of completedInPeriod) {
    const item = bucket(job.leadSource);
    item.completed += 1;
    item.revenue = round2(item.revenue + job.revenue);
  }
  const sources = [...sourceMap.entries()]
    .map(([source, item]) => ({
      source,
      leads: item.leads,
      estimates: item.estimates,
      won: item.won,
      jobsBooked: item.jobs,
      jobsCompleted: item.completed,
      leadToEstimate: item.leads ? pct(Math.min(item.estimates, item.leads), item.leads) : null,
      estimateToWon: pct(item.won, item.estimates),
      leadToWon: item.leads ? pct(Math.min(item.won, item.leads), item.leads) : null,
      ...(finance ? { revenue: item.revenue, revenuePerLead: item.leads ? round2(item.revenue / item.leads) : null } : {}),
    }))
    .sort((a, b) => b.leads - a.leads || b.won - a.won || a.source.localeCompare(b.source));

  /* ---- open invoice aging (office sees it; it's what they chase) ---- */
  const today = dateKeyInZone(now, tz);
  const dayMs = 86_400_000;
  const aging = [
    { key: "unsent", label: "Not sent", count: 0, balance: 0 },
    { key: "current", label: "Not due yet", count: 0, balance: 0 },
    { key: "1_30", label: "1–30 days late", count: 0, balance: 0 },
    { key: "31_60", label: "31–60 days late", count: 0, balance: 0 },
    { key: "61_90", label: "61–90 days late", count: 0, balance: 0 },
    { key: "90_plus", label: "90+ days late", count: 0, balance: 0 },
  ];
  for (const invoice of invoiceBalances(db, companyId).filter((row) => row.balance > 0)) {
    let key = "current";
    if (!invoice.sentAt) key = "unsent";
    else if (invoice.dueDate && invoice.dueDate < today) {
      const late = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${invoice.dueDate}T00:00:00Z`)) / dayMs);
      key = late <= 30 ? "1_30" : late <= 60 ? "31_60" : late <= 90 ? "61_90" : "90_plus";
    }
    const item = aging.find((row) => row.key === key) as (typeof aging)[number];
    item.count += 1;
    item.balance = round2(item.balance + invoice.balance);
  }

  /* ---- time tracking ---- */
  const laborCost = finance ? periodLaborCost(db, companyId, period, now) : null;
  const timeTracking = [...hours.entries()]
    .map(([userId, item]) => ({
      userId,
      name: item.name,
      hours: item.hours,
      approvedHours: item.approved,
      jobHours: item.jobHours,
      ...(laborCost ? { laborCost: laborCost.get(userId) ?? 0 } : {}),
    }))
    .sort((a, b) => b.hours - a.hours);

  return {
    period: { key: period.key, label: period.label },
    canSeeMoney: finance,
    kpis,
    months,
    byServiceType,
    byTeamMember,
    estimators,
    sources,
    aging,
    timeTracking,
    notes: [
      "Revenue is the invoice (or job value) of jobs completed in the period, the same number as the Profit page.",
      "Win rate = estimates won ÷ estimates assigned in the period. Close rate leaves out estimates still open.",
      "Lead source conversion counts leads, estimates and jobs created in the period, by their lead source. Some estimates start without a lead record (phone or office), so rates are capped at 100%.",
    ],
  };
}

/** Approved labor cost per person for shifts that started in the period. */
function periodLaborCost(db: DB, companyId: string, period: Period, now: Date): Map<string, number> {
  const rows = many<{ id: string; user_id: string; clock_in: string; clock_out: string | null; hourly_rate: number | null; current_rate: number | null }>(
    db,
    `SELECT s.id, s.user_id, s.clock_in, s.clock_out, s.hourly_rate, u.hourly_rate AS current_rate FROM time_shifts s JOIN users u ON u.id = s.user_id WHERE s.company_id = ? AND s.status = 'approved'`,
    companyId,
  ).filter((row) => within(row.clock_in, period));
  const map = new Map<string, number>();
  for (const row of rows) {
    const breaks = many<{ started_at: string; ended_at: string | null; paid: number }>(db, `SELECT started_at, ended_at, paid FROM time_breaks WHERE shift_id = ?`, row.id);
    const end = row.clock_out ? Date.parse(row.clock_out) : now.getTime();
    let ms = end - Date.parse(row.clock_in);
    for (const item of breaks) if (!item.paid) ms -= Math.max(0, (item.ended_at ? Date.parse(item.ended_at) : end) - Date.parse(item.started_at));
    const cost = (Math.max(0, ms) / 3_600_000) * (row.hourly_rate ?? row.current_rate ?? 0);
    map.set(row.user_id, round2((map.get(row.user_id) ?? 0) + cost));
  }
  return map;
}
