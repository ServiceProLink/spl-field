/** Realtor calendar, Florida net-sheet math, and e-sign consent copy. No contractor scheduling. */

export const DEAL_EVENT_TYPES = ["showing", "open_house", "inspection", "appraisal", "walkthrough", "closing", "client_meeting", "task", "other"] as const;
export type DealEventType = (typeof DEAL_EVENT_TYPES)[number];

export const DEAL_EVENT_STATUSES = ["scheduled", "completed", "canceled"] as const;
export type DealEventStatus = (typeof DEAL_EVENT_STATUSES)[number];

export const DOCUMENT_CATEGORIES = [
  "contract",
  "addendum",
  "disclosure",
  "earnest_money_receipt",
  "inspection_report",
  "appraisal",
  "title_commitment",
  "closing_disclosure",
  "other",
] as const;

export const REVIEW_STATUSES = ["pending_review", "approved", "needs_fix"] as const;

export const ESIGN_CONSENT =
  "I agree to sign this document electronically. I understand this electronic signature is binding under the federal E-SIGN Act and the Florida Uniform Electronic Transaction Act.";

export function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Documentary stamp tax on a Florida deed.
 * Statewide $0.70 per $100 or fraction. Miami-Dade deed tax is $0.60 per $100 or fraction.
 * This is the deed stamp only. It is not the Miami-Dade surtax on a mortgage.
 */
export function floridaDocStamp(salePrice: number, miamiDade: boolean): number {
  if (!Number.isFinite(salePrice) || salePrice <= 0) return 0;
  const rate = miamiDade ? 0.6 : 0.7;
  return money(Math.ceil(salePrice / 100) * rate);
}

export type NetSheetInput = {
  salePrice: number;
  mortgagePayoffs?: number[];
  miamiDade?: boolean;
  titleFees?: number;
  proratedTaxes?: number;
  hoaFees?: number;
  sellerConcessions?: number;
  listingCommissionPercent?: number;
  listingCommissionFlat?: number;
  buyerBrokerPercent?: number;
  buyerBrokerFlat?: number;
};

export type NetLine = { label: string; amount: number; kind: "credit" | "debit" };

export function commissionAmount(price: number, percent?: number, flat?: number): number {
  return money(price * ((percent ?? 0) / 100) + (flat ?? 0));
}

export function sellerNetSheet(input: NetSheetInput) {
  const salePrice = money(input.salePrice);
  const miamiDade = input.miamiDade === true;
  const docStamp = floridaDocStamp(salePrice, miamiDade);
  const payoffs = money((input.mortgagePayoffs ?? []).reduce((sum, item) => sum + (Number(item) || 0), 0));
  const titleFees = money(input.titleFees ?? 0);
  const proratedTaxes = money(input.proratedTaxes ?? 0);
  const hoaFees = money(input.hoaFees ?? 0);
  const sellerConcessions = money(input.sellerConcessions ?? 0);
  const listingCommission = commissionAmount(salePrice, input.listingCommissionPercent, input.listingCommissionFlat);
  const buyerBrokerCommission = commissionAmount(salePrice, input.buyerBrokerPercent, input.buyerBrokerFlat);
  const lines: NetLine[] = [
    { label: "Sale price", amount: salePrice, kind: "credit" },
    { label: "Mortgage payoff", amount: payoffs, kind: "debit" },
    { label: miamiDade ? "Documentary stamp tax on deed (Miami-Dade $0.60 per $100)" : "Documentary stamp tax on deed ($0.70 per $100)", amount: docStamp, kind: "debit" },
    { label: "Title and settlement fees", amount: titleFees, kind: "debit" },
    { label: "Prorated property taxes", amount: proratedTaxes, kind: "debit" },
    { label: "HOA estoppel and transfer", amount: hoaFees, kind: "debit" },
    { label: "Seller concessions", amount: sellerConcessions, kind: "debit" },
    { label: "Listing commission", amount: listingCommission, kind: "debit" },
    { label: "Buyer broker commission", amount: buyerBrokerCommission, kind: "debit" },
  ];
  const debits = money(lines.filter((line) => line.kind === "debit").reduce((sum, line) => sum + line.amount, 0));
  return { lines, docStamp, listingCommission, buyerBrokerCommission, estimatedNet: money(salePrice - debits) };
}

export type SplitInput = {
  gross: number;
  agentSplitPercent: number;
  transactionFee?: number;
  referralPercent?: number;
  referralFlat?: number;
};

/** Referral comes off the top. The remainder splits. The transaction fee comes out of the agent share. */
export function commissionSplit(input: SplitInput) {
  const gross = money(input.gross);
  const referral = money(gross * ((input.referralPercent ?? 0) / 100) + (input.referralFlat ?? 0));
  const afterReferral = money(Math.max(0, gross - referral));
  const agentShare = money(afterReferral * ((input.agentSplitPercent ?? 0) / 100));
  const brokerageShare = money(afterReferral - agentShare);
  const transactionFee = money(input.transactionFee ?? 0);
  return {
    gross,
    referral,
    afterReferral,
    agentShare,
    brokerageShare,
    transactionFee,
    agentNet: money(agentShare - transactionFee),
    brokerageNet: brokerageShare,
  };
}

export type IcsItem = {
  uid: string;
  title: string;
  start: string;
  end?: string | null;
  allDay?: boolean;
  description?: string;
  location?: string;
  status?: "scheduled" | "completed" | "canceled";
};

function icsEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

function icsUtc(iso: string): string {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

function icsDay(iso: string): string {
  return iso.slice(0, 10).replace(/-/g, "");
}

function nextDay(iso: string): string {
  const [year, month, day] = iso.slice(0, 10).split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + 1));
  return date.toISOString().slice(0, 10).replace(/-/g, "");
}

/** RFC 5545 calendar. Lines use CRLF. Short lines are not folded. */
export function buildIcs(items: IcsItem[], calendarName: string, now: Date, timeZone?: string): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//DealSteward//Realtor Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsEscape(calendarName)}`,
  ];
  if (timeZone) lines.push(`X-WR-TIMEZONE:${icsEscape(timeZone)}`);
  for (const item of items) {
    const status = item.status === "canceled" ? "CANCELLED" : "CONFIRMED";
    lines.push("BEGIN:VEVENT", `UID:${icsEscape(item.uid)}`, `DTSTAMP:${icsUtc(now.toISOString())}`);
    if (item.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${icsDay(item.start)}`, `DTEND;VALUE=DATE:${item.end ? icsDay(item.end) : nextDay(item.start)}`);
    } else {
      lines.push(`DTSTART:${icsUtc(item.start)}`, `DTEND:${icsUtc(item.end || item.start)}`);
    }
    lines.push(`SUMMARY:${icsEscape(item.title)}`);
    if (item.location) lines.push(`LOCATION:${icsEscape(item.location)}`);
    if (item.description) lines.push(`DESCRIPTION:${icsEscape(item.description)}`);
    lines.push(`STATUS:${status}`, "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return `${lines.join("\r\n")}\r\n`;
}
