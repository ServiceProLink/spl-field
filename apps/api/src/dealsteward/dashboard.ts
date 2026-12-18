import {
  canOpenBrokerOversight,
  commissionBreakdown,
  dateInWindow,
  daysBetween,
  forecastWindow,
  isDashboardPeriod,
  monthKeys,
  onPace,
  periodWindow,
  yearPace,
  type DashboardPeriod,
} from "@serviceprolink/shared";
import { many, one, run, type DB } from "../db";
import { ApiError } from "../services/errors";
import { isPlatformAdmin } from "../services/platform";
import type { AppDeps, SessionUser } from "../services/types";
import { oversightOnly } from "./access";
import { riskAlertsFor } from "./aiFeatures";
import { brokerageZone, todayKey } from "./clock";
import { aiSourceLabel, completeForCompany } from "./modelGate";

const UNDER_CONTRACT = new Set(["under_contract", "inspection_financing", "clear_to_close"]);
const PENDING = new Set(["offer", "under_contract", "inspection_financing", "clear_to_close"]);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type DealRow = {
  id: string;
  agent_id: string;
  side: string;
  property_address: string;
  stage: string;
  status: string;
  purchase_price: number | null;
  closing_date: string | null;
  effective_date: string | null;
  created_at: string;
  lead_source: string | null;
};

type CommissionRow = {
  deal_id: string;
  agent_id: string;
  mode: string;
  gross_percent: number | null;
  gross_flat: number | null;
  sale_price: number | null;
  agent_split_percent: number;
  referral_percent: number;
  referral_flat: number;
  franchise_fee: number;
  transaction_fee: number;
  cap_amount: number | null;
  approved_at: string | null;
};

function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function addressOf(value: string): string {
  const trimmed = value.trim();
  return trimmed || "Address TBD";
}

function periodOf(raw: string | undefined): DashboardPeriod {
  if (raw && isDashboardPeriod(raw)) return raw;
  return "year";
}

export function canSeeTeamDashboard(db: DB, user: SessionUser): boolean {
  return canOpenBrokerOversight(user.role, isPlatformAdmin(db, user.id));
}

function dealsFor(db: DB, companyId: string, agentId: string): DealRow[] {
  return many<DealRow>(
    db,
    `SELECT id, agent_id, side, property_address, stage, status, purchase_price, closing_date, effective_date, created_at, lead_source
     FROM deals WHERE company_id = ? AND agent_id = ? AND status != 'archived'`,
    companyId,
    agentId,
  );
}

function commissionsFor(db: DB, companyId: string, agentId: string): Map<string, CommissionRow> {
  const rows = many<CommissionRow>(
    db,
    `SELECT deal_id, agent_id, mode, gross_percent, gross_flat, sale_price, agent_split_percent, referral_percent, referral_flat, franchise_fee, transaction_fee, cap_amount, approved_at
     FROM deal_commissions WHERE company_id = ? AND agent_id = ?`,
    companyId,
    agentId,
  );
  return new Map(rows.map((row) => [row.deal_id, row]));
}

function breakdownOf(row: CommissionRow, yearToDateBefore: number) {
  return commissionBreakdown({
    salePrice: row.sale_price ?? 0,
    mode: row.mode === "flat" ? "flat" : "percent",
    grossPercent: row.gross_percent ?? undefined,
    grossFlat: row.gross_flat ?? undefined,
    agentSplitPercent: row.agent_split_percent,
    referralPercent: row.referral_percent,
    referralFlat: row.referral_flat,
    franchiseFee: row.franchise_fee,
    transactionFee: row.transaction_fee,
    capAmount: row.cap_amount,
    yearToDateBefore,
  });
}

function closed(deal: DealRow): boolean {
  return deal.stage === "closed" || deal.status === "closed";
}

function temperature(notes: string, source: string): "hot" | "warm" | "cold" {
  const blob = `${notes} ${source}`.toLowerCase();
  if (/pre-?approv|this week|cash buyer|ready to (write|offer|buy)|asap|immediately/.test(blob)) return "hot";
  if (/just looking|next year|not sure|someday|no hurry|maybe later/.test(blob)) return "cold";
  return "warm";
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : money((sorted[mid - 1] + sorted[mid]) / 2);
}

export function buildAgentNumbers(deps: AppDeps, user: SessionUser, agentId: string, period: DashboardPeriod) {
  const zone = brokerageZone(deps.db, user.companyId, agentId);
  const today = todayKey(deps.now(), zone);
  const year = today.slice(0, 4);
  const window = periodWindow(today, period);
  const monthWindow = periodWindow(today, "month");
  const quarterWindow = periodWindow(today, "quarter");
  const yearWindow = periodWindow(today, "year");
  const deals = dealsFor(deps.db, user.companyId, agentId);
  const byDeal = commissionsFor(deps.db, user.companyId, agentId);
  const commissionRows = [...byDeal.values()];
  const approvedOrder = commissionRows
    .filter((row) => row.approved_at && row.approved_at.slice(0, 4) === year)
    .sort((a, b) => (a.approved_at || "").localeCompare(b.approved_at || ""));
  const splitByDeal = new Map<string, ReturnType<typeof breakdownOf>>();
  let runningShare = 0;
  for (const row of approvedOrder) {
    const split = breakdownOf(row, runningShare);
    splitByDeal.set(row.deal_id, split);
    runningShare = money(runningShare + split.agentShare);
  }
  const agent = one<{ id: string; name: string }>(deps.db, `SELECT id, name FROM users WHERE id = ? AND company_id = ?`, agentId, user.companyId);

  let closingsMtd = 0;
  let closingsQtd = 0;
  let closingsYtd = 0;
  let salesVolume = 0;
  let pending = 0;
  let underContract = 0;
  let activeListings = 0;
  let buyersUnderContract = 0;
  let paidGross = 0;
  let paidNet = 0;
  let pendingGross = 0;
  let pendingNet = 0;
  let brokerageIncome = 0;
  let capEarned = 0;
  let capAmount: number | null = null;
  const forecast = { days30: 0, days60: 0, days90: 0 };
  const closeDays: number[] = [];
  const monthClosings = new Map<string, number>();
  const monthGci = new Map<string, number>();
  const nudges: { dealId: string; address: string; reason: "no_commission" | "not_approved" }[] = [];
  const sourceRows = new Map<string, { source: string; leads: number; closings: number; commission: number }>();

  for (const deal of deals) {
    const closing = deal.closing_date?.slice(0, 10) || "";
    const created = deal.created_at.slice(0, 10);
    const isClosed = closed(deal);
    const price = deal.purchase_price ?? 0;
    if (!isClosed && deal.stage !== "lead" && PENDING.has(deal.stage)) pending += 1;
    if (!isClosed && UNDER_CONTRACT.has(deal.stage)) underContract += 1;
    if (!isClosed && (deal.side === "seller" || deal.side === "dual") && (deal.stage === "showing" || deal.stage === "offer")) activeListings += 1;
    if (!isClosed && (deal.side === "buyer" || deal.side === "dual") && UNDER_CONTRACT.has(deal.stage)) buyersUnderContract += 1;
    if (isClosed && dateInWindow(closing, monthWindow.start, monthWindow.end)) closingsMtd += 1;
    if (isClosed && dateInWindow(closing, quarterWindow.start, quarterWindow.end)) closingsQtd += 1;
    if (isClosed && dateInWindow(closing, yearWindow.start, yearWindow.end)) closingsYtd += 1;
    if (isClosed && dateInWindow(closing, window.start, window.end)) {
      salesVolume = money(salesVolume + price);
      const start = (deal.effective_date || created).slice(0, 10);
      if (closing && start) closeDays.push(Math.max(0, daysBetween(start, closing)));
      const bucket = closing.slice(0, 7);
      monthClosings.set(bucket, (monthClosings.get(bucket) ?? 0) + 1);
    }

    const sourceName = deal.lead_source?.trim() || "";
    if (sourceName || deal.stage === "lead") {
      const source = sourceName || "Not set";
      const line = sourceRows.get(source) ?? { source, leads: 0, closings: 0, commission: 0 };
      if (dateInWindow(created, window.start, window.end)) line.leads += 1;
      sourceRows.set(source, line);
    }

    const commission = byDeal.get(deal.id);
    const openFile = !isClosed && deal.stage !== "lead";
    if (openFile && !commission) nudges.push({ dealId: deal.id, address: addressOf(deal.property_address), reason: "no_commission" });
    if (commission && !commission.approved_at && (openFile || isClosed)) nudges.push({ dealId: deal.id, address: addressOf(deal.property_address), reason: "not_approved" });

    if (!commission) continue;
    if (commission.cap_amount != null && commission.cap_amount > 0) capAmount = commission.cap_amount;
    const split = splitByDeal.get(deal.id) ?? breakdownOf(commission, runningShare);
    const paid = Boolean(commission.approved_at) && isClosed;
    const inPeriod = dateInWindow(closing || commission.approved_at, window.start, window.end);
    if (paid && dateInWindow(closing || commission.approved_at, yearWindow.start, yearWindow.end)) {
      capEarned = money(capEarned + split.agentShare);
    }
    if (paid && inPeriod) {
      paidGross = money(paidGross + split.gross);
      paidNet = money(paidNet + split.agentNet);
      brokerageIncome = money(brokerageIncome + split.brokerageNet);
      const bucket = (closing || commission.approved_at || today).slice(0, 7);
      monthGci.set(bucket, money((monthGci.get(bucket) ?? 0) + split.agentShare));
    } else if (!paid && (openFile || isClosed)) {
      pendingGross = money(pendingGross + split.gross);
      pendingNet = money(pendingNet + split.agentNet);
      if (!isClosed) {
        const horizon = forecastWindow(today, closing);
        if (horizon) {
          forecast.days90 = money(forecast.days90 + split.agentNet);
          if (horizon <= 60) forecast.days60 = money(forecast.days60 + split.agentNet);
          if (horizon <= 30) forecast.days30 = money(forecast.days30 + split.agentNet);
        }
      }
    }

    if (isClosed && dateInWindow(closing, window.start, window.end) && sourceName) {
      const line = sourceRows.get(sourceName) ?? { source: sourceName, leads: 0, closings: 0, commission: 0 };
      line.closings += 1;
      if (paid) line.commission = money(line.commission + split.agentNet);
      sourceRows.set(sourceName, line);
    }
  }

  const leadDeals = deals.filter((deal) => dateInWindow(deal.created_at, window.start, window.end) && (deal.stage === "lead" || deal.lead_source));
  const scores = { hot: 0, warm: 0, cold: 0 };
  for (const deal of deals.filter((item) => item.stage === "lead")) {
    const stored = one<{ payload_json: string }>(deps.db, `SELECT payload_json FROM deal_ai_artifacts WHERE company_id = ? AND deal_id = ? AND kind = 'lead_score' ORDER BY created_at DESC LIMIT 1`, user.companyId, deal.id);
    let score: "hot" | "warm" | "cold" = "warm";
    if (stored) {
      try {
        const parsed = JSON.parse(stored.payload_json) as { score?: string };
        if (parsed.score === "hot" || parsed.score === "warm" || parsed.score === "cold") score = parsed.score;
      } catch {
        score = "warm";
      }
    } else {
      const notes = one<{ body: string }>(deps.db, `SELECT body FROM deal_messages WHERE company_id = ? AND deal_id = ? ORDER BY created_at DESC LIMIT 1`, user.companyId, deal.id)?.body ?? "";
      score = temperature(notes, deal.lead_source ?? "");
    }
    scores[score] += 1;
  }

  const responseHours: number[] = [];
  for (const deal of leadDeals) {
    const first = one<{ created_at: string }>(
      deps.db,
      `SELECT created_at FROM deal_messages WHERE company_id = ? AND deal_id = ? AND direction = 'outbound' AND status != 'draft' ORDER BY created_at LIMIT 1`,
      user.companyId,
      deal.id,
    );
    if (!first) continue;
    const hours = (Date.parse(first.created_at) - Date.parse(deal.created_at)) / 3_600_000;
    if (Number.isFinite(hours) && hours >= 0) responseHours.push(money(hours));
  }

  const converted = leadDeals.filter((deal) => closed(deal)).length;
  const showings = one<{ n: number }>(
    deps.db,
    `SELECT COUNT(*) AS n FROM deal_events WHERE company_id = ? AND agent_id = ? AND event_type = 'showing' AND status != 'canceled' AND substr(start_at, 1, 10) >= ? AND substr(start_at, 1, 10) <= ?`,
    user.companyId,
    agentId,
    window.start,
    window.end,
  )?.n ?? 0;
  const feedback = one<{ n: number }>(
    deps.db,
    `SELECT COUNT(*) AS n FROM showing_feedback WHERE company_id = ? AND deal_id IN (SELECT id FROM deals WHERE company_id = ? AND agent_id = ?) AND substr(recorded_at, 1, 10) >= ? AND substr(recorded_at, 1, 10) <= ?`,
    user.companyId,
    user.companyId,
    agentId,
    window.start,
    window.end,
  )?.n ?? 0;

  const quietBefore = new Date(Date.parse(`${today}T12:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
  const parties = deals.filter((deal) => !closed(deal) && deal.stage !== "lead").flatMap((deal) =>
    many<{ id: string; name: string; deal_id: string }>(deps.db, `SELECT id, name, deal_id FROM deal_parties WHERE company_id = ? AND deal_id = ? AND role IN ('buyer', 'seller')`, user.companyId, deal.id),
  );
  const quietClients = parties.flatMap((party) => {
    const last = one<{ created_at: string }>(
      deps.db,
      `SELECT created_at FROM deal_messages WHERE company_id = ? AND party_id = ? AND status != 'draft' AND direction IN ('outbound', 'inbound') ORDER BY created_at DESC LIMIT 1`,
      user.companyId,
      party.id,
    );
    const stamp = last?.created_at.slice(0, 10) ?? "";
    if (stamp && stamp >= quietBefore) return [];
    const deal = deals.find((item) => item.id === party.deal_id);
    if (!deal) return [];
    const since = stamp || deal.created_at.slice(0, 10);
    return [{ dealId: deal.id, partyId: party.id, name: party.name, address: addressOf(deal.property_address), days: Math.max(7, daysBetween(since, today)) }];
  });

  const asAgent: SessionUser = { ...user, id: agentId, role: "crew_lead" };
  const atRisk = riskAlertsFor(deps, asAgent).length;
  const goal = one<{ gci_goal: number | null; closings_goal: number | null }>(deps.db, `SELECT gci_goal, closings_goal FROM dealsteward_agent_goals WHERE user_id = ? AND company_id = ? AND year = ?`, agentId, user.companyId, Number(year));
  const gciActual = capEarned;
  const charts = monthKeys(window.start, window.end).map((key) => ({
    month: key,
    label: MONTHS[Number(key.slice(5, 7)) - 1] ?? key,
    closings: monthClosings.get(key) ?? 0,
    gci: monthGci.get(key) ?? 0,
  }));

  return {
    agent: { id: agentId, name: agent?.name ?? "Agent" },
    period,
    zone,
    today,
    production: { closingsMtd, closingsQtd, closingsYtd, salesVolume, pending, underContract },
    commissions: {
      paidGross,
      paidNet,
      pendingGross,
      pendingNet,
      cap: { amount: capAmount, earned: capEarned, pace: capAmount ? Math.min(1, capEarned / capAmount) : null },
      forecast,
      brokerageIncome,
    },
    pipeline: {
      activeListings,
      buyersUnderContract,
      atRisk,
      averageDaysToClose: closeDays.length ? Math.round(closeDays.reduce((sum, days) => sum + days, 0) / closeDays.length) : null,
    },
    leads: {
      newThisPeriod: leadDeals.length,
      ...scores,
      medianFirstResponseHours: median(responseHours),
      conversion: leadDeals.length ? money(converted / leadDeals.length) : null,
      bySource: [...sourceRows.values()].filter((row) => row.leads || row.closings || row.commission).sort((a, b) => b.commission - a.commission || b.leads - a.leads),
    },
    activity: { showings, feedback, quietClients },
    goals: {
      year: Number(year),
      gciGoal: goal?.gci_goal ?? null,
      closingsGoal: goal?.closings_goal ?? null,
      gciActual,
      closingsActual: closingsYtd,
      gciOnPace: onPace(gciActual, goal?.gci_goal, today),
      closingsOnPace: onPace(closingsYtd, goal?.closings_goal, today),
      yearElapsed: yearPace(today),
    },
    nudges,
    charts,
  };
}

function dollars(value: number): string {
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function summaryFacts(numbers: ReturnType<typeof buildAgentNumbers>): string {
  const p = numbers.production;
  const c = numbers.commissions;
  return [
    `${numbers.agent.name} through ${numbers.today} (${numbers.zone}).`,
    `Closings: ${p.closingsMtd} this month, ${p.closingsQtd} this quarter, ${p.closingsYtd} this year. Volume in this period ${dollars(p.salesVolume)}. Pending ${p.pending}. Under contract ${p.underContract}.`,
    `Paid agent net ${dollars(c.paidNet)} on gross ${dollars(c.paidGross)}. Pending agent net ${dollars(c.pendingNet)}. Forecast agent net 30/60/90 days ${dollars(c.forecast.days30)} / ${dollars(c.forecast.days60)} / ${dollars(c.forecast.days90)}.`,
    `Listings ${numbers.pipeline.activeListings}. Buyers under contract ${numbers.pipeline.buyersUnderContract}. At risk ${numbers.pipeline.atRisk}. New leads ${numbers.leads.newThisPeriod} (${numbers.leads.hot} hot, ${numbers.leads.warm} warm, ${numbers.leads.cold} cold). Showings ${numbers.activity.showings}. Clients quiet 7 days ${numbers.activity.quietClients.length}. Commission gaps ${numbers.nudges.length}.`,
  ].join(" ");
}

function fallbackSummary(numbers: ReturnType<typeof buildAgentNumbers>): string {
  const p = numbers.production;
  const c = numbers.commissions;
  const lines = [
    `${p.closingsYtd} closing${p.closingsYtd === 1 ? "" : "s"} this year, ${p.closingsMtd} this month. ${p.underContract} under contract and ${p.pending} pending.`,
    `Paid agent net is ${dollars(c.paidNet)}. ${dollars(c.pendingNet)} is still pending. The next 30 days look like ${dollars(c.forecast.days30)} if those files close.`,
  ];
  if (numbers.nudges.length) lines.push(`${numbers.nudges.length} file${numbers.nudges.length === 1 ? "" : "s"} still need a commission or broker approval.`);
  if (numbers.pipeline.atRisk) lines.push(`${numbers.pipeline.atRisk} deadline${numbers.pipeline.atRisk === 1 ? "" : "s"} look at risk.`);
  return lines.slice(0, 4).join(" ");
}

async function summarize(deps: AppDeps, user: SessionUser, agentId: string, numbers: ReturnType<typeof buildAgentNumbers>) {
  const facts = summaryFacts(numbers);
  const asUser: SessionUser = { ...user, id: agentId };
  const model = await completeForCompany(deps, asUser, {
    system: "Rewrite the FACTS as 2 to 4 short sentences for a real-estate agent. Write dollar amounts exactly as they appear in the FACTS. Do not add names, dollars, or dates that are not in the FACTS. Do not say anything was sent.",
    user: facts,
    maxTokens: 400,
  });
  const text = model.text?.trim() ?? "";
  if (model.mode === "model" && text && text.length < 900 && summaryDollarsGrounded(text, facts)) {
    return { text, sourceLabel: aiSourceLabel("model") };
  }
  if (model.mode === "model") {
    // Reason only, never the reply text or the numbers.
    console.warn("DealSteward dashboard summary used rules:", !text ? "empty reply" : text.length >= 900 ? "reply too long" : "a dollar amount did not match the facts");
    return { text: fallbackSummary(numbers), sourceLabel: SUMMARY_MISMATCH_LABEL };
  }
  return { text: fallbackSummary(numbers), sourceLabel: aiSourceLabel(model.mode) };
}

export const SUMMARY_MISMATCH_LABEL = "Rule-based — the model's numbers did not match the dashboard";

const DOLLAR_PATTERN = /\$\s?(\d[\d,]*(?:\.\d+)?)(?:\s?(million|thousand|[kKmM])\b)?/gi;

function dollarValues(text: string): { value: number; abbreviated: boolean }[] {
  return [...text.matchAll(DOLLAR_PATTERN)].map((match) => {
    const base = Number(match[1].replace(/,/g, ""));
    const suffix = match[2]?.toLowerCase();
    const scale = suffix === "k" || suffix === "thousand" ? 1_000 : suffix === "m" || suffix === "million" ? 1_000_000 : 1;
    return { value: base * scale, abbreviated: scale !== 1 };
  });
}

/**
 * Every dollar amount in the model's summary must be one of the FACTS amounts. The FACTS are written as
 * "$41,820", so amounts are compared as numbers, not as text. (The old check looked for "41820" inside
 * "$41,820", so any amount of $1,000 or more was treated as invented and the dashboard always fell back.)
 * "$41.8K" or "$2.4M" style rounding is accepted when it is within 1% of a FACTS amount.
 */
export function summaryDollarsGrounded(text: string, facts: string): boolean {
  const known = dollarValues(facts).map((item) => item.value);
  return dollarValues(text).every((item) => known.some((value) => (item.abbreviated ? Math.abs(value - item.value) <= Math.max(1, value * 0.01) : Math.abs(value - item.value) < 0.5)));
}

function assertAgent(db: DB, user: SessionUser, requested: string | undefined): { agentId: string; readOnly: boolean } {
  const agentId = requested?.trim() || user.id;
  if (agentId === user.id) return { agentId, readOnly: false };
  if (!canSeeTeamDashboard(db, user)) throw new ApiError(403, "FORBIDDEN", "You can only open your own dashboard.");
  const member = one<{ id: string }>(db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, agentId, user.companyId);
  if (!member) throw new ApiError(404, "NOT_FOUND", "That agent is not in this brokerage.");
  return { agentId, readOnly: true };
}

export async function agentDashboard(deps: AppDeps, user: SessionUser, query: { period?: string; agentId?: string }) {
  const { agentId, readOnly } = assertAgent(deps.db, user, query.agentId);
  const numbers = buildAgentNumbers(deps, user, agentId, periodOf(query.period));
  const summary = await summarize(deps, user, agentId, numbers);
  return { ...numbers, readOnly, summary };
}

export async function teamDashboard(deps: AppDeps, user: SessionUser, query: { period?: string }) {
  oversightOnly(deps.db, user);
  const period = periodOf(query.period);
  const agents = many<{ id: string; name: string; role: string }>(
    deps.db,
    `SELECT id, name, role FROM users WHERE company_id = ? AND active = 1 AND role IN ('owner', 'crew_lead', 'dispatcher') ORDER BY name`,
    user.companyId,
  );
  const rows = agents
    .filter((agent) => agent.role !== "dispatcher")
    .map((agent) => {
      const numbers = buildAgentNumbers(deps, user, agent.id, period);
      return {
        agentId: agent.id,
        name: agent.name,
        role: agent.role,
        closingsYtd: numbers.production.closingsYtd,
        closingsPeriod: numbers.charts.reduce((sum, month) => sum + month.closings, 0),
        volume: numbers.production.salesVolume,
        gci: numbers.commissions.paidNet,
        brokerageIncome: numbers.commissions.brokerageIncome,
        pending: numbers.production.pending,
        underContract: numbers.production.underContract,
        forecast30: numbers.commissions.forecast.days30,
        forecast60: numbers.commissions.forecast.days60,
        forecast90: numbers.commissions.forecast.days90,
        pipeline: numbers.pipeline,
        leads: numbers.leads.newThisPeriod,
      };
    });
  const totals = rows.reduce(
    (sum, row) => ({
      closingsYtd: sum.closingsYtd + row.closingsYtd,
      volume: money(sum.volume + row.volume),
      gci: money(sum.gci + row.gci),
      brokerageIncome: money(sum.brokerageIncome + row.brokerageIncome),
      pending: sum.pending + row.pending,
      underContract: sum.underContract + row.underContract,
      forecast30: money(sum.forecast30 + row.forecast30),
      forecast60: money(sum.forecast60 + row.forecast60),
      forecast90: money(sum.forecast90 + row.forecast90),
    }),
    { closingsYtd: 0, volume: 0, gci: 0, brokerageIncome: 0, pending: 0, underContract: 0, forecast30: 0, forecast60: 0, forecast90: 0 },
  );
  const sources = new Map<string, { source: string; leads: number; closings: number; commission: number }>();
  for (const agent of rows) {
    const numbers = buildAgentNumbers(deps, user, agent.agentId, period);
    for (const source of numbers.leads.bySource) {
      const line = sources.get(source.source) ?? { source: source.source, leads: 0, closings: 0, commission: 0 };
      line.leads += source.leads;
      line.closings += source.closings;
      line.commission = money(line.commission + source.commission);
      sources.set(source.source, line);
    }
  }
  const zone = brokerageZone(deps.db, user.companyId, user.id);
  const today = todayKey(deps.now(), zone);
  return {
    period,
    zone,
    today,
    agents: rows.sort((a, b) => b.gci - a.gci || b.closingsYtd - a.closingsYtd || a.name.localeCompare(b.name)),
    leaderboard: {
      closings: [...rows].sort((a, b) => b.closingsYtd - a.closingsYtd || a.name.localeCompare(b.name)).slice(0, 8),
      volume: [...rows].sort((a, b) => b.volume - a.volume || a.name.localeCompare(b.name)).slice(0, 8),
      gci: [...rows].sort((a, b) => b.gci - a.gci || a.name.localeCompare(b.name)).slice(0, 8),
    },
    totals,
    sources: [...sources.values()].sort((a, b) => b.commission - a.commission || b.leads - a.leads),
  };
}

export function saveAgentGoal(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const year = typeof body.year === "number" ? body.year : Number(todayKey(deps.now(), brokerageZone(deps.db, user.companyId, user.id)).slice(0, 4));
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new ApiError(400, "BAD_REQUEST", "Choose a year for the goal.");
  const gci = body.gciGoal === null || body.gciGoal === "" ? null : typeof body.gciGoal === "number" ? body.gciGoal : Number.NaN;
  const closings = body.closingsGoal === null || body.closingsGoal === "" ? null : typeof body.closingsGoal === "number" ? body.closingsGoal : Number.NaN;
  if (gci !== null && (!Number.isFinite(gci) || gci < 0)) throw new ApiError(400, "BAD_REQUEST", "GCI goal has to be a number.");
  if (closings !== null && (!Number.isInteger(closings) || closings < 0)) throw new ApiError(400, "BAD_REQUEST", "Closings goal has to be a whole number.");
  run(
    deps.db,
    `INSERT INTO dealsteward_agent_goals (user_id, company_id, year, gci_goal, closings_goal, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, year) DO UPDATE SET gci_goal = excluded.gci_goal, closings_goal = excluded.closings_goal, updated_at = excluded.updated_at`,
    user.id,
    user.companyId,
    year,
    gci,
    closings,
    deps.now().toISOString(),
  );
  return { year, gciGoal: gci, closingsGoal: closings };
}

export function saveUserZone(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const raw = typeof body.timezone === "string" ? body.timezone.trim() : "";
  if (raw && !brokerageZoneLooksValid(raw)) throw new ApiError(400, "BAD_REQUEST", "That time zone is not recognized.");
  run(
    deps.db,
    `INSERT INTO dealsteward_user_prefs (user_id, company_id, timezone, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, company_id) DO UPDATE SET timezone = excluded.timezone, updated_at = excluded.updated_at`,
    user.id,
    user.companyId,
    raw || null,
    deps.now().toISOString(),
  );
  return { timezone: brokerageZone(deps.db, user.companyId, user.id) };
}

function brokerageZoneLooksValid(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
