/**
 * Lead completeness (Dec 12 2026, SPL Field pipeline Phase 1).
 *
 * One rule for every surface (API list/detail, web-form intake, pipeline cards, missing-info drafts):
 *   red    = no phone number. The office can't call or text the lead yet.
 *   yellow = has a phone, but the name, the address/city, or what they want done is missing.
 *   green  = name, phone, address (street, city or ZIP) and project type/details are all there. Ready to book.
 *
 * Email is never required for green; it only decides whether a missing-info reply can go out by email.
 */

export type LeadCompleteness = "green" | "yellow" | "red";
export type LeadMissingField = "name" | "phone" | "address" | "project_type";

export type LeadCompletenessInput = {
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  email?: string | null;
  address1?: string | null;
  city?: string | null;
  postalCode?: string | null;
  serviceType?: string | null;
  projectType?: string | null;
  notes?: string | null;
};

export type LeadCompletenessResult = { completeness: LeadCompleteness; missingFields: LeadMissingField[] };

/** Order matters: drafts and pills list fields in this order. */
export const LEAD_MISSING_FIELD_ORDER: readonly LeadMissingField[] = ["name", "phone", "address", "project_type"];

export const LEAD_MISSING_FIELD_LABEL: Record<LeadMissingField, string> = {
  name: "Name",
  phone: "Phone",
  address: "Address",
  project_type: "Project",
};

/** Names intake fills in when the form had none. They don't count as a real name. */
const PLACEHOLDER_NAMES = new Set(["", "lead", "new lead", "unknown", "website", "web form", "customer", "n/a", "na", "none", "-"]);

const filled = (value: string | null | undefined) => typeof value === "string" && value.trim().length > 0;

export function hasRealName(firstName: string | null | undefined, lastName?: string | null): boolean {
  const full = `${firstName ?? ""} ${lastName ?? ""}`.trim().toLowerCase();
  return !PLACEHOLDER_NAMES.has(full) && !PLACEHOLDER_NAMES.has(String(firstName ?? "").trim().toLowerCase());
}

export function leadCompleteness(input: LeadCompletenessInput): LeadCompletenessResult {
  const missing = new Set<LeadMissingField>();
  if (!hasRealName(input.firstName, input.lastName)) missing.add("name");
  if (!filled(input.phone)) missing.add("phone");
  if (!filled(input.address1) && !filled(input.city) && !filled(input.postalCode)) missing.add("address");
  if (!filled(input.serviceType) && !filled(input.projectType) && !filled(input.notes)) missing.add("project_type");
  const missingFields = LEAD_MISSING_FIELD_ORDER.filter((field) => missing.has(field));
  const completeness: LeadCompleteness = missing.has("phone") ? "red" : missingFields.length ? "yellow" : "green";
  return { completeness, missingFields };
}

/** "Missing: Phone · Address" for a card pill, or "Ready" when nothing is missing. */
export function missingFieldsLabel(fields: readonly LeadMissingField[]): string {
  return fields.length ? `Missing: ${fields.map((field) => LEAD_MISSING_FIELD_LABEL[field]).join(" · ")}` : "Ready";
}
