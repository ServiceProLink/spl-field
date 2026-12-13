import { addDaysKey, isWithinSendWindow, nextSendWindow } from "./time";

/**
 * DealSteward realtor domain helpers.
 * Florida contingency day counts are suggestions for blanks the agent has not filled.
 * They follow the day counts commonly left empty on Florida Realtors/Florida Bar residential
 * contracts (initial deposit 3, inspection 15, loan approval 30, title evidence 5 days before
 * closing). DealSteward does not supply contract language and does not redistribute those forms.
 */

export const DEAL_STAGES = [
  { id: "lead", label: "Lead" },
  { id: "showing", label: "Showing" },
  { id: "offer", label: "Offer" },
  { id: "under_contract", label: "Under Contract" },
  { id: "inspection_financing", label: "Inspection/Financing" },
  { id: "clear_to_close", label: "Clear to Close" },
  { id: "closed", label: "Closed" },
] as const;

export type DealStage = (typeof DEAL_STAGES)[number]["id"];

export const DEAL_SIDES = ["buyer", "seller", "dual"] as const;
export type DealSide = (typeof DEAL_SIDES)[number];

export const PARTY_ROLES = ["buyer", "seller", "co_op_agent", "title", "lender", "inspector"] as const;
export type PartyRole = (typeof PARTY_ROLES)[number];

export const DEADLINE_TYPES = ["escrow", "inspection", "financing", "appraisal", "title", "title_cure", "closing"] as const;
export type DeadlineType = (typeof DEADLINE_TYPES)[number];

export const CONTRACT_APPROVAL = ["draft", "reviewed", "approved", "exported"] as const;
export const LISTING_APPROVAL = ["draft", "approved", "exported"] as const;

/** Florida FTSA automated-text window: 8:00 AM inclusive through 8:00 PM exclusive, recipient local time. */
export const FLORIDA_SMS_START_HOUR = 8;
export const FLORIDA_SMS_END_HOUR = 20;

export const BYO_LICENSE_ATTESTATION =
  "I confirm this brokerage holds a license to use this form, that DealSteward did not supply the form, and that I will not upload a form this brokerage is not allowed to use.";

export const FLORIDA_DEADLINE_DEFAULTS = {
  escrowDays: 3,
  inspectionDays: 15,
  financingDays: 30,
  appraisalDays: 30,
  titleDaysBeforeClosing: 5,
  titleDaysAfterEffective: 15,
} as const;

export type FieldSpec = { name: string; type: string; required: boolean };

export type DeadlineDraft = { type: DeadlineType; dueDate: string; basis: string };

export type ContractWarning = { code: string; message: string; field?: string };

const STAGE_IDS = new Set<string>(DEAL_STAGES.map((stage) => stage.id));

export function isDealStage(value: string): value is DealStage {
  return STAGE_IDS.has(value);
}

export function isFloridaSmsWindow(date: Date, timeZone: string): boolean {
  return isWithinSendWindow(date, timeZone, FLORIDA_SMS_START_HOUR, FLORIDA_SMS_END_HOUR);
}

export function nextFloridaSmsWindow(date: Date, timeZone: string): Date {
  return nextSendWindow(date, timeZone, FLORIDA_SMS_START_HOUR, FLORIDA_SMS_END_HOUR);
}

export function addCalendarDays(isoDate: string, days: number): string {
  return addDaysKey(isoDate.slice(0, 10), days);
}

export function floridaDeadlines(input: {
  effectiveDate: string;
  closingDate?: string | null;
  dayCounts?: Partial<{
    escrow: number;
    inspection: number;
    financing: number;
    appraisal: number;
    titleDaysBeforeClosing: number;
  }>;
}): DeadlineDraft[] {
  const effective = input.effectiveDate.slice(0, 10);
  const counts = input.dayCounts ?? {};
  const escrow = counts.escrow ?? FLORIDA_DEADLINE_DEFAULTS.escrowDays;
  const inspection = counts.inspection ?? FLORIDA_DEADLINE_DEFAULTS.inspectionDays;
  const financing = counts.financing ?? FLORIDA_DEADLINE_DEFAULTS.financingDays;
  const appraisal = counts.appraisal ?? FLORIDA_DEADLINE_DEFAULTS.appraisalDays;
  const titleBefore = counts.titleDaysBeforeClosing ?? FLORIDA_DEADLINE_DEFAULTS.titleDaysBeforeClosing;
  const closing = input.closingDate?.slice(0, 10) || null;
  const titleDue = closing
    ? addCalendarDays(closing, -titleBefore)
    : addCalendarDays(effective, FLORIDA_DEADLINE_DEFAULTS.titleDaysAfterEffective);
  const rows: DeadlineDraft[] = [
    { type: "escrow", dueDate: addCalendarDays(effective, escrow), basis: `${escrow} days after the effective date` },
    { type: "inspection", dueDate: addCalendarDays(effective, inspection), basis: `${inspection} days after the effective date` },
    { type: "financing", dueDate: addCalendarDays(effective, financing), basis: `${financing} days after the effective date` },
    { type: "appraisal", dueDate: addCalendarDays(effective, appraisal), basis: `${appraisal} days after the effective date` },
    {
      type: "title",
      dueDate: titleDue,
      basis: closing ? `${titleBefore} days before closing` : `${FLORIDA_DEADLINE_DEFAULTS.titleDaysAfterEffective} days after the effective date`,
    },
  ];
  if (closing) rows.push({ type: "closing", dueDate: closing, basis: "Closing date on the deal" });
  return rows;
}

export function deadlineWarnings(input: {
  effectiveDate: string | null;
  closingDate: string | null;
  deadlines: { type: string; dueDate: string }[];
}): ContractWarning[] {
  const warnings: ContractWarning[] = [];
  const effective = input.effectiveDate?.slice(0, 10) || null;
  const closing = input.closingDate?.slice(0, 10) || null;
  if (effective && closing && closing < effective) {
    warnings.push({
      code: "DATE_CONFLICT",
      field: "closing_date",
      message: "The closing date is before the effective date.",
    });
  }
  const byType = new Map(input.deadlines.map((row) => [row.type, row.dueDate.slice(0, 10)]));
  for (const row of input.deadlines) {
    const due = row.dueDate.slice(0, 10);
    if (effective && due < effective && row.type !== "closing") {
      warnings.push({
        code: "DATE_CONFLICT",
        field: row.type,
        message: `The ${row.type} deadline (${due}) is before the effective date (${effective}).`,
      });
    }
    if (closing && row.type !== "closing" && due > closing) {
      warnings.push({
        code: "DATE_CONFLICT",
        field: row.type,
        message: `The ${row.type} deadline (${due}) is after the closing date (${closing}).`,
      });
    }
  }
  const inspection = byType.get("inspection");
  const financing = byType.get("financing");
  if (inspection && financing && inspection > financing) {
    warnings.push({
      code: "DEADLINE_ORDER",
      field: "inspection",
      message: "The inspection period ends after the financing deadline. Confirm both dates against the uploaded form.",
    });
  }
  return warnings;
}

export type AddendumSuggestion = { addendum: "HOA" | "Condo" | "Lead-Based Paint"; reason: string };

export function suggestFloridaAddenda(facts: {
  yearBuilt?: number | null;
  propertyType?: string | null;
  hoa?: boolean | null;
  prose?: string | null;
}): AddendumSuggestion[] {
  const suggestions: AddendumSuggestion[] = [];
  const prose = (facts.prose ?? "").toLowerCase();
  const kind = (facts.propertyType ?? "").toLowerCase();
  if (facts.hoa === true || /\bhoa\b|homeowners association/.test(prose)) {
    suggestions.push({
      addendum: "HOA",
      reason: "The intake says this property has an HOA. Confirm whether your licensed HOA addendum applies. DealSteward does not add HOA terms.",
    });
  }
  if (kind.includes("condo") || /\bcondo(minium)?\b/.test(prose)) {
    suggestions.push({
      addendum: "Condo",
      reason: "The intake describes a condominium. Confirm whether your licensed condo addendum applies. DealSteward does not add condo terms.",
    });
  }
  if (typeof facts.yearBuilt === "number" && Number.isFinite(facts.yearBuilt) && facts.yearBuilt < 1978) {
    suggestions.push({
      addendum: "Lead-Based Paint",
      reason: "The year built is before 1978, when the federal lead-based paint disclosure applies. Confirm against the property facts. DealSteward does not add disclosure language.",
    });
  }
  return suggestions;
}

const FIELD_ALIASES: Record<string, string> = {
  buyer: "buyer",
  buyername: "buyer",
  purchaser: "buyer",
  purchasername: "buyer",
  seller: "seller",
  sellername: "seller",
  propertyaddress: "address",
  address: "address",
  property: "address",
  purchaseprice: "price",
  price: "price",
  salesprice: "price",
  effectivedate: "effective",
  effectivedateofcontract: "effective",
  closingdate: "closing",
  parcel: "parcel",
  parcelid: "parcel",
  mls: "mls",
  mlsnumber: "mls",
  yearbuilt: "year",
  propertytype: "type",
};

function compactKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function canonical(name: string): string {
  return FIELD_ALIASES[compactKey(name)] ?? compactKey(name);
}

function labeled(prose: string, labels: string[]): string | null {
  for (const label of labels) {
    const match = prose.match(new RegExp(`(?:^|\\n)\\s*${label}\\s*[:=-]\\s*(.+)`, "i"));
    if (match?.[1]?.trim()) return match[1].trim();
  }
  return null;
}

function parseLooseDate(value: string): string | null {
  const iso = value.match(/\d{4}-\d{2}-\d{2}/);
  if (iso) return iso[0];
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10);
}

export function mapIntakeToFields(
  fields: FieldSpec[],
  intake: Record<string, string>,
  prose: string,
): { values: Record<string, string>; missing: string[] } {
  const bag = new Map<string, string>();
  for (const [key, value] of Object.entries(intake)) {
    if (value.trim()) bag.set(canonical(key), value.trim());
  }
  const fromProse: Record<string, string | null> = {
    buyer: labeled(prose, ["buyer", "purchaser"]),
    seller: labeled(prose, ["seller"]),
    address: labeled(prose, ["property address", "address"]),
    price: labeled(prose, ["purchase price", "sales price", "price"]),
    effective: labeled(prose, ["effective date"]),
    closing: labeled(prose, ["closing date"]),
    parcel: labeled(prose, ["parcel id", "parcel"]),
    mls: labeled(prose, ["mls number", "mls"]),
  };
  for (const [key, value] of Object.entries(fromProse)) {
    if (value && !bag.has(key)) bag.set(key, value);
  }
  const values: Record<string, string> = {};
  const missing: string[] = [];
  for (const field of fields) {
    const slot = canonical(field.name);
    let raw = bag.get(slot) ?? "";
    if ((slot === "effective" || slot === "closing") && raw) raw = parseLooseDate(raw) ?? raw;
    if (slot === "price" && raw) raw = raw.replace(/[$,\s]/g, "");
    if (raw) values[field.name] = raw;
    else if (field.required) missing.push(field.name);
  }
  return { values, missing };
}

/** Keeps a model-proposed value only when that exact value is already in the intake the agent supplied. */
export function groundedFieldValue(value: string, corpus: string, kind: "text" | "number" | "date"): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 2) return false;
  const haystack = corpus.toLowerCase();
  if (kind === "number") {
    const digits = trimmed.replace(/\D/g, "");
    if (digits.length < 3) return false;
    return haystack.replace(/\D/g, "").includes(digits);
  }
  if (kind === "date") {
    const iso = parseLooseDate(trimmed);
    if (!iso) return false;
    return haystack.includes(iso) || haystack.includes(trimmed.toLowerCase());
  }
  return haystack.includes(trimmed.toLowerCase());
}

export function fieldValueKind(name: string): "text" | "number" | "date" {
  const slot = canonical(name);
  if (slot === "price" || slot === "year") return "number";
  if (slot === "effective" || slot === "closing") return "date";
  return "text";
}

export const LISTING_ROOMS = [
  "Exterior",
  "Entry",
  "Living",
  "Kitchen",
  "Dining",
  "Primary bedroom",
  "Bedroom",
  "Bathroom",
  "Laundry",
  "Office",
  "Garage",
  "Pool",
  "Other",
] as const;

export type ListingRoom = (typeof LISTING_ROOMS)[number];

const ROOM_WORDS: { room: ListingRoom; words: string[] }[] = [
  { room: "Exterior", words: ["exterior", "front", "curb", "outside", "facade"] },
  { room: "Entry", words: ["entry", "foyer", "entryway"] },
  { room: "Living", words: ["living", "family", "greatroom", "great-room"] },
  { room: "Kitchen", words: ["kitchen", "kit"] },
  { room: "Dining", words: ["dining"] },
  { room: "Primary bedroom", words: ["primary", "master", "owner-suite", "ownersuite"] },
  { room: "Bedroom", words: ["bedroom", "bed", "br"] },
  { room: "Bathroom", words: ["bath", "bathroom", "powder"] },
  { room: "Laundry", words: ["laundry", "utility"] },
  { room: "Office", words: ["office", "study", "den"] },
  { room: "Garage", words: ["garage"] },
  { room: "Pool", words: ["pool", "lanai", "patio"] },
];

export function roomFromFilename(filename: string): ListingRoom {
  const lower = filename.toLowerCase();
  for (const entry of ROOM_WORDS) {
    if (entry.words.some((word) => lower.includes(word))) return entry.room;
  }
  return "Other";
}

export function sortListingPhotos<T extends { room: string; index: number }>(photos: T[]): T[] {
  const order = new Map<string, number>(LISTING_ROOMS.map((room, index) => [room, index]));
  return [...photos].sort((a, b) => (order.get(a.room) ?? 99) - (order.get(b.room) ?? 99) || a.index - b.index);
}

export function isListingRoom(value: string): value is ListingRoom {
  return (LISTING_ROOMS as readonly string[]).includes(value);
}
