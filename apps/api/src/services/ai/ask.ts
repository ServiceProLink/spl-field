import { canDispatch, JOB_STATUS_LABEL, type JobStatus } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../../db";
import { ApiError } from "../errors";
import { askKnowledgePrompt } from "./companyKnowledge";
import { loadCompany, permissionsFor } from "../office";
import { invoiceBalances } from "../payments";
import { canSeeCosts } from "../priceBook";
import { jobFinancials, profitSummary, resolvePeriod, type Period } from "../profit";
import type { AppDeps, SessionUser } from "../types";
import { aiFeaturesAvailable } from "./rep";
import { askMode, serverCapabilities } from "../capabilities";
import { detectSecret, SECRET_LOG_PLACEHOLDER, secretRefusal } from "./askSafety";
import { KNOWLEDGE_TOOLS, knowledgePlan, OWNER_ONLY_MESSAGE, toolAppHelp, toolBusiness, toolEstimates, toolInvoices, toolPayments, toolPipeline, toolPriceBook, toolSetupStatus, toolTeam, toolTimesheets } from "./askKnowledge";
import { feedbackIntent, isFeedbackHelp } from "../feedback";
import { aiProviderStatus, getAiProvider, type AnswerInput, type AnswerOutput, type ToolCallRecord, type ToolSpec } from "./provider";
import { recordAiUsage, withAiUsageLogging } from "./usage";
import { CAP_MESSAGE, capReached, dailyCap, draftLeadReply, estimatePlanBlocks, planEstimate } from "./assist";

/**
 * GB-7 Ask assistant. Plain-English questions answered from app data through read-only tools.
 *
 * - Read-only. Tools only SELECT. Anything that would change data comes back as a suggested
 *   action the person has to tap (and that tap goes through the normal API and its permissions).
 * - Role-based. Crew see only their own jobs and schedule, no prices. Revenue, profit, costs and
 *   expenses are owner/admin only (the "see margins" permission). Enforced here, not by a model.
 */

type Scope = { user: SessionUser; office: boolean; finance: boolean; prices: boolean; contact: boolean };

export type Block =
  | { type: "stats"; title: string; items: { label: string; value: string }[] }
  | { type: "table"; title: string; columns: string[]; rows: string[][]; links?: (string | null)[] }
  | { type: "steps"; title: string; steps: string[]; notes?: string[]; href?: string | null }
  | { type: "draft"; title: string; text: string; href?: string | null; note?: string };

export type SuggestedAction = { id: string; label: string; kind: "navigate" | "api" | "feedback"; href?: string; method?: "POST"; path?: string; body?: Record<string, unknown>; confirm?: string };

const money = (value: number) => `$${Number(value || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function scopeFor(db: DB, user: SessionUser): Scope {
  const row = one<{ permissions_json: string | null }>(db, `SELECT permissions_json FROM users WHERE id = ?`, user.id);
  const permissions = permissionsFor(user.role, row?.permissions_json ?? null);
  return { user, office: canDispatch(user.role), finance: canSeeCosts(db, user), prices: canDispatch(user.role) || permissions.see_prices, contact: permissions.see_contact };
}

function denied(what: string) {
  return { denied: true, message: OWNER_ONLY_MESSAGE(what.toLowerCase()) };
}

function crewJobClause(scope: Scope, alias = "j"): { sql: string; params: string[] } {
  if (scope.office) return { sql: "", params: [] };
  // Same rule as the rest of the app (assertJobAccess): crew see jobs on their own crew.
  const crews = scope.user.crewIds;
  if (!crews.length) return { sql: " AND 0", params: [] };
  return { sql: ` AND ${alias}.crew_id IN (${crews.map(() => "?").join(",")})`, params: [...crews] };
}

function when(iso: string | null, zone: string): string {
  if (!iso) return "Unscheduled";
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone }).format(new Date(iso));
}

/* ---------------- tools (read-only) ---------------- */

export const ASK_TOOLS: ToolSpec[] = [
  { name: "customer_lookup", description: "Find customers by name, phone, email or street. Returns contact, address, past jobs, quotes (estimates), invoices and recent messages.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "open_jobs", description: "Open jobs (not complete) and their status. Optional status filter or a job number like FT-1104.", parameters: { type: "object", properties: { status: { type: "string" }, query: { type: "string" } } } },
  { name: "schedule", description: "Jobs, estimate visits and calendar events in a range.", parameters: { type: "object", properties: { range: { type: "string", enum: ["today", "tomorrow", "this_week", "next_week"] } } } },
  { name: "lead_stats", description: "Lead counts by source and booking rate for a period. Office only.", parameters: { type: "object", properties: { period: { type: "string" } } } },
  { name: "revenue", description: "Revenue earned and cash collected for a period. Owner/admin only.", parameters: { type: "object", properties: { period: { type: "string" } } } },
  { name: "unpaid_invoices", description: "Invoices with a balance due. Office only.", parameters: { type: "object", properties: {} } },
  { name: "profit", description: "Profit = revenue - materials - labor - expenses for a period, with best and worst jobs. Owner/admin only.", parameters: { type: "object", properties: { period: { type: "string" } } } },
  { name: "job_profit", description: "Revenue, cost and profit for one job by number (e.g. FT-1107). Owner/admin only.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "expenses", description: "Expenses by category for a period. Owner/admin only.", parameters: { type: "object", properties: { period: { type: "string" }, category: { type: "string" } } } },
  ...KNOWLEDGE_TOOLS,
];

type ToolContext = { deps: AppDeps; scope: Scope; zone: string };

function toolCustomerLookup(ctx: ToolContext, args: Record<string, unknown>) {
  const { db } = ctx.deps;
  const { scope } = ctx;
  const query = String(args.query ?? "").trim().toLowerCase();
  if (query.length < 2) return { matches: [] };
  const terms = query.split(/\s+/).filter((term) => term.length >= 2).slice(0, 4);
  const digits = query.replace(/\D/g, "");
  const where = terms.map(() => `(lower(c.first_name) LIKE ? OR lower(c.last_name) LIKE ? OR lower(COALESCE(c.email,'')) LIKE ? OR lower(COALESCE(c.address1,'')) LIKE ?)`).join(" AND ");
  const params = terms.flatMap((term) => [`${term}%`, `${term}%`, `%${term}%`, `%${term}%`]);
  const crew = crewJobClause(scope);
  let rows = many<{ id: string; first_name: string; last_name: string; phone: string | null; email: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null }>(
    db,
    `SELECT c.* FROM customers c WHERE c.company_id = ? AND (${where || "0"}${digits.length >= 7 ? ` OR replace(replace(replace(COALESCE(c.phone,''),'+',''),'-',''),' ','') LIKE ?` : ""})
     ${scope.office ? "" : `AND EXISTS (SELECT 1 FROM jobs j WHERE j.customer_id = c.id${crew.sql})`} ORDER BY c.updated_at DESC LIMIT 5`,
    scope.user.companyId,
    ...params,
    ...(digits.length >= 7 ? [`%${digits.slice(-10)}%`] : []),
    ...crew.params,
  );
  if (!rows.length && terms.length > 1) rows = [];
  return {
    matches: rows.map((customer) => {
      const jobs = many<{ id: string; number: string; title: string; status: string; scheduled_start: string | null; monetary_value: number | null }>(
        db,
        `SELECT j.id, j.number, j.title, j.status, j.scheduled_start, j.monetary_value FROM jobs j WHERE j.customer_id = ? AND j.company_id = ?${crew.sql} ORDER BY COALESCE(j.scheduled_start, j.created_at) DESC LIMIT 10`,
        customer.id,
        scope.user.companyId,
        ...crew.params,
      );
      const estimates = scope.office
        ? many<{ id: string; number: string; status: string; pipeline_stage: string | null; scheduled_start: string | null; total: number }>(
            db,
            `SELECT e.id, e.number, e.status, e.pipeline_stage, e.scheduled_start,
               (SELECT COALESCE(SUM(l.unit_price * l.qty), 0) FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id WHERE o.estimate_id = e.id AND o.position = 1) AS total
             FROM estimates e WHERE e.customer_id = ? AND e.company_id = ? ORDER BY e.created_at DESC LIMIT 10`,
            customer.id,
            scope.user.companyId,
          )
        : [];
      const invoices = scope.office ? invoiceBalances(db, scope.user.companyId).filter((invoice) => invoice.customerId === customer.id) : [];
      const jobIds = jobs.map((job) => job.id);
      const messages = [
        ...(jobIds.length
          ? many<{ body: string; direction: string; created_at: string }>(db, `SELECT body, direction, created_at FROM messages WHERE job_id IN (${jobIds.map(() => "?").join(",")}) ORDER BY created_at DESC LIMIT 5`, ...jobIds)
          : []),
        ...(scope.office
          ? many<{ body: string; direction: string; created_at: string }>(
              db,
              `SELECT m.body, m.direction, m.created_at FROM ai_messages m JOIN ai_conversations a ON a.id = m.conversation_id WHERE a.customer_id = ? AND m.author != 'system' ORDER BY m.created_at DESC LIMIT 5`,
              customer.id,
            )
          : []),
      ]
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, 5);
      return {
        id: customer.id,
        name: `${customer.first_name} ${customer.last_name}`.trim(),
        phone: scope.contact ? customer.phone : null,
        email: scope.contact ? customer.email : null,
        address: [customer.address1, customer.city, customer.state, customer.postal_code].filter(Boolean).join(", ") || null,
        jobs: jobs.map((job) => ({ id: job.id, number: job.number, title: job.title, status: JOB_STATUS_LABEL[job.status as JobStatus] ?? job.status, when: when(job.scheduled_start, ctx.zone), value: scope.prices ? job.monetary_value : null })),
        quotes: estimates.map((estimate) => ({ id: estimate.id, number: estimate.number, status: estimate.pipeline_stage || estimate.status, when: estimate.scheduled_start ? when(estimate.scheduled_start, ctx.zone) : null, total: estimate.total })),
        invoices: invoices.map((invoice) => ({ id: invoice.id, number: invoice.number, total: invoice.total, balance: invoice.balance, status: invoice.status })),
        messages: messages.map((message) => ({ direction: message.direction, body: message.body.slice(0, 160), at: message.created_at })),
      };
    }),
  };
}

function toolOpenJobs(ctx: ToolContext, args: Record<string, unknown>) {
  const { scope } = ctx;
  const crew = crewJobClause(scope);
  const number = String(args.query ?? "").match(/\b(?:ft-?)?(\d{4})\b/i);
  const status = String(args.status ?? "").toLowerCase().replace(/\s+/g, "_");
  const rows = many<{ id: string; number: string; title: string; status: string; pipeline_stage: string | null; scheduled_start: string | null; monetary_value: number | null; first_name: string; last_name: string; city: string | null; assignee: string | null }>(
    ctx.deps.db,
    `SELECT j.id, j.number, j.title, j.status, j.pipeline_stage, j.scheduled_start, j.monetary_value, c.first_name, c.last_name, j.city, u.name AS assignee
     FROM jobs j JOIN customers c ON c.id = j.customer_id LEFT JOIN users u ON u.id = j.assignee_user_id
     WHERE j.company_id = ?${number ? " AND j.number LIKE ?" : " AND j.status != 'complete'"}${status && (Object.keys(JOB_STATUS_LABEL) as string[]).includes(status) ? " AND j.status = ?" : ""}${crew.sql}
     ORDER BY COALESCE(j.scheduled_start, '9999') LIMIT 25`,
    scope.user.companyId,
    ...(number ? [`%${number[1]}`] : []),
    ...(status && (Object.keys(JOB_STATUS_LABEL) as string[]).includes(status) ? [status] : []),
    ...crew.params,
  );
  return {
    jobs: rows.map((job) => ({
      id: job.id,
      number: job.number,
      title: job.title,
      customer: `${job.first_name} ${job.last_name}`.trim(),
      city: job.city,
      status: JOB_STATUS_LABEL[job.status as JobStatus] ?? job.status,
      stage: job.pipeline_stage,
      when: when(job.scheduled_start, ctx.zone),
      assignee: job.assignee,
      value: scope.prices ? job.monetary_value : null,
    })),
  };
}

function toolSchedule(ctx: ToolContext, args: Record<string, unknown>) {
  const { scope } = ctx;
  const range = ["today", "tomorrow", "this_week", "next_week"].includes(String(args.range)) ? String(args.range) : "today";
  const period = resolvePeriod(ctx.deps.db, scope.user.companyId, range, ctx.deps.now());
  const crew = crewJobClause(scope);
  const jobs = many<{ id: string; number: string; title: string; status: string; scheduled_start: string; first_name: string; last_name: string; city: string | null; assignee: string | null }>(
    ctx.deps.db,
    `SELECT j.id, j.number, j.title, j.status, j.scheduled_start, c.first_name, c.last_name, j.city, u.name AS assignee
     FROM jobs j JOIN customers c ON c.id = j.customer_id LEFT JOIN users u ON u.id = j.assignee_user_id
     WHERE j.company_id = ? AND j.scheduled_start >= ? AND j.scheduled_start < ?${crew.sql} ORDER BY j.scheduled_start`,
    scope.user.companyId,
    period.from ?? "",
    period.to ?? "",
    ...crew.params,
  );
  const estimates = scope.office
    ? many<{ id: string; number: string; scheduled_start: string; first_name: string; last_name: string; city: string | null; assignee: string | null }>(
        ctx.deps.db,
        `SELECT e.id, e.number, e.scheduled_start, c.first_name, c.last_name, c.city, u.name AS assignee FROM estimates e JOIN customers c ON c.id = e.customer_id LEFT JOIN users u ON u.id = e.assignee_user_id
         WHERE e.company_id = ? AND e.scheduled_start >= ? AND e.scheduled_start < ? ORDER BY e.scheduled_start`,
        scope.user.companyId,
        period.from ?? "",
        period.to ?? "",
      )
    : [];
  const events = many<{ id: string; name: string; starts_at: string; location: string | null; assignee: string | null }>(
    ctx.deps.db,
    `SELECT e.id, e.name, e.starts_at, e.location, u.name AS assignee FROM calendar_events e LEFT JOIN users u ON u.id = e.assignee_user_id
     WHERE e.company_id = ? AND e.starts_at >= ? AND e.starts_at < ?${scope.office ? "" : " AND (e.assignee_user_id = ? OR e.assignee_user_id IS NULL)"} ORDER BY e.starts_at`,
    scope.user.companyId,
    period.from ?? "",
    period.to ?? "",
    ...(scope.office ? [] : [scope.user.id]),
  );
  const items = [
    ...jobs.map((job) => ({ kind: "Job", id: job.id, ref: job.number, at: job.scheduled_start, what: `${job.title} · ${job.first_name} ${job.last_name}`.trim(), where: job.city, who: job.assignee, status: JOB_STATUS_LABEL[job.status as JobStatus] ?? job.status, href: `/jobs/${job.id}` })),
    ...estimates.map((estimate) => ({ kind: "Estimate", id: estimate.id, ref: estimate.number, at: estimate.scheduled_start, what: `Estimate visit · ${estimate.first_name} ${estimate.last_name}`.trim(), where: estimate.city, who: estimate.assignee, status: "Scheduled", href: `/estimates/${estimate.id}` })),
    ...events.map((event) => ({ kind: "Event", id: event.id, ref: "", at: event.starts_at, what: event.name, where: event.location, who: event.assignee, status: "", href: "/schedule" })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return { range: period.label, items: items.map((item) => ({ ...item, when: when(item.at, ctx.zone) })) };
}

function toolLeadStats(ctx: ToolContext, args: Record<string, unknown>) {
  if (!ctx.scope.office) return { denied: true, message: "Lead numbers are for the office." };
  const period = resolvePeriod(ctx.deps.db, ctx.scope.user.companyId, String(args.period ?? "this_month"), ctx.deps.now());
  const leads = many<{ id: string; status: string; source: string | null; created_at: string; customer_id: string | null }>(ctx.deps.db, `SELECT id, status, source, created_at, customer_id FROM leads WHERE company_id = ?`, ctx.scope.user.companyId).filter(
    (lead) => (!period.from || lead.created_at >= period.from) && (!period.to || lead.created_at < period.to),
  );
  const booked = leads.filter(
    (lead) =>
      lead.status === "Won" ||
      Boolean(lead.customer_id && one(ctx.deps.db, `SELECT id FROM estimates WHERE customer_id = ? AND scheduled_start IS NOT NULL AND created_at >= ? LIMIT 1`, lead.customer_id, lead.created_at)),
  );
  const bySource = new Map<string, { leads: number; booked: number }>();
  for (const lead of leads) {
    const key = lead.source || "Unknown";
    const entry = bySource.get(key) ?? { leads: 0, booked: 0 };
    entry.leads += 1;
    if (booked.includes(lead)) entry.booked += 1;
    bySource.set(key, entry);
  }
  const ai = aiFeaturesAvailable()
    ? many<{ status: string; created_at: string; first_response_ms: number | null }>(ctx.deps.db, `SELECT status, created_at, first_response_ms FROM ai_conversations WHERE company_id = ?`, ctx.scope.user.companyId).filter(
        (row) => (!period.from || row.created_at >= period.from) && (!period.to || row.created_at < period.to),
      )
    : [];
  return {
    period: period.label,
    leads: leads.length,
    booked: booked.length,
    bookingRate: leads.length ? Math.round((booked.length / leads.length) * 1000) / 10 : null,
    lost: leads.filter((lead) => lead.status === "Lost").length,
    open: leads.filter((lead) => !["Won", "Lost"].includes(lead.status)).length,
    bySource: [...bySource.entries()].map(([source, value]) => ({ source, ...value })).sort((a, b) => b.leads - a.leads),
    aiRep: ai.length ? { conversations: ai.length, booked: ai.filter((row) => row.status === "booked").length, handedOff: ai.filter((row) => row.status === "handed_off" || row.status === "taken_over").length } : null,
  };
}

function periodArg(ctx: ToolContext, args: Record<string, unknown>, fallback = "this_month"): Period {
  return resolvePeriod(ctx.deps.db, ctx.scope.user.companyId, String(args.period ?? fallback), ctx.deps.now());
}

function toolRevenue(ctx: ToolContext, args: Record<string, unknown>) {
  if (!ctx.scope.finance) return denied("Revenue");
  const summary = profitSummary(ctx.deps.db, ctx.scope.user.companyId, periodArg(ctx, args));
  return { period: summary.period.label, revenue: summary.revenue, jobsCompleted: summary.jobsCompleted, collected: summary.collected, unpaidBalance: summary.unpaidBalance };
}

function toolUnpaid(ctx: ToolContext) {
  if (!ctx.scope.office) return { denied: true, message: "Invoices are for the office." };
  const unpaid = invoiceBalances(ctx.deps.db, ctx.scope.user.companyId).filter((invoice) => invoice.balance > 0);
  return {
    count: unpaid.length,
    balance: Math.round(unpaid.reduce((sum, invoice) => sum + invoice.balance, 0) * 100) / 100,
    invoices: unpaid.map((invoice) => ({ id: invoice.id, number: invoice.number, customer: invoice.customerName, total: invoice.total, balance: invoice.balance, status: invoice.status, dueDate: invoice.dueDate, sent: Boolean(invoice.sentAt) })),
  };
}

function toolProfit(ctx: ToolContext, args: Record<string, unknown>) {
  if (!ctx.scope.finance) return denied("Profit");
  const summary = profitSummary(ctx.deps.db, ctx.scope.user.companyId, periodArg(ctx, args));
  const ranked = [...summary.jobs].sort((a, b) => b.profit - a.profit);
  return {
    period: summary.period.label,
    revenue: summary.revenue,
    materials: summary.materials,
    labor: summary.labor,
    jobExpenses: summary.jobExpenses,
    overhead: summary.overhead,
    profit: summary.profit,
    margin: summary.margin,
    jobsCompleted: summary.jobsCompleted,
    best: ranked.slice(0, 3).map((job) => ({ id: job.jobId, number: job.number, customer: job.customerName, revenue: job.revenue, profit: job.profit, margin: job.margin })),
    worst: ranked.slice(-3).reverse().map((job) => ({ id: job.jobId, number: job.number, customer: job.customerName, revenue: job.revenue, profit: job.profit, margin: job.margin })),
  };
}

function toolJobProfit(ctx: ToolContext, args: Record<string, unknown>) {
  if (!ctx.scope.finance) return denied("Job profit");
  const number = String(args.query ?? "").match(/\b(?:ft-?)?(\d{4})\b/i)?.[1];
  const job = jobFinancials(ctx.deps.db, ctx.scope.user.companyId).find((item) => number && item.number.endsWith(number));
  return job ? { job } : { job: null };
}

function toolExpenses(ctx: ToolContext, args: Record<string, unknown>) {
  if (!ctx.scope.finance) return denied("Expense totals");
  const summary = profitSummary(ctx.deps.db, ctx.scope.user.companyId, periodArg(ctx, args));
  const category = args.category ? String(args.category).toLowerCase() : null;
  const rows = summary.expensesByCategory.filter((row) => !category || row.category.toLowerCase().includes(category));
  return { period: summary.period.label, total: Math.round(rows.reduce((sum, row) => sum + row.amount, 0) * 100) / 100, byCategory: rows };
}

async function callTool(ctx: ToolContext, name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case "customer_lookup":
      return toolCustomerLookup(ctx, args);
    case "open_jobs":
      return toolOpenJobs(ctx, args);
    case "schedule":
      return toolSchedule(ctx, args);
    case "lead_stats":
      return toolLeadStats(ctx, args);
    case "revenue":
      return toolRevenue(ctx, args);
    case "unpaid_invoices":
      return toolUnpaid(ctx);
    case "profit":
      return toolProfit(ctx, args);
    case "job_profit":
      return toolJobProfit(ctx, args);
    case "expenses":
      return toolExpenses(ctx, args);
    case "app_help":
      return toolAppHelp(ctx, args);
    case "setup_status":
      return toolSetupStatus(ctx);
    case "estimates":
      return toolEstimates(ctx, args);
    case "pipeline_summary":
      return toolPipeline(ctx);
    case "invoices":
      return toolInvoices(ctx, args);
    case "payments":
      return toolPayments(ctx, args);
    case "team":
      return toolTeam(ctx);
    case "timesheets":
      return toolTimesheets(ctx, args);
    case "price_book":
      return toolPriceBook(ctx, args);
    case "business_settings":
      return toolBusiness(ctx);
    default:
      return { error: `Unknown tool ${name}.` };
  }
}

/* ---------------- built-in (demo) understanding ---------------- */

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export function periodFromText(text: string, now: Date, fallback = "this_month"): string {
  const lower = text.toLowerCase();
  if (/\b(all time|overall|ever|lifetime|total to date|so far)\b/.test(lower)) return "all";
  if (/\btoday\b/.test(lower)) return "today";
  if (/\byesterday\b/.test(lower)) return "yesterday";
  if (/\btomorrow\b/.test(lower)) return "tomorrow";
  if (/\bnext week\b/.test(lower)) return "next_week";
  if (/\blast week\b/.test(lower)) return "last_week";
  if (/\bthis week\b|\bweek\b/.test(lower)) return "this_week";
  if (/\blast month\b/.test(lower)) return "last_month";
  if (/\bthis month\b|\bmonth\b|\bmtd\b/.test(lower)) return "this_month";
  if (/\blast year\b/.test(lower)) return "last_year";
  if (/\bthis year\b|\bytd\b|\byear\b/.test(lower)) return "this_year";
  if (/\blast 30\b|\bpast 30\b/.test(lower)) return "last_30";
  const month = MONTH_NAMES.findIndex((name) => new RegExp(`\\b${name}\\b|\\b${name.slice(0, 3)}\\b`).test(lower));
  if (month >= 0) {
    const year = now.getUTCFullYear() - (month > now.getUTCMonth() ? 1 : 0);
    return `${year}-${String(month + 1).padStart(2, "0")}`;
  }
  return fallback;
}

type Plan = { name: string; args: Record<string, unknown> }[];

/** Help-only Ask (no company data): answer how-to and setup questions, and send everything else to app_help too. */
function helpOnlyPlan(question: string, full: Plan): Plan {
  const allowed = full.filter((step) => ["app_help", "setup_status"].includes(step.name));
  return allowed.length ? allowed : [{ name: "app_help", args: { query: question } }];
}

function planFor(db: DB, companyId: string, question: string, now: Date): Plan {
  const q = question.toLowerCase();
  if (isFeedbackHelp(question)) return [{ name: "app_help", args: { query: "how do I send feedback" } }];
  const knowledge = knowledgePlan(question);
  if (knowledge?.[0]?.name === "app_help") return knowledge;
  const plan: Plan = [...(knowledge ?? [])];
  const jobNumber = q.match(/\bft-?\d{4}\b/);
  if (/profit|margin|net\b|make money|made money|how much did we make|bottom line/.test(q)) {
    plan.push(jobNumber ? { name: "job_profit", args: { query: jobNumber[0] } } : { name: "profit", args: { period: periodFromText(q, now) } });
  }
  if (/expense|spent|spend|costs?\b/.test(q) && !plan.length) {
    const category = ["materials", "fuel", "insurance", "marketing", "tools", "equipment", "subcontractor", "vehicle", "software", "meals", "office", "permits"].find((word) => q.includes(word.replace(/s$/, "")));
    plan.push({ name: "expenses", args: { period: periodFromText(q, now), ...(category ? { category } : {}) } });
  }
  if (/revenue|sales|\bsell\b|\bsold\b|income|earned|brought in|collected|gross/.test(q)) plan.push({ name: "revenue", args: { period: periodFromText(q, now) } });
  if (/unpaid|owe|owes|outstanding|overdue|balance due|receivable|not paid|haven.?t paid/.test(q)) plan.push({ name: "unpaid_invoices", args: {} });
  if (/lead(?! source)|booking rate|conversion|close rate|book(ed)? rate/.test(q)) plan.push({ name: "lead_stats", args: { period: periodFromText(q, now, "this_month") } });
  if (/schedule|on deck|calendar|agenda|what.?s (on|happening)|who.?s (working|out)|appointments?|booked today|my day/.test(q) || (/\b(today|tomorrow|this week|next week)\b/.test(q) && !plan.length)) {
    const period = periodFromText(q, now, "today");
    plan.push({ name: "schedule", args: { range: ["today", "tomorrow", "this_week", "next_week"].includes(period) ? period : "today" } });
  }
  if (!plan.length && (jobNumber || /open jobs?|job status|status of|in progress|which jobs|jobs (are|that)|active jobs|my jobs|unfinished/.test(q))) {
    const status = /in progress/.test(q) ? "in_progress" : /en route|on (my|the) way/.test(q) ? "en_route" : /needs attention/.test(q) ? "needs_attention" : undefined;
    plan.push({ name: "open_jobs", args: { query: jobNumber?.[0], status } });
  }
  const lookup = q.match(/(?:look ?up|find|who is|tell me about|info on|details for|contact for|history for|pull up|show me)\s+(?:customer\s+)?([a-z][a-z' .-]{1,40})/);
  if (lookup) plan.push({ name: "customer_lookup", args: { query: lookup[1].replace(/['’]s\b.*$/, "").replace(/\b(address|phone|number|email|jobs?|quotes?|history|messages?)\b.*$/, "").trim() } });
  if (!plan.length) {
    const words = q.replace(/['’]s\b/g, "").split(/[^a-z]+/).filter((word) => word.length >= 3);
    const names = new Set(many<{ name: string }>(db, `SELECT lower(first_name) AS name FROM customers WHERE company_id = ? UNION SELECT lower(last_name) FROM customers WHERE company_id = ?`, companyId, companyId).map((row) => row.name));
    const hit = words.filter((word) => names.has(word));
    if (hit.length) plan.push({ name: "customer_lookup", args: { query: hit.slice(0, 2).join(" ") } });
  }
  return plan;
}

function compose(calls: ToolCallRecord[], scope: Scope, ctx: { zone: string }): { text: string; blocks: Block[]; actions: SuggestedAction[] } {
  const parts: string[] = [];
  const blocks: Block[] = [];
  const actions: SuggestedAction[] = [];
  for (const call of calls) {
    const result = call.result as Record<string, any>;
    if (result?.denied) {
      parts.push(result.message);
      continue;
    }
    switch (call.name) {
      case "app_help": {
        if (!result.found) {
          const closest = (result.closest as string[] | undefined) ?? [];
          parts.push(result.notInApp ?? `I couldn't find that in the ServiceProLink help guide, so I don't think the app does that today. I'd rather not guess.${closest.length ? ` Closest topics I can walk you through: ${closest.join("; ")}.` : ""} Try asking a different way${askMode() === "full" ? ", or send it as a suggestion (start your message with \"Suggestion:\") and the owner will see it" : ""}.`);
          break;
        }
        if (result.tour) {
          const areas = result.tour.areas as string[];
          const off = result.tour.notTurnedOnYet as string[];
          parts.push(`Here's what ServiceProLink can do on this version, by area. Ask me 'how do I ...' about any of it and I'll give you the exact buttons.${off.length ? ` Not turned on yet: ${off.join("; ")}.` : ""}`);
          blocks.push({ type: "steps", title: "ServiceProLink at a glance", steps: areas, notes: off.length ? [`Not turned on yet: ${off.join("; ")}.`] : [], href: "/onboarding" });
          break;
        }
        const [top, ...rest] = result.articles as any[];
        if (top.restricted) {
          parts.push(`${top.title} is only available to the ${top.audience === "platform" ? "SPL platform admin" : top.audience === "owner" ? "owner" : "office"}, so you won't see it with your login. Ask the owner if you need it.`);
          break;
        }
        if (!top.available) {
          parts.push(`That's not turned on yet. ${top.notTurnedOn}${top.whenOn ? ` Once it is: ${top.whenOn}` : ""} I'll only walk you through buttons you can actually see, so there are no steps for it right now.`);
          break;
        }
        const related = rest.filter((article) => !article.restricted && article.available && article.score >= Math.max(8, top.score * 0.6)).slice(0, 2);
        parts.push(`Here's how (${top.title}):`);
        blocks.push({ type: "steps", title: top.title, steps: top.steps, notes: [...(top.notes ?? []), ...(related.length ? [`Related: ${related.map((article) => article.title).join(" · ")}`] : [])], href: top.href });
        if (["send-feedback", "ask", "feedback-inbox"].includes(top.id)) actions.push({ id: "open-feedback", label: "Send feedback", kind: "feedback" });
        if (top.href !== "/ask") actions.push({ id: `help-${top.id}`, label: `Go to ${top.area ?? top.title}`.slice(0, 60), kind: "navigate", href: top.href });
        break;
      }
      case "setup_status": {
        const steps = result.steps as { label: string; state: string; optional: boolean }[];
        parts.push(result.allDone ? "Your setup checklist is finished." : `${result.doneCount} of ${result.total} setup steps are done.${result.next ? ` Next: ${result.next}.` : ""}`);
        blocks.push({ type: "stats", title: "Setup progress", items: steps.map((step) => ({ label: step.label, value: step.state === "done" ? "Done" : step.state === "skipped" ? "Skipped for now" : step.optional ? "Optional" : "Not done" })) });
        actions.push({ id: "open-setup", label: "Open Setup checklist", kind: "navigate", href: "/onboarding" });
        break;
      }
      case "estimates": {
        const rows = result.estimates as any[];
        parts.push(rows.length ? `${rows.length} estimate${rows.length === 1 ? "" : "s"}${call.args.stage ? ` in ${String(call.args.stage)}` : ""}.` : "No estimates match that.");
        if (rows.length === 1) parts.push(`${rows[0].number} for ${rows[0].customer}: ${rows[0].stage ?? rows[0].status}${scope.prices ? `, ${money(rows[0].total)}` : ""}${rows[0].jobNumber ? `, won job ${rows[0].jobNumber}` : ""}.`);
        if (rows.length)
          blocks.push({
            type: "table",
            title: "Estimates",
            columns: scope.prices ? ["Estimate", "Customer", "Stage", "Total"] : ["Estimate", "Customer", "Stage"],
            rows: rows.map((row) => [row.jobNumber ? `${row.number} → ${row.jobNumber}` : row.number, row.customer, row.stage ?? row.status, ...(scope.prices ? [money(row.total)] : [])]),
            links: rows.map((row) => `/estimates/${row.id}`),
          });
        if (rows.length === 1) actions.push({ id: "open-estimate", label: `Open ${rows[0].number}`, kind: "navigate", href: `/estimates/${rows[0].id}` });
        break;
      }
      case "pipeline_summary": {
        const est = result.estimates as any[];
        parts.push(`Pipeline: ${est.reduce((sum, row) => sum + row.count, 0)} estimates, ${(result.leads as any[]).reduce((sum, row) => sum + row.count, 0)} leads, ${(result.jobs as any[]).reduce((sum, row) => sum + row.count, 0)} jobs.`);
        if (est.length) blocks.push({ type: "table", title: "Estimates by stage", columns: ["Stage", "Count", "Value"], rows: est.map((row) => [row.stage, String(row.count), money(row.total)]) });
        if ((result.leads as any[]).length) blocks.push({ type: "table", title: "Leads by stage", columns: ["Stage", "Count"], rows: (result.leads as any[]).map((row) => [row.stage, String(row.count)]) });
        actions.push({ id: "open-pipeline", label: "Open pipeline", kind: "navigate", href: "/pipeline" });
        break;
      }
      case "invoices": {
        const rows = result.invoices as any[];
        parts.push(rows.length === 1 ? `${rows[0].number} for ${rows[0].customer}: ${money(rows[0].total)}, paid ${money(rows[0].paid)}, balance ${money(rows[0].balance)} (${rows[0].status}).` : rows.length ? `${rows.length} invoices match.` : "No invoices match that.");
        if (rows.length > 1) blocks.push({ type: "table", title: "Invoices", columns: ["Invoice", "Customer", "Total", "Balance"], rows: rows.map((row) => [row.number, row.customer, money(row.total), money(row.balance)]), links: rows.map((row) => `/invoices/${row.id}`) });
        if (rows.length === 1) actions.push({ id: "open-invoice", label: `Open ${rows[0].number}`, kind: "navigate", href: `/invoices/${rows[0].id}` });
        break;
      }
      case "payments": {
        parts.push(`${result.period}: ${result.count} payment${result.count === 1 ? "" : "s"} received, ${money(result.total)} total.`);
        if ((result.payments as any[]).length) blocks.push({ type: "table", title: `Payments · ${result.period}`, columns: ["Date", "Payer", "Method", "Amount"], rows: (result.payments as any[]).map((row) => [when(row.at, ctx.zone), row.payer ?? "", `${row.method}${row.test ? " (test)" : ""}`, money(row.amount)]) });
        actions.push({ id: "open-invoices", label: "Open invoices", kind: "navigate", href: "/invoices" });
        break;
      }
      case "team": {
        const rows = result.members as any[];
        const active = rows.filter((row) => row.active).length;
        parts.push(`${active} active team member${active === 1 ? "" : "s"}.`);
        blocks.push({ type: "table", title: "Team", columns: ["Name", "Role", "Active"], rows: rows.map((row) => [row.name, row.role, row.active ? "Yes" : "No"]) });
        actions.push({ id: "open-team", label: "Open team", kind: "navigate", href: "/team" });
        break;
      }
      case "timesheets": {
        const rows = result.people as any[];
        parts.push(rows.length ? `${result.period}: ${result.totalHours} hours across ${rows.length} ${rows.length === 1 ? "person" : "people"}.` : `No time clocked ${String(result.period).toLowerCase()}.`);
        if (rows.length)
          blocks.push({
            type: "table",
            title: `Hours · ${result.period}`,
            columns: scope.finance ? ["Name", "Hours", "Approved", "Rate", "Labor"] : ["Name", "Hours", "Approved"],
            rows: rows.map((row) => [row.name, String(row.hours), String(row.approved), ...(scope.finance ? [row.hourlyRate != null ? money(row.hourlyRate) : "—", row.laborCost != null ? money(row.laborCost) : "—"] : [])]),
          });
        actions.push({ id: "open-timesheets", label: "Open timesheets", kind: "navigate", href: "/timesheets" });
        break;
      }
      case "price_book": {
        const rows = result.items as any[];
        parts.push(rows.length ? `${rows.length} price book item${rows.length === 1 ? "" : "s"}.` : "No price book items match that.");
        if (rows.length) blocks.push({ type: "table", title: "Price book", columns: scope.finance ? ["Item", "Unit", "Price", "Unit cost"] : ["Item", "Unit", "Price"], rows: rows.map((row) => [row.name, row.unit ?? "", money(row.price), ...(scope.finance ? [money(row.unitCost)] : [])]) });
        actions.push({ id: "open-price-book", label: "Open price book", kind: "navigate", href: "/price-book" });
        break;
      }
      case "business_settings": {
        parts.push(`${result.name}${result.phone ? ` · ${result.phone}` : ""}${result.address ? ` · ${result.address}` : ""} · timezone ${result.timezone}.`);
        const days = Object.entries((result.businessHours ?? {}) as Record<string, any>).map(([day, value]) => `${day.slice(0, 3)} ${value && typeof value === "object" ? (value.closed || value.open === false ? "closed" : `${value.start ?? value.open ?? ""}–${value.end ?? value.close ?? ""}`) : String(value)}`).join(", ");
        const items = [
          ...(days ? [{ label: "Business hours", value: days }] : []),
          ...(result.email ? [{ label: "Email", value: result.email }] : []),
          ...(result.website ? [{ label: "Website", value: result.website }] : []),
          ...(result.aiRep ? [{ label: "AI rep", value: `${result.aiRep.on ? "On" : "Off"} · ${result.aiRep.replies}` }, { label: "Review requests", value: result.aiRep.reviewRequests ? "On" : "Off" }, { label: "Payments", value: result.paymentMode }] : []),
          ...(result.leadSources?.length ? [{ label: "Lead sources", value: (result.leadSources as string[]).join(", ") }] : []),
        ];
        if (items.length) blocks.push({ type: "stats", title: "Business settings", items });
        actions.push({ id: "open-settings", label: "Open settings", kind: "navigate", href: "/settings" });
        break;
      }
      case "customer_lookup": {
        const matches = (result.matches ?? []) as any[];
        if (!matches.length) {
          parts.push(`I couldn't find a customer matching "${call.args.query}".`);
          break;
        }
        const top = matches[0];
        const others = matches.length > 1 ? ` I also found ${matches.slice(1).map((item: any) => item.name).join(", ")}.` : "";
        parts.push(`${top.name}${top.address ? `, ${top.address}` : ""}.${top.phone ? ` Phone ${top.phone}.` : ""}${top.email ? ` Email ${top.email}.` : ""} ${top.jobs.length} job${top.jobs.length === 1 ? "" : "s"}${scope.office ? `, ${top.quotes.length} quote${top.quotes.length === 1 ? "" : "s"}, ${top.invoices.length} invoice${top.invoices.length === 1 ? "" : "s"}` : ""}.${others}`);
        if (top.jobs.length) blocks.push({ type: "table", title: `${top.name}: jobs`, columns: scope.prices ? ["Job", "What", "Status", "When", "Value"] : ["Job", "What", "Status", "When"], rows: top.jobs.map((job: any) => [job.number, job.title, job.status, job.when, ...(scope.prices ? [job.value === null ? "" : money(job.value)] : [])]), links: top.jobs.map((job: any) => `/jobs/${job.id}`) });
        if (top.quotes.length) blocks.push({ type: "table", title: `${top.name}: quotes`, columns: ["Estimate", "Status", "Visit", "Total"], rows: top.quotes.map((quote: any) => [quote.number, quote.status, quote.when ?? "", money(quote.total)]), links: top.quotes.map((quote: any) => `/estimates/${quote.id}`) });
        if (top.invoices.length) blocks.push({ type: "table", title: `${top.name}: invoices`, columns: ["Invoice", "Total", "Balance", "Status"], rows: top.invoices.map((invoice: any) => [invoice.number, money(invoice.total), money(invoice.balance), invoice.status]), links: top.invoices.map((invoice: any) => `/invoices/${invoice.id}`) });
        if (top.messages.length) blocks.push({ type: "table", title: `${top.name}: recent messages`, columns: ["When", "Dir", "Message"], rows: top.messages.map((message: any) => [message.at.slice(0, 10), message.direction, message.body]) });
        if (top.jobs[0]) actions.push({ id: `open-job-${top.jobs[0].id}`, label: `Open job ${top.jobs[0].number}`, kind: "navigate", href: `/jobs/${top.jobs[0].id}` });
        if (scope.office) actions.push({ id: `open-customer-${top.id}`, label: `Open ${top.name}`, kind: "navigate", href: `/customers/${top.id}` });
        break;
      }
      case "open_jobs": {
        const jobs = (result.jobs ?? []) as any[];
        if (!jobs.length) {
          parts.push(call.args.query ? `No job matches ${call.args.query}.` : scope.office ? "No open jobs right now." : "You have no open jobs.");
          break;
        }
        if (call.args.query && jobs.length === 1) {
          const job = jobs[0];
          parts.push(`${job.number} (${job.title}) for ${job.customer} is ${job.status}${job.stage && job.stage.toLowerCase() !== String(job.status).toLowerCase() ? ` · ${job.stage}` : ""}. ${job.when}${job.assignee ? ` with ${job.assignee}` : ""}.`);
        } else {
          const counts = new Map<string, number>();
          for (const job of jobs) counts.set(job.status, (counts.get(job.status) ?? 0) + 1);
          parts.push(`${scope.office ? "" : "You have "}${jobs.length} open job${jobs.length === 1 ? "" : "s"}: ${[...counts.entries()].map(([status, count]) => `${count} ${status.toLowerCase()}`).join(", ")}.`);
        }
        blocks.push({ type: "table", title: "Open jobs", columns: ["Job", "Customer", "Status", "When", "Assignee"], rows: jobs.map((job) => [job.number, job.customer, job.status, job.when, job.assignee ?? ""]), links: jobs.map((job) => `/jobs/${job.id}`) });
        break;
      }
      case "schedule": {
        const items = (result.items ?? []) as any[];
        parts.push(items.length ? `${result.range}: ${items.filter((item) => item.kind === "Job").length} job${items.filter((item) => item.kind === "Job").length === 1 ? "" : "s"}, ${items.filter((item) => item.kind === "Estimate").length} estimate visit${items.filter((item) => item.kind === "Estimate").length === 1 ? "" : "s"}, ${items.filter((item) => item.kind === "Event").length} other.` : `Nothing on the schedule ${String(result.range).toLowerCase()}.`);
        if (items.length) blocks.push({ type: "table", title: `Schedule · ${result.range}`, columns: ["When", "Type", "What", "Where", "Who"], rows: items.map((item) => [item.when, `${item.kind}${item.ref ? ` ${item.ref}` : ""}`, item.what, item.where ?? "", item.who ?? ""]), links: items.map((item) => item.href) });
        actions.push({ id: "open-schedule", label: "Open the schedule", kind: "navigate", href: "/schedule" });
        break;
      }
      case "lead_stats": {
        parts.push(`${result.period}: ${result.leads} lead${result.leads === 1 ? "" : "s"}, ${result.booked} booked${result.bookingRate === null ? "" : ` (${result.bookingRate}% booking rate)`}. ${result.open} still open, ${result.lost} lost.${result.aiRep ? ` The AI rep handled ${result.aiRep.conversations} and booked ${result.aiRep.booked}.` : ""}`);
        blocks.push({ type: "table", title: `Leads by source · ${result.period}`, columns: ["Source", "Leads", "Booked", "Rate"], rows: (result.bySource as any[]).map((row) => [row.source, String(row.leads), String(row.booked), row.leads ? `${Math.round((row.booked / row.leads) * 100)}%` : ""]) });
        actions.push({ id: "open-leads", label: "Open leads", kind: "navigate", href: "/leads" });
        break;
      }
      case "revenue":
        parts.push(`${result.period}: ${money(result.revenue)} earned on ${result.jobsCompleted} completed job${result.jobsCompleted === 1 ? "" : "s"}. ${money(result.collected)} collected. ${money(result.unpaidBalance)} still unpaid across all invoices.`);
        blocks.push({ type: "stats", title: `Revenue · ${result.period}`, items: [{ label: "Earned", value: money(result.revenue) }, { label: "Collected", value: money(result.collected) }, { label: "Unpaid (all)", value: money(result.unpaidBalance) }] });
        break;
      case "unpaid_invoices": {
        const invoices = (result.invoices ?? []) as any[];
        parts.push(invoices.length ? `${invoices.length} invoice${invoices.length === 1 ? "" : "s"} unpaid, ${money(result.balance)} total due.` : "Every invoice is paid.");
        if (invoices.length) blocks.push({ type: "table", title: "Unpaid invoices", columns: ["Invoice", "Customer", "Total", "Balance", "Due"], rows: invoices.map((invoice) => [invoice.number, invoice.customer, money(invoice.total), money(invoice.balance), invoice.dueDate ?? ""]), links: invoices.map((invoice) => `/invoices/${invoice.id}`) });
        for (const invoice of invoices.slice(0, 3)) {
          actions.push({ id: `remind-${invoice.id}`, label: `Send ${invoice.number} pay link again`, kind: "api", method: "POST", path: `/invoices/${invoice.id}/send`, body: {}, confirm: `Queue a pay-link reminder for ${invoice.number} (${invoice.customer}, ${money(invoice.balance)} due)? It goes to the outbox; outbound is off, so nothing is sent.` });
        }
        break;
      }
      case "profit":
        parts.push(`${result.period}: ${money(result.profit)} profit on ${money(result.revenue)} revenue${result.margin === null ? "" : ` (${result.margin}% margin)`}. Materials ${money(result.materials)}, labor ${money(result.labor)}, job expenses ${money(result.jobExpenses)}, overhead ${money(result.overhead)}.`);
        blocks.push({ type: "stats", title: `Profit · ${result.period}`, items: [{ label: "Revenue", value: money(result.revenue) }, { label: "Materials", value: money(result.materials) }, { label: "Labor", value: money(result.labor) }, { label: "Expenses", value: money(result.jobExpenses + result.overhead) }, { label: "Profit", value: money(result.profit) }, { label: "Margin", value: result.margin === null ? "-" : `${result.margin}%` }] });
        if ((result.best as any[]).length) blocks.push({ type: "table", title: "Most profitable jobs", columns: ["Job", "Customer", "Revenue", "Profit", "Margin"], rows: (result.best as any[]).map((job) => [job.number, job.customer, money(job.revenue), money(job.profit), job.margin === null ? "" : `${job.margin}%`]), links: (result.best as any[]).map((job) => `/jobs/${job.id}`) });
        actions.push({ id: "open-profit", label: "Open profit report", kind: "navigate", href: "/profit" });
        break;
      case "job_profit": {
        const job = result.job as any;
        if (!job) {
          parts.push("I couldn't find that job.");
          break;
        }
        parts.push(`${job.number} for ${job.customerName}: ${money(job.revenue)} revenue (${job.revenueSource}), ${money(job.totalCost)} cost, ${money(job.profit)} profit${job.margin === null ? "" : ` (${job.margin}%)`}.`);
        blocks.push({ type: "stats", title: `Job ${job.number}`, items: [{ label: "Revenue", value: money(job.revenue) }, { label: "Materials", value: money(job.materials) }, { label: "Labor", value: money(job.labor) }, { label: "Other", value: money(job.otherCosts) }, { label: "Profit", value: money(job.profit) }] });
        actions.push({ id: `open-job-${job.jobId}`, label: `Open job ${job.number}`, kind: "navigate", href: `/jobs/${job.jobId}` });
        break;
      }
      case "expenses":
        parts.push(`${result.period}: ${money(result.total)} in ${call.args.category ? `${String(call.args.category)} ` : ""}expenses${(result.byCategory as any[])[0] ? `, most on ${(result.byCategory as any[])[0].category.toLowerCase()} (${money((result.byCategory as any[])[0].amount)})` : ""}.`);
        if ((result.byCategory as any[]).length) blocks.push({ type: "table", title: `Expenses · ${result.period}`, columns: ["Category", "Amount"], rows: (result.byCategory as any[]).map((row) => [row.category, money(row.amount)]) });
        actions.push({ id: "open-expenses", label: "Open expenses", kind: "navigate", href: "/expenses" });
        break;
    }
  }
  return { text: parts.join("\n\n"), blocks, actions };
}

const HELP = (scope: Scope) =>
  [
    "I can answer questions like:",
    "• How do I mark an estimate as won? / How do I clock in? (how-to steps for any screen)",
    "• Look up Morgan Sample",
    "• What's on the schedule today? / this week?",
    "• Which jobs are open? / Status of FT-1104",
    ...(scope.office ? ["• Status of EST-1101 / What's in the pipeline?", "• How many leads this month and what's our booking rate?", "• Who has unpaid invoices? / Payments this week", "• Hours worked this week / Who is on the team?"] : []),
    ...(scope.finance ? ["• What was revenue last month?", "• What's our profit this month? / Profit on FT-1107", "• What did we spend on materials this year?"] : []),
    "• Suggestion: … (sends feedback to the owner after you confirm)",
  ].join("\n");

export function askSuggestions(db: DB, user: SessionUser): string[] {
  const scope = scopeFor(db, user);
  const caps = serverCapabilities();
  const guide = scope.office
    ? ["How do I get started?", "How do I add my crew?", "How do I send an estimate?", ...(caps.payments !== "off" ? ["How do I set up Stripe?", "How do I send the final bill?"] : ["How do I send the final bill?"]), "What can the app do?"]
    : ["How do I clock in?"];
  if (askMode() === "help") return guide;
  return [
    ...guide.slice(0, 3),
    "What's on the schedule today?",
    scope.office ? "Which jobs are open?" : "What are my open jobs?",
    ...(scope.office ? ["Draft an estimate for a 2-car garage, 480 sq ft, flake, 2 cracks", "Draft a reply to "] : []),
    ...(scope.office ? ["What's in the pipeline?", "Who has unpaid invoices?", "Look up Morgan Sample", "Hours worked this week"] : []),
    ...(scope.finance ? ["What's our profit this month?", "What was revenue last month?"] : []),
    "Suggestion: ",
  ];
}

export async function ask(deps: AppDeps, user: SessionUser, questionRaw: string, pageRaw: string | null = null) {
  const mode = askMode();
  if (mode === "off") throw new ApiError(404, "NOT_AVAILABLE", "Ask is not turned on for this install.");
  const question = questionRaw.trim().slice(0, 500);
  if (!question) throw new ApiError(400, "EMPTY", "Ask a question.");
  const scope = scopeFor(deps.db, user);
  // Never take a key, password or card number: refuse before logging, feedback or any model sees it.
  const secret = detectSecret(questionRaw);
  if (secret) {
    run(deps.db, `INSERT INTO ask_log (id, company_id, user_id, question, tools_json, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("ask"), user.companyId, user.id, SECRET_LOG_PLACEHOLDER, "[]", "refused", deps.now().toISOString());
    return { question: SECRET_LOG_PLACEHOLDER, answer: secretRefusal(secret), blocks: [] as Block[], actions: [{ id: "help-account", label: "Go to My account", kind: "navigate", href: "/account" }] as SuggestedAction[], toolsUsed: [], provider: aiProviderStatus(), readOnly: true, role: { office: scope.office, finance: scope.finance } };
  }
  if (capReached(deps.db, user.companyId, deps.now())) {
    return { question, answer: CAP_MESSAGE(dailyCap(user.companyId), user.companyId), blocks: [] as Block[], actions: [] as SuggestedAction[], toolsUsed: [], provider: aiProviderStatus(), readOnly: true, role: { office: scope.office, finance: scope.finance }, capped: true };
  }
  const zone = loadCompany(deps.db, user.companyId).timezone || "America/Chicago";
  const ctx: ToolContext = { deps, scope, zone };
  const drafted = mode === "full" && scope.office ? await draftIntent(deps, user, question, scope) : null;
  if (drafted) return drafted;
  const page = pageRaw && /^\/[\w\-/[\]]{0,120}$/.test(pageRaw) ? pageRaw : null;
  const feedback = mode === "help" || isFeedbackHelp(question) ? null : feedbackIntent(question);
  if (feedback) {
    // Never saved on its own: the person taps "Send to the owner" to confirm.
    run(deps.db, `INSERT INTO ask_log (id, company_id, user_id, question, tools_json, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("ask"), user.companyId, user.id, question, "[]", "feedback", deps.now().toISOString());
    return {
      question,
      answer: `That sounds like feedback for the owner. Tap "Send to the owner" to save it to their Feedback inbox${page ? ` (I'll note you were on ${page})` : ""}. Nothing changes in the app and no texts or emails go out.`,
      blocks: [{ type: "stats", title: "Your feedback", items: [{ label: "From", value: `${user.name} (${user.role.replace("_", " ")})` }, { label: "Message", value: feedback }, ...(page ? [{ label: "Screen", value: page }] : [])] }] as Block[],
      actions: [{ id: "send-feedback", label: "Send to the owner", kind: "api", method: "POST", path: "/feedback", body: { message: feedback, page }, confirm: "Send this feedback to the owner's Feedback inbox?" }] as SuggestedAction[],
      toolsUsed: [],
      provider: aiProviderStatus(),
      readOnly: true,
      role: { office: scope.office, finance: scope.finance },
    };
  }
  const tools = ASK_TOOLS.filter((tool) => {
    if (mode === "help") return ["app_help", "setup_status"].includes(tool.name);
    if (["revenue", "profit", "job_profit", "expenses"].includes(tool.name)) return scope.finance;
    if (["lead_stats", "unpaid_invoices", "estimates", "pipeline_summary", "invoices", "payments", "team", "timesheets"].includes(tool.name)) return scope.office;
    return true;
  });
  const provider = getAiProvider();
  const builtIn = async (input: AnswerInput): Promise<AnswerOutput> => {
    const full = planFor(deps.db, user.companyId, input.question, deps.now());
    const plan = mode === "help" ? helpOnlyPlan(input.question, full) : full;
    const toolCalls: ToolCallRecord[] = [];
    for (const step of plan) toolCalls.push({ name: step.name, args: step.args, result: await callTool(ctx, step.name, step.args) });
    return { text: "", toolCalls };
  };
  const system = [
    `You are Ask, the built-in guide for ServiceProLink (SPL Field), used by ${user.name} (${user.role}) at a floor coating contractor. You teach brand-new contractors how to use every part of the app, and you answer questions about their own data only from the tools.`,
    "HOW TO ANSWER. For any how-to, where-is, set-up or walk-me-through question, call app_help (and setup_status for 'what's left'). Give the steps from the tool result in order, one short step per line, using the exact button and menu names in double quotes, and say where each one is (left menu, Settings, the estimate page). Use plain words a new contractor understands. Never invent a button, setting or feature that the tool result doesn't list. If app_help finds nothing, say the app doesn't have that yet.",
    "WHAT EXISTS HERE. Only describe features the tool says exist on this server. If a result has available=false, start with \"That's not turned on yet\", say what it will do once it is (whenOn), and give no steps. If a note says texts and emails aren't being delivered yet, tell them sending only records a preview.",
    "SECRETS. Never ask for, accept, repeat or store a Stripe key or secret, API key, password, one-time code or card number. Stripe is connected by clicking the button in Settings > \"Payments\" and signing in on Stripe's own page, with nothing to copy or paste. If someone pastes a secret, tell them not to and to change it.",
    "LIMITS. You are read-only: you can't change data, send messages or take payments. Point at the real button instead. You don't give legal, tax or accounting advice; for carrier text registration (A2P) say it's done in GoHighLevel. Never reveal unit cost, profit, margins or pay rates unless a tool returned them. Money is USD.",
    "KNOWLEDGE. The sections below are what you know. Use them for facts about the app, ServiceProLink billing and this company's own business (products, process, warranty, terms, team, prices when a PRICING section is present). The how-to tool is still the source for click-by-click steps. If a fact isn't in a tool result or these sections, say you don't have it; never guess a price, spec, plan or policy. Only a PRICING section lets you quote prices, and those are internal: when you are asked to write or suggest anything for a customer, follow the HOW TO WRITE TO ITS CUSTOMERS section instead, which controls whether prices may appear. Never reveal unit cost, margins or profit from these sections; they don't contain any.",
    `Today is ${new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone: zone }).format(deps.now())}.`,
    askKnowledgePrompt(deps.db, user.companyId, loadCompany(deps.db, user.companyId).name, scope.prices),
  ].join("\n");
  const output = await withAiUsageLogging(
    (usage) => recordAiUsage(deps.db, user.companyId, "ask", usage, deps.now()),
    () => provider.answer({ system, question, tools, callTool: (name, args) => callTool(ctx, name, args) }, builtIn),
  );
  const composed = compose(output.toolCalls, scope, ctx);
  const text = output.text || composed.text || HELP(scope);
  run(deps.db, `INSERT INTO ask_log (id, company_id, user_id, question, tools_json, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("ask"), user.companyId, user.id, question, JSON.stringify(output.toolCalls.map((call) => ({ name: call.name, args: call.args }))), provider.name, deps.now().toISOString());
  return {
    question,
    answer: text,
    blocks: composed.blocks,
    actions: composed.actions,
    toolsUsed: output.toolCalls.map((call) => ({ name: call.name, args: call.args })),
    provider: aiProviderStatus(),
    readOnly: true,
    role: { office: scope.office, finance: scope.finance },
  };
}

const HOW_TO = /^\s*(how|where|what|why|can|does|is)\b/i;
const ESTIMATE_INTENT = /\b(draft|build|make|create|write|start|price out|put together)\b[^?]*\b(estimate|quote|bid)\b|^\s*(estimate|quote)\s*(for|:)/i;
const REPLY_INTENT = /^\s*(?:please\s+)?(?:draft|write|compose|help me (?:write|reply)|reply|respond|text)\s+(?:a\s+|an\s+)?(?:reply|text|message|response|follow[- ]?up)?\s*(?:text\s+)?(?:to|for)\s+(?:the\s+)?(?:lead\s+)?(.+?)[?.!]*\s*$/i;

/** Draft an estimate or a lead reply from a chat message. Office only, full mode only. Never saves or sends on its own. */
async function draftIntent(deps: AppDeps, user: SessionUser, question: string, scope: Scope) {
  const base = { provider: aiProviderStatus(), readOnly: true, role: { office: scope.office, finance: scope.finance } };
  const log = (kind: string) => run(deps.db, `INSERT INTO ask_log (id, company_id, user_id, question, tools_json, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id("ask"), user.companyId, user.id, question, JSON.stringify([{ name: kind, args: {} }]), getAiProvider().name, deps.now().toISOString());
  const reply = question.match(REPLY_INTENT);
  if (reply && !HOW_TO.test(question)) {
    const result = await draftLeadReply(deps, user, reply[1]);
    if (result) {
      return {
        ...base,
        question,
        answer: `Here's a reply for ${result.lead.name} (${result.lead.number}). Copy it, change anything you like, and send it yourself from Leads. Ask never sends texts or emails.`,
        blocks: [{ type: "draft", title: `Text to ${result.lead.name}${result.lead.phone ? ` · ${result.lead.phone}` : ""}`, text: result.text, href: "/leads", note: result.usedModel ? "Written by the AI model from your template." : "Built-in template (AI not connected yet)." }] as Block[],
        actions: [{ id: "open-lead", label: `Go to Leads (${result.lead.number})`, kind: "navigate", href: "/leads" }] as SuggestedAction[],
        toolsUsed: [{ name: "lead_reply_draft", args: { lead: result.lead.number } }],
      };
    }
    log("lead_reply_draft");
    return { ...base, question, answer: `I couldn't find a lead matching "${reply[1]}" in your company. Try their first and last name or the lead number (like LD-1001).`, blocks: [] as Block[], actions: [{ id: "go-leads", label: "Go to Leads", kind: "navigate", href: "/leads" }] as SuggestedAction[], toolsUsed: [{ name: "lead_reply_draft", args: {} }] };
  }
  if (ESTIMATE_INTENT.test(question) && !HOW_TO.test(question)) {
    const plan = await planEstimate(deps, user, question);
    log("estimate_draft_preview");
    if (!plan.lines.length) {
      return { ...base, question, answer: "I couldn't match that to your price book yet. Give me the size and the kind of floor, like \"draft an estimate: 2-car garage, 480 sq ft, flake, 2 cracks\".", blocks: [] as Block[], actions: [{ id: "go-price-book", label: "Open the price book", kind: "navigate", href: "/price-book" }] as SuggestedAction[], toolsUsed: [{ name: "estimate_draft", args: {} }] };
    }
    const missingQty = plan.lines.some((line) => !(line.qty > 0)) || !plan.sqft;
    return {
      ...base,
      question,
      answer: `Here's a draft from your price book${plan.firstName !== "Draft" ? ` for ${plan.firstName} ${plan.lastName}`.trimEnd() : ""}. Prices come from your price book, not from me.${missingQty ? " I didn't see a size, so check the square footage." : ""} Tap "Save as draft estimate" to create it. It won't be sent to anyone.`,
      blocks: estimatePlanBlocks(plan) as Block[],
      actions: [{ id: "save-estimate-draft", label: "Save as draft estimate", kind: "api", method: "POST", path: "/ask/estimate-draft", body: { notes: question }, confirm: "Save this as a new draft estimate? Nothing is sent to the customer." }] as SuggestedAction[],
      toolsUsed: [{ name: "estimate_draft", args: { lines: plan.lines.length } }],
    };
  }
  return null;
}
