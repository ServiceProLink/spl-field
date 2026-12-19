/**
 * GoHighLevel posts two webhook shapes to /webhooks/ghl:
 * - Marketplace / custom JSON: locationId, contactId, type, and message sit at the top level.
 * - Standard Workflow Webhook action: contact fields at the top level (contact_id, phone, first_name),
 *   location.id, optional message/calendar/opportunity fields, and user Custom Data nested in customData.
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
