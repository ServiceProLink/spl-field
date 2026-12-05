import { many, one } from "../../db";
import { loadCompany, presentCompany } from "../office";
import { invoiceBalances, paymentMode } from "../payments";
import { hoursByUser } from "../timeclock";
import { resolvePeriod } from "../profit";
import type { AppDeps, SessionUser } from "../types";
import { loadAiSettings } from "./rep";
import { HELP_ARTICLES, buildTour, isHowTo, isTourQuestion, notInApp, notOnText, searchHelp, visibleLines, flagOn, type CapabilitySnapshot, type HelpArticle } from "./helpGuide";
import { onboardingStatus } from "../platform";
import { serverCapabilities } from "../capabilities";
import type { ToolSpec } from "./provider";

/**
 * More read-only Ask tools: the app how-to guide plus company data (estimates, pipeline, invoices,
 * payments, team, timesheets, price book, business settings). Every query is filtered by the signed-in
 * company id, and owner-only numbers (unit cost, profit, margins, pay rates) are checked here, not by a model.
 */
export type KScope = { user: SessionUser; office: boolean; finance: boolean; prices: boolean; contact: boolean };
export type KContext = { deps: AppDeps; scope: KScope; zone: string };

export const OWNER_ONLY_MESSAGE = (what: string) =>
  `Sorry, ${what} is only visible to the owner, so I can't share it with your login. I can still help with the schedule, customers, estimates, jobs and invoices. If you need it, ask the owner.`;

export const KNOWLEDGE_TOOLS: ToolSpec[] = [
  { name: "app_help", description: "How to use ServiceProLink: click-by-click steps with the app's real button labels and a link to the screen, for every feature (setup, company, price book, estimates, sending, deposits, jobs, invoices, Stripe payments, texting, crews, phone app, account). Use for any 'how do I / where is / walk me through' question. Each result has available=true/false for THIS server: when available is false, say \"That's not turned on yet\" and give no steps. If nothing matches, say the feature isn't in the app. Pass query='what can the app do' for the whole feature tour.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "setup_status", description: "How far along this company's setup is (company info, team, GoHighLevel, price book, payments) and what to do next. Office only. Use for 'what's left to set up' or 'am I done'.", parameters: { type: "object", properties: {} } },
  { name: "estimates", description: "Estimates by number (EST-1101), customer name, or stage. Returns status, pipeline stage, total and won job link. Office only.", parameters: { type: "object", properties: { query: { type: "string" }, stage: { type: "string" } } } },
  { name: "pipeline_summary", description: "How many leads, estimates and jobs sit in each pipeline stage, with totals. Office only.", parameters: { type: "object", properties: {} } },
  { name: "invoices", description: "Invoices by number (INV-1002) or customer, with total, paid and balance. Office only.", parameters: { type: "object", properties: { query: { type: "string" } } } },
  { name: "payments", description: "Payments received in a period (today, this_week, this_month, last_month...). Office only.", parameters: { type: "object", properties: { period: { type: "string" } } } },
  { name: "team", description: "Employees, their roles and whether they're active. Office only.", parameters: { type: "object", properties: {} } },
  { name: "timesheets", description: "Hours worked per person for this_week or last_week, approved vs total. Pay rates and labor cost only for the owner. Office only.", parameters: { type: "object", properties: { period: { type: "string" }, includePay: { type: "boolean" } } } },
  { name: "price_book", description: "Price book items and their customer price. Unit cost only for the owner.", parameters: { type: "object", properties: { query: { type: "string" }, includeCost: { type: "boolean" } } } },
  { name: "business_settings", description: "The signed-in company's own settings: name, phone, address, timezone, business hours, lead sources, payments, AI rep reply mode, territories.", parameters: { type: "object", properties: {} } },
];

const officeOnly = (what: string) => ({ denied: true, message: `${what} are for the office. Ask the owner or a dispatcher.` });

function articleOut(article: HelpArticle, scope: KScope, caps: CapabilitySnapshot) {
  const restricted = (article.audience === "owner" && !scope.finance && scope.user.role !== "owner") || (article.audience === "office" && !scope.office) || article.audience === "platform";
  const reason = notOnText(article.requires, caps);
  const notes = visibleLines(article.notes, caps);
  if (article.sends && !caps.outbound) notes.push("Texts and emails aren't being delivered on this server yet. Sending only records a preview under Settings > \"Outbox preview\", and nobody is contacted.");
  const next = (article.next ?? []).map((id) => HELP_ARTICLES.find((item) => item.id === id)).filter((item): item is HelpArticle => Boolean(item) && !(item!.requires ?? []).some((flag) => !flagOn(flag, caps)));
  if (next.length) notes.push(`Next: ${next.map((item) => item.title).join(" · ")}`);
  return {
    id: article.id,
    title: article.title,
    area: article.area,
    href: article.href,
    steps: reason ? [] : visibleLines(article.steps, caps),
    notes: reason ? [] : notes,
    audience: article.audience,
    restricted,
    available: !reason,
    score: 0,
    ...(reason ? { notTurnedOn: reason, whenOn: article.whenOn ?? null } : {}),
  };
}

export function toolAppHelp(ctx: KContext, args: Record<string, unknown>) {
  const query = String(args.query ?? "").slice(0, 300);
  const caps = serverCapabilities();
  const missing = notInApp(query);
  if (missing) return { found: false, notInApp: missing, articles: [] };
  if (isTourQuestion(query)) {
    const visible = (article: HelpArticle) => !((article.audience === "owner" && !ctx.scope.finance && ctx.scope.user.role !== "owner") || (article.audience === "office" && !ctx.scope.office) || article.audience === "platform");
    const areas = new Map<string, string[]>();
    for (const item of buildTour(caps, visible)) areas.set(item.area, [...(areas.get(item.area) ?? []), item.title]);
    const tour = [...areas.entries()].map(([area, titles]) => `${area}: ${titles.join("; ")}`);
    const off = [!flagOn("payments", caps) ? "online payments (Stripe)" : "", !caps.satellite ? "measuring from satellite" : "", !caps.phase2 ? "expenses, time clock, timesheets, profit, reporting and the AI rep" : ""].filter(Boolean);
    return { found: true, tour: { areas: tour, notTurnedOnYet: off }, articles: [articleOut(HELP_ARTICLES.find((article) => article.id === "getting-started")!, ctx.scope, caps)] };
  }
  const hits = searchHelp(query);
  if (!hits.length) return { found: false, notInApp: null, articles: [], closest: searchHelp(query, 3, 1.5).map((hit) => hit.article.title) };
  return { found: true, articles: hits.map((hit) => ({ ...articleOut(hit.article, ctx.scope, caps), score: hit.score })) };
}

const SETUP_LABEL: Record<string, string> = { company: "Company info", team: "Invite your team", ghl: "Connect GoHighLevel", priceBook: "Price book", payments: "Set up payments", import: "Import your data (optional)" };

export function toolSetupStatus(ctx: KContext) {
  if (!ctx.scope.office) return officeOnly("Setup progress");
  const caps = serverCapabilities();
  const status = onboardingStatus(ctx.deps.db, ctx.scope.user);
  const steps = status.steps
    .filter((step) => step.key !== "payments" || caps.payments !== "off")
    .map((step) => ({ key: step.key, label: SETUP_LABEL[step.key] ?? step.key, state: step.done ? "done" : step.skipped ? "skipped" : "not done", optional: step.optional }));
  const required = steps.filter((step) => !step.optional);
  return { steps, doneCount: required.filter((step) => step.state === "done").length, total: required.length, allDone: status.done, next: required.find((step) => step.state !== "done")?.label ?? null, paymentsOnThisServer: caps.payments !== "off" };
}

export function toolEstimates(ctx: KContext, args: Record<string, unknown>) {
  if (!ctx.scope.office) return officeOnly("Estimates");
  const query = String(args.query ?? "").trim().toLowerCase();
  const number = query.match(/\best-?(\d{3,5})\b/i)?.[1];
  const stage = String(args.stage ?? "").trim();
  const words = number ? [] : query.split(/\s+/).filter((word) => word.length >= 2).slice(0, 3);
  const rows = many<{ id: string; number: string; status: string; pipeline_stage: string | null; job_id: string | null; scheduled_start: string | null; first_name: string; last_name: string; total: number; created_at: string }>(
    ctx.deps.db,
    `SELECT e.id, e.number, e.status, e.pipeline_stage, e.job_id, e.scheduled_start, c.first_name, c.last_name, e.created_at,
       (SELECT COALESCE(SUM(l.unit_price * l.qty), 0) FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id WHERE o.estimate_id = e.id AND o.position = 1) AS total
     FROM estimates e JOIN customers c ON c.id = e.customer_id
     WHERE e.company_id = ?${number ? " AND e.number LIKE ?" : ""}${words.map(() => " AND (lower(c.first_name) LIKE ? OR lower(c.last_name) LIKE ?)").join("")}${stage ? " AND lower(COALESCE(e.pipeline_stage, '')) = lower(?)" : ""}
     ORDER BY e.created_at DESC LIMIT 15`,
    ctx.scope.user.companyId,
    ...(number ? [`%${number}`] : []),
    ...words.flatMap((word) => [`${word}%`, `${word}%`]),
    ...(stage ? [stage] : []),
  );
  return {
    estimates: rows.map((row) => ({
      id: row.id,
      number: row.number,
      customer: `${row.first_name} ${row.last_name}`.trim(),
      status: row.status.replaceAll("_", " "),
      stage: row.job_id ? "Won Job" : row.pipeline_stage,
      total: Math.round(Number(row.total) * 100) / 100,
      jobId: row.job_id,
      jobNumber: row.job_id ? one<{ number: string }>(ctx.deps.db, `SELECT number FROM jobs WHERE id = ? AND company_id = ?`, row.job_id, ctx.scope.user.companyId)?.number ?? null : null,
      visit: row.scheduled_start,
    })),
  };
}

export function toolPipeline(ctx: KContext) {
  if (!ctx.scope.office) return officeOnly("Pipeline numbers");
  const company = ctx.scope.user.companyId;
  const count = (sql: string) => many<{ stage: string | null; n: number; total: number }>(ctx.deps.db, sql, company);
  const estimates = count(`SELECT CASE WHEN e.job_id IS NOT NULL THEN 'Won Job' ELSE COALESCE(e.pipeline_stage, 'Unsorted') END AS stage, COUNT(*) AS n,
      SUM((SELECT COALESCE(SUM(l.unit_price * l.qty), 0) FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id WHERE o.estimate_id = e.id AND o.position = 1)) AS total
    FROM estimates e WHERE e.company_id = ? GROUP BY stage ORDER BY n DESC`);
  const leads = count(`SELECT status AS stage, COUNT(*) AS n, SUM(COALESCE(value, 0)) AS total FROM leads WHERE company_id = ? AND COALESCE(archived, 0) = 0 GROUP BY status ORDER BY n DESC`);
  const jobs = count(`SELECT COALESCE(pipeline_stage, status) AS stage, COUNT(*) AS n, SUM(COALESCE(monetary_value, 0)) AS total FROM jobs WHERE company_id = ? GROUP BY stage ORDER BY n DESC`);
  const shape = (rows: { stage: string | null; n: number; total: number }[]) => rows.map((row) => ({ stage: row.stage ?? "Unsorted", count: Number(row.n), total: Math.round(Number(row.total || 0) * 100) / 100 }));
  return { leads: shape(leads), estimates: shape(estimates), jobs: shape(jobs) };
}

export function toolInvoices(ctx: KContext, args: Record<string, unknown>) {
  if (!ctx.scope.office) return officeOnly("Invoices");
  const query = String(args.query ?? "").trim().toLowerCase();
  const number = query.match(/\binv-?(\d{3,5})\b/i)?.[1];
  const words = number ? [] : query.split(/\s+/).filter((word) => word.length >= 2 && !["invoice", "invoices", "for", "the"].includes(word));
  const rows = invoiceBalances(ctx.deps.db, ctx.scope.user.companyId).filter((invoice) => (number ? invoice.number.endsWith(number) : words.every((word) => invoice.customerName.toLowerCase().includes(word))));
  return { invoices: rows.slice(0, 15).map((invoice) => ({ id: invoice.id, number: invoice.number, customer: invoice.customerName, total: invoice.total, paid: invoice.paid, balance: invoice.balance, status: invoice.status, dueDate: invoice.dueDate, sent: Boolean(invoice.sentAt) })) };
}

export function toolPayments(ctx: KContext, args: Record<string, unknown>) {
  if (!ctx.scope.office) return officeOnly("Payments");
  const period = resolvePeriod(ctx.deps.db, ctx.scope.user.companyId, String(args.period ?? "this_month"), ctx.deps.now());
  const rows = many<{ id: string; amount: number; method: string; provider: string; purpose: string; created_at: string; invoice_id: string | null; payer_name: string | null }>(
    ctx.deps.db,
    `SELECT id, amount, method, provider, purpose, created_at, invoice_id, payer_name FROM payments WHERE company_id = ? AND status = 'succeeded'${period.from ? " AND created_at >= ?" : ""}${period.to ? " AND created_at < ?" : ""} ORDER BY created_at DESC LIMIT 50`,
    ctx.scope.user.companyId,
    ...(period.from ? [period.from] : []),
    ...(period.to ? [period.to] : []),
  );
  return { period: period.label, count: rows.length, total: Math.round(rows.reduce((sum, row) => sum + Number(row.amount), 0) * 100) / 100, payments: rows.slice(0, 15).map((row) => ({ amount: row.amount, method: row.method, test: row.provider !== "manual", purpose: row.purpose, at: row.created_at, payer: row.payer_name })) };
}

const ROLE_LABEL: Record<string, string> = { owner: "Admin / Owner", dispatcher: "Office staff", crew_lead: "Field tech (crew lead)", crew_member: "Field tech" };

export function toolTeam(ctx: KContext) {
  if (!ctx.scope.office) return officeOnly("Team details");
  const rows = many<{ id: string; name: string; role: string; active: number }>(ctx.deps.db, `SELECT id, name, role, active FROM users WHERE company_id = ? ORDER BY active DESC, name`, ctx.scope.user.companyId);
  return { members: rows.map((row) => ({ name: row.name, role: ROLE_LABEL[row.role] ?? row.role, active: row.active === 1 })) };
}

export function toolTimesheets(ctx: KContext, args: Record<string, unknown>) {
  if (args.includePay && !ctx.scope.finance) return { denied: true, message: OWNER_ONLY_MESSAGE("pay rate and labor cost information") };
  if (!ctx.scope.office) return officeOnly("Team timesheets");
  const raw = String(args.period ?? "this_week");
  const period = resolvePeriod(ctx.deps.db, ctx.scope.user.companyId, ["this_week", "last_week", "this_month", "last_month", "today", "yesterday"].includes(raw) ? raw : "this_week", ctx.deps.now());
  const map = hoursByUser(ctx.deps.db, ctx.scope.user.companyId, period.from, period.to, ctx.deps.now());
  const rates = ctx.scope.finance ? new Map(many<{ id: string; hourly_rate: number | null }>(ctx.deps.db, `SELECT id, hourly_rate FROM users WHERE company_id = ?`, ctx.scope.user.companyId).map((row) => [row.id, row.hourly_rate])) : new Map<string, number | null>();
  const people = [...map.entries()].map(([userId, item]) => ({
    name: item.name,
    hours: item.hours,
    approved: item.approved,
    ...(ctx.scope.finance ? { hourlyRate: rates.get(userId) ?? null, laborCost: rates.get(userId) ? Math.round(item.hours * Number(rates.get(userId)) * 100) / 100 : null } : {}),
  }));
  return { period: period.label, people: people.sort((a, b) => b.hours - a.hours), totalHours: Math.round(people.reduce((sum, person) => sum + person.hours, 0) * 100) / 100 };
}

export function toolPriceBook(ctx: KContext, args: Record<string, unknown>) {
  if (args.includeCost && !ctx.scope.finance) return { denied: true, message: OWNER_ONLY_MESSAGE("unit cost") };
  if (!ctx.scope.prices) return { denied: true, message: "Prices are hidden for your role. Ask the office." };
  const query = String(args.query ?? "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\b(price|prices|pricing|book|cost|costs|unit|of|for|the|what|whats|is|our|how|much|do|does|we|us|charge|per|sq|ft|show|list|items?|me)\b/g, " ").trim();
  const words = query.split(/\s+/).filter((word) => word.length >= 3).slice(0, 3);
  const rows = many<{ name: string; kind: string; unit: string | null; unit_price: number; unit_cost: number | null; archived: number }>(
    ctx.deps.db,
    `SELECT name, kind, unit, unit_price, unit_cost, archived FROM price_book_items WHERE company_id = ? AND archived = 0${words.map(() => " AND (lower(name) LIKE ? OR lower(COALESCE(category, '')) LIKE ?)").join("")} ORDER BY kind DESC, position LIMIT 15`,
    ctx.scope.user.companyId,
    ...words.flatMap((word) => [`%${word}%`, `%${word}%`]),
  );
  return { items: rows.map((row) => ({ name: row.name, kind: row.kind, unit: row.unit, price: row.unit_price, ...(ctx.scope.finance ? { unitCost: row.unit_cost ?? 0 } : {}) })) };
}

export function toolBusiness(ctx: KContext) {
  const company = presentCompany(ctx.deps.db, loadCompany(ctx.deps.db, ctx.scope.user.companyId));
  const sources = many<{ name: string }>(ctx.deps.db, `SELECT name FROM lead_sources WHERE company_id = ? AND archived = 0 ORDER BY position`, ctx.scope.user.companyId).map((row) => row.name);
  const ai = loadAiSettings(ctx.deps.db, ctx.scope.user.companyId);
  return {
    name: company.name,
    phone: company.phone,
    email: company.email,
    website: company.website,
    address: [company.address1, company.city, company.state, company.postalCode].filter(Boolean).join(", ") || null,
    timezone: company.timezone,
    businessHours: company.businessHours,
    ...(ctx.scope.office
      ? {
          leadSources: sources,
          paymentMode: paymentMode() === "stripe" ? "Stripe" : paymentMode() === "demo" ? "Test/demo mode (no real charges)" : "Off",
          aiRep: { on: ai.enabled, replies: ai.replyMode === "approve" ? "Office approves each reply" : "Auto-send", reviewRequests: ai.reviewAfterComplete, serviceArea: ai.serviceArea, territories: ai.routing.estimators.map((row) => ({ territory: row.territory })) },
        }
      : {}),
  };
}

/** Deterministic planner for the knowledge tools (used when there's no model key). */
export function knowledgePlan(question: string): { name: string; args: Record<string, unknown> }[] | null {
  const q = question.toLowerCase();
  if (/\b(what('s| is)? (left|next|still)|am i (done|finished|set up)|(setup|set up|onboarding) (status|progress)|how far (along )?am i|finish(ed)? setting up|what do i still need)\b/.test(q) && /\b(set ?up|setup|onboarding|left|done|finished|still)\b/.test(q) && !/\bhow do i\b/.test(q)) return [{ name: "setup_status", args: {} }];
  if (isHowTo(question) || notInApp(question) || isTourQuestion(question)) return [{ name: "app_help", args: { query: question } }];
  const plan: { name: string; args: Record<string, unknown> }[] = [];
  if (/pay rate|hourly rate|wage|what do we pay|how much (do|does) .* (make|earn|get paid)|labor cost/.test(q)) plan.push({ name: "timesheets", args: { period: /last week/.test(q) ? "last_week" : "this_week", includePay: true } });
  else if (/timesheet|hours (worked|this week|last week)|who worked|clocked|overtime/.test(q)) plan.push({ name: "timesheets", args: { period: /last week/.test(q) ? "last_week" : /month/.test(q) ? "this_month" : "this_week" } });
  if (/unit cost|our cost|material cost of|what does .* cost us/.test(q)) plan.push({ name: "price_book", args: { query: q, includeCost: true } });
  else if (/price book|how much (do|should) we charge|price (for|of)|what do we charge/.test(q)) plan.push({ name: "price_book", args: { query: q } });
  if (/\best-?\d{3,5}\b/.test(q) || /\bestimates?\b|\bquotes?\b/.test(q)) {
    const number = q.match(/\best-?\d{3,5}\b/)?.[0];
    const stage = ["won job", "awaiting approval", "customer approved", "pro approved", "unscheduled", "scheduled", "sent", "lost", "completed", "in progress"].find((name) => q.includes(name));
    const who = number ? null : q.match(/\b(?:for|of)\s+([a-z][a-z' -]{1,40}?)(?:['’]s\b|\?|$|\s+(?:in|this|last|that)\b)/)?.[1]?.trim();
    if (!/pipeline/.test(q)) plan.push({ name: "estimates", args: { query: number ?? who ?? "", ...(stage ? { stage: stage.replace(/\b\w/g, (letter) => letter.toUpperCase()).replace("Won Job", "Won Job") } : {}) } });
  }
  if (/pipeline|stages?\b|funnel/.test(q)) plan.push({ name: "pipeline_summary", args: {} });
  if (/\binv-?\d{3,5}\b/.test(q)) plan.push({ name: "invoices", args: { query: q.match(/\binv-?\d{3,5}\b/)?.[0] } });
  if (/payments?\b|got paid|paid us|money (in|came in)|deposits? received/.test(q) && !/pay rate/.test(q)) plan.push({ name: "payments", args: { period: /today/.test(q) ? "today" : /last month/.test(q) ? "last_month" : /this week|week/.test(q) ? "this_week" : "this_month" } });
  if (/employees?|\bteam\b|staff\b|who works|roles?\b|technicians|techs\b/.test(q) && !plan.some((step) => step.name === "timesheets")) plan.push({ name: "team", args: {} });
  if (/business hours|our (phone|address|hours|website|email|timezone)|company (info|settings|phone|address)|lead sources|service area|territor|reply mode|auto.?send|settings/.test(q)) plan.push({ name: "business_settings", args: {} });
  return plan.length ? plan : null;
}

export { HELP_ARTICLES };
