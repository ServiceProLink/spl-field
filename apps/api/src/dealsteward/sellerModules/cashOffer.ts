import { sellerNetSheet } from "@serviceprolink/shared";
import { id, many, one, run } from "../../db";
import { ApiError } from "../../services/errors";
import type { AppDeps, SessionUser } from "../../services/types";
import { extractContractRules } from "../aiFeatures";
import { extractPdfText } from "../pdf";
import {
  agentScopeSql,
  buildSmsConsentText,
  checkPublicRateLimit,
  COMPLIANCE_NOTES,
  createSellerModuleLead,
  getOrCreateModuleLink,
  isHoneypotTripped,
  nonNeg,
  presentLink,
  presentPublicBranding,
  publicLinkByCode,
  text,
  updateModuleLink,
} from "./shared";

export type CashOfferTerms = {
  buyerName: string;
  offerPrice: number;
  serviceFeePercent: number;
  serviceFeeAmount: number;
  repairCredit: number;
  sellerClosingCosts: number;
  earnestMoney: number;
  inspectionDays: number;
  closingDays: number;
  hasAssignmentClause: boolean;
  assignmentQuote: string | null;
  asIsClause: boolean;
  quotes: { field: string; quote: string }[];
};

export type CashOfferComparison = {
  cashOfferNet: number;
  cashOfferDeductions: {
    serviceFee: number;
    repairCredit: number;
    sellerClosingCosts: number;
    mortgagePayoffs: number;
    proratedTaxes: number;
    docStamps: number;
    totalDeductions: number;
  };
  listingNet: number;
  listingGrossSalePrice: number;
  listingDeductions: {
    listingCommission: number;
    buyerBrokerCommission: number;
    docStamps: number;
    titleFees: number;
    proratedTaxes: number;
    hoaFees: number;
    sellerConcessions: number;
    prepAndRepairs: number;
    carryingCosts: number;
    mortgagePayoffs: number;
    totalDeductions: number;
  };
  estimatedNetDifference: number;
  betterNetOption: "traditional_listing" | "cash_offer" | "similar";
  extraDaysToClose: number;
  redFlags: string[];
  disclaimers: string[];
  uploadPurged: boolean;
};

const CASH_OFFER_DISCLAIMERS = [
  COMPLIANCE_NOTES.estimatesNotAppraisals,
  "Not legal, financial, or tax advice. Have a licensed Florida real estate attorney review any purchase contract or assignment clause before signing.",
  "Uploaded offer files are parsed in memory and immediately discarded — raw PDF/contract files are not permanently stored.",
  "If you are currently under an exclusive listing agreement with another real estate brokerage, please consult your existing broker before taking action.",
];

function parseMoney(raw: string): number {
  const m = raw.match(/\$?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/);
  if (!m) return 0;
  const val = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(val) ? val : 0;
}

function matchFirst(source: string, patterns: RegExp[]): { match: string; quote: string } | null {
  for (const re of patterns) {
    const m = source.match(re);
    if (m && m[1]) {
      return { match: m[1].trim(), quote: m[0].trim().slice(0, 180) };
    }
  }
  return null;
}

/**
 * Reuses DealSteward's deterministic extractContractRules() and extends it for
 * iBuyer / investor cash offers (service fees, repair credits, assignment rights,
 * inspection/option periods, closing timelines).
 */
export function parseCashOfferText(source: string): Partial<CashOfferTerms> & { propertyAddress?: string } {
  const trimmed = source.trim();
  if (!trimmed) return {};
  const base = extractContractRules(trimmed);
  const quotes: { field: string; quote: string }[] = [];

  for (const ext of base.extractions) {
    quotes.push({ field: ext.key, quote: ext.quote });
  }

  const offerPrice = parseMoney(base.fields.price);
  const earnestMoney = parseMoney(base.fields.deposit);
  const inspectionDays = base.dayCounts.inspectionDays ?? 0;

  const feePct = matchFirst(trimmed, [
    /(?:service|convenience|platform|transaction)\s+fee[^\n%]{0,40}?([0-9]+(?:\.[0-9]+)?)\s*%/i,
  ]);
  const feeAmt = matchFirst(trimmed, [
    /(?:service|convenience|platform|transaction)\s+fee[^\n$]{0,30}?\$([0-9,]+(?:\.[0-9]{1,2})?)/i,
  ]);
  const repair = matchFirst(trimmed, [
    /(?:repair|condition|rehab)\s+(?:credit|allowance|deduction|concession)[^\n$]{0,30}?\$([0-9,]+(?:\.[0-9]{1,2})?)/i,
  ]);
  const closingCosts = matchFirst(trimmed, [
    /(?:seller(?:'s)?\s+closing\s+costs?|closing\s+fee)[^\n$]{0,30}?\$([0-9,]+(?:\.[0-9]{1,2})?)/i,
  ]);
  const closingDaysMatch = matchFirst(trimmed, [
    /(?:close|closing)\s+(?:within|in)\s+([0-9]{1,3})\s*(?:calendar\s+|business\s+)?days/i,
  ]);

  if (feePct) quotes.push({ field: "serviceFeePercent", quote: feePct.quote });
  if (feeAmt) quotes.push({ field: "serviceFeeAmount", quote: feeAmt.quote });
  if (repair) quotes.push({ field: "repairCredit", quote: repair.quote });
  if (closingCosts) quotes.push({ field: "sellerClosingCosts", quote: closingCosts.quote });
  if (closingDaysMatch) quotes.push({ field: "closingDays", quote: closingDaysMatch.quote });

  const assignLine = trimmed
    .slice(0, 40_000)
    .split("\n")
    .find((line) => /\b(?:assign(?:able|ment)?\s+(?:this\s+)?(?:contract|agreement|rights)|and\/or\s+assigns|may\s+assign)\b/i.test(line.slice(0, 500)));
  const assignMatch = assignLine ? [assignLine.trim().slice(0, 200)] : null;
  const asIs = /\bas[- ]is\b/i.test(trimmed);

  return {
    propertyAddress: base.fields.property || undefined,
    buyerName: base.fields.buyer || "",
    offerPrice,
    serviceFeePercent: feePct ? Number(feePct.match) : 0,
    serviceFeeAmount: feeAmt ? parseMoney(feeAmt.match) : 0,
    repairCredit: repair ? parseMoney(repair.match) : 0,
    sellerClosingCosts: closingCosts ? parseMoney(closingCosts.match) : 0,
    earnestMoney,
    inspectionDays,
    closingDays: closingDaysMatch ? Number(closingDaysMatch.match) : 0,
    hasAssignmentClause: Boolean(assignMatch),
    assignmentQuote: assignMatch ? assignMatch[0].trim().slice(0, 200) : null,
    asIsClause: asIs,
    quotes,
  };
}

export function compareCashOfferToListing(input: {
  offer: CashOfferTerms;
  estimatedRetailPrice: number;
  mortgagePayoffs: number;
  miamiDade?: boolean;
  listingCommissionPercent?: number;
  buyerBrokerPercent?: number;
  titleFees?: number;
  proratedTaxes?: number;
  hoaFees?: number;
  sellerConcessions?: number;
  estimatedPrepRepairs?: number;
  monthlyCarryingCost?: number;
  estimatedListingDaysToClose?: number;
}): CashOfferComparison {
  const { offer } = input;
  const serviceFee =
    offer.serviceFeeAmount > 0
      ? offer.serviceFeeAmount
      : Math.round(offer.offerPrice * (offer.serviceFeePercent / 100));

  // Cash offer doc stamps in Florida ($0.70 per $100 outside Miami-Dade, $0.60 in Miami-Dade)
  const cashSheet = sellerNetSheet({
    salePrice: offer.offerPrice,
    mortgagePayoffs: input.mortgagePayoffs > 0 ? [input.mortgagePayoffs] : [],
    miamiDade: input.miamiDade === true,
    titleFees: offer.sellerClosingCosts,
    proratedTaxes: input.proratedTaxes ?? 0,
    hoaFees: input.hoaFees ?? 0,
    sellerConcessions: offer.repairCredit + serviceFee,
    listingCommissionPercent: 0,
    buyerBrokerPercent: 0,
  });

  const cashOfferDeductions = {
    serviceFee,
    repairCredit: offer.repairCredit,
    sellerClosingCosts: offer.sellerClosingCosts,
    mortgagePayoffs: input.mortgagePayoffs,
    proratedTaxes: input.proratedTaxes ?? 0,
    docStamps: cashSheet.docStamp,
    totalDeductions:
      serviceFee +
      offer.repairCredit +
      offer.sellerClosingCosts +
      input.mortgagePayoffs +
      (input.proratedTaxes ?? 0) +
      cashSheet.docStamp,
  };
  const cashOfferNet = Math.round(offer.offerPrice - cashOfferDeductions.totalDeductions);

  const retailPrice = input.estimatedRetailPrice > 0 ? input.estimatedRetailPrice : offer.offerPrice;
  const listingDays = Math.max(15, input.estimatedListingDaysToClose ?? 60);
  const cashDays = Math.max(1, offer.closingDays || 14);
  const extraDaysToClose = Math.max(0, listingDays - cashDays);
  const carryingCosts = Math.round(((input.monthlyCarryingCost ?? 0) / 30) * extraDaysToClose);
  const prepAndRepairs = nonNeg(input.estimatedPrepRepairs, 0);

  const listingSheet = sellerNetSheet({
    salePrice: retailPrice,
    mortgagePayoffs: input.mortgagePayoffs > 0 ? [input.mortgagePayoffs] : [],
    miamiDade: input.miamiDade === true,
    titleFees: input.titleFees ?? 1800,
    proratedTaxes: input.proratedTaxes ?? 0,
    hoaFees: input.hoaFees ?? 0,
    sellerConcessions: (input.sellerConcessions ?? 0) + prepAndRepairs + carryingCosts,
    listingCommissionPercent: input.listingCommissionPercent ?? 3,
    buyerBrokerPercent: input.buyerBrokerPercent ?? 2.5,
  });

  const listingDeductions = {
    listingCommission: listingSheet.listingCommission,
    buyerBrokerCommission: listingSheet.buyerBrokerCommission,
    docStamps: listingSheet.docStamp,
    titleFees: input.titleFees ?? 1800,
    proratedTaxes: input.proratedTaxes ?? 0,
    hoaFees: input.hoaFees ?? 0,
    sellerConcessions: input.sellerConcessions ?? 0,
    prepAndRepairs,
    carryingCosts,
    mortgagePayoffs: input.mortgagePayoffs,
    totalDeductions: Math.round(retailPrice - listingSheet.estimatedNet),
  };
  const listingNet = Math.round(listingSheet.estimatedNet);
  const estimatedNetDifference = listingNet - cashOfferNet;

  const redFlags: string[] = [];
  if (offer.hasAssignmentClause) {
    redFlags.push("Assignment language detected — the buyer may be able to assign the contract to another investor (wholesaling).");
  }
  if (offer.serviceFeePercent >= 5 || (offer.offerPrice > 0 && serviceFee / offer.offerPrice >= 0.05)) {
    redFlags.push("Service/convenience fee is 5% or higher of the offer price — comparable to or higher than traditional brokerage fees.");
  }
  if (offer.inspectionDays >= 15) {
    redFlags.push(`Inspection/option period is ${offer.inspectionDays} days, which gives the buyer wide room to renegotiate price or cancel.`);
  }
  if (offer.earnestMoney > 0 && offer.offerPrice > 0 && offer.earnestMoney / offer.offerPrice < 0.01) {
    redFlags.push("Earnest money deposit is under 1% of the offer price, lowering the buyer's cost to walk away.");
  }
  if (offer.offerPrice > 0 && retailPrice > 0 && offer.offerPrice < retailPrice * 0.85) {
    redFlags.push("Cash offer price is more than 15% below your entered retail price estimate.");
  }

  const betterNetOption =
    Math.abs(estimatedNetDifference) <= 2500
      ? "similar"
      : estimatedNetDifference > 0
        ? "traditional_listing"
        : "cash_offer";

  return {
    cashOfferNet,
    cashOfferDeductions,
    listingNet,
    listingGrossSalePrice: retailPrice,
    listingDeductions,
    estimatedNetDifference,
    betterNetOption,
    extraDaysToClose,
    redFlags,
    disclaimers: CASH_OFFER_DISCLAIMERS,
    uploadPurged: true,
  };
}

export async function getCashOfferAgentSettings(deps: AppDeps, user: SessionUser) {
  const link = getOrCreateModuleLink(deps, user, "cash_offer_decoder");
  const scope = agentScopeSql(user);
  const rows = many<Record<string, unknown>>(
    deps.db,
    `SELECT * FROM dealsteward_sm_cash_offers WHERE company_id = ?${scope.sql} ORDER BY created_at DESC LIMIT 50`,
    user.companyId,
    ...scope.params,
  );
  return {
    link: await presentLink(link),
    submissions: rows.map((row) => ({
      id: row.id,
      propertyAddress: row.property_address,
      sourceMode: row.source_mode,
      representedByAgent: row.represented_by_agent,
      offer: JSON.parse(String(row.offer_json || "{}")),
      comparison: JSON.parse(String(row.comparison_json || "{}")),
      homeownerName: row.homeowner_name,
      homeownerEmail: row.homeowner_email,
      homeownerPhone: row.homeowner_phone,
      smsConsentGranted: row.sms_consent_granted === 1,
      dealId: row.deal_id,
      listingId: row.listing_id,
      createdAt: row.created_at,
    })),
  };
}

export async function saveCashOfferAgentSettings(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const updated = updateModuleLink(deps, user, "cash_offer_decoder", body);
  return { link: await presentLink(updated) };
}

export function getPublicCashOfferBranding(deps: AppDeps, code: string) {
  const link = publicLinkByCode(deps.db, "cash_offer_decoder", code);
  return {
    branding: presentPublicBranding(link),
    disclaimers: CASH_OFFER_DISCLAIMERS,
  };
}

export async function decodePublicCashOffer(
  deps: AppDeps,
  code: string,
  body: Record<string, unknown>,
  ipKey: string,
) {
  checkPublicRateLimit(`cash_offer:${ipKey}`);
  const link = publicLinkByCode(deps.db, "cash_offer_decoder", code);
  if (isHoneypotTripped(body)) {
    return { accepted: true, comparison: null, dealId: null, listingId: null, uploadPurged: true };
  }

  let extractedText = text(body.offerText, 40_000);
  let sourceMode = extractedText ? "text" : "manual";

  const pdfBase64 = text(body.offerPdfBase64, 2_000_000);
  if (pdfBase64) {
    sourceMode = "pdf";
    try {
      const pdfBytes = Buffer.from(pdfBase64, "base64");
      const parsedPdf = (await extractPdfText(pdfBytes)).slice(0, 40_000);
      if (!parsedPdf.trim() && !extractedText) {
        throw new ApiError(400, "UNREADABLE_PDF", "No selectable text was found in that PDF (it may be scanned or compressed). Please paste the offer text or enter the numbers manually.");
      }
      extractedText = parsedPdf || extractedText;
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError(400, "INVALID_PDF", "Could not read that PDF. Please paste the offer terms or enter the numbers manually.");
    }
  }

  const parsed = extractedText ? parseCashOfferText(extractedText) : {};
  // Raw PDF / text is never saved to disk or database — purged once structured fields are built.
  extractedText = "";

  const optNum = (v: unknown, fb: number) => (v === undefined || v === null || v === "" ? fb : nonNeg(v, fb));
  const offerPrice = optNum(body.offerPrice, parsed.offerPrice ?? 0);
  if (offerPrice <= 0) {
    throw new ApiError(400, "BAD_REQUEST", "Enter or extract an offer price greater than $0.");
  }

  const offer: CashOfferTerms = {
    buyerName: text(body.buyerName, 140) || parsed.buyerName || "Cash / iBuyer",
    offerPrice,
    serviceFeePercent: optNum(body.serviceFeePercent, parsed.serviceFeePercent ?? 0),
    serviceFeeAmount: optNum(body.serviceFeeAmount, parsed.serviceFeeAmount ?? 0),
    repairCredit: optNum(body.repairCredit, parsed.repairCredit ?? 0),
    sellerClosingCosts: optNum(body.sellerClosingCosts, parsed.sellerClosingCosts ?? 0),
    earnestMoney: optNum(body.earnestMoney, parsed.earnestMoney ?? 0),
    inspectionDays: optNum(body.inspectionDays, parsed.inspectionDays ?? 0),
    closingDays: optNum(body.closingDays, parsed.closingDays ?? 14),
    hasAssignmentClause: body.hasAssignmentClause === true || Boolean(parsed.hasAssignmentClause),
    assignmentQuote: parsed.assignmentQuote ?? null,
    asIsClause: body.asIsClause === true || Boolean(parsed.asIsClause),
    quotes: parsed.quotes ?? [],
  };

  const propertyAddress = text(body.propertyAddress, 240) || parsed.propertyAddress || "Florida property";
  const estimatedRetailPrice = optNum(body.estimatedRetailPrice, 0);
  if (estimatedRetailPrice <= 0) {
    throw new ApiError(400, "BAD_REQUEST", "Enter an estimated retail listing price to compare against the cash offer (no value is invented automatically).");
  }
  const comparison = compareCashOfferToListing({
    offer,
    estimatedRetailPrice,
    mortgagePayoffs: nonNeg(body.mortgagePayoffs, 0),
    miamiDade: body.miamiDade === true,
    listingCommissionPercent: body.listingCommissionPercent === undefined ? 3 : nonNeg(body.listingCommissionPercent, 3),
    buyerBrokerPercent: body.buyerBrokerPercent === undefined ? 2.5 : nonNeg(body.buyerBrokerPercent, 2.5),
    titleFees: body.titleFees === undefined ? 1800 : nonNeg(body.titleFees, 1800),
    proratedTaxes: nonNeg(body.proratedTaxes, 0),
    hoaFees: nonNeg(body.hoaFees, 0),
    sellerConcessions: nonNeg(body.sellerConcessions, 0),
    estimatedPrepRepairs: nonNeg(body.estimatedPrepRepairs, 0),
    monthlyCarryingCost: nonNeg(body.monthlyCarryingCost, 0),
    estimatedListingDaysToClose: body.estimatedListingDaysToClose === undefined ? 60 : nonNeg(body.estimatedListingDaysToClose, 60),
  });

  const submitToAgent = body.submitToAgent === true;
  const homeownerName = text(body.homeownerName, 140);
  const homeownerEmail = text(body.homeownerEmail, 160);
  const homeownerPhone = text(body.homeownerPhone, 40);
  const representedByAgent = ["yes", "no", "unsure"].includes(text(body.representedByAgent)) ? text(body.representedByAgent) : "no";
  const smsConsentGranted = body.smsConsentGranted === true && Boolean(homeownerPhone);
  const smsConsentText = buildSmsConsentText(link.brokerage_name || link.display_name);
  const now = deps.now().toISOString();

  let submissionId: string | null = null;
  let dealId: string | null = null;
  let listingId: string | null = null;

  if (submitToAgent && (homeownerName || homeownerEmail || homeownerPhone)) {
    const handoff = createSellerModuleLead(deps, {
      companyId: link.company_id,
      agentId: link.agent_id,
      moduleKey: "cash_offer_decoder",
      propertyAddress,
      estimatedPrice: estimatedRetailPrice,
      homeownerName: homeownerName || homeownerEmail || "Cash Offer Homeowner",
      homeownerEmail: homeownerEmail || null,
      homeownerPhone: homeownerPhone || null,
      smsConsentGranted,
      smsConsentSource: `Cash Offer Decoder public page (${link.code})`,
      createDraftListing: representedByAgent === "no",
      summaryNote: [
        `Cash Offer Decoder submission (${sourceMode})`,
        `Cash offer: $${offer.offerPrice.toLocaleString()} (est. net $${comparison.cashOfferNet.toLocaleString()})`,
        `Retail est.: $${estimatedRetailPrice.toLocaleString()} (est. listing net $${comparison.listingNet.toLocaleString()})`,
        `Difference: $${comparison.estimatedNetDifference.toLocaleString()}`,
        `Represented by another agent: ${representedByAgent}`,
        offer.hasAssignmentClause ? "Assignment clause flagged." : "",
      ]
        .filter(Boolean)
        .join(" | "),
    });
    dealId = handoff.dealId;
    listingId = handoff.listingId;

    submissionId = id("dsmco");
    run(
      deps.db,
      `INSERT INTO dealsteward_sm_cash_offers (
        id, company_id, agent_id, link_id, property_address, source_mode, represented_by_agent,
        offer_json, comparison_json, disclaimers_json, homeowner_name, homeowner_email, homeowner_phone,
        sms_consent_granted, sms_consent_text, sms_consent_at, sms_consent_source, deal_id, listing_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      submissionId,
      link.company_id,
      link.agent_id,
      link.id,
      propertyAddress,
      sourceMode,
      representedByAgent,
      JSON.stringify(offer),
      JSON.stringify(comparison),
      JSON.stringify(CASH_OFFER_DISCLAIMERS),
      homeownerName || null,
      homeownerEmail || null,
      homeownerPhone || null,
      smsConsentGranted ? 1 : 0,
      smsConsentGranted ? smsConsentText : null,
      smsConsentGranted ? now : null,
      smsConsentGranted ? `cash_offer_decoder:${link.code}` : null,
      dealId,
      listingId,
      now,
    );
  }

  return {
    submissionId,
    propertyAddress,
    sourceMode,
    offer,
    comparison,
    dealId,
    listingId,
    uploadPurged: true,
    disclaimers: CASH_OFFER_DISCLAIMERS,
  };
}
