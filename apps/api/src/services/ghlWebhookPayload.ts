/**
 * GoHighLevel posts two webhook shapes to /webhooks/ghl and /webhooks/ghl-leads:
 * - Marketplace / custom JSON: locationId, contactId, type, and message sit at the top level.
 * - Standard Workflow Webhook action: contact fields at the top level (contact_id, phone, first_name),
 *   location.id, optional message/calendar/opportunity fields, and user Custom Data nested in customData.
 *   Workflow lead posts can also include a nested `contact` object that only has attribution metadata.
 *
 * Handlers keep reading the flat keys. This copies nested workflow values onto those keys when the
 * flat key is empty, so both shapes stay valid.
 */

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
}

function text(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function pick(source: Json | null | undefined, keys: string[]): string | null {
  if (!source) return null;
  for (const key of keys) {
    const value = text(source[key]);
    if (value) return value;
  }
  return null;
}

function isBlank(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value === "string") return !value.trim();
  return false;
}

function fill(target: Json, key: string, value: unknown): void {
  if (!isBlank(target[key])) return;
  if (typeof value === "string") {
    if (value.trim()) target[key] = value.trim();
    return;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    target[key] = value;
    return;
  }
  if (value && typeof value === "object") target[key] = value;
}

function customDataOf(body: Json): Json | null {
  return asRecord(body.customData) ?? asRecord(body.custom_data);
}

function firstText(...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    if (value) return value;
  }
  return null;
}

function inferType(body: Json, custom: Json | null, message: Json | null, calendar: Json | null): string | null {
  const explicit = firstText(pick(body, ["type", "event"]), pick(custom, ["type", "event"]));
  if (explicit) return explicit;
  const direction = (firstText(pick(message, ["direction"]), pick(body, ["direction", "messageDirection"]), pick(custom, ["direction", "messageDirection"])) ?? "").toLowerCase();
  const messageBody = firstText(pick(message, ["body", "text", "message"]), pick(body, ["body", "text"]), pick(custom, ["body", "text", "message"]));
  if (message || messageBody || direction === "inbound" || direction === "outbound") {
    return direction === "outbound" ? "OutboundMessage" : "InboundMessage";
  }
  if (calendar || asRecord(body.appointment) || pick(body, ["appointmentId", "appointment_id"]) || pick(custom, ["appointmentId", "appointment_id"])) {
    return "AppointmentUpdate";
  }
  if (
    asRecord(body.opportunity) ||
    pick(body, ["opportunityId", "opportunity_id", "pipelineStageId", "pipeline_stage_id", "opportunity_name", "opportunityName"]) ||
    pick(custom, ["opportunityId", "opportunity_id", "pipelineStageId", "pipeline_stage_id"])
  ) {
    return "OpportunityStageUpdate";
  }
  return null;
}

function appointmentFromCalendar(calendar: Json, contactId: string | null): Json {
  return {
    id: pick(calendar, ["appointmentId", "id", "appointment_id"]),
    appointmentId: pick(calendar, ["appointmentId", "id", "appointment_id"]),
    startTime: pick(calendar, ["startTime", "start_time"]),
    endTime: pick(calendar, ["endTime", "end_time"]),
    status: pick(calendar, ["status", "appointmentStatus", "appoinmentStatus", "appointment_status"]),
    contactId: contactId ?? pick(calendar, ["contactId", "contact_id"]),
  };
}

function opportunityFromRoot(body: Json, custom: Json | null, contactId: string | null): Json | null {
  const existing = asRecord(body.opportunity);
  const id = firstText(
    pick(existing, ["id", "opportunityId", "opportunity_id"]),
    pick(body, ["opportunityId", "opportunity_id"]),
    pick(custom, ["opportunityId", "opportunity_id"]),
    // Workflow opportunity triggers put the opportunity id on the root `id`. Contact-only payloads do not.
    pick(body, ["opportunity_name", "opportunityName", "pipelineStageId", "pipeline_stage_id", "pipeline_id", "pipelineId", "lead_value"])
      ? pick(body, ["id"])
      : null,
  );
  if (!existing && !id) return existing;
  const monetaryRaw = existing?.monetaryValue ?? body.monetaryValue ?? body.lead_value ?? custom?.monetaryValue ?? custom?.lead_value;
  const monetaryValue = typeof monetaryRaw === "number" ? monetaryRaw : typeof monetaryRaw === "string" && monetaryRaw.trim() && Number.isFinite(Number(monetaryRaw)) ? Number(monetaryRaw) : undefined;
  return {
    ...(existing ?? {}),
    id: id ?? existing?.id,
    opportunityId: id ?? existing?.opportunityId,
    name: firstText(pick(existing, ["name"]), pick(body, ["opportunityName", "opportunity_name", "name"]), pick(custom, ["opportunityName", "name"])),
    pipelineId: firstText(pick(existing, ["pipelineId", "pipeline_id"]), pick(body, ["pipelineId", "pipeline_id"]), pick(custom, ["pipelineId", "pipeline_id"])),
    pipelineStageId: firstText(
      pick(existing, ["pipelineStageId", "pipeline_stage_id"]),
      pick(body, ["pipelineStageId", "pipeline_stage_id"]),
      pick(custom, ["pipelineStageId", "pipeline_stage_id"]),
    ),
    contactId: firstText(pick(existing, ["contactId", "contact_id"]), contactId),
    ...(monetaryValue != null ? { monetaryValue } : {}),
  };
}

/** Copy nested GoHighLevel workflow fields onto the flat keys the webhook handlers already read. */
export function normalizeGhlWebhookPayload(raw: Json, queryLocationId?: string | null): Json {
  const body: Json = { ...raw };
  const custom = customDataOf(body);
  const location = asRecord(body.location);
  const contact = asRecord(body.contact) ?? asRecord(body.contactDetails);
  const message = asRecord(body.message);
  const calendar = asRecord(body.calendar);
  const opportunity = asRecord(body.opportunity);

  if (custom) {
    // Nested objects stay on the original payload; only scalar Custom Data keys are copied up.
    const skip = new Set(["id", "location", "contact", "message", "opportunity", "appointment", "calendar", "customData", "custom_data", "workflow", "customFields"]);
    for (const [key, value] of Object.entries(custom)) {
      if (skip.has(key) || (value && typeof value === "object")) continue;
      fill(body, key, value);
    }
  }

  const locationId = firstText(
    pick(body, ["locationId", "location_id"]),
    pick(custom, ["locationId", "location_id"]),
    pick(location, ["id", "locationId", "location_id"]),
    text(queryLocationId),
  );
  if (locationId) body.locationId = locationId;

  const contactId = firstText(
    pick(body, ["contactId", "contact_id"]),
    pick(custom, ["contactId", "contact_id"]),
    pick(contact, ["id", "contactId", "contact_id"]),
    pick(message, ["contactId", "contact_id"]),
    pick(opportunity, ["contactId", "contact_id"]),
    pick(calendar, ["contactId", "contact_id"]),
  );
  if (contactId) body.contactId = contactId;

  const phone = firstText(
    pick(body, ["phone", "phoneNumber"]),
    pick(custom, ["phone", "phoneNumber"]),
    pick(contact, ["phone", "phoneNumber"]),
    pick(message, ["phone", "from"]),
  );
  if (phone) body.phone = phone;

  fill(body, "firstName", firstText(pick(body, ["firstName", "first_name"]), pick(contact, ["firstName", "first_name"]), pick(custom, ["firstName", "first_name"])));
  fill(body, "lastName", firstText(pick(body, ["lastName", "last_name"]), pick(contact, ["lastName", "last_name"]), pick(custom, ["lastName", "last_name"])));
  fill(body, "fullName", firstText(pick(body, ["fullName", "full_name", "contactName", "name"]), pick(contact, ["name", "fullName", "full_name"]), pick(custom, ["contactName", "fullName", "full_name"])));
  fill(body, "email", firstText(pick(body, ["email"]), pick(contact, ["email"]), pick(custom, ["email"])));
  fill(body, "address1", firstText(pick(body, ["address1", "address"]), pick(contact, ["address1", "address"])));
  fill(body, "city", firstText(pick(body, ["city"]), pick(contact, ["city"])));
  fill(body, "state", firstText(pick(body, ["state"]), pick(contact, ["state"])));
  fill(body, "postalCode", firstText(pick(body, ["postalCode", "postal_code", "zip"]), pick(contact, ["postalCode", "postal_code", "zip"])));

  const direction = firstText(pick(message, ["direction"]), pick(body, ["direction", "messageDirection"]), pick(custom, ["direction", "messageDirection"]));
  if (direction) body.direction = direction;

  const messageBody = firstText(
    pick(message, ["body", "text", "message"]),
    typeof body.message === "string" ? text(body.message) : null,
    pick(body, ["body", "text"]),
    pick(custom, ["body", "text", "message"]),
  );
  if (messageBody) body.body = messageBody;

  const messageId = firstText(
    pick(message, ["id", "messageId", "message_id"]),
    pick(body, ["messageId", "message_id"]),
    pick(custom, ["messageId", "message_id"]),
  );
  if (messageId) body.messageId = messageId;

  const conversationId = firstText(
    pick(message, ["conversationId", "conversation_id"]),
    pick(body, ["conversationId", "conversation_id"]),
    pick(custom, ["conversationId", "conversation_id"]),
  );
  if (conversationId) body.conversationId = conversationId;

  if (message) {
    const nextMessage: Json = { ...message };
    fill(nextMessage, "body", messageBody);
    fill(nextMessage, "direction", direction);
    fill(nextMessage, "id", messageId);
    fill(nextMessage, "messageId", messageId);
    fill(nextMessage, "contactId", contactId);
    fill(nextMessage, "conversationId", conversationId);
    fill(nextMessage, "phone", phone);
    body.message = nextMessage;
  } else if (messageBody || messageId || direction) {
    body.message = {
      ...(messageBody ? { body: messageBody } : {}),
      ...(direction ? { direction } : {}),
      ...(messageId ? { id: messageId, messageId } : {}),
      ...(contactId ? { contactId } : {}),
      ...(conversationId ? { conversationId } : {}),
      ...(phone ? { phone } : {}),
    };
  }

  if (calendar && isBlank(body.appointment)) body.appointment = appointmentFromCalendar(calendar, contactId);
  else if (asRecord(body.appointment)) {
    const appointment = { ...(asRecord(body.appointment) as Json) };
    fill(appointment, "id", firstText(pick(appointment, ["id", "appointmentId"]), pick(body, ["appointmentId"]), pick(custom, ["appointmentId"]), pick(calendar, ["appointmentId", "id"])));
    fill(appointment, "appointmentId", text(appointment.id));
    fill(appointment, "contactId", contactId);
    fill(appointment, "startTime", firstText(pick(appointment, ["startTime", "start_time"]), pick(calendar, ["startTime", "start_time"]), pick(custom, ["startTime"])));
    fill(appointment, "endTime", firstText(pick(appointment, ["endTime", "end_time"]), pick(calendar, ["endTime", "end_time"]), pick(custom, ["endTime"])));
    fill(appointment, "status", firstText(pick(appointment, ["status", "appointmentStatus"]), pick(calendar, ["status", "appointmentStatus", "appoinmentStatus"]), pick(custom, ["status"])));
    body.appointment = appointment;
  }

  const synthesizedOpportunity = opportunityFromRoot(body, custom, contactId);
  if (synthesizedOpportunity) {
    body.opportunity = synthesizedOpportunity;
    fill(body, "opportunityId", text(synthesizedOpportunity.id));
    fill(body, "pipelineStageId", text(synthesizedOpportunity.pipelineStageId));
    fill(body, "pipelineId", text(synthesizedOpportunity.pipelineId));
    fill(body, "opportunityName", text(synthesizedOpportunity.name));
  } else {
    fill(body, "pipelineStageId", firstText(pick(body, ["pipelineStageId", "pipeline_stage_id"]), pick(custom, ["pipelineStageId", "pipeline_stage_id"])));
    fill(body, "opportunityId", firstText(pick(body, ["opportunityId", "opportunity_id"]), pick(custom, ["opportunityId", "opportunity_id"])));
  }

  const type = inferType(body, custom, asRecord(body.message), calendar);
  if (type) fill(body, "type", type);

  if (contactId || contact || phone) {
    const nextContact: Json = { ...(contact ?? {}) };
    fill(nextContact, "id", contactId);
    fill(nextContact, "contactId", contactId);
    fill(nextContact, "firstName", text(body.firstName));
    fill(nextContact, "lastName", text(body.lastName));
    fill(nextContact, "phone", phone);
    fill(nextContact, "email", text(body.email));
    fill(nextContact, "address1", text(body.address1));
    fill(nextContact, "city", text(body.city));
    fill(nextContact, "state", text(body.state));
    fill(nextContact, "postalCode", text(body.postalCode));
    body.contact = nextContact;
  }

  return body;
}

export type GhlLeadPayload = {
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  contactId: string | null;
  notes: string | null;
  source: string;
};

const CHATGPT_ADS_SOURCE = "ChatGPT Ads";
const GHL_LEAD_SOURCE = "GoHighLevel";

function splitFullName(full: string | null): { firstName: string | null; lastName: string | null } {
  if (!full) return { firstName: null, lastName: null };
  const parts = full.split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: null, lastName: null };
  if (parts.length === 1) return { firstName: parts[0], lastName: null };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

const STREET_ADDRESS_KEYS = ["address1", "street", "street_address", "streetAddress", "address", "address_1"];
const FULL_ADDRESS_KEYS = ["full_address", "fullAddress"];
const STREET_SIGNAL =
  /\b(?:\d+[a-z]?|p\.?\s*o\.?\s*box|box|street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd|court|ct|circle|cir|way|place|pl|terrace|ter|parkway|pkwy|highway|hwy|trail|trl|loop|pike|alley|square|sq|apt|apartment|unit|suite|ste)\b/i;

function normalizeAddressText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

/**
 * GoHighLevel fills `full_address` with city/state/zip even when the contact has no street
 * (caller-ID lookup). Those values must not be copied into `address1`.
 */
function fullAddressIsLocalityOnly(
  fullAddress: string,
  city: string | null,
  state: string | null,
  postalCode: string | null,
): boolean {
  const normalized = normalizeAddressText(fullAddress);
  if (!normalized) return true;

  const cityNorm = city ? normalizeAddressText(city) : "";
  const stateNorm = state ? normalizeAddressText(state) : "";
  const zipNorm = postalCode ? normalizeAddressText(postalCode) : "";
  const combos = new Set<string>();
  const addCombo = (...parts: string[]) => {
    const joined = parts.filter(Boolean).join(" ");
    if (!joined) return;
    combos.add(joined);
    combos.add(`${joined} us`);
    combos.add(`${joined} usa`);
    combos.add(`${joined} united states`);
  };
  addCombo(cityNorm, stateNorm, zipNorm);
  addCombo(cityNorm, stateNorm);
  addCombo(cityNorm, zipNorm);
  addCombo(stateNorm, zipNorm);
  addCombo(cityNorm);
  addCombo(stateNorm);
  addCombo(zipNorm);
  if (combos.has(normalized)) return true;

  let remainder = ` ${normalized} `;
  for (const part of [cityNorm, stateNorm, zipNorm].filter(Boolean).sort((a, b) => b.length - a.length)) {
    remainder = remainder.split(` ${part} `).join(" ");
  }
  remainder = remainder.replace(/\b(?:us|usa|united states)\b/g, " ").replace(/\s+/g, " ").trim();
  if (!remainder) return true;

  const commaParts = fullAddress.split(",").map((part) => normalizeAddressText(part)).filter(Boolean);
  if (commaParts.length >= 2 && cityNorm && commaParts[0] === cityNorm) return true;

  // "TALLAHASSEE FL 32301" even when the city / state / zip fields are missing.
  const cityStateZip = normalized.match(/^(.+?)\s+([a-z]{2})\s+(\d{5}(?:\s+\d{4})?)(?:\s+(?:us|usa|united states))?$/);
  if (cityStateZip) {
    const maybeCity = cityStateZip[1].trim();
    if (maybeCity && !/\d/.test(maybeCity) && !STREET_SIGNAL.test(maybeCity)) return true;
  }
  return false;
}

function streetAddressFromLeadSources(
  raw: Json,
  contact: Json | null,
  custom: Json | null,
  city: string | null,
  state: string | null,
  postalCode: string | null,
): string | null {
  const street = firstText(
    pick(raw, STREET_ADDRESS_KEYS),
    pick(contact, STREET_ADDRESS_KEYS),
    pick(custom, ["address1", "street", "street_address", "address"]),
  );
  if (street) return street;
  const fullAddress = firstText(pick(raw, FULL_ADDRESS_KEYS), pick(contact, FULL_ADDRESS_KEYS), pick(custom, FULL_ADDRESS_KEYS));
  if (!fullAddress || fullAddressIsLocalityOnly(fullAddress, city, state, postalCode)) return null;
  return fullAddress;
}

/** Matches workflow names like "GPT ADS Caller" and source/tag/UTM values like "chatgpt ads". */
const CHATGPT_ADS_PATTERN = /\b(chat\s*gpt|gpt[\s_-]*ads?|ads?[\s_-]*(?:chat\s*)?gpt)\b/i;

function looksLikeChatGptAds(value: string): boolean {
  return CHATGPT_ADS_PATTERN.test(value) || /chatgpt/i.test(value);
}

function workflowNameOf(raw: Json): string | null {
  const workflow = asRecord(raw.workflow);
  return firstText(
    pick(workflow, ["name", "workflowName", "workflow_name"]),
    typeof raw.workflow === "string" ? text(raw.workflow) : null,
    pick(raw, ["workflowName", "workflow_name"]),
  );
}

function collectMarketingText(value: unknown, into: string[], depth = 0): void {
  if (depth > 5 || value == null) return;
  if (typeof value === "string" || typeof value === "number") {
    const cleaned = String(value).trim();
    if (cleaned) into.push(cleaned);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectMarketingText(item, into, depth + 1);
    return;
  }
  const record = asRecord(value);
  if (!record) return;
  for (const nested of Object.values(record)) collectMarketingText(nested, into, depth + 1);
}

const MARKETING_KEYS = [
  "workflow",
  "source",
  "leadSource",
  "lead_source",
  "leadsource",
  "tags",
  "tag",
  "campaign",
  "campaignName",
  "campaign_name",
  "campaignId",
  "campaign_id",
  "utm_source",
  "utmSource",
  "utm_medium",
  "utmMedium",
  "utm_campaign",
  "utmCampaign",
  "utm_content",
  "utmContent",
  "utm_term",
  "utmTerm",
  "attribution",
  "attributionSource",
  "attribution_source",
  "lastAttributionSource",
  "last_attribution_source",
  "sessionSource",
  "session_source",
  "medium",
  "tracking",
  "trackingNumber",
  "tracking_number",
  "trackingName",
  "tracking_name",
  "adSource",
  "ad_source",
  "customData",
  "custom_data",
];

/** True when workflow.name or source/tags/attribution/UTM/campaign fields point at ChatGPT / GPT ads. */
export function isChatGptAdsLead(raw: Json): boolean {
  const workflowName = workflowNameOf(raw);
  if (workflowName && looksLikeChatGptAds(workflowName)) return true;
  const texts: string[] = [];
  const contact = asRecord(raw.contact) ?? asRecord(raw.contactDetails);
  for (const key of MARKETING_KEYS) {
    collectMarketingText(raw[key], texts);
    if (contact) collectMarketingText(contact[key], texts);
  }
  return texts.some(looksLikeChatGptAds);
}

export function ghlLeadSource(raw: Json): string {
  return isChatGptAdsLead(raw) ? CHATGPT_ADS_SOURCE : GHL_LEAD_SOURCE;
}

/**
 * Merge GoHighLevel lead contact fields from the top-level workflow payload, nested contact,
 * and customData. Blank values in one shape fall back to the other so attribution-only
 * `contact` objects do not drop name, phone, email, or address.
 */
export function parseGhlLeadPayload(raw: Json): GhlLeadPayload {
  const contact = asRecord(raw.contact) ?? asRecord(raw.contactDetails);
  const custom = customDataOf(raw);
  const first = firstText(
    pick(raw, ["firstName", "first_name"]),
    pick(contact, ["firstName", "first_name"]),
    pick(custom, ["firstName", "first_name"]),
  );
  const last = firstText(
    pick(raw, ["lastName", "last_name"]),
    pick(contact, ["lastName", "last_name"]),
    pick(custom, ["lastName", "last_name"]),
  );
  const full = firstText(
    pick(raw, ["fullName", "full_name", "contactName", "name"]),
    pick(contact, ["name", "fullName", "full_name"]),
    pick(custom, ["contactName", "fullName", "full_name", "name"]),
  );
  const split = splitFullName(full);
  const city = firstText(pick(raw, ["city"]), pick(contact, ["city"]), pick(custom, ["city"]));
  const state = firstText(pick(raw, ["state"]), pick(contact, ["state"]), pick(custom, ["state"]));
  const postalCode = firstText(
    pick(raw, ["postalCode", "postal_code", "zip", "zipCode", "zip_code"]),
    pick(contact, ["postalCode", "postal_code", "zip", "zipCode", "zip_code"]),
    pick(custom, ["postalCode", "postal_code", "zip"]),
  );
  return {
    firstName: first ?? split.firstName ?? "Lead",
    lastName: last ?? split.lastName ?? "",
    phone: firstText(pick(raw, ["phone", "phoneNumber", "phone_number"]), pick(contact, ["phone", "phoneNumber", "phone_number"]), pick(custom, ["phone", "phoneNumber"])),
    email: firstText(pick(raw, ["email"]), pick(contact, ["email"]), pick(custom, ["email"])),
    address1: streetAddressFromLeadSources(raw, contact, custom, city, state, postalCode),
    city,
    state,
    postalCode,
    contactId: firstText(
      pick(raw, ["contactId", "contact_id"]),
      pick(custom, ["contactId", "contact_id"]),
      pick(contact, ["id", "contactId", "contact_id"]),
      pick(raw, ["id"]),
    ),
    notes: firstText(pick(raw, ["notes", "note"]), pick(contact, ["notes", "note"]), pick(custom, ["notes", "note"])),
    source: ghlLeadSource(raw),
  };
}

const SAFE_KEY = /^[A-Za-z0-9_.-]{1,40}$/;

/** Key names only. Values stay out of logs so secrets and customer message text never land in Fly logs. */
export function ghlWebhookKeySummary(body: Json | null): { keys: string[]; customDataKeys: string[]; hasLocationObject: boolean; hasMessageObject: boolean } {
  if (!body) return { keys: [], customDataKeys: [], hasLocationObject: false, hasMessageObject: false };
  const keys = Object.keys(body).filter((key) => SAFE_KEY.test(key)).slice(0, 40);
  const custom = customDataOf(body);
  const customDataKeys = custom ? Object.keys(custom).filter((key) => SAFE_KEY.test(key)).slice(0, 30) : [];
  return {
    keys,
    customDataKeys,
    hasLocationObject: Boolean(asRecord(body.location)),
    hasMessageObject: Boolean(asRecord(body.message)),
  };
}

export function logGhlWebhookRejected(input: {
  status: number;
  code: string;
  locationId?: string | null;
  queryLocationPresent?: boolean;
  body?: Json | null;
}): void {
  const summary = ghlWebhookKeySummary(input.body ?? null);
  const type = input.body ? pick(input.body, ["type", "event"]) ?? pick(customDataOf(input.body), ["type", "event"]) : null;
  console.warn(
    JSON.stringify({
      event: "ghl_webhook_rejected",
      status: input.status,
      code: input.code,
      locationId: input.locationId || null,
      queryLocationPresent: Boolean(input.queryLocationPresent),
      type: type && type.length <= 60 ? type : null,
      ...summary,
    }),
  );
}
