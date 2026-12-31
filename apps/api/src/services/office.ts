import { phoneOptedOut, syncCustomerSmsOptOut, SMS_LOG_BLOCK } from "../smsOptOut";
import { assigneesByJob, moveJobAssignee, setJobAssignees } from "./assignees";
import { customerLines } from "./materialLines";
import { matchesCustomerSearch } from "./search";
import { carryEstimatePhotosToJob } from "./photos";
import { autoCreateJobIfEnabled } from "./autoJob";
import { moveVisit, VISIT_SEP, visitsByJob } from "./visits";
import { canDispatch, cleanJobTypes, dateKeyInZone, defaultIncludeFinancing, estimateContactNotice, isValidTimeZone, jobTypeLabel, parseFlakeSwatches, parseIdList, type Role } from "@serviceprolink/shared";
import { ensureTermsHistory, ghlDelivery, listTermsVersions, saveTermsVersion, termsVersionByNumber, withStopFooter } from "./compliance";
import { applyConsentCapture, findCustomerForSend, parseConsentFields, unsubscribeUrl, withEmailUnsubscribe } from "./consentRecords";
import { textUpdatesBlockReason, withFirstSmsNotice, customerEmailUpdatesOn } from "./smsNotice";
import { decodePngDataUrl } from "./png";
import { id, many, one, run, tx, type DB } from "../db";
import { ApiError } from "./errors";
import { companyFeatures, featureOn } from "./features";
import { assertPipelineStage } from "./pipelineStages";
import { copyDefaultChecklist, nextNumber } from "../seed";
import type { AppDeps, SessionUser } from "./types";
import { canSeeCosts, priceBookLookup, priceBookUnitByName } from "./priceBook";
import { rememberSource, resolveSourceName, syncLeadToWon } from "./leads";
import { classifyService } from "./serviceTypes";
import { companyJobTypes, companyServiceTypes } from "./tradeConfig";
import { internalEstimatePayments, internalEstimatePaymentsForList, publicDeposit, publicPaymentOptions, publicWebUrl } from "./payments";
import {
  composeEstimateEmailText,
  composeEstimateText,
  ESTIMATE_EMAIL_DEFAULT,
  ESTIMATE_TEXT_DEFAULT,
  LEGACY_ESTIMATE_EMAIL,
  LEGACY_ESTIMATE_TEXT,
  renderEstimateDocument,
  renderEstimateEmail,
  renderEstimatePdfDocument,
} from "./estimateDocument";
import { appendAddonToJob, customerPhotosForEstimate } from "./p2extras";
import { approvedOptionIds, chosenOptionId, effectiveDepositAmount, lineCountsTowardTotal, priceOption, ruleFromRow, selectedAddonIds } from "./estimatePricing";
import { companyFinancing, enableTierPackages, estimateFinancing, estimateFlakeSwatches, lockApprovalChoices, presentOptionHighlights, resolveApprovalChoices, saveCompanyChoiceSettings, updateOptionPresentation } from "./estimateChoices";
import { ensureGhlContact, ghlFor } from "./ghlConnect";
import {
  DEFAULT_DISCOUNT_LABEL,
  appliedFromType,
  assertDiscountWithinSubtotal,
  listDiscountTypes,
  maxOptionSubtotal,
  parseAppliedDiscount,
  presentLegacyDiscount,
  replaceDiscountTypes,
  typeToApply,
  upsertLegacyDiscount,
  writeAppliedDiscount,
} from "./discountTypes";
import { emitWebhookEvent } from "./outboundWebhooks";

export const PERMISSIONS = [
  "add_edit_jobs",
  "delete_jobs",
  "see_prices",
  "see_contact",
  "chat_customers",
  "edit_customers",
  "update_company",
  "see_full_schedule",
  "edit_footer",
  "see_margins",
  "manage_price_book",
  "see_all_estimates",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

export type Hours = Record<(typeof WEEKDAYS)[number], { open: string; close: string; closed: boolean }>;


function parseServiceArea(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : typeof input === "string" ? input.split(/[\n,]/) : null;
  if (!raw) throw new ApiError(400, "BAD_SERVICE_AREA", "Service area must be a list of cities or ZIP codes.");
  const seen = new Set<string>();
  const area: string[] = [];
  for (const item of raw) {
    const value = String(item ?? "").trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    area.push(value.slice(0, 80));
    if (area.length >= 80) break;
  }
  return area;
}
export function defaultHours(): Hours {
  const day = { open: "07:00", close: "17:00", closed: false };
  const off = { open: "07:00", close: "17:00", closed: true };
  return { mon: day, tue: { ...day }, wed: { ...day }, thu: { ...day }, fri: { ...day }, sat: off, sun: off };
}

export function defaultPermissions(role: Role): Record<Permission, boolean> {
  const all = Object.fromEntries(PERMISSIONS.map((key) => [key, false])) as Record<Permission, boolean>;
  if (role === "owner") {
    for (const key of PERMISSIONS) all[key] = true;
    return all;
  }
  // Dec 6, 2026 (Michael, HCP model): dispatchers ("Office staff") get everything except job cost/profit,
  // which is per person (see_margins, off by default). They can edit the price book and company settings.
  if (role === "dispatcher") {
    return {
      ...all,
      add_edit_jobs: true,
      delete_jobs: true,
      see_prices: true,
      see_contact: true,
      chat_customers: true,
      edit_customers: true,
      update_company: true,
      see_full_schedule: true,
      edit_footer: true,
      manage_price_book: true,
      see_all_estimates: true,
    };
  }
  // Installers ("Field tech"): see prices / take payments / signatures, see customer contact info and text them,
  // and see their own full schedule. Everything else is off unless turned on per person on the Team page.
  return { ...all, add_edit_jobs: true, see_prices: true, see_contact: true, chat_customers: true, see_full_schedule: true };
}

export function permissionsFor(role: Role, json: string | null): Record<Permission, boolean> {
  const base = defaultPermissions(role);
  if (!json) return base;
  try {
    const parsed = JSON.parse(json) as Record<string, boolean>;
    for (const key of PERMISSIONS) if (typeof parsed[key] === "boolean") base[key] = parsed[key];
  } catch {
    /* keep defaults */
  }
  return base;
}

/** The signed-in person's switches: their role's defaults plus anything set on the Team page. Owners always have every switch. */
export function effectivePermissions(db: DB, user: Pick<SessionUser, "id" | "role">): Record<Permission, boolean> {
  if (user.role === "owner") return defaultPermissions("owner");
  const row = one<{ permissions_json: string | null; company_id: string }>(db, `SELECT permissions_json, company_id FROM users WHERE id = ?`, user.id);
  // Settings > Features "Per-person permissions" off: everyone gets their role's defaults.
  if (row && !featureOn(db, row.company_id, "permission_switches")) return defaultPermissions(user.role);
  return permissionsFor(user.role, row?.permissions_json ?? null);
}

export function hasPermission(db: DB, user: Pick<SessionUser, "id" | "role">, key: Permission): boolean {
  return effectivePermissions(db, user)[key];
}

export function assertPermission(user: SessionUser, db: DB, key: Permission): void {
  if (!hasPermission(db, user, key)) throw new ApiError(403, "FORBIDDEN", "Your role does not include that permission.");
}

type CompanyRow = {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  shop_phone: string | null;
  legal_name: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  website: string | null;
  support_email: string | null;
  license_number: string | null;
  footer_message: string | null;
  terms_text: string | null;
  logo_data_url: string | null;
  description: string | null;
  business_hours_json: string | null;
  estimate_payment_terms?: string | null;
  estimate_care_note?: string | null;
  estimate_deposit_percent?: number | null;
  auto_job_on_approval?: number | null;
  default_tax_rate?: number | null;
  service_area_json?: string | null;
  review_url?: string | null;
  estimate_photo_release?: number | null;
  estimate_discount_enabled?: number | null;
  estimate_discount_label?: string | null;
  estimate_discount_percent?: number | null;
  estimate_discount_cap?: number | null;
  auto_send_receipts?: number | null;
  measure_settings_json?: string | null;
};

export { DEFAULT_DISCOUNT_LABEL };

export function loadCompany(db: DB, companyId: string): CompanyRow {
  const row = one<CompanyRow>(db, `SELECT * FROM companies WHERE id = ?`, companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Company not found.");
  return row;
}

export function presentCompany(db: DB, row: CompanyRow) {
  const discountTypes = listDiscountTypes(db, row.id);
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    timezone: row.timezone,
    phone: row.shop_phone,
    legalName: row.legal_name,
    address1: row.address1,
    city: row.city,
    state: row.state,
    postalCode: row.postal_code,
    website: row.website,
    email: row.support_email,
    licenseNumber: row.license_number,
    footerMessage: row.footer_message,
    terms: row.terms_text,
    logoDataUrl: row.logo_data_url,
    description: row.description,
    businessHours: row.business_hours_json ? (JSON.parse(row.business_hours_json) as Hours) : defaultHours(),
    /** Shown on the customer estimate (page, email, PDF) under Payment. Empty = only the deposit line shows. */
    estimatePaymentTerms: row.estimate_payment_terms ?? null,
    /** Shown on the customer estimate as "After your install" (cure times). Empty = hidden. */
    estimateCareNote: row.estimate_care_note ?? null,
    /** Deposit percent new estimates start with (of the chosen option total after discount). Null = no default deposit. */
    estimateDepositPercent: row.estimate_deposit_percent ?? null,
    /** Off by default: when a customer approves an estimate online or pays the deposit, create the job automatically (lands in Needs scheduling). */
    autoJobOnApproval: Boolean(row.auto_job_on_approval),
    /** Saved discount types the office can apply or customize on an estimate. */
    discountTypes,
    /** First enabled type, in the older single-discount shape (kept so existing tests and readers still work). */
    estimateDiscount: presentLegacyDiscount(discountTypes, {
      enabled: row.estimate_discount_enabled,
      label: row.estimate_discount_label,
      percent: row.estimate_discount_percent,
      cap: row.estimate_discount_cap,
    }),
    termsUrl: `/public/companies/${row.slug}/terms`,
    /** Admin setting: automatically text and email a receipt after online card/ACH payments. Off by default. */
    autoSendReceipts: Boolean(row.auto_send_receipts),
    /** Payment terms (days) on new invoices. Null means Net 14. */
    defaultPaymentTermsDays: (row as { default_payment_terms_days?: number | null }).default_payment_terms_days ?? null,
    /** Starting tax percent on new estimates. 0 means no tax unless the office adds it on the estimate. */
    defaultTaxRate: row.default_tax_rate ?? 0,
    serviceArea: row.service_area_json ? (JSON.parse(row.service_area_json) as string[]) : [],
    reviewUrl: row.review_url ?? null,
    measureSettings: (() => {
      try {
        return row.measure_settings_json ? JSON.parse(row.measure_settings_json) : null;
      } catch {
        return null;
      }
    })(),
    /** Default for new jobs: finished-floor photos may be used in marketing and review requests. Off until the office turns it on. */
    estimatePhotoRelease: Boolean(row.estimate_photo_release),
    ...companyFinancingSettings(db, row.id),
  };
}

function companyFinancingSettings(db: DB, companyId: string) {
  const financing = companyFinancing(db, companyId);
  const row = one<{ financing_enabled?: number | null }>(db, `SELECT financing_enabled FROM companies WHERE id = ?`, companyId);
  return {
    financingEnabled: row?.financing_enabled == null ? true : Boolean(row.financing_enabled),
    financingProvider: financing.provider,
    financingUrl: financing.url,
    financingApplyUrl: financing.url,
    financingMinAmount: financing.minAmount,
    financingNote: financing.extraNote,
    financingAvailable: financing.available,
  };
}

export function updateCompany(db: DB, user: SessionUser, input: Record<string, unknown>): ReturnType<typeof presentCompany> {
  assertPermission(user, db, "update_company");
  const current = loadCompany(db, user.companyId);
  const text = (key: string, fallback: string | null) => (input[key] === undefined ? fallback : String(input[key] ?? "").trim() || null);
  const hours = input.businessHours && typeof input.businessHours === "object" ? JSON.stringify(input.businessHours) : current.business_hours_json;
  run(
    db,
    `UPDATE companies SET name = ?, shop_phone = ?, legal_name = ?, address1 = ?, city = ?, state = ?, postal_code = ?,
      website = ?, support_email = ?, license_number = ?, footer_message = ?, terms_text = ?, logo_data_url = ?, description = ?, business_hours_json = ?
     WHERE id = ?`,
    text("name", current.name) || current.name,
    text("phone", current.shop_phone),
    text("legalName", current.legal_name),
    text("address1", current.address1),
    text("city", current.city),
    text("state", current.state),
    text("postalCode", current.postal_code),
    text("website", current.website),
    text("email", current.support_email),
    text("licenseNumber", current.license_number),
    input.footerMessage === undefined ? current.footer_message : String(input.footerMessage ?? ""),
    input.terms === undefined ? current.terms_text : saveTermsVersion(db, user.companyId, String(input.terms ?? ""), user.id, new Date().toISOString()).body,
    input.logoDataUrl === undefined ? current.logo_data_url : String(input.logoDataUrl ?? "") || null,
    input.description === undefined ? current.description : String(input.description ?? ""),
    hours,
    user.companyId,
  );
  if (input.estimatePaymentTerms !== undefined) {
    run(db, `UPDATE companies SET estimate_payment_terms = ? WHERE id = ?`, String(input.estimatePaymentTerms ?? "").trim().slice(0, 1000) || null, user.companyId);
  }
  const optionalPercent = (value: unknown, field: string, max: number): number | null => {
    if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > max) throw new ApiError(400, "BAD_NUMBER", `${field} must be between 0 and ${max.toLocaleString("en-US")}.`);
    return Math.round(n * 100) / 100;
  };
  if (input.autoJobOnApproval !== undefined) {
    run(db, `UPDATE companies SET auto_job_on_approval = ? WHERE id = ?`, input.autoJobOnApproval === true || input.autoJobOnApproval === "true" || input.autoJobOnApproval === 1 ? 1 : 0, user.companyId);
  }
  if (input.estimateDepositPercent !== undefined) {
    run(db, `UPDATE companies SET estimate_deposit_percent = ? WHERE id = ?`, optionalPercent(input.estimateDepositPercent, "Deposit percent", 100), user.companyId);
  }
  if (input.defaultTaxRate !== undefined) {
    run(db, `UPDATE companies SET default_tax_rate = ? WHERE id = ?`, optionalPercent(input.defaultTaxRate, "Default tax rate (%)", 25), user.companyId);
  }
  if (input.serviceArea !== undefined) {
    run(db, `UPDATE companies SET service_area_json = ? WHERE id = ?`, JSON.stringify(parseServiceArea(input.serviceArea)), user.companyId);
  }
  if (input.reviewUrl !== undefined) {
    const raw = String(input.reviewUrl ?? "").trim();
    if (raw && !/^https:\/\//i.test(raw)) throw new ApiError(400, "BAD_REVIEW_URL", "The review link must start with https://.");
    if (raw.length > 300) throw new ApiError(400, "BAD_REVIEW_URL", "That review link is too long.");
    run(db, `UPDATE companies SET review_url = ? WHERE id = ?`, raw || null, user.companyId);
  }
  if (input.estimatePhotoRelease !== undefined) {
    run(db, `UPDATE companies SET estimate_photo_release = ? WHERE id = ?`, input.estimatePhotoRelease === true || input.estimatePhotoRelease === "true" || input.estimatePhotoRelease === 1 || input.estimatePhotoRelease === "on" ? 1 : 0, user.companyId);
  }
  if (input.discountTypes !== undefined) {
    replaceDiscountTypes(db, user.companyId, input.discountTypes);
  } else if (input.estimateDiscount !== undefined && input.estimateDiscount !== null && typeof input.estimateDiscount === "object") {
    upsertLegacyDiscount(db, user.companyId, input.estimateDiscount as Record<string, unknown>);
  }
  if (input.estimateCareNote !== undefined) {
    run(db, `UPDATE companies SET estimate_care_note = ? WHERE id = ?`, String(input.estimateCareNote ?? "").trim().slice(0, 1000) || null, user.companyId);
  }
  if (input.timezone !== undefined && String(input.timezone ?? "").trim() !== current.timezone) {
    const zone = String(input.timezone ?? "").trim();
    if (!isValidTimeZone(zone)) throw new ApiError(400, "BAD_TIMEZONE", "Pick a valid time zone.");
    // The GoHighLevel connection keeps its own copy (quiet hours, reminder times); keep it in step with the company.
    tx(db, () => {
      run(db, `UPDATE companies SET timezone = ? WHERE id = ?`, zone, user.companyId);
      run(db, `UPDATE ghl_connections SET timezone = ? WHERE company_id = ?`, zone, user.companyId);
    });
  }
  if (input.ghlDirectSend !== undefined) {
    run(db, `UPDATE companies SET ghl_direct_send = ? WHERE id = ?`, input.ghlDirectSend ? 1 : 0, user.companyId);
  }
  if (input.defaultPaymentTermsDays !== undefined) {
    const days = input.defaultPaymentTermsDays === null ? null : Number(input.defaultPaymentTermsDays);
    if (days !== null && ![0, 7, 14, 15, 30, 45, 60].includes(days)) throw new ApiError(400, "BAD_TERMS", "Pick due on receipt, Net 7, 14, 15, 30, 45 or 60.");
    run(db, `UPDATE companies SET default_payment_terms_days = ? WHERE id = ?`, days, user.companyId);
  }
  if (input.autoSendReceipts !== undefined) {
    run(db, `UPDATE companies SET auto_send_receipts = ? WHERE id = ?`, input.autoSendReceipts ? 1 : 0, user.companyId);
  }
  saveCompanyChoiceSettings(db, user.companyId, input);
  ensureTermsHistory(db, user.companyId, user.id, new Date().toISOString());
  return presentCompany(db, loadCompany(db, user.companyId));
}

/** Appointment reminder and "On my way" wording (Dawn Menke, Dec 1, 2026). Short, plain, no prices. */
export const ESTIMATE_REMINDER_TEXT = "Hi {Customer First Name}, reminder from {Company Name}: your estimate is tomorrow, {Appointment Date}, {Arrival Window}, at {Service Address}. Questions? Call {Company Phone}.";
export const JOB_REMINDER_TEXT = "Hi {Customer First Name}, reminder from {Company Name}: your job is tomorrow, {Appointment Date}, {Arrival Window}, at {Service Address}. Questions? Call {Company Phone}.";
export const JOB_DAY_OF_TEXT = "Hi {Customer First Name}, reminder from {Company Name}: your job is today, {Appointment Date}, {Arrival Window}, at {Service Address}. Questions? Call {Company Phone}.";
export const ESTIMATE_OMW_TEXT = "Hi {Customer First Name}, {Technician First Name} from {Company Name} is on the way for your estimate at {Service Address}. Questions? Call {Company Phone}.";
export const JOB_OMW_TEXT = "Hi {Customer First Name}, {Technician First Name} from {Company Name} is on the way for your job at {Service Address}. Questions? Call {Company Phone}.";
/** Older one-line defaults. Companies that never edited them get the new wording on startup. */
export const LEGACY_OMW_TEXT = "{Technician First Name} from {Company Name} is en route now.";
export const LEGACY_JOB_REMINDER_TEXT = "Hi {Customer First Name}, {Technician First Name} from {Company Name} is scheduled to arrive {Job Date} {Job Time}.";
/** Email reminder rows start off so each company opts in. Email goes out through the company's own GoHighLevel location (when outbound is on). */
export const NOTIFICATIONS_DEFAULT_OFF = new Set(["invoice_reminder", "job_reminder:email", "job_day_of:email", "estimate_reminder:email"]);

export const NOTIFICATION_DEFAULTS: { key: string; channel: "text" | "email"; name: string; group: string; locked: boolean; subject: string | null; body: string; config?: Record<string, unknown> }[] = [
  { key: "job_scheduled", channel: "text", name: "Scheduled", group: "Jobs", locked: false, subject: null, body: "Hi {Customer First Name}, {Technician First Name} from {Company Name} is scheduled to arrive {Job Date} {Job Time}." },
  { key: "job_omw", channel: "text", name: "On my way", group: "Jobs", locked: false, subject: null, body: JOB_OMW_TEXT },
  { key: "job_finished", channel: "text", name: "Finished", group: "Jobs", locked: false, subject: null, body: "Work with {Company Name} has finished." },
  { key: "job_reminder", channel: "text", name: "Reminder, day before", group: "Jobs", locked: false, subject: null, body: JOB_REMINDER_TEXT, config: { daysBefore: 1, sendLocalTime: "17:00" } },
  { key: "job_reminder", channel: "email", name: "Reminder, day before", group: "Jobs", locked: false, subject: "Reminder: your job with {Company Name} is tomorrow", body: JOB_REMINDER_TEXT, config: { daysBefore: 1, sendLocalTime: "17:00" } },
  { key: "job_day_of", channel: "text", name: "Reminder, morning of", group: "Jobs", locked: false, subject: null, body: JOB_DAY_OF_TEXT, config: { daysBefore: 0, sendLocalTime: "07:00" } },
  { key: "job_day_of", channel: "email", name: "Reminder, morning of", group: "Jobs", locked: false, subject: "Your job with {Company Name} is today", body: JOB_DAY_OF_TEXT, config: { daysBefore: 0, sendLocalTime: "07:00" } },
  { key: "job_cancelled", channel: "text", name: "Cancelled", group: "Jobs", locked: true, subject: null, body: "Your job with {Company Name} at {Service Address} has been cancelled." },
  { key: "estimate_scheduled", channel: "text", name: "Scheduled", group: "Estimates", locked: false, subject: null, body: "Hi {Customer First Name}, {Technician First Name} from {Company Name} is scheduled to arrive {Job Date} {Job Time}." },
  { key: "estimate_omw", channel: "text", name: "On my way", group: "Estimates", locked: false, subject: null, body: ESTIMATE_OMW_TEXT },
  { key: "estimate_reminder", channel: "text", name: "Reminder, day before", group: "Estimates", locked: false, subject: null, body: ESTIMATE_REMINDER_TEXT, config: { daysBefore: 1, sendLocalTime: "17:00" } },
  { key: "estimate_reminder", channel: "email", name: "Reminder, day before", group: "Estimates", locked: false, subject: "Reminder: your estimate with {Company Name} is tomorrow", body: ESTIMATE_REMINDER_TEXT, config: { daysBefore: 1, sendLocalTime: "17:00" } },
  { key: "estimate_finished", channel: "text", name: "Finished", group: "Estimates", locked: false, subject: null, body: "Work with {Company Name} has finished." },
  { key: "estimate_sent", channel: "email", name: "Sent", group: "Estimates", locked: true, subject: "Estimate {Estimate Number} from {Company Name}", body: ESTIMATE_EMAIL_DEFAULT },
  { key: "estimate_sent", channel: "text", name: "Sent", group: "Estimates", locked: true, subject: null, body: ESTIMATE_TEXT_DEFAULT },
  { key: "estimate_followup_1", channel: "text", name: "Follow-up, 1 day", group: "Estimates", locked: false, subject: null, body: "Hi {Customer First Name}, your estimate from {Company Name} is ready to review.", config: { daysAfter: 1 } },
  { key: "estimate_followup_3", channel: "text", name: "Follow-up, 3 days", group: "Estimates", locked: false, subject: null, body: "Hi {Customer First Name}, following up on your estimate from {Company Name}.", config: { daysAfter: 3 } },
  { key: "estimate_followup_5", channel: "text", name: "Follow-up, 5 days", group: "Estimates", locked: false, subject: null, body: "Hi {Customer First Name}, this is a last note on your estimate from {Company Name}.", config: { daysAfter: 5 } },
  { key: "invoice_sent", channel: "email", name: "Sent", group: "Invoices", locked: true, subject: "Invoice {Invoice Number} due from {Company Name}", body: "Hi {Customer First Name}, Thank you for choosing {Company Name}. Please see the attached invoice." },
  { key: "receipt_sent", channel: "text", name: "Payment receipt", group: "Payments", locked: false, subject: null, body: "Hi {Customer First Name}, we received your {Payment Method} payment of {Amount Paid} for {Document Number} from {Company Name}. {Balance Line} View it here: {Pay Link}" },
  { key: "receipt_sent", channel: "email", name: "Payment receipt", group: "Payments", locked: false, subject: "Receipt for {Document Number} from {Company Name}", body: "Hi {Customer First Name},\n\nWe received your {Payment Method} payment of {Amount Paid} for {Document Number} from {Company Name}. {Balance Line}\n\nYou can view it here: {Pay Link}\n\nThank you,\n{Company Name}" },
  { key: "invoice_reminder", channel: "email", name: "Reminder", group: "Invoices", locked: false, subject: "Reminder: invoice {Invoice Number} is due from {Company Name}", body: "Hi {Customer First Name}, this is a reminder from {Company Name} that invoice {Invoice Number} is due.", config: { everyDays: 7, maxReminders: 5, enabled: false } },
  { key: "invoice_reminder", channel: "text", name: "Reminder", group: "Invoices", locked: false, subject: null, body: "Hi {Customer First Name}, a quick reminder from {Company Name} that invoice {Invoice Number} has a balance of {Balance}. You can pay here: {Pay Link}", config: { everyDays: 7, maxReminders: 5 } },
  { key: "review_request", channel: "text", name: "Review request", group: "Reviews", locked: false, subject: null, body: "Thanks for choosing {Company Name}. If you have a minute, tell us how the floor turned out." },
  { key: "review_request", channel: "email", name: "Review request", group: "Reviews", locked: false, subject: "How did the floor turn out?", body: "Thanks for choosing {Company Name}. If you have a minute, tell us how the floor turned out." },
  { key: "team_estimate_viewed", channel: "email", name: "Estimate viewed", group: "Team", locked: false, subject: "Estimate viewed", body: "{Customer Display Name} opened estimate {Estimate Number}." },
  { key: "team_estimate_decided", channel: "email", name: "Estimate approved or declined", group: "Team", locked: false, subject: "Estimate decision", body: "{Customer Display Name} {Decision} estimate {Estimate Number}." },
];

export function listNotifications(db: DB, companyId: string) {
  return many<{ key: string; channel: string; enabled: number; locked: number; subject: string | null; body: string; config_json: string }>(
    db,
    `SELECT key, channel, enabled, locked, subject, body, config_json FROM notification_settings WHERE company_id = ? ORDER BY key, channel`,
    companyId,
  ).map((row) => {
    const meta = NOTIFICATION_DEFAULTS.find((item) => item.key === row.key && item.channel === row.channel);
    return {
      key: row.key,
      channel: row.channel,
      name: meta?.name ?? row.key,
      group: meta?.group ?? "Other",
      enabled: Boolean(row.enabled),
      locked: Boolean(row.locked),
      subject: row.subject,
      body: row.body,
      config: row.config_json ? JSON.parse(row.config_json) : {},
    };
  });
}

export function updateNotification(db: DB, user: SessionUser, key: string, channel: string, input: Record<string, unknown>) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can edit notifications.");
  const row = one<{ locked: number; body: string; subject: string | null; enabled: number; config_json: string }>(
    db,
    `SELECT locked, body, subject, enabled, config_json FROM notification_settings WHERE company_id = ? AND key = ? AND channel = ?`,
    user.companyId,
    key,
    channel,
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "That notification is not on this company.");
  const enabled = input.enabled === undefined ? row.enabled : input.enabled ? 1 : 0;
  if (row.locked && input.enabled === false) throw new ApiError(400, "LOCKED", "This notification stays on.");
  const body = row.locked && input.body === undefined ? row.body : input.body === undefined ? row.body : String(input.body);
  const subject = input.subject === undefined ? row.subject : String(input.subject ?? "");
  let config = row.config_json;
  if (input.config !== undefined) {
    if (!input.config || typeof input.config !== "object" || Array.isArray(input.config)) throw new ApiError(400, "BAD_CONFIG", "Settings must be an object.");
    const next = { ...(row.config_json ? (JSON.parse(row.config_json) as Record<string, unknown>) : {}), ...(input.config as Record<string, unknown>) };
    if (next.sendLocalTime !== undefined && (typeof next.sendLocalTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(next.sendLocalTime))) {
      throw new ApiError(400, "BAD_TIME", "Pick a send time like 17:00.");
    }
    config = JSON.stringify(next);
  }
  run(
    db,
    `UPDATE notification_settings SET enabled = ?, subject = ?, body = ?, config_json = ? WHERE company_id = ? AND key = ? AND channel = ?`,
    row.locked ? 1 : enabled,
    subject,
    body,
    config,
    user.companyId,
    key,
    channel,
  );
  return listNotifications(db, user.companyId).find((item) => item.key === key && item.channel === channel);
}

function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([^{}]+)\}/g, (_, name: string) => vars[name.trim()] ?? "");
}

export function outboundOpen(): boolean {
  return process.env.GHL_ALLOW_OUTBOUND === "1";
}

export function termsLink(deps: AppDeps, slug: string, version?: number): string {
  const base = `${deps.publicApiUrl.replace(/\/$/, "")}/public/companies/${slug}/terms`;
  return version ? `${base}/v/${version}` : base;
}

/** The customer link in texts and emails opens the web approval page (estimate + Approve), not the bare API document. */
export function estimateLink(deps: AppDeps, token: string): string {
  const web = publicWebUrl(deps);
  const api = deps.publicApiUrl.replace(/\/$/, "");
  // Safety: if the web URL was never configured (falls back to a local address) on a public API, keep the API page link,
  // which shows its own "Review & approve estimate" button, rather than texting a customer a localhost link.
  const local = (url: string) => /^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0)(:|\/|$)/.test(url);
  if (local(web) && !local(api)) return `${api}/public/estimates/${token}/page`;
  return `${web}/e/${token}`;
}

export function estimatePdfLink(deps: AppDeps, token: string): string {
  return `${deps.publicApiUrl.replace(/\/$/, "")}/public/estimates/${token}/document.pdf`;
}

export function companyLogoLink(deps: AppDeps, company: { slug: string; logoDataUrl: string | null }): string | null {
  return company.logoDataUrl && /^data:image\/[\w+.-]+[;,]/.test(company.logoDataUrl) ? `${deps.publicApiUrl.replace(/\/$/, "")}/public/companies/${company.slug}/logo` : null;
}

function appendCustomerLinks(body: string, estimateUrl: string, termsUrl: string): string {
  const extra = [`View your estimate: ${estimateUrl}`, `Please make sure to read our Terms and Conditions: ${termsUrl}`];
  return `${body.trim()}\n\n${extra.join("\n")}`;
}

export type OutboxStatus = "blocked" | "draft" | "sent" | "failed";

/**
 * Records one customer message in the outbox and, when the company's delivery is "direct" (GHL_ALLOW_OUTBOUND=1 and the
 * company's own switch on), sends it through that company's GoHighLevel location: texts to the customer's GoHighLevel
 * contact with the company's from-number, emails as a GoHighLevel Email to the same contact.
 * The send happens BEFORE the row is written, so the outbox never says "sent" for something GoHighLevel refused.
 * Team alerts (team: true) have no mail service, so they are saved, never marked sent.
 */
export async function recordCustomerSend(
  deps: AppDeps,
  input: {
    companyId: string;
    estimateId: string | null;
    /** The customer the message is for. Falls back to the estimate's customer. */
    customerId?: string | null;
    /** Staff alert (to the company's own address), not a customer message. */
    team?: boolean;
    channel: "text" | "email";
    to: string | null;
    subject: string | null;
    body: string;
    html: string | null;
    attachmentName: string | null;
    actorId: string | null;
    reason?: string | null;
    forceStatus?: "blocked" | "draft" | "sent";
    /** STOP confirmation and HELP replies. Bypasses marketing opt-out so the one required reply can go out. */
    complianceReply?: boolean;
    /** When true, skip the commercial unsubscribe footer (transactional estimate / invoice / receipt mail). */
    transactional?: boolean;
  },
): Promise<{ id: string; status: OutboxStatus; body: string; reason: string | null }> {
  if (input.channel === "text" && !input.team && !input.complianceReply) {
    input = { ...input, body: withFirstSmsNotice(deps.db, input.companyId, input.to, input.body) };
  }
  const delivery = ghlDelivery(deps.db, input.companyId);
  let status: OutboxStatus = input.forceStatus ?? (delivery === "direct" ? "sent" : delivery);
  let reason: string | null = input.reason ?? (status === "draft" ? "Stored as a draft. Direct GoHighLevel send is off for this company." : status === "blocked" ? "Outbound is off." : null);
  if (status === "sent" && input.team) {
    status = "draft";
    reason = "Team email alerts have no mail service connected yet, so this was saved in the outbox only.";
  } else if (status === "sent" && !input.forceStatus) {
    const outcome = await deliverCustomerMessage(deps, input);
    if (outcome) {
      status = outcome.status;
      reason = outcome.reason;
    }
  }
  let storedBody = input.body;
  let storedHtml = input.html;
  if (input.channel === "email" && !input.team && !input.transactional && !input.complianceReply && (input.to ?? "").trim()) {
    const customer = findCustomerForSend(deps.db, input.companyId, { customerId: input.customerId, estimateId: input.estimateId, to: input.to, channel: "email" });
    if (customer) {
      const unsub = unsubscribeUrl(deps, input.companyId, String(input.to).trim().toLowerCase(), customer.id);
      storedBody = withEmailUnsubscribe(storedBody, unsub);
      storedHtml = storedHtml ? `${storedHtml}<p>To stop commercial emails, <a href="${unsub}">unsubscribe</a> (link works for 30 days).</p>` : storedHtml;
    }
  }
  if (input.channel === "text" && !input.team && !input.complianceReply && status !== "sent" && status !== "blocked") {
    const customer = findCustomerForSend(deps.db, input.companyId, { customerId: input.customerId, estimateId: input.estimateId, to: input.to, channel: "text" });
    const linked = customer ? syncCustomerSmsOptOut(deps.db, input.companyId, customer.id) : false;
    if (linked || phoneOptedOut(deps.db, input.companyId, input.to)) {
      status = "blocked";
      reason = SMS_LOG_BLOCK;
    }
  }
  const messageId = id("out");
  run(
    deps.db,
    `INSERT INTO outbox_messages (id, company_id, estimate_id, channel, to_address, subject, body, html, attachment_name, status, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    messageId,
    input.companyId,
    input.estimateId,
    input.channel,
    input.to,
    input.subject,
    storedBody,
    storedHtml,
    input.attachmentName,
    status,
    reason,
    deps.now().toISOString(),
  );
  if (input.estimateId) {
    run(
      deps.db,
      `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id("eact"),
      input.companyId,
      input.estimateId,
      input.actorId,
      status === "blocked" || status === "failed" ? "send_blocked" : status === "draft" ? "draft" : "sent",
      `${input.channel === "email" ? "Email" : "Text"} ${status}.${status === "failed" && reason ? ` (${reason})` : ""} ${input.body}`,
      deps.now().toISOString(),
    );
  }
  return { id: messageId, status, body: storedBody, reason };
}

/** Sends through the company's own GoHighLevel location. Returns a failure/block outcome, or null when it went out. */
async function deliverCustomerMessage(
  deps: AppDeps,
  input: { companyId: string; estimateId: string | null; customerId?: string | null; channel: "text" | "email"; to: string | null; subject: string | null; body: string; html: string | null; complianceReply?: boolean; transactional?: boolean },
): Promise<{ status: OutboxStatus; reason: string } | null> {
  const customer = findCustomerForSend(deps.db, input.companyId, { customerId: input.customerId, estimateId: input.estimateId, to: input.to, channel: input.channel });
  const loggedSmsOptOut = () => {
    if (input.channel !== "text" || input.complianceReply) return false;
    const linked = customer ? syncCustomerSmsOptOut(deps.db, input.companyId, customer.id) : false;
    return phoneOptedOut(deps.db, input.companyId, input.to) || linked;
  };
  if (loggedSmsOptOut()) return { status: "blocked", reason: SMS_LOG_BLOCK };
  if (!customer) return { status: "failed", reason: "No customer is linked to this message, so it wasn't sent." };
  // The mock client (tests / local) has no real contacts; it records the call against the customer id.
  // Checks that cost nothing come first, so a blocked message never creates anything in GoHighLevel.
  if (input.channel === "text") {
    const updatesBlock = textUpdatesBlockReason(customer);
    if (updatesBlock && !input.complianceReply) return { status: "blocked", reason: updatesBlock };
    if ((customer.phone_type ?? "mobile") !== "mobile" && !input.complianceReply) return { status: "blocked", reason: "Text is only sent to mobile numbers." };
  } else if (!(input.to ?? "").trim()) {
    return { status: "blocked", reason: "No email address on the customer." };
  } else if (!customerEmailUpdatesOn(customer) && !input.complianceReply) {
    return { status: "blocked", reason: customer.email_opted_out ? "This email address is unsubscribed. Commercial email stays off until they opt back in." : "Updates by text and email are turned off for this customer." };
  }
  let contactId = customer.ghl_contact_id || "";
  let mainEmail = (customer.email ?? "").trim().toLowerCase();
  if (!contactId) {
    if (deps.ghl.mode === "mock") {
      // The mock client (tests / local) has no real contacts; it records the call against the customer id.
      contactId = customer.id;
    } else {
      // No GoHighLevel contact yet: find (or make) one in THIS company's own location, save it on the customer, then send.
      const linked = await ensureGhlContact(deps, { companyId: input.companyId, customerId: customer.id, channel: input.channel, emailOverride: input.to });
      if (!linked.ok) return { status: "failed", reason: linked.reason };
      contactId = linked.contactId;
      if (!mainEmail && input.channel === "email") mainEmail = (input.to ?? "").trim().toLowerCase();
    }
  }
  const connection = one<{ location_id: string; sms_from_number: string }>(deps.db, `SELECT location_id, sms_from_number FROM ghl_connections WHERE company_id = ?`, input.companyId);
  if (loggedSmsOptOut()) return { status: "blocked", reason: SMS_LOG_BLOCK };
  try {
    if (input.channel === "text") {
      await ghlFor(deps, input.companyId).sendSms({ locationId: connection?.location_id ?? "", contactId, message: input.body, fromNumber: connection?.sms_from_number ?? "" });
    } else {
      const to = (input.to ?? "").trim().toLowerCase();
      if (!to) return { status: "blocked", reason: "No email address on the customer." };
      const main = mainEmail;
      const commercial = !input.transactional && !input.complianceReply;
      const unsub = commercial ? unsubscribeUrl(deps, input.companyId, to, customer.id) : null;
      const body = unsub ? withEmailUnsubscribe(input.body, unsub) : input.body;
      const html = unsub ? `${input.html ?? escapeEmailHtml(input.body)}<p>To stop commercial emails, <a href="${unsub}">unsubscribe</a> (link works for 30 days).</p>` : (input.html ?? escapeEmailHtml(input.body));
      await ghlFor(deps, input.companyId).sendEmail({
        locationId: connection?.location_id ?? "",
        contactId,
        subject: input.subject ?? "",
        html,
        message: body,
        ...(main && to !== main ? { emailTo: to } : {}),
      });
    }
    return null;
  } catch (error) {
    return { status: "failed", reason: `GoHighLevel didn't accept it: ${error instanceof Error ? error.message : "send failed"}` };
  }
}

function escapeEmailHtml(text: string): string {
  return `<p>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>")}</p>`;
}

type EstimateRow = {
  id: string;
  company_id: string;
  number: string;
  customer_id: string;
  status: string;
  assignee_user_id: string | null;
  scheduled_start: string | null;
  scheduled_end: string | null;
  expiration_date: string | null;
  customer_can_approve: string;
  layout: string;
  summary: string | null;
  lead_source: string | null;
  private_notes: string | null;
  tax_rate: number;
  discount_name: string | null;
  discount_amount: number;
  deposit_amount: number;
  discount_percent?: number | null;
  discount_cap?: number | null;
  deposit_percent?: number | null;
  public_token: string;
  job_id: string | null;
  terms_version_id: string | null;
  approved_terms_version_id: string | null;
  pipeline_stage: string | null;
  job_types?: string | null;
  job_type_other?: string | null;
  pin_lat?: number | null;
  pin_lng?: number | null;
  pin_status?: string | null;
  pin_at?: string | null;
  created_at: string;
  updated_at: string;
};

/** The job type keys saved on an estimate, as saved (a type the company later removed still shows). */
function parseJobTypes(raw: string | null | undefined): string[] {
  if (!raw) return [];
  let list: unknown;
  try { list = JSON.parse(raw); } catch { list = raw.split(","); }
  const keys = (Array.isArray(list) ? list : []).map((key) => String(key).trim()).filter((key) => /^[a-z0-9_]{1,44}$/.test(key));
  return [...new Set(keys)];
}

/** Saves the estimate's job types and the Misc / Other text (only when the request sent them). */
function saveJobTypes(db: DB, estimateId: string, input: Record<string, unknown>) {
  if (input.jobTypes === undefined && input.jobTypeOther === undefined) return;
  if (input.jobTypes !== undefined && !Array.isArray(input.jobTypes) && typeof input.jobTypes !== "string" && input.jobTypes !== null) throw new ApiError(400, "BAD_JOB_TYPES", "Pick job types from the list.");
  if (input.jobTypes !== undefined) {
    // Any type on the company's list (Settings > Company > Trade and job types), plus types already on this
    // estimate (so an estimate made before the company changed its list keeps them). Unknown keys are dropped.
    const row = one<{ company_id: string; job_types: string | null }>(db, `SELECT company_id, job_types FROM estimates WHERE id = ?`, estimateId);
    const catalog = row ? companyJobTypes(db, row.company_id) : [];
    const legacy = parseJobTypes(row?.job_types).filter((key) => !catalog.some((type) => type.key === key)).map((key) => ({ key, label: key }));
    const types = cleanJobTypes(input.jobTypes ?? [], [...catalog.filter((type) => type.key !== "misc"), ...legacy, ...catalog.filter((type) => type.key === "misc")]);
    run(db, `UPDATE estimates SET job_types = ? WHERE id = ?`, types.length ? JSON.stringify(types) : null, estimateId);
    if (!types.includes("misc")) run(db, `UPDATE estimates SET job_type_other = NULL WHERE id = ?`, estimateId);
  }
  if (input.jobTypeOther !== undefined) {
    const text = String(input.jobTypeOther ?? "").trim().slice(0, 80);
    const current = parseJobTypes(one<{ job_types: string | null }>(db, `SELECT job_types FROM estimates WHERE id = ?`, estimateId)?.job_types);
    run(db, `UPDATE estimates SET job_type_other = ? WHERE id = ?`, current.includes("misc") && text ? text : null, estimateId);
  }
}

function lineTotal(qty: number, price: number): number {
  return Math.round(qty * price * 100) / 100;
}

function usd(value: number): string {
  return `$${Number(value || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatQty(value: number): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "0";
  return String(n);
}

function priceBookUnit(db: DB, companyId: string, name: string): string | undefined {
  return priceBookUnitByName(db, companyId, name);
}

type CustomerBrief = { first_name: string; last_name: string; phone: string | null; phone_type: string | null; sms_opted_out: number; updates_enabled?: number | null; email: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null };
type UserBrief = { id: string; name: string; color: string | null };
type OptionRow = { id: string; estimate_id: string; position: number; name: string; description: string | null; recommended?: number | null; highlights_json?: string | null };
type LineRow = { id: string; option_id: string; position: number; kind: string; name: string; qty: number; unit_price: number; unit_cost: number; unit: string | null; item_id: string | null; description: string | null; color: string | null; notes: string | null; optional?: number | null; optional_default?: number | null };
type ActivityRow = { id: string; estimate_id: string; type: string; detail: string; created_at: string; actor_name: string | null };
type ApprovalRow = { estimate_id: string; signer_name: string; ip_address: string | null; user_agent: string | null; signed_at: string; timezone: string; terms_version_id: string | null; consent_given: number | null; consent_text: string | null; option_id: string | null; option_ids?: string | null; selected_addon_ids?: string | null; flake_color?: string | null; approved_total?: number | null; approved_deposit?: number | null };
type DeclineRow = { estimate_id: string; signer_name: string | null; reason: string | null; ip_address: string | null; user_agent: string | null; declined_at: string; timezone: string; terms_version_id: string | null };

type EstimatePresentCache = {
  customers: Map<string, CustomerBrief>;
  users: Map<string, UserBrief>;
  optionsByEstimate: Map<string, OptionRow[]>;
  linesByOption: Map<string, LineRow[]>;
  activityByEstimate: Map<string, ActivityRow[]>;
  approvalByEstimate: Map<string, ApprovalRow>;
  chosenApprovalByEstimate: Map<string, ApprovalRow>;
  declineByEstimate: Map<string, DeclineRow>;
  priceUnits: Map<string, string>;
  features: ReturnType<typeof companyFeatures>;
  financing: ReturnType<typeof companyFinancing>;
  companyFlakes: ReturnType<typeof estimateFlakeSwatches>;
  jobTypes: ReturnType<typeof companyJobTypes>;
  termsSlug: string;
  termsVersions: ReturnType<typeof listTermsVersions>;
  paymentsByEstimate: Map<string, ReturnType<typeof internalEstimatePayments>>;
};

function manyIn<T>(db: DB, sql: string, ids: string[]): T[] {
  if (!ids.length) return [];
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    rows.push(...many<T>(db, `${sql} (${chunk.map(() => "?").join(",")})`, ...chunk));
  }
  return rows;
}

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const list = map.get(id);
    if (list) list.push(row);
    else map.set(id, [row]);
  }
  return map;
}

function loadEstimatePresentCache(db: DB, rows: EstimateRow[]): EstimatePresentCache {
  const companyId = rows[0]?.company_id ?? "";
  const estimateIds = rows.map((row) => row.id);
  const customerIds = [...new Set(rows.map((row) => row.customer_id))];
  const assigneeIds = [...new Set(rows.map((row) => row.assignee_user_id).filter((id): id is string => Boolean(id)))];
  const customers = new Map(manyIn<CustomerBrief & { id: string }>(db, `SELECT id, first_name, last_name, phone, phone_type, sms_opted_out, updates_enabled, email, address1, city, state, postal_code FROM customers WHERE id IN`, customerIds).map((row) => [row.id, row]));
  const users = new Map(manyIn<UserBrief>(db, `SELECT id, name, color FROM users WHERE id IN`, assigneeIds).map((row) => [row.id, row]));
  const options = manyIn<OptionRow>(db, `SELECT id, estimate_id, position, name, description, recommended, highlights_json FROM estimate_options WHERE estimate_id IN`, estimateIds)
    .sort((a, b) => a.position - b.position);
  const optionsByEstimate = groupBy(options, (row) => row.estimate_id);
  const lines = manyIn<LineRow>(db, `SELECT id, option_id, position, kind, name, qty, unit_price, unit_cost, unit, item_id, description, color, notes, optional, optional_default FROM estimate_lines WHERE option_id IN`, options.map((row) => row.id))
    .sort((a, b) => a.position - b.position);
  const activity = manyIn<ActivityRow>(db, `SELECT a.id, a.estimate_id, a.type, a.detail, a.created_at, u.name AS actor_name FROM estimate_activity a LEFT JOIN users u ON u.id = a.actor_id WHERE a.estimate_id IN`, estimateIds)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const approvals = manyIn<ApprovalRow>(db, `SELECT estimate_id, signer_name, ip_address, user_agent, signed_at, timezone, terms_version_id, consent_given, consent_text, option_id, option_ids, selected_addon_ids, flake_color, approved_total, approved_deposit FROM estimate_approvals WHERE estimate_id IN`, estimateIds)
    .sort((a, b) => b.signed_at.localeCompare(a.signed_at));
  const approvalByEstimate = new Map<string, ApprovalRow>();
  const chosenApprovalByEstimate = new Map<string, ApprovalRow>();
  for (const row of approvals) {
    if (!approvalByEstimate.has(row.estimate_id)) approvalByEstimate.set(row.estimate_id, row);
    if (row.option_id && !chosenApprovalByEstimate.has(row.estimate_id)) chosenApprovalByEstimate.set(row.estimate_id, row);
  }
  const declines = manyIn<DeclineRow>(db, `SELECT estimate_id, signer_name, reason, ip_address, user_agent, declined_at, timezone, terms_version_id FROM estimate_declines WHERE estimate_id IN`, estimateIds)
    .sort((a, b) => b.declined_at.localeCompare(a.declined_at));
  const declineByEstimate = new Map<string, DeclineRow>();
  for (const row of declines) if (!declineByEstimate.has(row.estimate_id)) declineByEstimate.set(row.estimate_id, row);
  const priceUnits = new Map<string, string>();
  if (companyId) {
    for (const item of many<{ name: string; unit: string }>(db, `SELECT name, unit FROM price_book_items WHERE company_id = ? ORDER BY archived DESC`, companyId)) {
      if (item.unit) priceUnits.set(item.name, item.unit);
    }
  }
  const cache: EstimatePresentCache = {
    customers,
    users,
    optionsByEstimate,
    linesByOption: groupBy(lines, (row) => row.option_id),
    activityByEstimate: groupBy(activity, (row) => row.estimate_id),
    approvalByEstimate,
    chosenApprovalByEstimate,
    declineByEstimate,
    priceUnits,
    features: companyId ? companyFeatures(db, companyId) : companyFeatures(db, rows[0]?.company_id ?? ""),
    financing: companyId ? companyFinancing(db, companyId) : companyFinancing(db, ""),
    companyFlakes: companyId ? estimateFlakeSwatches(db, companyId, null) : [],
    jobTypes: companyId ? companyJobTypes(db, companyId) : [],
    termsSlug: companyId ? one<{ slug: string }>(db, `SELECT slug FROM companies WHERE id = ?`, companyId)?.slug ?? "" : "",
    termsVersions: companyId ? listTermsVersions(db, companyId) : [],
    paymentsByEstimate: new Map(),
  };
  cache.paymentsByEstimate = internalEstimatePaymentsForList(db, rows.map((row) => ({ id: row.id, depositDue: cachedDepositAmount(row, cache) })));
  return cache;
}

function cachedAddonIds(row: EstimateRow, cache: EstimatePresentCache): string[] {
  const approval = cache.approvalByEstimate.get(row.id);
  if (approval) return parseIdList((row as EstimateRow & { selected_addon_ids?: string | null }).selected_addon_ids);
  const ids: string[] = [];
  for (const option of cache.optionsByEstimate.get(row.id) ?? []) {
    for (const line of cache.linesByOption.get(option.id) ?? []) {
      if (line.optional && line.optional_default) ids.push(line.id);
    }
  }
  return ids;
}

function cachedChosenOptionId(row: EstimateRow, cache: EstimatePresentCache): string | null {
  const options = cache.optionsByEstimate.get(row.id) ?? [];
  const approval = cache.chosenApprovalByEstimate.get(row.id);
  if (approval?.option_id && options.some((option) => option.id === approval.option_id)) return approval.option_id;
  const recommended = options.find((option) => option.recommended);
  return recommended?.id ?? options[0]?.id ?? null;
}

function cachedApprovedOptionIds(row: EstimateRow, cache: EstimatePresentCache): string[] {
  const approval = cache.chosenApprovalByEstimate.get(row.id);
  if (!approval?.option_id) return [];
  const options = new Set((cache.optionsByEstimate.get(row.id) ?? []).map((option) => option.id));
  return (approval.option_ids || approval.option_id || "").split(",").map((value) => value.trim()).filter((value) => options.has(value));
}

function cachedOptionSubtotal(optionId: string, cache: EstimatePresentCache, addonIds: string[]): number {
  const selected = new Set(addonIds);
  const lines = cache.linesByOption.get(optionId) ?? [];
  return Math.round(lines.reduce((sum, line) => (lineCountsTowardTotal(line, selected) ? sum + Math.round((Number(line.qty) || 0) * (Number(line.unit_price) || 0) * 100) / 100 : sum), 0) * 100) / 100;
}

function cachedDepositAmount(row: EstimateRow, cache: EstimatePresentCache): number {
  const storedAmount = row.deposit_amount;
  if (row.deposit_percent == null || !Number.isFinite(Number(row.deposit_percent))) return Math.round((Number(storedAmount) || 0) * 100) / 100;
  const approvedDeposit = (row as EstimateRow & { approved_deposit?: number | null }).approved_deposit;
  if (approvedDeposit != null && Number.isFinite(Number(approvedDeposit))) return Math.round(Number(approvedDeposit) * 100) / 100;
  const addons = cachedAddonIds(row, cache);
  const approved = cachedApprovedOptionIds(row, cache);
  const rule = ruleFromRow(row);
  if (approved.length > 1) return priceOption(rule, Math.round(approved.reduce((sum, value) => sum + cachedOptionSubtotal(value, cache, addons), 0) * 100) / 100).deposit;
  const optionId = cachedChosenOptionId(row, cache);
  return priceOption(rule, optionId ? cachedOptionSubtotal(optionId, cache, addons) : 0).deposit;
}

function versionBriefFromCache(cache: EstimatePresentCache, versionId: string | null) {
  if (!versionId) return null;
  const version = cache.termsVersions.find((item) => item.id === versionId);
  if (!version) return null;
  const latest = cache.termsVersions.at(-1);
  return { id: version.id, version: version.version, newer: Boolean(latest && latest.version > version.version) };
}

function financingFromCache(cache: EstimatePresentCache, includeFinancing: number | null | undefined, total: number) {
  const company = cache.financing;
  if (!company.available) return { ...company, enabled: false, includeFinancing: false };
  const include = includeFinancing == null ? defaultIncludeFinancing(true, total, company.minAmount) : Boolean(includeFinancing);
  return { ...company, enabled: include, includeFinancing: include };
}

export function presentEstimate(db: DB, row: EstimateRow, cache = loadEstimatePresentCache(db, [row])) {
  const rule = ruleFromRow(row);
  const customer = cache.customers.get(row.customer_id);
  const assignee = row.assignee_user_id ? cache.users.get(row.assignee_user_id) ?? null : null;
  const addonIds = cachedAddonIds(row, cache);
  const selectedAddons = new Set(addonIds);
  const options = (cache.optionsByEstimate.get(row.id) ?? []).map((option) => {
    const lines = (cache.linesByOption.get(option.id) ?? []).map((line) => ({
      id: line.id,
      position: line.position,
      kind: line.kind,
      name: line.name,
      unit: line.unit || cache.priceUnits.get(line.name) || priceBookUnit(db, row.company_id, line.name) || null,
      itemId: line.item_id,
      description: line.description,
      color: line.color,
      notes: line.notes,
      qty: Number(line.qty) || 0,
      unitPrice: Number(line.unit_price) || 0,
      unitCost: Number(line.unit_cost) || 0,
      total: lineTotal(line.qty, line.unit_price),
      optional: Boolean(line.optional),
      optionalDefault: Boolean(line.optional_default),
    }));
    const subtotal = Math.round(lines.reduce((sum, line) => (lineCountsTowardTotal(line, selectedAddons) ? sum + line.total : sum), 0) * 100) / 100;
    const totals = priceOption(rule, subtotal);
    return { id: option.id, position: option.position, name: option.name, description: option.description, recommended: Boolean(option.recommended), highlights: presentOptionHighlights(option.highlights_json), lines, subtotal, totals: { ...totals, monthly: null } };
  });
  // Money is about the approved option (or the first one before approval).
  const chosenId = cachedChosenOptionId(row, cache);
  const chosen = options.find((option) => option.id === chosenId) ?? options[0];
  const subtotal = chosen?.subtotal ?? 0;
  const discount = chosen?.totals.discount ?? 0;
  const tax = chosen?.totals.tax ?? 0;
  const total = chosen?.totals.total ?? 0;
  const cost = chosen?.lines.reduce((sum, line) => sum + line.qty * line.unitCost, 0) ?? 0;
  const activity = cache.activityByEstimate.get(row.id) ?? [];
  const financing = financingFromCache(cache, (row as EstimateRow & { include_financing?: number | null }).include_financing, total);
  const parsedFlakes = parseFlakeSwatches((row as EstimateRow & { flake_swatches_json?: string | null }).flake_swatches_json);
  const flakeSwatches = parsedFlakes.length ? parsedFlakes : cache.companyFlakes;
  return {
    id: row.id,
    companyId: row.company_id,
    number: row.number,
    status: row.status,
    scheduledStart: row.scheduled_start,
    scheduledEnd: row.scheduled_end,
    expirationDate: row.expiration_date,
    customerCanApprove: row.customer_can_approve,
    layout: row.layout,
    packageMode: cache.features.goodBetterBest && (row as EstimateRow & { package_mode?: string | null }).package_mode === "tiers" ? "tiers" : "single",
    offerFlakePicker: cache.features.flakeColorPicker && Boolean((row as EstimateRow & { offer_flake_picker?: number | null }).offer_flake_picker),
    flakeSwatches,
    selectedFlakeColor: (row as EstimateRow & { selected_flake_color?: string | null }).selected_flake_color ?? null,
    selectedAddonIds: addonIds,
    financing,
    includeFinancing: financing.includeFinancing,
    financingAvailable: cache.financing.available,
    summary: row.summary,
    /** Job / area types chosen on the estimate ("garage", "patio", ...), plus the typed text for Misc / Other. */
    jobTypes: parseJobTypes(row.job_types),
    jobTypeOther: row.job_type_other ?? null,
    jobTypeLabel: jobTypeLabel(parseJobTypes(row.job_types), row.job_type_other, cache.jobTypes),
    /** Satellite pin the estimator confirmed or dragged (null until they do). */
    pin: row.pin_lat != null && row.pin_lng != null ? { lat: row.pin_lat, lng: row.pin_lng, status: row.pin_status ?? "confirmed", at: row.pin_at ?? null } : null,
    leadSource: row.lead_source,
    bookingHold: (row as { booking_hold?: string | null }).booking_hold ?? null,
    privateNotes: row.private_notes,
    taxRate: row.tax_rate,
    discountName: row.discount_name,
    discountAmount: discount,
    /** Set when the discount is a percent of each option subtotal (stored on the estimate when applied). */
    discountPercent: rule.discountPercent,
    discountCap: rule.discountCap,
    /** "percent" or "amount". Null when this estimate has no discount. */
    discountKind: rule.discountPercent !== null && rule.discountPercent > 0 ? "percent" as const : (Number(rule.discountAmount) > 0 ? "amount" as const : null),
    /** The flat discount stored on older estimates (used only when discountPercent is null). */
    discountFlatAmount: rule.discountAmount,
    depositAmount: cachedDepositAmount(row, cache),
    /** Set when the deposit is a percent of the chosen option total (copied from Settings when the estimate is created). */
    depositPercent: rule.depositPercent,
    chosenOptionId: chosen?.id ?? null,
    publicToken: row.public_token,
    firstViewedAt: (row as EstimateRow & { first_viewed_at?: string | null }).first_viewed_at ?? null,
    lastViewedAt: (row as EstimateRow & { last_viewed_at?: string | null }).last_viewed_at ?? null,
    viewCount: Number((row as EstimateRow & { view_count?: number | null }).view_count ?? 0) || 0,
    jobId: row.job_id,
    pipelineStage: (row as EstimateRow & { pipeline_stage?: string | null }).pipeline_stage ?? null,
    wonAt: (row as EstimateRow & { won_at?: string | null }).won_at ?? null,
    updatedAt: (row as EstimateRow & { updated_at?: string | null }).updated_at ?? null,
    canUndoWon: Boolean((row as EstimateRow & { won_undo_json?: string | null }).won_undo_json),
    termsVersionId: row.terms_version_id,
    approvedTermsVersionId: row.approved_terms_version_id,
    customer: customer
      ? {
          id: row.customer_id,
          firstName: customer.first_name,
          phoneType: customer.phone_type || "mobile",
          smsOptedOut: Boolean(customer.sms_opted_out),
          sendUpdates: customer.sms_opted_out ? false : customer.updates_enabled !== 0,
          lastName: customer.last_name,
          phone: customer.phone,
          email: customer.email,
          address1: customer.address1,
          city: customer.city,
          state: customer.state,
          postalCode: customer.postal_code,
        }
      : null,
    assignee: assignee ? { id: assignee.id, name: assignee.name, color: assignee.color } : null,
    options,
    subtotal,
    tax,
    total,
    cost: Math.round(cost * 100) / 100,
    profit: Math.round((total - cost) * 100) / 100,
    activity: activity.map((item) => ({ id: item.id, type: item.type, detail: item.detail, createdAt: item.created_at, actorName: item.actor_name })),
    termsSlug: cache.termsSlug,
    termsVersion: versionBriefFromCache(cache, row.terms_version_id),
    approvedTermsVersion: versionBriefFromCache(cache, row.approved_terms_version_id),
    approval: approvalBriefFromRow(cache.approvalByEstimate.get(row.id) ?? null),
    decline: declineBriefFromRow(cache.declineByEstimate.get(row.id) ?? null),
    payments: cache.paymentsByEstimate.get(row.id) ?? internalEstimatePayments(db, row.id, row.deposit_amount),
    createdAt: row.created_at,
  };
}

export function presentEstimates(db: DB, rows: EstimateRow[]) {
  if (!rows.length) return [];
  const cache = loadEstimatePresentCache(db, rows);
  return rows.map((row) => presentEstimate(db, row, cache));
}

function versionBrief(db: DB, companyId: string, versionId: string | null) {
  if (!versionId) return null;
  const version = one<{ id: string; version: number }>(db, `SELECT id, version FROM terms_versions WHERE id = ? AND company_id = ?`, versionId, companyId);
  if (!version) return null;
  const latest = listTermsVersions(db, companyId).at(-1);
  return { id: version.id, version: version.version, newer: Boolean(latest && latest.version > version.version) };
}

function approvalBriefFromRow(row: ApprovalRow | null) {
  if (!row) return null;
  return {
    signerName: row.signer_name,
    ipAddress: row.ip_address,
    userAgent: row.user_agent,
    signedAt: row.signed_at,
    timezone: row.timezone,
    termsVersionId: row.terms_version_id,
    consentGiven: Boolean(row.consent_given),
    consentText: row.consent_text,
    optionId: row.option_id,
    selectedAddonIds: parseIdList(row.selected_addon_ids),
    flakeColor: row.flake_color ?? null,
    approvedTotal: row.approved_total ?? null,
    approvedDeposit: row.approved_deposit ?? null,
  };
}

function declineBriefFromRow(row: DeclineRow | null) {
  if (!row) return null;
  return { signerName: row.signer_name, reason: row.reason, ipAddress: row.ip_address, userAgent: row.user_agent, declinedAt: row.declined_at, timezone: row.timezone };
}

function approvalBrief(db: DB, estimateId: string) {
  return approvalBriefFromRow(one<ApprovalRow>(
    db,
    `SELECT estimate_id, signer_name, ip_address, user_agent, signed_at, timezone, terms_version_id, consent_given, consent_text, option_id, option_ids, selected_addon_ids, flake_color, approved_total, approved_deposit FROM estimate_approvals WHERE estimate_id = ? ORDER BY signed_at DESC LIMIT 1`,
    estimateId,
  ) ?? null);
}

function declineBrief(db: DB, estimateId: string) {
  return declineBriefFromRow(one<DeclineRow>(
    db,
    `SELECT estimate_id, signer_name, reason, ip_address, user_agent, declined_at, timezone, terms_version_id FROM estimate_declines WHERE estimate_id = ? ORDER BY declined_at DESC LIMIT 1`,
    estimateId,
  ) ?? null);
}

function loadEstimate(db: DB, companyId: string, estimateId: string): EstimateRow {
  const row = one<EstimateRow>(db, `SELECT * FROM estimates WHERE id = ? AND company_id = ?`, estimateId, companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  return row;
}

export function listEstimates(db: DB, user: SessionUser, options: { q?: string; customerId?: string } = {}) {
  // Crew only see estimates assigned to them; the office sees all.
  // Field users with "See all estimates" (sales estimators) see every estimate too.
  const office = canDispatch(user.role) || hasPermission(db, user, "see_all_estimates");
  const params: string[] = [user.companyId];
  let sql = `SELECT * FROM estimates WHERE company_id = ?`;
  if (!office) {
    sql += ` AND assignee_user_id = ?`;
    params.push(user.id);
  }
  if (options.customerId) {
    sql += ` AND customer_id = ?`;
    params.push(options.customerId);
  }
  sql += ` ORDER BY created_at DESC`;
  const rows = many<EstimateRow>(db, sql, ...params);
  const q = options.q?.trim() ?? "";
  if (!q) return presentEstimates(db, rows);
  // Search by the estimate's customer (name, address, phone, email) or the estimate number, before the heavier present step.
  const customers = new Map(
    many<{ id: string; first_name: string; last_name: string; phone: string | null; email: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null }>(
      db,
      `SELECT id, first_name, last_name, phone, email, address1, city, state, postal_code FROM customers WHERE company_id = ?`,
      user.companyId,
    ).map((c) => [c.id, { firstName: c.first_name, lastName: c.last_name, phone: c.phone, email: c.email, address1: c.address1, city: c.city, state: c.state, postalCode: c.postal_code }]),
  );
  return presentEstimates(db, rows.filter((row) => matchesCustomerSearch(customers.get(row.customer_id) ?? {}, q, [row.number])));
}

export function getEstimate(db: DB, user: SessionUser, estimateId: string) {
  const row = loadEstimate(db, user.companyId, estimateId);
  if (!canDispatch(user.role) && row.assignee_user_id !== user.id && !hasPermission(db, user, "see_all_estimates")) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  return presentEstimate(db, row);
}

function nextEstimateNumber(db: DB, companyId: string): string {
  run(db, `INSERT INTO counters (company_id, name, value) VALUES (?, 'estimate', 1000) ON CONFLICT(company_id, name) DO NOTHING`, companyId);
  // Skip numbers already taken (seeded/demo rows), instead of failing the insert with a 500.
  for (;;) {
    run(db, `UPDATE counters SET value = value + 1 WHERE company_id = ? AND name = 'estimate'`, companyId);
    const row = one<{ value: number }>(db, `SELECT value FROM counters WHERE company_id = ? AND name = 'estimate'`, companyId);
    const number = `EST-${row?.value ?? 1001}`;
    if (!one(db, `SELECT 1 FROM estimates WHERE company_id = ? AND number = ?`, companyId, number)) return number;
  }
}

export function createEstimate(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can create estimates.");
  const first = String(input.firstName ?? "").trim();
  if (!first) throw new ApiError(400, "NAME_REQUIRED", "Customer first name is required.");
  validateEstimateInput(input);
  if (input.assigneeUserId && !one(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, String(input.assigneeUserId), user.companyId)) {
    throw new ApiError(400, "BAD_USER", "That team member isn't on this company.");
  }
  const now = deps.now().toISOString();
  const customerId = typeof input.customerId === "string" ? input.customerId : id("cus");
  const estimateId = id("est");
  if (input.leadSource) rememberSource(deps.db, user.companyId, String(input.leadSource));
  const optionId = id("opt");
  if (typeof input.customerId === "string") {
    const owned = one(deps.db, `SELECT id FROM customers WHERE id = ? AND company_id = ?`, input.customerId, user.companyId);
    if (!owned) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
  }
  tx(deps.db, () => {
    if (typeof input.customerId !== "string") {
      run(
        deps.db,
        `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, updated_at)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        customerId,
        user.companyId,
        first,
        String(input.lastName ?? "").trim(),
        input.phone ? String(input.phone) : null,
        input.email ? String(input.email) : null,
        input.address1 ? String(input.address1) : null,
        input.city ? String(input.city) : null,
        input.state ? String(input.state) : null,
        input.postalCode ? String(input.postalCode) : null,
        now,
      );
    }
    const number = nextEstimateNumber(deps.db, user.companyId);
    const expiration = new Date(deps.now());
    expiration.setUTCMonth(expiration.getUTCMonth() + 12);
    run(
      deps.db,
      `INSERT INTO estimates (
        id, company_id, number, customer_id, status, assignee_user_id, scheduled_start, scheduled_end, expiration_date,
        customer_can_approve, layout, summary, lead_source, private_notes, public_token, created_at, updated_at, deposit_percent, tax_rate
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'one', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      estimateId,
      user.companyId,
      number,
      customerId,
      input.scheduledStart ? "scheduled" : "unscheduled",
      input.assigneeUserId ? String(input.assigneeUserId) : null,
      input.scheduledStart ? String(input.scheduledStart) : null,
      input.scheduledEnd ? String(input.scheduledEnd) : null,
      expiration.toISOString().slice(0, 10),
      input.layout ? String(input.layout) : "simple",
      input.summary ? String(input.summary) : null,
      input.leadSource ? String(input.leadSource).trim().slice(0, 60) : "Office",
      input.privateNotes ? String(input.privateNotes) : null,
      id("pub").replace(/_/g, ""),
      now,
      now,
      // New estimates start with the company's deposit percent and tax rate from Settings (stored here so later Settings changes don't move them).
      loadCompany(deps.db, user.companyId).estimate_deposit_percent ?? null,
      loadCompany(deps.db, user.companyId).default_tax_rate ?? 0,
    );
    run(deps.db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES (?, ?, 1, 'Option #1', NULL)`, optionId, estimateId);
    run(
      deps.db,
      `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, ?, 'created', ?, ?)`,
      id("eact"),
      user.companyId,
      estimateId,
      user.id,
      "Estimate created. Nothing was sent to the customer.",
      now,
    );
    saveJobTypes(deps.db, estimateId, input);
  });
  applyConsentCapture(deps.db, user.companyId, parseConsentFields(input), {
    source: "office_estimate",
    actorId: user.id,
    customerId,
    phone: input.phone ? String(input.phone) : null,
    email: input.email ? String(input.email) : null,
  }, now);
  return getEstimate(deps.db, user, estimateId);
}

const ESTIMATE_STATUSES = ["unscheduled", "needs_scheduling", "scheduled", "on_my_way", "finished", "awaiting_approval", "customer_approved", "pro_approved", "declined", "lost", "canceled"];
const MAX_MONEY = 1_000_000;

function boundedNumber(value: unknown, field: string, min: number, max: number): number {
  const n = typeof value === "string" && value.trim() === "" ? 0 : Number(value ?? 0);
  if (!Number.isFinite(n) || n < min || n > max) throw new ApiError(400, "BAD_NUMBER", `${field} must be between ${min.toLocaleString("en-US")} and ${max.toLocaleString("en-US")}.`);
  return Math.round(n * 10000) / 10000;
}

function validateEstimateInput(input: Record<string, unknown>) {
  if (input.status !== undefined && (typeof input.status !== "string" || !ESTIMATE_STATUSES.includes(input.status))) throw new ApiError(400, "BAD_STATUS", "That isn't an estimate status.");
  if (input.taxRate !== undefined) input.taxRate = boundedNumber(input.taxRate, "Tax rate (%)", 0, 25);
  if (input.discountAmount !== undefined) input.discountAmount = boundedNumber(input.discountAmount, "Discount", 0, MAX_MONEY);
  if (input.depositAmount !== undefined) input.depositAmount = boundedNumber(input.depositAmount, "Deposit", 0, MAX_MONEY);
  for (const key of ["scheduledStart", "scheduledEnd"] as const) {
    const value = input[key];
    if (value !== undefined && value !== null && value !== "" && (typeof value !== "string" || Number.isNaN(Date.parse(value)))) throw new ApiError(400, "BAD_DATE", "That date and time isn't valid.");
  }
  if (typeof input.scheduledStart === "string" && typeof input.scheduledEnd === "string" && input.scheduledStart && input.scheduledEnd && Date.parse(input.scheduledEnd) < Date.parse(input.scheduledStart)) {
    throw new ApiError(400, "BAD_TIME_RANGE", "The end time is before the start time.");
  }
  if (input.pipelineStage !== undefined && (typeof input.pipelineStage !== "string" || input.pipelineStage.length > 60)) throw new ApiError(400, "BAD_STAGE", "That isn't a pipeline stage.");
  if (input.lines !== undefined && !Array.isArray(input.lines)) throw new ApiError(400, "BAD_LINES", "Lines must be a list.");
  if (Array.isArray(input.lines)) {
    if (input.lines.length > 200) throw new ApiError(400, "BAD_LINES", "An option can have up to 200 lines.");
    for (const line of input.lines) {
      if (!line || typeof line !== "object") throw new ApiError(400, "BAD_LINES", "Each line needs a name, quantity and price.");
      const item = line as Record<string, unknown>;
      item.qty = boundedNumber(item.qty, "Quantity", 0, 1_000_000);
      item.unitPrice = boundedNumber(item.unitPrice, "Price", -MAX_MONEY, MAX_MONEY);
      if (item.unitCost !== undefined && item.unitCost !== null) item.unitCost = boundedNumber(item.unitCost, "Unit cost", 0, MAX_MONEY);
    }
  }
}

export function updateEstimate(db: DB, user: SessionUser, estimateId: string, input: Record<string, unknown>) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can edit estimates.");
  if (typeof input.pipelineStage === "string") assertPipelineStage("estimates", input.pipelineStage);
  const row = loadEstimate(db, user.companyId, estimateId);
  validateEstimateInput(input);
  const seesCost = canSeeCosts(db, user);
  // Editors who can't see costs never set them, and existing line costs survive their edits.
  const previousLines = many<{ id: string; name: string; item_id: string | null; unit_cost: number; optional: number | null; optional_default: number | null }>(db, `SELECT id, name, item_id, unit_cost, optional, optional_default FROM estimate_lines WHERE option_id = ?`, String(input.optionId ?? ""));
  const previousCost = new Map(
    previousLines.flatMap((line) => [
      [line.id, Number(line.unit_cost) || 0],
      [`name:${line.name}`, Number(line.unit_cost) || 0],
    ]),
  );
  const previousById = new Map(previousLines.map((line) => [line.id, line]));
  if (input.assigneeUserId && !one(db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, String(input.assigneeUserId), user.companyId)) {
    throw new ApiError(400, "BAD_USER", "That team member isn't on this company.");
  }
  const now = new Date().toISOString();
  run(
    db,
    `UPDATE estimates SET status = ?, assignee_user_id = ?, scheduled_start = ?, scheduled_end = ?, expiration_date = ?,
      customer_can_approve = ?, layout = ?, summary = ?, lead_source = ?, private_notes = ?, tax_rate = ?, discount_name = ?,
      discount_amount = ?, deposit_amount = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    input.status === undefined ? row.status : String(input.status),
    input.assigneeUserId === undefined ? row.assignee_user_id : input.assigneeUserId ? String(input.assigneeUserId) : null,
    input.scheduledStart === undefined ? row.scheduled_start : input.scheduledStart ? String(input.scheduledStart) : null,
    input.scheduledEnd === undefined ? row.scheduled_end : input.scheduledEnd ? String(input.scheduledEnd) : null,
    input.expirationDate === undefined ? row.expiration_date : input.expirationDate ? String(input.expirationDate) : null,
    input.customerCanApprove === undefined ? row.customer_can_approve : String(input.customerCanApprove) === "multiple" ? "multiple" : "one",
    input.layout === undefined ? row.layout : String(input.layout),
    input.summary === undefined ? row.summary : String(input.summary ?? ""),
    input.leadSource === undefined ? row.lead_source : resolveSourceName(db, user.companyId, input.leadSource),
    input.privateNotes === undefined ? row.private_notes : String(input.privateNotes ?? ""),
    input.taxRate === undefined ? row.tax_rate : Number(input.taxRate) || 0,
    input.discountName === undefined ? row.discount_name : String(input.discountName ?? ""),
    input.discountAmount === undefined ? row.discount_amount : Number(input.discountAmount) || 0,
    input.depositAmount === undefined ? row.deposit_amount : Number(input.depositAmount) || 0,
    now,
    row.id,
    user.companyId,
  );
  const nextStatus = input.status === undefined ? row.status : String(input.status);
  if (nextStatus === "finished" || nextStatus === "canceled" || nextStatus === "declined" || nextStatus === "lost") {
    run(db, `UPDATE tracking_sessions SET status = ?, lat = NULL, lng = NULL, revoked_at = COALESCE(revoked_at, ?), revoke_reason = COALESCE(revoke_reason, ?), updated_at = ? WHERE company_id = ? AND kind = 'estimate' AND ref_id = ? AND revoked_at IS NULL`, nextStatus === "finished" ? "complete" : "arrived", now, nextStatus === "finished" ? "complete" : "arrived", now, user.companyId, row.id);
  }
  saveJobTypes(db, row.id, input);
  // A flat deposit typed by the office replaces a percent deposit; depositPercent (0-100, or null) sets a percent one.
  if (input.depositPercent !== undefined) {
    const value = input.depositPercent === null || input.depositPercent === "" ? null : boundedNumber(input.depositPercent, "Deposit percent", 0, 100);
    run(db, `UPDATE estimates SET deposit_percent = ? WHERE id = ? AND company_id = ?`, value, row.id, user.companyId);
  } else if (input.depositAmount !== undefined) {
    run(db, `UPDATE estimates SET deposit_percent = NULL WHERE id = ? AND company_id = ?`, row.id, user.companyId);
  }
  const approved = row.status === "customer_approved" || row.status === "pro_approved";
  const discountEdit =
    input.discount !== undefined ||
    input.applyCompanyDiscount !== undefined ||
    input.applyDiscountTypeId !== undefined ||
    input.discountAmount !== undefined ||
    input.discountName !== undefined ||
    input.discountPercent !== undefined ||
    input.discountCap !== undefined;
  if (approved && discountEdit) {
    throw new ApiError(409, "APPROVED", "This estimate was already approved, so its discount can't be changed.");
  }
  // discount: { label, kind: "percent"|"amount", value, cap? } or null to remove. Also applyDiscountTypeId / applyCompanyDiscount.
  if (input.discount !== undefined) {
    const parsed = input.discount === null ? null : parseAppliedDiscount(input.discount as Record<string, unknown>);
    if (parsed && parsed.percent === null) assertDiscountWithinSubtotal(parsed.amount, maxOptionSubtotal(db, row.id, input));
    writeAppliedDiscount(db, row.id, parsed);
  } else if (input.applyCompanyDiscount !== undefined || input.applyDiscountTypeId !== undefined) {
    if (input.applyCompanyDiscount === false && input.applyDiscountTypeId === undefined) {
      writeAppliedDiscount(db, row.id, null);
    } else {
      const type = typeToApply(listDiscountTypes(db, user.companyId), typeof input.applyDiscountTypeId === "string" ? input.applyDiscountTypeId : null);
      const applied = appliedFromType(type);
      if (applied.percent === null) assertDiscountWithinSubtotal(applied.amount, maxOptionSubtotal(db, row.id, input));
      writeAppliedDiscount(db, row.id, applied);
    }
  } else if (input.discountPercent !== undefined || input.discountCap !== undefined) {
    const percent = input.discountPercent === undefined ? row.discount_percent : (input.discountPercent === null || input.discountPercent === "" ? null : boundedNumber(input.discountPercent, "Discount percent", 0, 100));
    const cap = input.discountCap === undefined ? row.discount_cap : (input.discountCap === null || input.discountCap === "" ? null : boundedNumber(input.discountCap, "Discount maximum", 0, MAX_MONEY));
    const name = input.discountName === undefined ? row.discount_name : String(input.discountName ?? "").trim().slice(0, 80) || "Discount";
    writeAppliedDiscount(db, row.id, { name, percent: percent ?? null, cap: cap ?? null, amount: 0 });
  } else if (input.discountAmount !== undefined) {
    // A flat discount typed by the office replaces a percent discount.
    const amount = Number(input.discountAmount) || 0;
    assertDiscountWithinSubtotal(amount, maxOptionSubtotal(db, row.id, input));
    const name = input.discountName === undefined ? row.discount_name : String(input.discountName ?? "").trim().slice(0, 80) || "Discount";
    writeAppliedDiscount(db, row.id, amount > 0 || name ? { name: name || "Discount", percent: null, cap: null, amount } : null);
  }
  if (Array.isArray(input.lines) && !input.optionId) {
    // Older screens could send lines before the option tab loaded; save them to the first option instead of dropping them.
    const first = one<{ id: string }>(db, `SELECT id FROM estimate_options WHERE estimate_id = ? ORDER BY position LIMIT 1`, row.id);
    if (!first) throw new ApiError(400, "NO_OPTION", "Add an option before saving lines.");
    input.optionId = first.id;
  }
  if (Array.isArray(input.lines) && input.optionId) {
    const option = one(db, `SELECT id FROM estimate_options WHERE id = ? AND estimate_id = ?`, String(input.optionId), row.id);
    if (!option) throw new ApiError(404, "NOT_FOUND", "Option not found.");
    run(db, `DELETE FROM estimate_lines WHERE option_id = ? AND company_id = ?`, String(input.optionId), user.companyId);
    input.lines.forEach((line, index) => {
      const item = line as Record<string, unknown>;
      const itemId = typeof item.itemId === "string" && item.itemId ? item.itemId : null;
      const picked = priceBookLookup(db, user.companyId, itemId);
      // Lines picked from the price book keep the internal cost even when the editor can't see costs.
      const kept = previousCost.get(String(item.id ?? "")) ?? previousCost.get(`name:${String(item.name ?? "")}`);
      const unitCost = seesCost && item.unitCost !== undefined && item.unitCost !== null ? Number(item.unitCost) || 0 : kept ?? picked?.unitCost ?? 0;
      const prior = typeof item.id === "string" ? previousById.get(item.id) : undefined;
      const lineId = prior ? prior.id : id("line");
      const optional = item.optional === undefined ? Boolean(prior?.optional) : Boolean(item.optional);
      const optionalDefault = item.optionalDefault === undefined ? Boolean(prior?.optional_default) : Boolean(item.optionalDefault);
      run(
        db,
        `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost, unit, item_id, description, color, notes, optional, optional_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        lineId,
        String(input.optionId),
        index + 1,
        item.kind === "material" ? "material" : "service",
        String(item.name ?? "Service"),
        Number(item.qty) || 0,
        Number(item.unitPrice) || 0,
        unitCost,
        typeof item.unit === "string" && item.unit ? item.unit : picked?.unit ?? null,
        picked ? itemId : null,
        typeof item.description === "string" && item.description.trim() ? item.description.trim().slice(0, 400) : null,
        typeof item.color === "string" && item.color.trim() ? item.color.trim().slice(0, 100) : null,
        typeof item.notes === "string" && item.notes.trim() ? item.notes.trim().slice(0, 400) : null,
        optional ? 1 : 0,
        optional && optionalDefault ? 1 : 0,
      );
    });
  }
  if (typeof input.pipelineStage === "string") {
    run(db, `UPDATE estimates SET pipeline_stage = ? WHERE id = ? AND company_id = ?`, input.pipelineStage, row.id, user.companyId);
  }
  if (input.renameOption && typeof input.renameOption === "object") {
    const rename = input.renameOption as Record<string, unknown>;
    const name = typeof rename.name === "string" ? rename.name.trim() : "";
    if (!name || name.length > 80) throw new ApiError(400, "BAD_OPTION", "Option name is required (under 80 characters).");
    const option = one(db, `SELECT id FROM estimate_options WHERE id = ? AND estimate_id = ?`, String(rename.id ?? ""), row.id);
    if (!option) throw new ApiError(404, "NOT_FOUND", "Option not found.");
    run(db, `UPDATE estimate_options SET name = ? WHERE id = ? AND company_id = ?`, name, String(rename.id), user.companyId);
  }
  if (typeof input.removeOptionId === "string") {
    const option = one(db, `SELECT id FROM estimate_options WHERE id = ? AND estimate_id = ?`, input.removeOptionId, row.id);
    if (!option) throw new ApiError(404, "NOT_FOUND", "Option not found.");
    const count = one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM estimate_options WHERE estimate_id = ?`, row.id)?.n ?? 0;
    if (count <= 1) throw new ApiError(409, "LAST_OPTION", "An estimate needs at least one option. Delete the estimate instead.");
    if (row.status === "customer_approved" || row.status === "pro_approved") throw new ApiError(409, "APPROVED", "The customer already approved this estimate, so its options are locked.");
    run(db, `DELETE FROM estimate_lines WHERE option_id = ? AND company_id = ?`, input.removeOptionId, user.companyId);
    run(db, `DELETE FROM estimate_options WHERE id = ? AND company_id = ?`, input.removeOptionId, user.companyId);
  }
  if (input.addOption === true) {
    const count = one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM estimate_options WHERE estimate_id = ?`, row.id);
    run(
      db,
      `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES (?, ?, ?, ?, NULL)`,
      id("opt"),
      row.id,
      (count?.n ?? 0) + 1,
      `Option #${(count?.n ?? 0) + 1}`,
    );
  }
  if (input.enableTiers === true) {
    if (!featureOn(db, user.companyId, "goodBetterBest")) throw new ApiError(403, "FEATURE_OFF", "Good / Better / Best packages are turned off for this company. The owner can turn them on in Settings > Features.", { feature: "goodBetterBest" });
    if (row.status === "customer_approved" || row.status === "pro_approved") throw new ApiError(409, "APPROVED", "The customer already approved this estimate, so its packages are locked.");
    enableTierPackages(db, row.id);
  }
  if (input.packageMode === "single" || input.packageMode === "tiers") {
    if (!featureOn(db, user.companyId, "goodBetterBest")) throw new ApiError(403, "FEATURE_OFF", "Good / Better / Best packages are turned off for this company. The owner can turn them on in Settings > Features.", { feature: "goodBetterBest" });
    run(db, `UPDATE estimates SET package_mode = ? WHERE id = ? AND company_id = ?`, input.packageMode, row.id, user.companyId);
  }
  if (input.offerFlakePicker !== undefined) {
    if (!featureOn(db, user.companyId, "flakeColorPicker")) throw new ApiError(403, "FEATURE_OFF", "The flake color picker is turned off for this company. The owner can turn it on in Settings > Features.", { feature: "flakeColorPicker" });
    run(db, `UPDATE estimates SET offer_flake_picker = ? WHERE id = ? AND company_id = ?`, input.offerFlakePicker ? 1 : 0, row.id, user.companyId);
  }
  if (input.includeFinancing !== undefined) {
    if (!featureOn(db, user.companyId, "financingCalculator")) throw new ApiError(403, "FEATURE_OFF", "Customer financing is turned off for this company. The owner can turn it on in Settings > Features.", { feature: "financingCalculator" });
    const on = input.includeFinancing === true || input.includeFinancing === "true" || input.includeFinancing === 1 || input.includeFinancing === "on";
    run(db, `UPDATE estimates SET include_financing = ? WHERE id = ? AND company_id = ?`, on ? 1 : 0, row.id, user.companyId);
  }
  updateOptionPresentation(db, row.id, input);
  return getEstimate(db, user, row.id);
}

/** Customer-safe document inputs for an estimate (public estimate + company), plus every customer link. */
function customerDocument(deps: AppDeps, row: EstimateRow) {
  const { company: profile, estimate, payments } = publicEstimate(deps.db, row.public_token);
  const company = { ...profile, payment: payments };
  // Approved version, else the version pinned at send, else the company's latest (the one a send would pin).
  const pinned = estimate.approvedTermsVersion?.version ?? estimate.termsVersion?.version ?? listTermsVersions(deps.db, row.company_id).at(-1)?.version;
  const approveUrl = estimateLink(deps, row.public_token);
  // The deposit link is the same estimate page, opened on the deposit box. Only offered when this company can take the
  // deposit online, the estimate has a deposit, and the link is the web page (not the API fallback page).
  const depositOnline = Boolean(payments?.enabled) && Number(estimate.deposit?.amount) > 0 && approveUrl.includes("/e/");
  const links = {
    approveUrl,
    depositUrl: depositOnline ? `${approveUrl}?pay=deposit` : null,
    termsUrl: termsLink(deps, company.slug, pinned),
    pdfUrl: estimatePdfLink(deps, row.public_token),
    logoUrl: companyLogoLink(deps, company),
  };
  return { company, estimate, links };
}

/** Builds the exact email (subject, text, HTML) and text message the customer gets. Used by send and by the preview. */
export function buildEstimateMessages(deps: AppDeps, companyId: string, row: EstimateRow) {
  const { company, estimate, links } = customerDocument(deps, row);
  const templates = listNotifications(deps.db, companyId);
  const emailTemplate = templates.find((item) => item.key === "estimate_sent" && item.channel === "email");
  const textTemplate = templates.find((item) => item.key === "estimate_sent" && item.channel === "text");
  const customer = estimate.customer;
  const vars = {
    "Customer First Name": customer?.firstName ?? "",
    "Customer Display Name": `${customer?.firstName ?? ""} ${customer?.lastName ?? ""}`.trim(),
    "Company Name": company.name,
    "Company Phone": company.phone ?? "",
    "Estimate Number": estimate.number,
  };
  // Companies that never edited the old one-line defaults get the new wording.
  const emailBody = !emailTemplate || emailTemplate.body.trim() === LEGACY_ESTIMATE_EMAIL ? ESTIMATE_EMAIL_DEFAULT : emailTemplate.body;
  const textBody = !textTemplate || textTemplate.body.trim() === LEGACY_ESTIMATE_TEXT ? ESTIMATE_TEXT_DEFAULT : textTemplate.body;
  const emailMessage = fill(emailBody, vars);
  return {
    links,
    email: {
      enabled: Boolean(emailTemplate?.enabled),
      to: one<{ email: string | null }>(deps.db, `SELECT email FROM customers WHERE id = ?`, row.customer_id)?.email ?? null,
      subject: fill(emailTemplate?.subject ?? "Estimate {Estimate Number} from {Company Name}", vars),
      body: composeEstimateEmailText(emailMessage, { ...links, financingUrl: estimate.financing?.enabled ? estimate.financing.url || estimate.financing.applyUrl : null }),
      html: renderEstimateEmail(company, estimate, emailMessage, links),
      attachmentName: `${estimate.number}.pdf`,
    },
    text: {
      enabled: Boolean(textTemplate?.enabled),
      body: withStopFooter(composeEstimateText(fill(textBody, vars), { ...links, financingUrl: estimate.financing?.enabled ? estimate.financing.url || estimate.financing.applyUrl : null }, company.phone)),
    },
  };
}

/** Office preview of the exact customer email and text. Records nothing and sends nothing. */
export function previewEstimateSend(deps: AppDeps, user: SessionUser, estimateId: string) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can preview estimate messages.");
  const row = loadEstimate(deps.db, user.companyId, estimateId);
  const built = buildEstimateMessages(deps, user.companyId, row);
  const estimate = presentEstimate(deps.db, row);
  return { ...built, textTo: estimate.customer?.phone ?? null, outbound: outboundOpen() ? "open" : "blocked" };
}

export async function sendEstimate(deps: AppDeps, user: SessionUser, estimateId: string, input: Record<string, unknown>) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can send estimates.");
  const row = loadEstimate(deps.db, user.companyId, estimateId);
  const estimate = presentEstimate(deps.db, row);
  const terms = ensureTermsHistory(deps.db, user.companyId, user.id, deps.now().toISOString());
  const pinnedId = row.terms_version_id ?? terms.id;
  const pinned = listTermsVersions(deps.db, user.companyId).find((item) => item.id === pinnedId) ?? terms;
  if (!row.terms_version_id) {
    run(deps.db, `UPDATE estimates SET terms_version_id = ? WHERE id = ? AND company_id = ?`, pinned.id, row.id, user.companyId);
    row.terms_version_id = pinned.id;
  }
  const built = buildEstimateMessages(deps, user.companyId, row);
  const results = [];
  if (input.email !== false && built.email.enabled) {
    results.push(
      await recordCustomerSend(deps, {
        companyId: user.companyId,
        estimateId: row.id,
        channel: "email",
        to: estimate.customer?.email ?? null,
        subject: built.email.subject,
        body: built.email.body,
        html: built.email.html,
        attachmentName: built.email.attachmentName,
        actorId: user.id,
        transactional: true,
      }),
    );
  }
  if (input.text !== false && built.text.enabled) {
    const phoneType = estimate.customer?.phoneType ?? "mobile";
    const optedOut = Boolean(estimate.customer?.smsOptedOut);
    const updatesOff = estimate.customer?.sendUpdates === false && !optedOut;
    const textBlock = !estimate.customer?.phone
      ? "No phone number on the customer."
      : optedOut
        ? "This number is opted out. Texting stays off until they reply START."
        : updatesOff
          ? "Updates by text and email are turned off for this customer."
        : phoneType !== "mobile"
          ? `Text is only sent to mobile numbers. This number is a ${phoneType}.`
          : null;
    results.push(
      await recordCustomerSend(deps, {
        companyId: user.companyId,
        estimateId: row.id,
        channel: "text",
        to: estimate.customer?.phone ?? null,
        subject: null,
        body: built.text.body,
        html: null,
        attachmentName: null,
        actorId: user.id,
        reason: textBlock,
        forceStatus: textBlock ? "blocked" : undefined,
      }),
    );
  }
  run(deps.db, `UPDATE estimates SET status = 'awaiting_approval', sent_at = COALESCE(sent_at, ?), updated_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), deps.now().toISOString(), row.id, user.companyId);
  emitWebhookEvent(deps.db, user.companyId, "estimate.sent", { kind: "estimate", id: row.id });
  return { estimate: getEstimate(deps.db, user, row.id), messages: results, outbound: outboundOpen() ? "open" : "blocked" };
}


function syncWonLeadFromEstimate(db: DB, user: SessionUser, estimateId: string, now: string) {
  const estimate = getEstimate(db, user, estimateId);
  const customer = estimate.customer;
  const lead = syncLeadToWon(db, {
    companyId: user.companyId,
    customerId: customer?.id ?? null,
    firstName: customer?.firstName ?? "Customer",
    lastName: customer?.lastName ?? "",
    phone: customer?.phone,
    email: customer?.email,
    address1: customer?.address1,
    city: customer?.city,
    state: customer?.state,
    postalCode: customer?.postalCode,
    source: estimate.leadSource,
    value: estimate.total,
    assigneeUserId: estimate.assignee?.id ?? null,
    note: `Won from estimate ${estimate.number}.`,
    now,
  });
  return { estimate, lead };
}

export function copyEstimateToJob(deps: AppDeps, user: SessionUser, estimateId: string) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can copy an estimate to a job.");
  let row = loadEstimate(deps.db, user.companyId, estimateId);
  if (!row.job_id && (row as { addon_job_id?: string | null }).addon_job_id) {
    appendAddonToJob(deps.db, row.id, approvedOptionIds(deps.db, row.id), deps.now().toISOString());
    row = loadEstimate(deps.db, user.companyId, estimateId);
  }
  if (row.job_id) {
    const now = deps.now().toISOString();
    const synced = syncWonLeadFromEstimate(deps.db, user, row.id, now);
    return { estimate: synced.estimate, jobId: row.job_id, lead: synced.lead };
  }
  const estimate = presentEstimate(deps.db, row);
  const now = deps.now().toISOString();
  const jobId = id("job");
  tx(deps.db, () => {
    const number = nextNumber(deps.db, user.companyId);
    run(
      deps.db,
      `INSERT INTO jobs (
        id, company_id, number, customer_id, office_id, crew_id, assignee_user_id, title, status, work_type, sales_notes,
        monetary_value, address1, city, state, postal_code, scheduled_start, scheduled_end, source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 'scheduled', 'install', ?, ?, ?, ?, ?, ?, NULL, NULL, 'estimate', ?, ?)`,
      jobId,
      user.companyId,
      number,
      row.customer_id,
      user.officeId,
      row.assignee_user_id,
      `Estimate ${row.number}`,
      estimate.summary,
      estimate.total,
      estimate.customer?.address1 ?? null,
      estimate.customer?.city ?? null,
      estimate.customer?.state ?? null,
      estimate.customer?.postalCode ?? null,
      now,
      now,
    );
    copyDefaultChecklist(deps.db, jobId);
    if (row.assignee_user_id) setJobAssignees(deps.db, jobId, [row.assignee_user_id]);
    // Gap 21: once the customer approved specific options, only those go into the job (before approval: all lines, as before).
    const approvedIds = approvedOptionIds(deps.db, row.id);
    const approvedOnly = approvedIds.length ? new Set(approvedIds) : null;
    const copiedAddons = new Set(selectedAddonIds(deps.db, row.id));
    const copiedLines = many<{ id: string; option_id: string; kind: string; name: string; description: string | null; color: string | null; notes: string | null; unit: string | null; qty: number; unit_price: number; item_id: string | null; optional?: number | null }>(
      deps.db,
      `SELECT l.id, l.option_id, l.kind, l.name, l.description, l.color, l.notes, l.unit, l.qty, l.unit_price, l.item_id, l.optional
       FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id
       WHERE o.estimate_id = ? ORDER BY o.position, l.position`,
      row.id,
    ).filter((line) => (!approvedOnly || approvedOnly.has(line.option_id)) && lineCountsTowardTotal(line, copiedAddons));
    copiedLines.forEach((line, index) => {
      run(
        deps.db,
        `INSERT INTO job_lines (id, company_id, job_id, position, kind, name, description, color, notes, unit, qty, unit_price, item_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id("jline"),
        user.companyId,
        jobId,
        index + 1,
        line.kind === "material" ? "material" : "service",
        line.name,
        line.description,
        line.color,
        line.notes,
        line.unit,
        Number(line.qty) || 0,
        Number(line.unit_price) || 0,
        line.item_id,
      );
    });
    carryEstimatePhotosToJob(deps, row.id, jobId);
    // GB-9: the job keeps the estimate's lead source and gets a service type for reporting.
    const lineNames = many<{ name: string }>(deps.db, `SELECT l.name FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id WHERE o.estimate_id = ? ORDER BY o.position, l.position`, row.id).map((line) => line.name).join(" ");
    run(deps.db, `UPDATE jobs SET lead_source = ?, service_type = ? WHERE id = ? AND company_id = ?`, row.lead_source, classifyService(`${lineNames} ${estimate.summary ?? ""}`, companyServiceTypes(deps.db, row.company_id)), jobId, user.companyId);
    // The card moves to Won Job on the pipeline whichever button made the job.
    run(deps.db, `UPDATE estimates SET job_id = ?, status = 'customer_approved', pipeline_stage = 'Won Job', updated_at = ? WHERE id = ? AND company_id = ?`, jobId, now, row.id, user.companyId);
    run(
      deps.db,
      `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, ?, 'copied', ?, ?)`,
      id("eact"),
      user.companyId,
      row.id,
      user.id,
      `Copied to job ${number}. No message was sent.`,
      now,
    );
  });
  const stamped = deps.now().toISOString();
  const synced = syncWonLeadFromEstimate(deps.db, user, row.id, stamped);
  // Copy to job / Mark won approves the estimate for the customer; tell outside tools unless it was already approved.
  if (row.status !== "customer_approved" && row.status !== "pro_approved") emitWebhookEvent(deps.db, user.companyId, "estimate.approved", { kind: "estimate", id: row.id });
  return { estimate: synced.estimate, jobId, lead: synced.lead };
}

export function toPublicEstimate(estimate: ReturnType<typeof presentEstimate>) {
  return {
    id: estimate.id,
    number: estimate.number,
    status: estimate.status,
    expirationDate: estimate.expirationDate,
    customerCanApprove: estimate.customerCanApprove,
    layout: estimate.layout,
    packageMode: estimate.packageMode,
    offerFlakePicker: estimate.offerFlakePicker,
    flakeSwatches: estimate.flakeSwatches,
    selectedFlakeColor: estimate.selectedFlakeColor,
    selectedAddonIds: estimate.selectedAddonIds,
    financing: estimate.financing,
    includeFinancing: estimate.includeFinancing,
    summary: estimate.summary,
    jobTypeLabel: estimate.jobTypeLabel,
    createdAt: estimate.createdAt,
    taxRate: estimate.taxRate,
    discountName: estimate.discountName,
    discountAmount: estimate.discountAmount,
    discountPercent: estimate.discountPercent,
    discountCap: estimate.discountCap,
    depositAmount: estimate.depositAmount,
    depositPercent: estimate.depositPercent,
    subtotal: estimate.subtotal,
    tax: estimate.tax,
    total: estimate.total,
    customer: estimate.customer
      ? {
          firstName: estimate.customer.firstName,
          lastName: estimate.customer.lastName,
          address1: estimate.customer.address1,
          city: estimate.customer.city,
          state: estimate.customer.state,
          postalCode: estimate.customer.postalCode,
        }
      : null,
    options: estimate.options.map((option) => ({
      id: option.id,
      position: option.position,
      name: option.name,
      description: option.description,
      recommended: option.recommended,
      highlights: option.highlights,
      subtotal: option.subtotal,
      // Customer-safe per-option money (no cost): subtotal, discount, tax, total, deposit.
      totals: option.totals,
      lines: option.lines.map((line) => ({
        id: line.id,
        position: line.position,
        kind: line.kind,
        name: line.name,
        description: line.description,
        color: line.color,
        unit: line.unit,
        qty: Number(line.qty) || 0,
        unitPrice: line.unitPrice,
        total: line.total,
        optional: line.optional,
        optionalDefault: line.optionalDefault,
      })),
    })),
    termsSlug: estimate.termsSlug,
    termsVersion: estimate.termsVersion,
    approvedTermsVersion: estimate.approvedTermsVersion,
    approval: estimate.approval,
    decline: estimate.decline ? { signerName: estimate.decline.signerName, reason: estimate.decline.reason, declinedAt: estimate.decline.declinedAt, timezone: estimate.decline.timezone } : null,
  };
}

function withDeposit(db: DB, row: EstimateRow, estimate: ReturnType<typeof toPublicEstimate>) {
  return { ...estimate, deposit: publicDeposit(db, row.id, row.deposit_amount) };
}

export function declinePublicEstimate(deps: AppDeps, token: string, input: Record<string, unknown>, meta?: { ip?: string; userAgent?: string }) {
  const row = one<EstimateRow>(deps.db, `SELECT * FROM estimates WHERE public_token = ?`, token);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  if (row.status === "customer_approved" || row.status === "pro_approved") throw new ApiError(409, "ALREADY_APPROVED", "This estimate was already approved, so it can't be declined here. Please contact the company.");
  if (row.status === "declined") return publicEstimate(deps.db, token);
  const reason = String(input.reason ?? "").trim().slice(0, 1000) || null;
  const signer = String(input.signerName ?? "").trim().slice(0, 120) || null;
  const now = deps.now().toISOString();
  const companyRow = loadCompany(deps.db, row.company_id);
  const ip = meta?.ip || "0.0.0.0";
  const userAgent = meta?.userAgent || "";
  // The card moves to the Lost column. The customer's reason is kept; nothing is deleted and the office can move it back.
  run(deps.db, `UPDATE estimates SET status = 'declined', pipeline_stage = 'Lost', updated_at = ? WHERE id = ?`, now, row.id);
  run(
    deps.db,
    `INSERT INTO estimate_declines (id, company_id, estimate_id, signer_name, reason, ip_address, user_agent, declined_at, timezone, terms_version_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id("decl"),
    row.company_id,
    row.id,
    signer,
    reason,
    ip,
    userAgent,
    now,
    companyRow.timezone,
    row.terms_version_id,
  );
  run(
    deps.db,
    `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, NULL, 'declined', ?, ?)`,
    id("eact"),
    row.company_id,
    row.id,
    `${signer ?? "The customer"} declined the estimate at ${now} ${companyRow.timezone}. IP ${ip}.${reason ? ` Reason: ${reason}` : " No reason given."} Moved to Lost. No message was sent.`,
    now,
  );
  const team = listNotifications(deps.db, row.company_id).find((item) => item.key === "team_estimate_decided");
  if (team?.enabled) {
    void recordCustomerSend(deps, {
      companyId: row.company_id,
      estimateId: row.id,
      channel: "email",
      team: true,
      to: companyRow.support_email,
      subject: "Estimate decision",
      body: `${signer ?? "The customer"} declined the estimate.${reason ? ` Reason: ${reason}` : ""}`,
      html: null,
      attachmentName: null,
      actorId: null,
    });
  }
  return publicEstimate(deps.db, token);
}

/** The terms version this estimate is tied to (the one approved, else the one sent, else the company's latest). Customer-facing, so it carries the full text. */
function publicTerms(db: DB, row: EstimateRow) {
  const history = listTermsVersions(db, row.company_id);
  const pinnedId = row.approved_terms_version_id ?? row.terms_version_id;
  const shown = history.find((item) => item.id === pinnedId) ?? history.at(-1) ?? ensureTermsHistory(db, row.company_id, null, new Date().toISOString());
  const latest = history.at(-1) ?? shown;
  return { version: shown.version, body: shown.body, savedAt: shown.savedAt, newer: latest.version > shown.version };
}

export function publicEstimate(db: DB, token: string) {
  const row = one<EstimateRow>(db, `SELECT * FROM estimates WHERE public_token = ?`, token);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  const { discountTypes, ...company } = presentCompany(db, loadCompany(db, row.company_id)); void discountTypes;
  const publicView = toPublicEstimate(presentEstimate(db, row));
  // Settings > Features "Hide material lines from customers": one Materials line per option.
  publicView.options = publicView.options.map((option) => ({ ...option, lines: customerLines(db, row.company_id, option.lines, `materials-${option.id}`) }));
  if (!featureOn(db, row.company_id, "goodBetterBest")) {
    publicView.options = publicView.options.map((option) => ({
      ...option,
      lines: option.lines.map((line) => ({ ...line, optional: false, optionalDefault: false })),
    }));
  }
  const visualizations = featureOn(db, row.company_id, "aiFloorVisualizer")
    ? many<{ id: string; swatch_name: string; surface_type: string }>(db, `SELECT id, swatch_name, surface_type FROM floor_visualizations WHERE estimate_id = ? AND company_id = ? AND attached = 1 ORDER BY created_at`, row.id, row.company_id).map((item) => ({
      id: item.id,
      swatchName: item.swatch_name,
      surfaceType: item.surface_type,
      caption: "Illustrative preview",
    }))
    : [];
  return { company, estimate: { ...withDeposit(db, row, publicView), terms: publicTerms(db, row), photos: customerPhotosForEstimate(db, row.id), visualizations, publicToken: row.public_token }, payments: publicPaymentOptions(db, row.company_id) };
}

export function approvePublicEstimate(deps: AppDeps, token: string, input: Record<string, unknown>, meta?: { ip?: string; userAgent?: string }) {
  const row = one<EstimateRow>(deps.db, `SELECT * FROM estimates WHERE public_token = ?`, token);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  // Gap 21: "Customer can approve: several options" lets the customer tick more than one (all copied into the job).
  const requested = row.customer_can_approve === "multiple" && Array.isArray(input.optionIds) ? [...new Set(input.optionIds.map(String))].slice(0, 20) : [String(input.optionId ?? "")];
  const picked = requested.filter((value) => one(deps.db, `SELECT id FROM estimate_options WHERE id = ? AND estimate_id = ?`, value, row.id));
  if (!picked.length || picked.length !== requested.length) throw new ApiError(400, "OPTION_REQUIRED", "Choose an option.");
  const optionId = picked[0]!;
  const choices = resolveApprovalChoices(deps.db, row, picked, input);
  // A typed name is optional (kept if the client sends one). Clicking Approve is the consent.
  const signer = String(input.signerName ?? "").trim().slice(0, 120);
  if (row.status === "customer_approved" || row.status === "pro_approved") throw new ApiError(409, "ALREADY_APPROVED", "This estimate has already been approved.");
  const now = deps.now().toISOString();
  const companyRow = loadCompany(deps.db, row.company_id);
  const terms = row.terms_version_id
    ? listTermsVersions(deps.db, row.company_id).find((item) => item.id === row.terms_version_id) ?? ensureTermsHistory(deps.db, row.company_id, null, now)
    : ensureTermsHistory(deps.db, row.company_id, null, now);
  const ip = meta?.ip || "0.0.0.0";
  const userAgent = meta?.userAgent || "";
  const consentText = `By clicking Approve, you agree to the ${companyRow.name} Terms and Conditions.`;
  const locked = lockApprovalChoices(deps.db, row.id, picked, choices, row);
  // The card moves to "Customer approved" (reports count it as won). A card already on "Won Job" stays there.
  run(deps.db, `UPDATE estimates SET status = 'customer_approved', pipeline_stage = CASE WHEN job_id IS NOT NULL OR pipeline_stage = 'Won Job' THEN 'Won Job' ELSE 'Customer approved' END, approved_terms_version_id = ?, terms_version_id = COALESCE(terms_version_id, ?), updated_at = ? WHERE id = ?`, terms.id, terms.id, now, row.id);
  run(
    deps.db,
    `INSERT INTO estimate_approvals (id, company_id, estimate_id, signer_name, signature_data, ip_address, user_agent, signed_at, timezone, terms_version_id, consent_given, consent_text, option_id, option_ids, selected_addon_ids, flake_color, approved_total, approved_deposit)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
    id("sign"),
    row.company_id,
    row.id,
    signer,
    input.signatureData ? String(input.signatureData) : null,
    ip,
    userAgent,
    now,
    companyRow.timezone,
    terms.id,
    consentText,
    optionId,
    picked.join(","),
    JSON.stringify(choices.addonIds),
    choices.flakeColor,
    locked.total,
    locked.deposit,
  );
  run(
    deps.db,
    `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, NULL, 'approved', ?, ?)`,
    id("eact"),
    row.company_id,
    row.id,
    `${signer || "Approved online"} approved option${picked.length > 1 ? "s" : ""} ${picked.join(", ")}${choices.addonIds.length ? ` with add-ons ${choices.addonIds.join(", ")}` : ""}${choices.flakeColor ? `, flake ${choices.flakeColor}` : ""} for ${locked.total.toFixed(2)} at ${now} ${companyRow.timezone}. IP ${ip}. Agreed to Terms and Conditions version ${terms.version}. No message was sent.`,
    now,
  );
  // Gap 12: an add-on estimate adds its approved lines to the existing job instead of creating a new one.
  appendAddonToJob(deps.db, row.id, picked, now);
  autoCreateJobIfEnabled(deps, row.company_id, row.id, "approved");
  emitWebhookEvent(deps.db, row.company_id, "estimate.approved", { kind: "estimate", id: row.id });
  const company = loadCompany(deps.db, row.company_id);
  const team = listNotifications(deps.db, row.company_id).find((item) => item.key === "team_estimate_decided");
  if (team?.enabled) {
    void recordCustomerSend(deps, {
      companyId: row.company_id,
      estimateId: row.id,
      channel: "email",
      team: true,
      to: company.support_email,
      subject: "Estimate decision",
      body: appendCustomerLinks(`${signer || "A customer"} approved the estimate.`, estimateLink(deps, row.public_token), termsLink(deps, company.slug, terms.version)),
      html: null,
      attachmentName: null,
      actorId: null,
    });
  }
  return publicEstimate(deps.db, token);
}

export function renderTermsPage(db: DB, slug: string, versionNumber?: number): string {
  const row = one<CompanyRow>(db, `SELECT * FROM companies WHERE slug = ?`, slug);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Terms not found.");
  const history = listTermsVersions(db, row.id);
  const latest = history.at(-1) ?? ensureTermsHistory(db, row.id, null, new Date().toISOString());
  const shown = versionNumber ? termsVersionByNumber(db, row.id, versionNumber) : latest;
  if (!shown) throw new ApiError(404, "NOT_FOUND", "That terms version was not found.");
  const newer = latest.version > shown.version ? `<p class="note">A newer version of these terms exists. <a href="/public/companies/${row.slug}/terms/v/${latest.version}">Read version ${latest.version}</a>.</p>` : "";
  const body = escapeHtml(shown.body || "No terms have been saved yet.").replace(/\n/g, "<br>");
  const contactNotice = escapeHtml(estimateContactNotice(row.name));
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(row.name)} Terms and Conditions</title>
    <style>body{font-family:Manrope,Inter,sans-serif;margin:0;background:#fff;color:#1c2430}main{max-width:760px;margin:0 auto;padding:40px 20px}h1{font-size:22px;font-weight:500}p{font-size:14px;line-height:1.5}.note{background:#e0ebff;padding:8px 12px;border-radius:8px}</style></head>
    <body><main><h1>${escapeHtml(row.name)} Terms and Conditions</h1><p>Version ${shown.version}</p>${newer}<p>${body}</p><p class="note" data-testid="estimate-contact-notice">${contactNotice}</p></main></body></html>`;
}

export function renderEstimatePage(deps: AppDeps, token: string, layout = "simple", options: { embed?: boolean } = {}): string {
  const row = one<EstimateRow>(deps.db, `SELECT * FROM estimates WHERE public_token = ?`, token);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  const { company, estimate, links } = customerDocument(deps, row);
  const chosen = layout === "stacked" || estimate.layout === "stacked" ? "stacked" : layout === "side" || estimate.layout === "side" ? "side" : "simple";
  return renderEstimateDocument(company, estimate, { ...links, termsHref: links.termsUrl, visualizerBase: `${deps.publicApiUrl.replace(/\/$/, "")}/public/estimates/${row.public_token}/visualizations` }, { embed: options.embed, layout: chosen, now: deps.now() });
}

export function renderEstimatePdf(deps: AppDeps, token: string): Uint8Array {
  const row = one<EstimateRow>(deps.db, `SELECT * FROM estimates WHERE public_token = ?`, token);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  const { company, estimate, links } = customerDocument(deps, row);
  return renderEstimatePdfDocument(company, estimate, links, decodePngDataUrl(company.logoDataUrl || ""), deps.now());
}

/** The company logo as an image file, so emails can link it (many inboxes block inline data: images). */
export function companyLogo(db: DB, slug: string): { type: string; bytes: Buffer } | null {
  const row = one<{ logo_data_url: string | null }>(db, `SELECT logo_data_url FROM companies WHERE slug = ?`, slug);
  return decodeLogoDataUrl(row?.logo_data_url ?? null);
}

function decodeLogoDataUrl(value: string | null): { type: string; bytes: Buffer } | null {
  const match = value?.match(/^data:(image\/(?:png|jpeg|jpg|gif|webp|svg\+xml))(;base64)?,(.*)$/s);
  if (!match) return null;
  try {
    return { type: match[1]!, bytes: match[2] ? Buffer.from(match[3]!, "base64") : Buffer.from(decodeURIComponent(match[3]!), "utf8") };
  } catch {
    return null;
  }
}


export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

export function listOutbox(db: DB, user: SessionUser) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can open the outbox.");
  return many<{ id: string; channel: string; to_address: string | null; subject: string | null; body: string; html: string | null; attachment_name: string | null; status: string; reason: string | null; created_at: string; estimate_id: string | null }>(
    db,
    `SELECT id, channel, to_address, subject, body, html, attachment_name, status, reason, created_at, estimate_id FROM outbox_messages WHERE company_id = ? ORDER BY created_at DESC LIMIT 50`,
    user.companyId,
  ).map((row) => ({
    id: row.id,
    channel: row.channel,
    to: row.to_address,
    subject: row.subject,
    body: row.body,
    html: row.html,
    attachmentName: row.attachment_name,
    status: row.status,
    reason: row.reason,
    createdAt: row.created_at,
    estimateId: row.estimate_id,
  }));
}

/**
 * Field users without "Show the full schedule": a predicate that keeps only today's jobs (company time zone)
 * and anything they're on right now. Null when the person sees their full schedule (and always for the office).
 */
export function fieldScheduleFilter(db: DB, user: SessionUser, now: Date): ((job: { scheduledStart: string | null; status: string }) => boolean) | null {
  if (canDispatch(user.role) || hasPermission(db, user, "see_full_schedule")) return null;
  const zone = one<{ timezone: string | null }>(db, `SELECT timezone FROM companies WHERE id = ?`, user.companyId)?.timezone || "America/Chicago";
  const today = dateKeyInZone(now, zone);
  return (job) => job.status === "en_route" || job.status === "in_progress" || (Boolean(job.scheduledStart) && dateKeyInZone(new Date(String(job.scheduledStart)), zone) === today);
}

export function calendarPayload(db: DB, user: SessionUser, now: Date = new Date()) {
  const people = many<{ id: string; name: string; role: string; color: string | null }>(
    db,
    `SELECT id, name, role, color FROM users WHERE company_id = ? AND active = 1 ORDER BY name`,
    user.companyId,
  );
  const jobs = many<{ id: string; number: string; title: string; status: string; scheduled_start: string | null; scheduled_end: string | null; assignee_user_id: string | null; crew_id: string | null; area_type: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null; recurrence: string | null; monetary_value: number | null; phone: string | null; first_name: string; last_name: string }>(
    db,
    `SELECT j.id, j.number, j.title, j.status, j.scheduled_start, j.scheduled_end, j.assignee_user_id, j.crew_id, j.area_type, j.address1, j.city, j.state, j.postal_code, j.recurrence, j.monetary_value, c.phone, c.first_name, c.last_name
     FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.company_id = ?`,
    user.companyId,
  );
  const estimates = many<{ id: string; number: string; status: string; scheduled_start: string | null; scheduled_end: string | null; assignee_user_id: string | null; first_name: string; last_name: string; address1: string | null; city: string | null; state: string | null; postal_code: string | null; total: number; booking_hold: string | null }>(
    db,
    `SELECT e.id, e.number, e.status, e.booking_hold, e.scheduled_start, e.scheduled_end, e.assignee_user_id, c.first_name, c.last_name, c.address1, c.city, c.state, c.postal_code,
        (SELECT COALESCE(SUM(l.unit_price * l.qty), 0) FROM estimate_lines l JOIN estimate_options o ON o.id = l.option_id WHERE o.estimate_id = e.id) AS total
     FROM estimates e JOIN customers c ON c.id = e.customer_id WHERE e.company_id = ?`,
    user.companyId,
  );
  const events = many<{ id: string; name: string; note: string | null; location: string | null; assignee_user_id: string | null; starts_at: string; ends_at: string }>(
    db,
    `SELECT id, name, note, location, assignee_user_id, starts_at, ends_at FROM calendar_events WHERE company_id = ?`,
    user.companyId,
  );
  const settings = one<{ business_hours_only: number; show_holidays: number; show_capacity: number; color_by: string; fields_json: string }>(
    db,
    `SELECT business_hours_only, show_holidays, show_capacity, color_by, fields_json FROM calendar_settings WHERE company_id = ?`,
    user.companyId,
  );
  const areas = many<{ id: string; name: string; color: string }>(db, `SELECT id, name, color FROM areas WHERE company_id = ? ORDER BY name`, user.companyId);
  const company = presentCompany(db, loadCompany(db, user.companyId));
  // HCP gap 3: each extra visit is its own calendar tile, id "<jobId>~<visitId>" (moves go to that visit only).
  const visitMap = visitsByJob(db, user.companyId);
  const peopleByJob = assigneesByJob(db, user.companyId);
  const visitTiles = jobs.flatMap((job) =>
    (visitMap.get(job.id) ?? []).map((visit, index, list) => ({
      ...job,
      id: `${job.id}${VISIT_SEP}${visit.id}`,
      scheduled_start: visit.scheduled_start,
      scheduled_end: visit.scheduled_end,
      assignee_user_id: visit.assignee_user_id,
      crew_id: visit.crew_id,
      visit_of: job.id,
      visit_label: `Visit ${index + 2} of ${list.length + 1}`,
    })),
  );
  const firstLabel = new Map(jobs.filter((job) => visitMap.get(job.id)?.length).map((job) => [job.id, `Visit 1 of ${(visitMap.get(job.id)?.length ?? 0) + 1}`]));
  jobs.push(...(visitTiles as typeof jobs));
  // Field roles (HCP "Field Tech") only see their own work on the calendar: jobs for their crew or assigned to them,
  // estimates and events assigned to them. The office sees the whole company schedule.
  if (!canDispatch(user.role)) {
    const mineJob = (job: { id: string; crew_id: string | null; assignee_user_id: string | null }) => job.assignee_user_id === user.id || (peopleByJob.get(job.id.split(VISIT_SEP)[0]!) ?? []).includes(user.id) || (job.crew_id !== null && user.crewIds.includes(job.crew_id));
    jobs.splice(0, jobs.length, ...jobs.filter(mineJob));
    estimates.splice(0, estimates.length, ...estimates.filter((estimate) => estimate.assignee_user_id === user.id));
    events.splice(0, events.length, ...events.filter((event) => event.assignee_user_id === user.id));
    const onlyToday = fieldScheduleFilter(db, user, now);
    if (onlyToday) {
      jobs.splice(0, jobs.length, ...jobs.filter((job) => onlyToday({ scheduledStart: job.scheduled_start, status: job.status })));
      estimates.splice(0, estimates.length, ...estimates.filter((estimate) => onlyToday({ scheduledStart: estimate.scheduled_start, status: estimate.status })));
    }
  }
  return {
    timezone: company.timezone,
    businessHours: company.businessHours,
    people: people.map((person) => ({ id: person.id, name: person.name, role: person.role, color: person.color })),
    jobs: jobs.map((job) => ({
      id: job.id,
      number: job.number,
      title: job.title,
      status: job.status,
      scheduledStart: job.scheduled_start,
      scheduledEnd: job.scheduled_end,
      assigneeUserId: job.assignee_user_id,
      // Everyone on this tile: the whole list on the job's own tile, just the visit's person on an extra-visit tile.
      assigneeUserIds: (job as { visit_of?: string }).visit_of ? (job.assignee_user_id ? [job.assignee_user_id] : []) : peopleByJob.get(job.id) ?? (job.assignee_user_id ? [job.assignee_user_id] : []),
      crewId: job.crew_id,
      areaType: job.area_type,
      address1: job.address1,
      city: job.city,
      state: job.state,
      recurrence: job.recurrence,
      customerName: `${job.first_name} ${job.last_name}`.trim(),
      visitOf: (job as { visit_of?: string }).visit_of ?? null,
      visitLabel: (job as { visit_label?: string }).visit_label ?? firstLabel.get(job.id) ?? null,
      phone: job.phone,
      postalCode: job.postal_code,
      amount: job.monetary_value,
      description: job.title,
    })),
    estimates: estimates.map((estimate) => ({
      id: estimate.id,
      number: estimate.number,
      status: estimate.status,
      scheduledStart: estimate.scheduled_start,
      scheduledEnd: estimate.scheduled_end,
      assigneeUserId: estimate.assignee_user_id,
      customerName: `${estimate.first_name} ${estimate.last_name}`.trim(),
      address1: estimate.address1,
      city: estimate.city,
      state: estimate.state,
      postalCode: estimate.postal_code,
      amount: estimate.total,
      hold: estimate.booking_hold === "pending",
    })),
    events: events.map((event) => ({
      id: event.id,
      name: event.name,
      note: event.note,
      location: event.location,
      assigneeUserId: event.assignee_user_id,
      startsAt: event.starts_at,
      endsAt: event.ends_at,
    })),
    areas,
    settings: {
      businessHoursOnly: Boolean(settings?.business_hours_only ?? 1),
      showHolidays: Boolean(settings?.show_holidays ?? 1),
      showCapacity: Boolean(settings?.show_capacity ?? 0),
      colorBy: settings?.color_by ?? "employee",
      fields: settings?.fields_json ? JSON.parse(settings.fields_json) : { customer: true, team: true, arrivalWindow: true },
    },
  };
}

export function updateCalendarSettings(db: DB, user: SessionUser, input: Record<string, unknown>) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can change the calendar.");
  const current = one<{ business_hours_only: number; show_holidays: number; show_capacity: number; color_by: string; fields_json: string }>(
    db,
    `SELECT * FROM calendar_settings WHERE company_id = ?`,
    user.companyId,
  );
  run(
    db,
    `UPDATE calendar_settings SET business_hours_only = ?, show_holidays = ?, show_capacity = ?, color_by = ?, fields_json = ? WHERE company_id = ?`,
    input.businessHoursOnly === undefined ? current?.business_hours_only ?? 1 : input.businessHoursOnly ? 1 : 0,
    input.showHolidays === undefined ? current?.show_holidays ?? 1 : input.showHolidays ? 1 : 0,
    input.showCapacity === undefined ? current?.show_capacity ?? 0 : input.showCapacity ? 1 : 0,
    input.colorBy === undefined ? current?.color_by ?? "employee" : String(input.colorBy),
    input.fields === undefined ? current?.fields_json ?? "{}" : JSON.stringify(input.fields),
    user.companyId,
  );
  return calendarPayload(db, user).settings;
}

export function createEvent(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can add events.");
  if (input.assigneeUserId && !one(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ?`, String(input.assigneeUserId), user.companyId)) throw new ApiError(400, "BAD_USER", "That team member isn't on this company.");
  const name = String(input.name ?? "").trim();
  if (!name) throw new ApiError(400, "NAME_REQUIRED", "Event name is required.");
  const starts = String(input.startsAt ?? "");
  const ends = String(input.endsAt ?? "");
  if (!starts || !ends) throw new ApiError(400, "TIME_REQUIRED", "From and to are required.");
  const eventId = id("cev");
  run(
    deps.db,
    `INSERT INTO calendar_events (id, company_id, name, note, location, assignee_user_id, starts_at, ends_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    eventId,
    user.companyId,
    name,
    input.note ? String(input.note) : null,
    input.location ? String(input.location) : null,
    input.assigneeUserId ? String(input.assigneeUserId) : null,
    starts,
    ends,
    deps.now().toISOString(),
  );
  return one(deps.db, `SELECT * FROM calendar_events WHERE id = ?`, eventId);
}

export function updateEvent(db: DB, user: SessionUser, eventId: string, input: Record<string, unknown>) {
  const row = one<{ id: string; name: string; note: string | null; location: string | null; assignee_user_id: string | null; starts_at: string; ends_at: string }>(
    db,
    `SELECT * FROM calendar_events WHERE id = ? AND company_id = ?`,
    eventId,
    user.companyId,
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "Event not found.");
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can edit events.");
  const name = input.name === undefined ? row.name : String(input.name ?? "").trim();
  if (!name || name.length > 200) throw new ApiError(400, "BAD_NAME", "Give the event a name (200 characters max).");
  const note = input.note === undefined ? row.note : String(input.note ?? "").slice(0, 4000);
  const location = input.location === undefined ? row.location : String(input.location ?? "").slice(0, 300);
  const assignee = input.assigneeUserId === undefined ? row.assignee_user_id : input.assigneeUserId ? String(input.assigneeUserId) : null;
  if (assignee && assignee !== row.assignee_user_id && !one(db, `SELECT id FROM users WHERE id = ? AND company_id = ?`, assignee, user.companyId)) throw new ApiError(400, "BAD_USER", "That team member isn't on this company.");
  const startsAt = input.startsAt === undefined ? row.starts_at : String(input.startsAt ?? "");
  const endsAt = input.endsAt === undefined ? row.ends_at : String(input.endsAt ?? "");
  if (Number.isNaN(Date.parse(startsAt)) || Number.isNaN(Date.parse(endsAt))) throw new ApiError(400, "BAD_TIME", "Pick a start and end time.");
  if (Date.parse(endsAt) <= Date.parse(startsAt)) throw new ApiError(400, "BAD_TIME", "The end has to be after the start.");
  run(
    db,
    `UPDATE calendar_events SET name = ?, note = ?, location = ?, assignee_user_id = ?, starts_at = ?, ends_at = ? WHERE id = ? AND company_id = ?`,
    name,
    note,
    location,
    assignee,
    new Date(startsAt).toISOString(),
    new Date(endsAt).toISOString(),
    row.id, user.companyId,
  );
  return one(db, `SELECT * FROM calendar_events WHERE id = ?`, row.id);
}

export function moveCalendarItem(db: DB, user: SessionUser, input: Record<string, unknown>) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can move the calendar.");
  const kind = String(input.kind ?? "");
  const itemId = String(input.id ?? "");
  const start = input.startsAt ? String(input.startsAt) : null;
  const end = input.endsAt ? String(input.endsAt) : null;
  const assignee = input.assigneeUserId === null ? null : input.assigneeUserId ? String(input.assigneeUserId) : undefined;
  const fromAssignee = typeof input.fromAssigneeUserId === "string" && input.fromAssigneeUserId ? input.fromAssigneeUserId : null;
  if ((start && !end) || (!start && end)) throw new ApiError(400, "BAD_TIME", "Send both a start and an end time.");
  if (start && end) {
    const startMs = Date.parse(start);
    const endMs = Date.parse(end);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) throw new ApiError(400, "BAD_TIME", "Those times aren't valid.");
    if (endMs <= startMs) throw new ApiError(400, "BAD_TIME", "The end has to be after the start.");
    if (endMs - startMs > 31 * 86_400_000) throw new ApiError(400, "BAD_TIME", "A visit can't run longer than 31 days.");
  }
  if (assignee) {
    const person = one(db, `SELECT id FROM users WHERE id = ? AND company_id = ?`, assignee, user.companyId);
    if (!person) throw new ApiError(400, "BAD_ASSIGNEE", "That person is not on this company.");
  }
  if (kind === "job" && itemId.includes(VISIT_SEP)) {
    moveVisit(db, user, itemId, start, end, assignee);
    return { ok: true, conflicts: [] };
  }
  if (kind === "job") {
    const job = one<{ id: string; scheduled_start: string | null }>(db, `SELECT id, scheduled_start FROM jobs WHERE id = ? AND company_id = ?`, itemId, user.companyId);
    if (!job) throw new ApiError(404, "NOT_FOUND", "Job not found.");
    run(
      db,
      `UPDATE jobs SET scheduled_start = COALESCE(?, scheduled_start), scheduled_end = COALESCE(?, scheduled_end), assignee_user_id = CASE WHEN ? = 1 THEN ? ELSE assignee_user_id END, updated_at = ? WHERE id = ? AND company_id = ?`,
      start,
      end,
      0,
      null,
      new Date().toISOString(),
      itemId, user.companyId,
    );
    // Several people on a job: moving to another person's row swaps just the person it was dragged from (or replaces everyone).
    if (assignee !== undefined) moveJobAssignee(db, itemId, assignee, fromAssignee);
    if (start && start !== job.scheduled_start) emitWebhookEvent(db, user.companyId, "job.scheduled", { kind: "job", id: itemId, extra: { rescheduled: Boolean(job.scheduled_start) } });
  } else if (kind === "estimate") {
    const estimate = one(db, `SELECT id FROM estimates WHERE id = ? AND company_id = ?`, itemId, user.companyId);
    if (!estimate) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
    run(
      db,
      `UPDATE estimates SET scheduled_start = COALESCE(?, scheduled_start), scheduled_end = COALESCE(?, scheduled_end), assignee_user_id = CASE WHEN ? = 1 THEN ? ELSE assignee_user_id END, status = CASE WHEN status IN ('unscheduled', 'needs_scheduling') THEN 'scheduled' ELSE status END, updated_at = ? WHERE id = ? AND company_id = ?`,
      start,
      end,
      assignee === undefined ? 0 : 1,
      assignee ?? null,
      new Date().toISOString(),
      itemId, user.companyId,
    );
  } else if (kind === "event") {
    const event = one(db, `SELECT id FROM calendar_events WHERE id = ? AND company_id = ?`, itemId, user.companyId);
    if (!event) throw new ApiError(404, "NOT_FOUND", "Event not found.");
    run(db, `UPDATE calendar_events SET starts_at = COALESCE(?, starts_at), ends_at = COALESCE(?, ends_at), assignee_user_id = CASE WHEN ? = 1 THEN ? ELSE assignee_user_id END WHERE id = ? AND company_id = ?`, start, end, assignee === undefined ? 0 : 1, assignee ?? null, itemId, user.companyId);
  } else throw new ApiError(400, "BAD_KIND", "Choose a job, estimate, or event.");
  return { ok: true, conflicts: calendarConflicts(db, user.companyId, kind, itemId) };
}

/** Other timed items the same person already has during this item's slot. A heads-up for the office, not a block. */
export function calendarConflicts(db: DB, companyId: string, kind: string, itemId: string) {
  const table = kind === "job" ? "jobs" : kind === "estimate" ? "estimates" : "calendar_events";
  const startCol = kind === "event" ? "starts_at" : "scheduled_start";
  const endCol = kind === "event" ? "ends_at" : "scheduled_end";
  const item = one<{ assignee: string | null; s: string | null; e: string | null }>(db, `SELECT assignee_user_id AS assignee, ${startCol} AS s, ${endCol} AS e FROM ${table} WHERE id = ? AND company_id = ?`, itemId, companyId);
  if (!item?.assignee || !item.s || !item.e) return [];
  const rows = many<{ kind: string; id: string; name: string; start: string; end: string }>(
    db,
    `SELECT 'job' AS kind, j.id, (c.first_name || ' ' || c.last_name) AS name, j.scheduled_start AS start, j.scheduled_end AS end
       FROM jobs j JOIN customers c ON c.id = j.customer_id
      WHERE j.company_id = ? AND (j.assignee_user_id = ? OR EXISTS (SELECT 1 FROM job_assignees ja WHERE ja.job_id = j.id AND ja.user_id = ?)) AND j.scheduled_start IS NOT NULL AND j.scheduled_end IS NOT NULL AND j.status NOT IN ('canceled', 'cancelled')
     UNION ALL
     SELECT 'estimate', e.id, (c.first_name || ' ' || c.last_name), e.scheduled_start, e.scheduled_end
       FROM estimates e JOIN customers c ON c.id = e.customer_id
      WHERE e.company_id = ? AND e.assignee_user_id = ? AND e.scheduled_start IS NOT NULL AND e.scheduled_end IS NOT NULL AND e.status NOT IN ('canceled', 'declined', 'lost')
     UNION ALL
     SELECT 'event', id, name, starts_at, ends_at FROM calendar_events WHERE company_id = ? AND assignee_user_id = ?`,
    companyId, item.assignee, item.assignee, companyId, item.assignee, companyId, item.assignee,
  );
  const s = Date.parse(item.s);
  const e = Date.parse(item.e);
  return rows
    .filter((row) => !(row.kind === kind && row.id === itemId))
    .filter((row) => Date.parse(row.start) < e && Date.parse(row.end) > s)
    .map((row) => ({ kind: row.kind, id: row.id, name: row.name.trim(), start: row.start, end: row.end }));
}

export function listTeam(db: DB, user: SessionUser) {
  return many<{ id: string; name: string; email: string; phone: string | null; role: string; color: string | null; permissions_json: string | null; active: number }>(
    db,
    `SELECT id, name, email, phone, role, color, permissions_json, active FROM users WHERE company_id = ? ORDER BY name`,
    user.companyId,
  ).map((member) => ({
    id: member.id,
    name: member.name,
    email: member.email,
    phone: member.phone,
    role: member.role,
    color: member.color,
    active: Boolean(member.active),
    permissions: permissionsFor(member.role as Role, member.permissions_json),
  }));
}

export function updateMemberAccess(db: DB, user: SessionUser, memberId: string, input: Record<string, unknown>) {
  assertPermission(user, db, "update_company");
  const member = one<{ id: string; role: string }>(db, `SELECT id, role FROM users WHERE id = ? AND company_id = ?`, memberId, user.companyId);
  if (!member) throw new ApiError(404, "NOT_FOUND", "Team member not found.");
  let role = member.role;
  if (input.role === "owner" || input.role === "dispatcher" || input.role === "crew_member" || input.role === "crew_lead") role = String(input.role);
  // Owner-level power stays with owners: only an owner makes or changes an owner, or hands out margins / company settings.
  const touchesOwner = role !== member.role && (role === "owner" || member.role === "owner");
  const wanted = input.permissions && typeof input.permissions === "object" && !Array.isArray(input.permissions) ? (input.permissions as Record<string, unknown>) : null;
  const current = permissionsFor(member.role as Role, one<{ permissions_json: string | null }>(db, `SELECT permissions_json FROM users WHERE id = ?`, member.id)?.permissions_json ?? null);
  const ownerOnlyGrant = wanted && ((wanted.see_margins === true && !current.see_margins) || (wanted.update_company === true && !current.update_company));
  if ((touchesOwner || ownerOnlyGrant) && user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only an owner can change owner access, margins or company settings permissions.");
  if (member.role === "owner" && role !== "owner") {
    const others = one<{ n: number }>(db, `SELECT count(*) AS n FROM users WHERE company_id = ? AND role = 'owner' AND active = 1 AND id != ?`, user.companyId, member.id)?.n ?? 0;
    if (others < 1) throw new ApiError(409, "LAST_OWNER", "The company needs at least one owner.");
  }
  if (member.id === user.id && role !== member.role && user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "You can't change your own role.");
  // Keep only known permission keys with true/false values.
  const permissions = wanted ? JSON.stringify(Object.fromEntries(PERMISSIONS.filter((key) => typeof wanted[key] === "boolean").map((key) => [key, wanted[key]]))) : null;
  run(db, `UPDATE users SET role = ?, permissions_json = COALESCE(?, permissions_json), color = COALESCE(?, color) WHERE id = ? AND company_id = ?`, role, permissions, input.color ? String(input.color) : null, member.id, user.companyId);
  return listTeam(db, user).find((item) => item.id === member.id);
}

export const PRICE_BOOK = {
  services: [
    { name: "Garage floor coating", unit: "sq ft", unitPrice: 6.5, unitCost: 2.1 },
    { name: "Patio coating", unit: "sq ft", unitPrice: 7, unitCost: 2.4 },
    { name: "Pool deck coating", unit: "sq ft", unitPrice: 8, unitCost: 2.8 },
    { name: "Crack and spall repair", unit: "each", unitPrice: 150, unitCost: 40 },
  ],
  materials: [
    { name: "Flake broadcast", unit: "sq ft", unitPrice: 1.25, unitCost: 0.4 },
    { name: "Topcoat", unit: "sq ft", unitPrice: 1.75, unitCost: 0.55 },
  ],
};

export const US_HOLIDAYS_2026 = ["2026-01-01", "2026-01-19", "2026-02-16", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25"];
