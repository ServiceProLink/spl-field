import type { DeadlineType } from "./dealsteward";

export const AUTOPILOT_DISCLAIMER =
  "Verify against your contract. These are configurable defaults in the style of a Florida FR/BAR timeline, not a reading of your form.";

export const WIRE_WARNING =
  "Never wire money based on an email; call your title company at a number you already know before sending any funds.";

export const AUTOPILOT_DEFAULTS = {
  inspectionDays: 15,
  financingDays: 30,
  appraisalDays: 30,
  titleEvidenceDays: 5,
  titleCureDays: 5,
  depositDays: 3,
} as const;

export type DayBasis = "calendar" | "business";
export type RollRule = "none" | "weekend" | "weekend_and_holiday";

export type AutopilotTerms = {
  inspectionDays: number;
  financingDays: number;
  appraisalDays: number;
  titleEvidenceDays: number;
  titleCureDays: number;
  depositDays: number;
  closingDate: string | null;
  dayBasis: DayBasis;
  roll: RollRule;
};

export type PlannedDate = { type: DeadlineType; dueDate: string; basis: string };

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function parseIso(iso: string): Date {
  const [year, month, day] = iso.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function formatIso(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function shift(iso: string, days: number): string {
  const date = parseIso(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return formatIso(date);
}

function nthWeekday(year: number, month: number, weekday: number, n: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return formatIso(new Date(Date.UTC(year, month - 1, 1 + offset + (n - 1) * 7)));
}

function lastWeekday(year: number, month: number, weekday: number): string {
  const last = new Date(Date.UTC(year, month, 0));
  const offset = (last.getUTCDay() - weekday + 7) % 7;
  last.setUTCDate(last.getUTCDate() - offset);
  return formatIso(last);
}

function observedFixed(year: number, month: number, day: number): string {
  const date = new Date(Date.UTC(year, month - 1, day));
  const dow = date.getUTCDay();
  if (dow === 6) date.setUTCDate(date.getUTCDate() - 1);
  if (dow === 0) date.setUTCDate(date.getUTCDate() + 1);
  return formatIso(date);
}

/** US federal holidays, observed. Used only when the brokerage turns holiday roll on. */
export function federalHolidays(year: number): Set<string> {
  return new Set([
    observedFixed(year, 1, 1),
    nthWeekday(year, 1, 1, 3),
    nthWeekday(year, 2, 1, 3),
    lastWeekday(year, 5, 1),
    observedFixed(year, 6, 19),
    observedFixed(year, 7, 4),
    nthWeekday(year, 9, 1, 1),
    nthWeekday(year, 10, 1, 2),
    observedFixed(year, 11, 11),
    nthWeekday(year, 11, 4, 4),
    observedFixed(year, 12, 25),
  ]);
}

function closed(iso: string, roll: RollRule): boolean {
  const dow = parseIso(iso).getUTCDay();
  if (dow === 0 || dow === 6) return roll !== "none";
  if (roll !== "weekend_and_holiday") return false;
  const year = Number(iso.slice(0, 4));
  return federalHolidays(year).has(iso) || federalHolidays(year + 1).has(iso) || federalHolidays(year - 1).has(iso);
}

function nextOpen(iso: string, roll: RollRule): string {
  let cursor = iso;
  while (closed(cursor, roll)) cursor = shift(cursor, 1);
  return cursor;
}

export function addContractDays(start: string, days: number, basis: DayBasis, roll: RollRule): string {
  const sign = days < 0 ? -1 : 1;
  const count = Math.abs(days);
  if (basis === "calendar") return nextOpen(shift(start, days), roll);
  let left = count;
  let cursor = start;
  while (left > 0) {
    cursor = shift(cursor, sign);
    const dow = parseIso(cursor).getUTCDay();
    const weekend = dow === 0 || dow === 6;
    const holiday = roll === "weekend_and_holiday" && federalHolidays(Number(cursor.slice(0, 4))).has(cursor);
    if (!weekend && !holiday) left -= 1;
  }
  return nextOpen(cursor, roll);
}

export function autopilotTerms(input: Partial<AutopilotTerms> & { closingDate?: string | null }): AutopilotTerms {
  const num = (value: number | undefined, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(365, Math.round(value))) : fallback);
  const basis: DayBasis = input.dayBasis === "business" ? "business" : "calendar";
  const roll: RollRule = input.roll === "none" || input.roll === "weekend" ? input.roll : "weekend_and_holiday";
  return {
    inspectionDays: num(input.inspectionDays, AUTOPILOT_DEFAULTS.inspectionDays),
    financingDays: num(input.financingDays, AUTOPILOT_DEFAULTS.financingDays),
    appraisalDays: num(input.appraisalDays, AUTOPILOT_DEFAULTS.appraisalDays),
    titleEvidenceDays: num(input.titleEvidenceDays, AUTOPILOT_DEFAULTS.titleEvidenceDays),
    titleCureDays: num(input.titleCureDays, AUTOPILOT_DEFAULTS.titleCureDays),
    depositDays: num(input.depositDays, AUTOPILOT_DEFAULTS.depositDays),
    closingDate: input.closingDate?.slice(0, 10) || null,
    dayBasis: basis,
    roll,
  };
}

export function planContractDates(effectiveDate: string, terms: AutopilotTerms): PlannedDate[] {
  const effective = effectiveDate.slice(0, 10);
  const unit = terms.dayBasis === "business" ? "business days" : "calendar days";
  const deposit = addContractDays(effective, terms.depositDays, terms.dayBasis, terms.roll);
  const inspection = addContractDays(effective, terms.inspectionDays, terms.dayBasis, terms.roll);
  const financing = addContractDays(effective, terms.financingDays, terms.dayBasis, terms.roll);
  const appraisal = addContractDays(effective, terms.appraisalDays, terms.dayBasis, terms.roll);
  const title = terms.closingDate
    ? addContractDays(terms.closingDate, -terms.titleEvidenceDays, terms.dayBasis, terms.roll)
    : addContractDays(effective, 15, terms.dayBasis, terms.roll);
  const cure = addContractDays(title, terms.titleCureDays, terms.dayBasis, terms.roll);
  const rows: PlannedDate[] = [
    { type: "escrow", dueDate: deposit, basis: `Deposit due ${terms.depositDays} ${unit} after the effective date` },
    { type: "inspection", dueDate: inspection, basis: `Inspection period ${terms.inspectionDays} ${unit} after the effective date` },
    { type: "financing", dueDate: financing, basis: `Financing ${terms.financingDays} ${unit} after the effective date` },
    { type: "appraisal", dueDate: appraisal, basis: `Appraisal ${terms.appraisalDays} ${unit} after the effective date` },
    { type: "title", dueDate: title, basis: terms.closingDate ? `Title evidence ${terms.titleEvidenceDays} ${unit} before closing` : "Title evidence 15 days after the effective date" },
    { type: "title_cure", dueDate: cure, basis: `Title cure ${terms.titleCureDays} ${unit} after title evidence` },
  ];
  if (terms.closingDate) rows.push({ type: "closing", dueDate: terms.closingDate, basis: "Closing date on the contract" });
  return rows;
}

export function dateChanges(before: { type: string; dueDate: string }[], after: PlannedDate[]): { type: string; from: string | null; to: string }[] {
  const prior = new Map(before.map((row) => [row.type, row.dueDate.slice(0, 10)]));
  return after
    .filter((row) => prior.get(row.type) !== row.dueDate)
    .map((row) => ({ type: row.type, from: prior.get(row.type) ?? null, to: row.dueDate }));
}

export type CommissionInput = {
  salePrice: number;
  mode: "percent" | "flat";
  grossPercent?: number;
  grossFlat?: number;
  agentSplitPercent: number;
  referralPercent?: number;
  referralFlat?: number;
  franchiseFee?: number;
  transactionFee?: number;
  capAmount?: number | null;
  yearToDateBefore?: number;
};

/** Gross, splits, referral, franchise, transaction fee, and a cap. After the cap the agent keeps the split at 100 percent. */
export function commissionBreakdown(input: CommissionInput) {
  const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
  const gross = input.mode === "flat" ? money(input.grossFlat ?? 0) : money((input.salePrice || 0) * ((input.grossPercent ?? 0) / 100));
  const referral = money(gross * ((input.referralPercent ?? 0) / 100) + (input.referralFlat ?? 0));
  const afterReferral = money(Math.max(0, gross - referral));
  const capped = input.capAmount != null && input.capAmount > 0 && (input.yearToDateBefore ?? 0) >= input.capAmount;
  const split = capped ? 100 : Math.max(0, Math.min(100, input.agentSplitPercent));
  const agentShare = money(afterReferral * (split / 100));
  const brokerageShare = money(afterReferral - agentShare);
  const franchiseFee = money(input.franchiseFee ?? 0);
  const transactionFee = money(input.transactionFee ?? 0);
  const agentNet = money(Math.max(0, agentShare - franchiseFee - transactionFee));
  return { gross, referral, afterReferral, capped, agentSplitPercent: split, agentShare, brokerageShare, franchiseFee, transactionFee, agentNet, brokerageNet: brokerageShare };
}
