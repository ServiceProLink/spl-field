import { sellerNetSheet } from "@serviceprolink/shared";
import { ApiError } from "../services/errors";

export const MILITARY_MOVE_SOURCE = "Military Move Planner";

/** The exact consent wording shown next to the checkbox, naming the agent or brokerage. Stored with the submission. */
export function smsConsentText(senderName: string): string {
  const sender = senderName.trim() || "this agent or brokerage";
  return `Optional: I agree to receive calls and text messages from ${sender} about my move and my property, including messages sent by automated technology. Consent is not a condition of receiving this plan or any service. Message frequency varies. Message and data rates may apply. Reply STOP to opt out.`;
}

export const INSTALLATIONS = [
  { key: "nas_pensacola", label: "NAS Pensacola" },
  { key: "nas_whiting_field", label: "NAS Whiting Field" },
  { key: "eglin_afb", label: "Eglin AFB" },
  { key: "hurlburt_field", label: "Hurlburt Field" },
  { key: "corry_station", label: "Corry Station" },
  { key: "other_installation", label: "Another installation" },
  { key: "not_military", label: "Not a military move" },
] as const;

export const SOURCES = [
  {
    label: "VA: VA-backed home loan assumption",
    url: "https://www.va.gov/resources/va-backed-home-loan-assumption/",
    note: "Last updated December 10, 2026",
  },
  {
    label: "VA: VA home loan entitlement and limits",
    url: "https://www.va.gov/housing-assistance/home-loans/loan-limits/",
    note: "Last updated December 21, 2026",
  },
  {
    label: "SCRA: 50 U.S.C. § 3955, termination of residential leases",
    url: "https://www.law.cornell.edu/uscode/text/50/3955",
    note: "U.S. Code",
  },
  {
    label: "Military OneSource: PCS & Military Moves",
    url: "https://www.militaryonesource.mil/moving-housing/moving/pcs-and-military-moves/",
    note: "Relocation help and the Plan My Move checklist",
  },
] as const;

export const DISCLAIMERS = [
  "All dollar figures are estimates based on the numbers you entered. They are not appraisals, offers, or settlement statements.",
  "This plan is general information, not legal, tax, financial, or VA benefits advice. Confirm VA loan and entitlement questions with your loan servicer or VA, and SCRA questions with a military legal assistance office.",
  "Not affiliated with or endorsed by the U.S. Department of Veterans Affairs, the Department of Defense, or any military branch or installation.",
  "Timeline dates come from the planning windows you entered. They are not predictions of how long a sale will take.",
] as const;

export type HousingStatus = "own" | "rent";
export type Intent = "sell" | "rent_out" | "unsure";
export type LoanType = "va" | "other" | "none" | "unsure";
export type PropertyState = "FL" | "other" | "";

export type MoveAnswers = {
  propertyAddress: string;
  moveDate: string;
  ordersDate: string | null;
  installation: string;
  housingStatus: HousingStatus;
  intent: Intent;
  loanType: LoanType;
  propertyState: PropertyState;
  miamiDade: boolean;
  commissionPercent: number | null;
  estimatedPrice: number | null;
  mortgagePayoff: number | null;
  sellingCosts: number | null;
  estimatedMonthlyRent: number | null;
  monthlyOwnershipCost: number | null;
  managementFeePercent: number | null;
  prepDays: number | null;
  marketDays: number | null;
  closingDays: number | null;
  daysBeforeMoveToClose: number | null;
};

export type TimelineStep = {
  key: string;
  label: string;
  date: string | null;
  detail: string;
  passed: boolean;
};

export type PlanNote = { key: string; title: string; body: string; sourceUrl?: string };

export type MovePlan = {
  today: string;
  moveDate: string;
  daysUntilMove: number;
  housingStatus: HousingStatus;
  intent: Intent;
  timeline: TimelineStep[];
  timelineUsesEnteredWindows: boolean;
  warnings: string[];
  sell: null | {
    estimatedPrice: number;
    estimatedNet: number | null;
    netUnavailableReason: string | null;
    lines: { label: string; amount: number; kind: string }[];
    notIncluded: string[];
    label: string;
  };
  rent: null | {
    estimatedMonthlyRent: number;
    managementFee: number | null;
    monthlyOwnershipCost: number | null;
    estimatedMonthlyCashFlow: number | null;
    estimatedTwelveMonthCashFlow: number | null;
    notIncluded: string[];
    label: string;
  };
  notes: PlanNote[];
  checklists: { title: string; items: string[] }[];
  sources: typeof SOURCES[number][];
  disclaimers: readonly string[];
};

function text(value: unknown, max = 200): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function optionalNumber(value: unknown, label: string, max: number): number | null {
  if (value === undefined || value === null || value === "") return null;
  const cleaned = typeof value === "number" ? value : String(value).replace(/[$,\s]/g, "");
  if (cleaned === "") return null;
  const parsed = typeof cleaned === "number" ? cleaned : Number(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > max) throw new ApiError(400, "BAD_REQUEST", `${label} must be a number between 0 and ${max.toLocaleString("en-US")}.`);
  return parsed;
}

function optionalDays(value: unknown, label: string): number | null {
  const parsed = optionalNumber(value, label, 730);
  if (parsed === null) return null;
  if (!Number.isInteger(parsed)) throw new ApiError(400, "BAD_REQUEST", `${label} must be a whole number of days.`);
  return parsed;
}

export function isDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  const raw = text(value, 30);
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

export function parseMoveAnswers(body: Record<string, unknown>): MoveAnswers {
  const propertyAddress = text(body.propertyAddress, 200);
  if (propertyAddress.length < 5) throw new ApiError(400, "BAD_REQUEST", "Enter the property address.");
  const moveDate = text(body.moveDate, 10);
  if (!isDateKey(moveDate)) throw new ApiError(400, "BAD_REQUEST", "Enter your move or report date.");
  const ordersDate = text(body.ordersDate, 10);
  if (ordersDate && !isDateKey(ordersDate)) throw new ApiError(400, "BAD_REQUEST", "Enter the date you received orders as a date.");
  const installationRaw = text(body.installation, 40);
  const installation = INSTALLATIONS.some((item) => item.key === installationRaw) ? installationRaw : "";
  const housingStatus = pick<HousingStatus>(body.housingStatus, ["own", "rent"], "own");
  const owns = housingStatus === "own";
  // Planning windows only apply when the owner is considering selling (or is not sure).
  const sellingWindows = owns && pick<Intent>(body.intent, ["sell", "rent_out", "unsure"], "unsure") !== "rent_out";
  return {
    propertyAddress,
    moveDate,
    ordersDate: ordersDate || null,
    installation,
    housingStatus,
    intent: owns ? pick<Intent>(body.intent, ["sell", "rent_out", "unsure"], "unsure") : "unsure",
    loanType: owns ? pick<LoanType>(body.loanType, ["va", "other", "none", "unsure"], "unsure") : "none",
    propertyState: owns ? pick<PropertyState>(body.propertyState, ["FL", "other"], "") : "",
    miamiDade: owns && body.miamiDade === true,
    estimatedPrice: owns ? optionalNumber(body.estimatedPrice, "Estimated sale price", 100_000_000) : null,
    mortgagePayoff: owns ? optionalNumber(body.mortgagePayoff, "Mortgage payoff", 100_000_000) : null,
    sellingCosts: owns ? optionalNumber(body.sellingCosts, "Other selling costs", 100_000_000) : null,
    estimatedMonthlyRent: owns ? optionalNumber(body.estimatedMonthlyRent, "Estimated monthly rent", 1_000_000) : null,
    monthlyOwnershipCost: owns ? optionalNumber(body.monthlyOwnershipCost, "Monthly ownership costs", 1_000_000) : null,
    managementFeePercent: owns ? optionalNumber(body.managementFeePercent, "Property management fee percent", 100) : null,
    commissionPercent: owns ? optionalNumber(body.commissionPercent, "Total commission percent", 100) : null,
    prepDays: sellingWindows ? optionalDays(body.prepDays, "Listing prep days") : null,
    marketDays: sellingWindows ? optionalDays(body.marketDays, "Days on market") : null,
    closingDays: sellingWindows ? optionalDays(body.closingDays, "Contract to closing days") : null,
    daysBeforeMoveToClose: sellingWindows ? optionalDays(body.daysBeforeMoveToClose, "Days between closing and moving") : null,
  };
}

function shiftDays(dateKey: string, days: number): string {
  const date = new Date(`${dateKey}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function daysBetweenKeys(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00.000Z`) - Date.parse(`${from}T12:00:00.000Z`)) / 86_400_000);
}

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

function buildTimeline(answers: MoveAnswers, today: string): { timeline: TimelineStep[]; usesWindows: boolean; warnings: string[] } {
  const warnings: string[] = [];
  const timeline: TimelineStep[] = [];
  const passed = (date: string | null) => date !== null && date < today;
  if (answers.ordersDate) {
    timeline.push({ key: "orders", label: "Orders received", date: answers.ordersDate, detail: "Keep a copy of your orders with your moving paperwork.", passed: false });
  }
  timeline.push({ key: "today", label: "Today", date: today, detail: "", passed: false });

  if (answers.housingStatus === "rent") {
    timeline.push({
      key: "lease_notice",
      label: "Give written lease termination notice, if you are ending a lease",
      date: null,
      detail:
        answers.installation === "not_military"
          ? "Check your lease for notice requirements and any early termination terms."
          : "Under the SCRA, written notice is delivered with a copy of the military orders. Ask your installation legal assistance office how and when to deliver it.",
      passed: false,
    });
    timeline.push({ key: "move", label: "Move / report date", date: answers.moveDate, detail: "Your move or report date.", passed: passed(answers.moveDate) });
    if (answers.moveDate < today) warnings.push("Your move date has passed. Update it to rebuild the plan.");
    return { timeline, usesWindows: false, warnings };
  }

  const selling = answers.intent !== "rent_out";
  const usesWindows = selling && answers.daysBeforeMoveToClose !== null;
  if (selling) {
    let prep: string | null = null;
    let list: string | null = null;
    let contract: string | null = null;
    let close: string | null = null;
    // Work backward only as far as the windows entered allow.
    if (answers.daysBeforeMoveToClose !== null) {
      close = shiftDays(answers.moveDate, -answers.daysBeforeMoveToClose);
      if (answers.closingDays !== null) {
        contract = shiftDays(close, -answers.closingDays);
        if (answers.marketDays !== null) {
          list = shiftDays(contract, -answers.marketDays);
          if (answers.prepDays !== null) prep = shiftDays(list, -answers.prepDays);
        }
      }
    }
    timeline.push({ key: "prep", label: "Start listing prep", date: prep, detail: "Repairs, cleaning, photos and paperwork.", passed: passed(prep) });
    timeline.push({ key: "list", label: "Target list date", date: list, detail: "Home goes on the market.", passed: passed(list) });
    timeline.push({ key: "contract", label: "Target under-contract date", date: contract, detail: "Based on the days on market you entered.", passed: passed(contract) });
    timeline.push({
      key: "close",
      label: "Target closing date",
      date: close,
      detail: close ? `Set ${answers.daysBeforeMoveToClose} days before your move, as you entered.` : "Enter the days you want between closing and moving to date this step.",
      passed: passed(close),
    });
    const entered = [answers.prepDays, answers.marketDays, answers.closingDays, answers.daysBeforeMoveToClose].filter((value) => value !== null).length;
    if (entered > 0 && entered < 4) warnings.push("Some planning windows are blank, so later steps in the timeline have no date yet.");
    const missed = timeline.filter((step) => step.passed && step.key !== "today");
    if (missed.length) warnings.push(`${missed.map((step) => step.label).join(", ")} ${missed.length === 1 ? "is" : "are"} before today. Talk with your agent about a faster plan, a rental bridge, or renting the home out.`);
  } else {
    timeline.push({ key: "pm", label: "Choose a property manager or plan to self-manage", date: null, detail: "Interview managers and ask about fees, leasing and maintenance.", passed: false });
    timeline.push({ key: "ready_to_rent", label: "Home ready for tenants", date: null, detail: "Turnover, cleaning and any repairs before listing for rent.", passed: false });
  }
  timeline.push({ key: "move", label: "Move / report date", date: answers.moveDate, detail: "Your move or report date.", passed: passed(answers.moveDate) });
  if (answers.moveDate < today) warnings.push("Your move date has passed. Update it to rebuild the plan.");
  return { timeline, usesWindows, warnings };
}

function buildSell(answers: MoveAnswers): MovePlan["sell"] {
  if (answers.housingStatus !== "own" || answers.estimatedPrice === null || answers.estimatedPrice <= 0) return null;
  const florida = answers.propertyState === "FL";
  const payoffKnown = answers.mortgagePayoff !== null || answers.loanType === "none";
  const sheet = sellerNetSheet({
    salePrice: answers.estimatedPrice,
    mortgagePayoffs: answers.mortgagePayoff !== null ? [answers.mortgagePayoff] : [],
    titleFees: answers.sellingCosts ?? 0,
    miamiDade: florida && answers.miamiDade,
  });
  const commission = answers.commissionPercent !== null ? Math.round(answers.estimatedPrice * answers.commissionPercent) / 100 : null;
  const lines = sheet.lines
    .filter((line) => line.label !== "Listing commission" && line.label !== "Buyer broker commission")
    .filter((line) => line.amount !== 0 || line.label === "Sale price")
    .filter((line) => florida || !line.label.startsWith("Documentary stamp tax"))
    .map((line) => ({
      label: line.label === "Title and settlement fees" ? "Other selling costs you entered" : line.label.replace("Documentary stamp tax on deed", "Florida documentary stamp tax on deed"),
      amount: line.amount,
      kind: line.kind,
    }));
  if (commission !== null) lines.push({ label: `Real estate commission (${answers.commissionPercent}%)`, amount: commission, kind: "debit" });
  const docStamp = florida ? sheet.docStamp : 0;
  const net = Math.round((answers.estimatedPrice - (answers.mortgagePayoff ?? 0) - docStamp - (answers.sellingCosts ?? 0) - (commission ?? 0)) * 100) / 100;
  const notIncluded: string[] = [];
  if (commission === null) notIncluded.push("real estate commissions");
  if (answers.sellingCosts === null) notIncluded.push("other selling costs");
  if (!florida) notIncluded.push("transfer taxes");
  notIncluded.push("seller concessions", "prorated taxes and HOA fees");
  return {
    estimatedPrice: answers.estimatedPrice,
    estimatedNet: payoffKnown ? net : null,
    netUnavailableReason: payoffKnown ? null : "Enter your mortgage payoff, or choose No mortgage, to see estimated net proceeds.",
    lines,
    notIncluded,
    label: "Estimated net proceeds (estimate, not an appraisal or a settlement statement)",
  };
}

function buildRent(answers: MoveAnswers): MovePlan["rent"] {
  if (answers.housingStatus !== "own" || answers.estimatedMonthlyRent === null) return null;
  const fee = answers.managementFeePercent !== null ? money((answers.estimatedMonthlyRent * answers.managementFeePercent) / 100) : null;
  const costsKnown = answers.monthlyOwnershipCost !== null;
  const cashFlow = costsKnown ? money(answers.estimatedMonthlyRent - (fee ?? 0) - (answers.monthlyOwnershipCost ?? 0)) : null;
  const notIncluded: string[] = [];
  if (fee === null) notIncluded.push("property management fees");
  notIncluded.push("repairs", "vacancy", "income taxes");
  return {
    estimatedMonthlyRent: answers.estimatedMonthlyRent,
    managementFee: fee,
    monthlyOwnershipCost: answers.monthlyOwnershipCost,
    estimatedMonthlyCashFlow: cashFlow,
    estimatedTwelveMonthCashFlow: cashFlow === null ? null : money(cashFlow * 12),
    notIncluded,
    label: costsKnown
      ? "Estimated monthly cash flow if rented (estimate before the items listed as not included)"
      : "Estimated monthly rent. Enter monthly ownership costs to see estimated cash flow.",
  };
}

function buildNotes(answers: MoveAnswers): PlanNote[] {
  const notes: PlanNote[] = [];
  const military = answers.installation !== "not_military";
  if (answers.housingStatus === "rent" && military) {
    notes.push({
      key: "scra",
      title: "Ending a lease because of PCS orders (SCRA)",
      body:
        "Under the Servicemembers Civil Relief Act, a residential lease signed while in military service can generally be ended after the servicemember receives PCS orders, or deployment orders of at least 90 days. For a lease with monthly rent, the termination is effective 30 days after the next rent due date following delivery of written notice with a copy of the military orders, and the landlord may not charge an early termination fee. Your lease may also have its own military clause. Confirm how this applies to you with your installation legal assistance office.",
      sourceUrl: SOURCES[2].url,
    });
  }
  if (answers.housingStatus === "own" && (answers.loanType === "va" || answers.loanType === "unsure")) {
    notes.push({
      key: "va_assumption",
      title: "VA loan assumption and your entitlement",
      body:
        "A buyer can take over an existing VA-backed loan through an assumption, and the buyer does not have to be a Veteran. VA says that once VA or the loan servicer approves the assumption and it is complete, the buyer becomes responsible for the payments and you are no longer responsible for repaying the loan. Approval does not automatically restore the entitlement you used: unless the buyer is an eligible Veteran who substitutes their entitlement, yours stays tied to that loan until the buyer pays it off. You may still have remaining entitlement for another home, but you may need a down payment.",
      sourceUrl: SOURCES[0].url,
    });
    notes.push({
      key: "va_questions",
      title: "Questions to ask your loan servicer or VA",
      body:
        "Is my loan eligible for assumption, and what does the process involve? Would an assumption leave my entitlement tied to this loan? How much entitlement would I have left for my next home? What fees apply to an assumption? Once the assumption is complete, am I released from the loan?",
      sourceUrl: SOURCES[0].url,
    });
    notes.push({
      key: "va_restore",
      title: "Restoring entitlement after a sale",
      body:
        "VA says entitlement used on a previous loan may be restored when you sold the home and paid that loan in full, or when a qualified Veteran assumes the loan and substitutes their entitlement.",
      sourceUrl: SOURCES[1].url,
    });
  }
  if (answers.housingStatus === "own" && answers.intent !== "sell") {
    notes.push({
      key: "property_manager",
      title: "Property manager option",
      body:
        "If you rent the home out while you are stationed elsewhere, a property manager can handle leasing, rent collection and repairs for a fee. Ask about their fee, how they screen tenants, how they handle maintenance, and whether they work with military tenants. Check HOA rental rules and your insurance for a rented home.",
    });
  }
  if (military) notes.push({
    key: "pcs_help",
    title: "PCS moving help",
    body: "Military OneSource and your installation's relocation assistance program can help with the rest of a PCS move, including the Plan My Move checklist.",
    sourceUrl: SOURCES[3].url,
  });
  return notes;
}

function buildChecklists(answers: MoveAnswers): MovePlan["checklists"] {
  if (answers.housingStatus === "rent") {
    if (answers.installation === "not_military") {
      return [
        {
          title: "Moving from a rental",
          items: [
            "Read your lease for notice requirements and any early termination terms.",
            "Give written notice as your lease requires, and keep proof of delivery.",
            "Schedule the move-out inspection and confirm where to send your deposit.",
            "Set up mail forwarding.",
          ],
        },
      ];
    }
    return [
      {
        title: "Moving from a rental",
        items: [
          "Keep a copy of your orders.",
          "Read your lease for a military clause and notice requirements.",
          "Ask installation legal assistance about ending the lease under the SCRA.",
          "If the SCRA applies, deliver written notice with a copy of your orders.",
          "Give written notice as your lease and the law require, and keep proof of delivery.",
          "Schedule the move-out inspection and confirm where to send your deposit.",
          "Set up mail forwarding.",
        ],
      },
    ];
  }
  const lists: MovePlan["checklists"] = [];
  if (answers.intent !== "rent_out") {
    lists.push({
      title: "Selling before a move",
      items: [
        "Talk with your agent about pricing and timing for your move date.",
        "Gather mortgage payoff, HOA and insurance information.",
        "Plan repairs, cleaning and photos.",
        "If you may leave before closing, ask the title company about remote closing or a power of attorney.",
        ...(answers.loanType === "va" || answers.loanType === "unsure" ? ["Ask your loan servicer about a VA loan assumption and how it affects your entitlement."] : []),
        "Set up mail forwarding and update your address with your lender and insurance company.",
      ],
    });
  }
  if (answers.intent !== "sell") {
    lists.push({
      title: "Renting the home out",
      items: [
        "Decide between a property manager and managing it yourself.",
        "Check HOA or condo rental rules.",
        "Ask your insurance company about coverage for a rented home.",
        "Plan for turnover, cleaning and repairs between occupants.",
        "Talk with a tax advisor about rental income and a later sale.",
        ...(answers.loanType === "va" || answers.loanType === "unsure" ? ["Ask VA or your lender how keeping the home affects your remaining entitlement."] : []),
      ],
    });
  }
  return lists;
}

export function buildMovePlan(answers: MoveAnswers, today: string): MovePlan {
  const { timeline, usesWindows, warnings } = buildTimeline(answers, today);
  const usedSources = SOURCES.filter((source) => {
    if (source.url === SOURCES[3].url) return answers.installation !== "not_military";
    if (source.url === SOURCES[2].url) return answers.housingStatus === "rent";
    return answers.housingStatus === "own" && (answers.loanType === "va" || answers.loanType === "unsure");
  });
  return {
    today,
    moveDate: answers.moveDate,
    daysUntilMove: daysBetweenKeys(today, answers.moveDate),
    housingStatus: answers.housingStatus,
    intent: answers.intent,
    timeline,
    timelineUsesEnteredWindows: usesWindows,
    warnings,
    sell: buildSell(answers),
    rent: buildRent(answers),
    notes: buildNotes(answers),
    checklists: buildChecklists(answers),
    sources: usedSources,
    disclaimers: DISCLAIMERS,
  };
}

export function planSummaryLines(answers: MoveAnswers, plan: MovePlan): string {
  const installation = INSTALLATIONS.find((item) => item.key === answers.installation)?.label;
  const lines = [
    `${MILITARY_MOVE_SOURCE}: move / report date ${answers.moveDate} (${plan.daysUntilMove} days from ${plan.today})`,
    answers.housingStatus === "rent" ? "Currently rents the home" : `Owns the home · considering: ${answers.intent === "rent_out" ? "renting it out" : answers.intent === "sell" ? "selling" : "not sure"}`,
  ];
  if (installation) lines.push(`Installation: ${installation}`);
  for (const step of plan.timeline) if (step.date && step.key !== "today") lines.push(`- ${step.label}: ${step.date}`);
  if (plan.sell?.estimatedNet != null) lines.push(`Estimated net proceeds at entered price: $${Math.round(plan.sell.estimatedNet).toLocaleString("en-US")} (estimate, before ${plan.sell.notIncluded.join(", ")})`);
  if (plan.rent?.estimatedMonthlyCashFlow != null) lines.push(`Estimated monthly cash flow if rented: $${Math.round(plan.rent.estimatedMonthlyCashFlow).toLocaleString("en-US")} (estimate)`);
  for (const warning of plan.warnings) lines.push(`Warning: ${warning}`);
  return lines.join("\n");
}
