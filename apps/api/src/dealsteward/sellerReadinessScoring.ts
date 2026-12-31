import { sellerNetSheet } from "@serviceprolink/shared";

/**
 * Readiness scoring for the Florida Seller Readiness Report.
 * Uses only property facts and the homeowner's own answers. It never asks for,
 * stores, or scores protected characteristics or neighborhood demographics.
 */

export const PROPERTY_TYPES = ["single_family", "townhome", "condo", "other"] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];

export const READINESS_DISCLAIMERS = [
  "This readiness summary is a preparation guide, not an appraisal, inspection, or prediction of a sale.",
  "Any value or net amount shown is an estimate, not an appraisal. Actual proceeds depend on the contract, title work, payoff statements, taxes, and negotiated terms.",
  "This is not legal, insurance, tax, or engineering advice. Confirm flood, insurance, condo, and tax questions with the right licensed professional.",
  "A flood zone you select is not a flood determination. Check the FEMA flood map and your insurance agent.",
] as const;

/** Names the specific agent and brokerage, as prior express written consent expects. */
export function smsConsentText(agentName: string, brokerageName: string): string {
  const sender = agentName && brokerageName && agentName !== brokerageName ? agentName + " of " + brokerageName : brokerageName || agentName || "this brokerage";
  return "Optional: I agree to receive marketing text messages from " + sender + " about my property and selling it, including messages sent by automated technology. Consent is not a condition of receiving this report or any service. Message frequency varies. Message and data rates may apply. Reply STOP to opt out.";
}

export type ReadinessAnswers = {
  propertyType: PropertyType;
  floodZone: string;
  floodInsurance: string;
  floodHistory: string;
  roofAge: string;
  roofPermit: string;
  windMitigation: string;
  fourPoint: string;
  openClaims: string;
  condoStories: string;
  milestoneSummary: string;
  sirs: string;
  specialAssessment: string;
  hoa: string;
  homestead: string;
  mortgagePayoff: number | null;
  estimatedPrice: number | null;
  timeline: string;
};

export type ChecklistItem = {
  key: string;
  title: string;
  detail: string;
  severity: "high" | "medium" | "low";
};

export type ReadinessResult = {
  score: number;
  level: "ready" | "mostly_ready" | "needs_prep";
  levelLabel: string;
  checklist: ChecklistItem[];
  positives: string[];
  netSheet: ReturnType<typeof sellerNetSheet> | null;
  netSheetNotes: string[];
  disclaimers: readonly string[];
};

const CHOICES: Record<string, readonly string[]> = {
  floodZone: ["x", "a_ae", "v_ve", "unknown"],
  floodInsurance: ["yes", "no", "unknown"],
  floodHistory: ["yes", "no", "unknown"],
  roofAge: ["under_10", "10_to_14", "15_plus", "unknown"],
  roofPermit: ["yes", "no", "not_applicable", "unknown"],
  windMitigation: ["yes", "no", "unknown"],
  fourPoint: ["yes", "no", "unknown"],
  openClaims: ["yes", "no", "unknown"],
  condoStories: ["under_3", "3_plus", "unknown"],
  milestoneSummary: ["yes", "no", "not_required", "unknown"],
  sirs: ["yes", "no", "not_required", "unknown"],
  specialAssessment: ["none", "pending", "levied", "unknown"],
  hoa: ["yes", "no", "unknown"],
  homestead: ["yes", "no", "unknown"],
  timeline: ["0_3_months", "3_6_months", "6_12_months", "just_curious", "unknown"],
};

function choice(body: Record<string, unknown>, key: string): string {
  const raw = typeof body[key] === "string" ? (body[key] as string).trim() : "";
  return CHOICES[key]?.includes(raw) ? raw : "unknown";
}

function money(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(String(value).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.min(parsed, 1_000_000_000);
}

export function parseAnswers(body: Record<string, unknown>): ReadinessAnswers {
  const typeRaw = typeof body.propertyType === "string" ? body.propertyType : "";
  const propertyType = (PROPERTY_TYPES as readonly string[]).includes(typeRaw) ? (typeRaw as PropertyType) : "single_family";
  const condo = propertyType === "condo";
  return {
    propertyType,
    floodZone: choice(body, "floodZone"),
    floodInsurance: choice(body, "floodInsurance"),
    floodHistory: choice(body, "floodHistory"),
    roofAge: choice(body, "roofAge"),
    roofPermit: choice(body, "roofPermit"),
    windMitigation: choice(body, "windMitigation"),
    fourPoint: choice(body, "fourPoint"),
    openClaims: choice(body, "openClaims"),
    condoStories: condo ? choice(body, "condoStories") : "unknown",
    milestoneSummary: condo ? choice(body, "milestoneSummary") : "unknown",
    sirs: condo ? choice(body, "sirs") : "unknown",
    specialAssessment: condo ? choice(body, "specialAssessment") : "unknown",
    hoa: choice(body, "hoa"),
    homestead: choice(body, "homestead"),
    mortgagePayoff: money(body.mortgagePayoff),
    estimatedPrice: money(body.estimatedPrice),
    timeline: choice(body, "timeline"),
  };
}

// Gentler weights so several issues read as "needs prep" instead of bottoming out at 0.
const WEIGHT = { high: 12, medium: 6, low: 2 } as const;

export function scoreReadiness(a: ReadinessAnswers, options: { county?: string } = {}): ReadinessResult {
  const checklist: ChecklistItem[] = [];
  const positives: string[] = [];
  const add = (key: string, title: string, detail: string, severity: ChecklistItem["severity"]) => checklist.push({ key, title, detail, severity });

  // Roof and insurance documents.
  if (a.roofAge === "15_plus") {
    add("roof_age", "Roof is 15 years or older", "Florida insurers may ask for a roof inspection on older roofs, and buyers often ask about roof age. Gather any roof permit, replacement invoice, or inspection.", "high");
  } else if (a.roofAge === "unknown") {
    add("roof_age_unknown", "Roof age is unknown", "Find the roof permit or replacement records so buyers and insurers get a clear answer.", "low");
  } else {
    positives.push("Roof is under 15 years old.");
  }
  if (a.roofPermit === "no" || a.roofPermit === "unknown") {
    add("roof_permit", "Roof or renovation permits not confirmed", "Unpermitted work can slow a sale or an insurance review. Check permit history with the county or city building department.", a.roofPermit === "no" ? "medium" : "low");
  }
  if (a.windMitigation !== "yes") {
    add("wind_mitigation", "No wind mitigation report on hand", "A wind mitigation report can document features that qualify for windstorm premium credits. Buyers often ask for it.", "medium");
  } else {
    positives.push("Wind mitigation report is on hand.");
  }
  if (a.fourPoint !== "yes" && (a.roofAge === "15_plus" || a.roofAge === "unknown")) {
    add("four_point", "No 4-point inspection on hand", "Insurers often ask for a 4-point inspection (roof, electrical, plumbing, HVAC) on older homes.", "medium");
  }
  if (a.openClaims === "unknown") {
    add("open_claims_unknown", "Open insurance claims not confirmed", "Check whether any insurance or storm claim is still open, since open claims can affect insurance and closing.", "low");
  }
  if (a.openClaims === "yes") {
    add("open_claims", "Open insurance claim", "Open claims, including storm claims, can affect insurance and closing. Gather claim status and repair records.", "high");
  }

  // Flood.
  const highFlood = a.floodZone === "a_ae" || a.floodZone === "v_ve";
  if (highFlood && a.floodInsurance !== "yes") {
    add("flood_insurance", "High-risk flood zone without confirmed flood insurance", "Buyers with a mortgage in a high-risk flood zone are generally required to carry flood insurance. Knowing the premium helps buyers decide.", "high");
  } else if (a.floodZone === "unknown") {
    add("flood_zone_unknown", "Flood zone not known", "Look up the property on the FEMA flood map so buyers know what to expect.", "low");
  }
  if (a.floodHistory === "yes") {
    add("flood_history", "Past flood damage or flood claim", "Florida sellers must give buyers a flood disclosure at or before the contract is signed, covering known flood damage, flood claims, and flood assistance.", "high");
  } else if (a.floodHistory === "unknown") {
    add("flood_history_unknown", "Flood history not confirmed", "Florida sellers must disclose known flood damage, flood claims, and flood assistance. Check your records before signing a contract.", "low");
    add("flood_disclosure", "Prepare the Florida flood disclosure", "Every Florida residential seller completes a flood disclosure for the buyer at or before the contract is signed.", "low");
  } else {
    add("flood_disclosure", "Prepare the Florida flood disclosure", "Every Florida residential seller completes a flood disclosure for the buyer at or before the contract is signed.", "low");
  }

  // Condos.
  if (a.propertyType === "condo") {
    if (a.condoStories !== "under_3") {
      if (a.milestoneSummary !== "yes" && a.milestoneSummary !== "not_required") {
        add("milestone", "Milestone inspection summary not on hand", "Condo buildings three or more habitable stories need milestone inspections at set ages. Resale buyers are entitled to the inspection summary when it applies.", "high");
      }
      if (a.sirs !== "yes" && a.sirs !== "not_required") {
        add("sirs", "Structural integrity reserve study (SIRS) not on hand", "Resale buyers are entitled to the association's latest SIRS when it applies. Ask the association for a copy.", "medium");
      }
    }
    if (a.specialAssessment === "pending" || a.specialAssessment === "levied") {
      add("assessment", a.specialAssessment === "levied" ? "Special assessment levied" : "Special assessment pending", "Under the standard Florida condo contract rider, the seller generally pays special assessments levied by closing unless the contract says otherwise. Get the association's written details.", "high");
    } else if (a.specialAssessment === "unknown") {
      add("assessment_unknown", "Special assessments not confirmed", "Ask the association whether any special assessments are pending or levied.", "medium");
    }
    add("condo_docs", "Gather condo resale documents", "Declaration, bylaws, rules, budget, financial statement, and any milestone or SIRS summaries the seller must provide.", "low");
  }

  if (a.hoa === "yes") {
    add("hoa", "HOA estoppel needed", "The HOA estoppel letter confirms dues and balances before closing. Order it early.", "low");
  }
  if (a.homestead === "yes") {
    add("homestead", "Homestead: check portability before you move", "If you buy another Florida homestead, you may be able to transfer up to $500,000 of your Save Our Homes benefit. Ask the county property appraiser.", "low");
  }
  if (a.mortgagePayoff === null) {
    add("payoff", "Mortgage payoff not entered", "A payoff statement from your lender gives a more accurate net estimate.", "low");
  }

  const penalty = checklist.reduce((sum, item) => sum + WEIGHT[item.severity], 0);
  const score = Math.max(0, Math.min(100, 100 - penalty));
  const level = score >= 85 ? "ready" : score >= 65 ? "mostly_ready" : "needs_prep";
  const levelLabel = level === "ready" ? "Ready to list" : level === "mostly_ready" ? "Mostly ready" : "Needs some prep";
  const order = { high: 0, medium: 1, low: 2 } as const;
  checklist.sort((x, y) => order[x.severity] - order[y.severity]);

  const price = a.estimatedPrice;
  const miamiDade = /miami[\s-]*dade/i.test(options.county ?? "");
  const netSheet = price && price > 0
    ? sellerNetSheet({
        salePrice: price,
        mortgagePayoffs: a.mortgagePayoff ? [a.mortgagePayoff] : [],
        miamiDade,
      })
    : null;
  const netSheetNotes: string[] = [];
  if (netSheet) {
    netSheetNotes.push("Title fees, prorated taxes, HOA estoppel, concessions, and commissions are not included until your agent reviews them with you.");
    if (miamiDade && a.propertyType !== "single_family") {
      netSheetNotes.push("Miami-Dade may charge an extra surtax on some deed transfers, such as non-residential or commercial property. Whether it applies to this property is not determined here, and it is not included.");
    }
  }

  return { score, level, levelLabel, checklist, positives, netSheet, netSheetNotes, disclaimers: READINESS_DISCLAIMERS };
}
