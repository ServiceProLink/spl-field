import { createHash, timingSafeEqual } from "node:crypto";
import { isHelpKeyword, isStartKeyword, isStopKeyword, normalizePhone } from "@serviceprolink/shared";
import { handleInboundSmsKeywords } from "./smsCompliance";
import { id, one, run, tx, type DB } from "../db";
import type { GhlContact } from "../ghl/types";
import { copyDefaultChecklist, nextNumber } from "../seed";
import { ApiError } from "./errors";
import { sendJobMessage } from "./messages";
import { logSync } from "./stageSync";
import type { AppDeps, CustomerRow, GhlConnectionRow, JobRow } from "./types";
import { ghlFor } from "./ghlConnect";
import { routeInboundToAiRep } from "./ai/rep";
import { matchInboundCustomer, recordInboundText, recordProviderOutbound } from "./conversations";
import { emitWebhookEvent } from "./outboundWebhooks";
import { logGhlWebhookRejected, normalizeGhlWebhookPayload } from "./ghlWebhookPayload";

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
}

function text(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number") return String(value);
  return null;
}

function pick(source: Json | null, keys: string[]): string | null {
  if (!source) return null;
  for (const key of keys) {
    const value = text(source[key]);
    if (value) return value;
  }
  return null;
}

function secretsMatch(provided: string | undefined, expected: string): boolean {
  const left = createHash("sha256").update(provided ?? "").digest();
  const right = createHash("sha256").update(expected).digest();
  return Boolean(provided) && timingSafeEqual(left, right);
}

function areaType(value: string | null): string | null {
  if (!value) return null;
  const normalized = value.toLowerCase().replace(/[\s-]+/g, "_");
  if (normalized.includes("garage")) return "garage";
  if (normalized.includes("patio")) return "patio";
  if (normalized.includes("pool")) return "pool_deck";
  if (normalized === "other") return "other";
  return null;
}

function contactFrom(body: Json): Partial<GhlContact> & { id?: string } {
  const contact = asRecord(body.contact) ?? asRecord(body.contactDetails);
  const custom = asRecord(body.customFields) ?? asRecord(body.customField);
  return {
    id: pick(body, ["contactId", "contact_id"]) ?? pick(asRecord(body.opportunity), ["contactId", "contact_id"]) ?? pick(contact, ["id", "contactId", "contact_id"]) ?? undefined,
    firstName: pick(contact, ["firstName", "first_name"]) ?? pick(body, ["firstName", "first_name"]) ?? "",
    lastName: pick(contact, ["lastName", "last_name"]) ?? pick(body, ["lastName", "last_name"]) ?? "",
    phone: normalizePhone(pick(contact, ["phone", "phoneNumber"]) ?? pick(body, ["phone"])),
    email: pick(contact, ["email"]) ?? pick(body, ["email"]),
    address1: pick(contact, ["address1", "address"]) ?? pick(custom, ["serviceAddress", "address"]) ?? pick(body, ["address1"]),
    city: pick(contact, ["city"]) ?? pick(body, ["city"]),
    state: pick(contact, ["state"]) ?? pick(body, ["state"]),
    postalCode: pick(contact, ["postalCode", "postal_code", "zip"]) ?? pick(body, ["postalCode"]),
    dnd: Boolean(contact?.dnd || body.dnd),
  };
}

function upsertCustomer(db: DB, companyId: string, contact: ReturnType<typeof contactFrom>, now: Date): CustomerRow {
  const ghlId = contact.id ?? null;
  const existing = ghlId
    ? one<CustomerRow>(db, `SELECT * FROM customers WHERE company_id = ? AND ghl_contact_id = ?`, companyId, ghlId)
    : undefined;
  if (existing) {
    run(
      db,
      `UPDATE customers SET first_name = ?, last_name = ?, phone = ?, email = ?, address1 = ?, city = ?, state = ?, postal_code = ?, sms_opted_out = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
      contact.firstName || existing.first_name,
      contact.lastName || existing.last_name,
      contact.phone ?? existing.phone,
      contact.email ?? existing.email,
      contact.address1 ?? existing.address1,
      contact.city ?? existing.city,
      contact.state ?? existing.state,
      contact.postalCode ?? existing.postal_code,
      contact.dnd ? 1 : existing.sms_opted_out,
      now.toISOString(),
      existing.id, companyId,
    );
    return one<CustomerRow>(db, `SELECT * FROM customers WHERE id = ?`, existing.id) as CustomerRow;
  }
  const customerId = id("cus");
  run(
    db,
    `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    customerId,
    companyId,
    ghlId,
    contact.firstName || "Customer",
    contact.lastName || "",
    contact.phone ?? null,
    contact.email ?? null,
    contact.address1 ?? null,
    contact.city ?? null,
    contact.state ?? null,
    contact.postalCode ?? null,
    contact.dnd ? 1 : 0,
    now.toISOString(),
  );
  return one<CustomerRow>(db, `SELECT * FROM customers WHERE id = ?`, customerId) as CustomerRow;
}

export async function ingestWebhook(
  deps: AppDeps,
  rawBody: string,
  secretHeader: string | undefined,
  deliveryHeader: string | undefined,
  extras?: { locationId?: string | null },
): Promise<{ status: number; body: unknown }> {
  const queryLocationId = extras?.locationId?.trim() || null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody) as unknown;
  } catch {
    logGhlWebhookRejected({ status: 400, code: "BAD_JSON", queryLocationPresent: Boolean(queryLocationId) });
    return { status: 400, body: { error: { code: "BAD_JSON", message: "Webhook body must be JSON." } } };
  }
  const raw = asRecord(parsed);
  if (!raw) {
    logGhlWebhookRejected({ status: 400, code: "BAD_JSON", queryLocationPresent: Boolean(queryLocationId) });
    return { status: 400, body: { error: { code: "BAD_JSON", message: "Webhook body must be a JSON object." } } };
  }
  const body = normalizeGhlWebhookPayload(raw, queryLocationId);

  const locationId = pick(body, ["locationId", "location_id"]);
  if (!locationId) {
    logGhlWebhookRejected({ status: 400, code: "LOCATION_REQUIRED", queryLocationPresent: Boolean(queryLocationId), body: raw });
    return { status: 400, body: { error: { code: "LOCATION_REQUIRED", message: "locationId is required." } } };
  }
  // Routed by location id: each GoHighLevel location belongs to exactly one company (unique index).
  const connection = one<GhlConnectionRow>(deps.db, `SELECT * FROM ghl_connections WHERE location_id = ? AND location_id != ''`, locationId);
  if (!connection) {
    logGhlWebhookRejected({ status: 404, code: "UNKNOWN_LOCATION", locationId, queryLocationPresent: Boolean(queryLocationId), body: raw });
    return { status: 404, body: { error: { code: "UNKNOWN_LOCATION", message: "No tenant is configured for that location." } } };
  }
  const tenant = one<{ status: string }>(deps.db, `SELECT status FROM companies WHERE id = ?`, connection.company_id);
  if (!tenant || tenant.status === "closed") {
    logGhlWebhookRejected({ status: 410, code: "COMPANY_CLOSED", locationId, queryLocationPresent: Boolean(queryLocationId), body: raw });
    return { status: 410, body: { error: { code: "COMPANY_CLOSED", message: "That company is closed." } } };
  }
  if (!secretsMatch(secretHeader, connection.webhook_secret)) {
    logGhlWebhookRejected({ status: 401, code: "BAD_SECRET", locationId, queryLocationPresent: Boolean(queryLocationId), body: raw });
    return { status: 401, body: { error: { code: "BAD_SECRET", message: "Webhook secret did not match." } } };
  }

  const deliveryId = deliveryHeader?.trim() || createHash("sha256").update(rawBody).digest("hex");
  const seen = one<{ result_json: string }>(deps.db, `SELECT result_json FROM webhook_deliveries WHERE company_id = ? AND delivery_id = ?`, connection.company_id, deliveryId);
  // A replay reports duplicate: true even when the stored result has its own duplicate flag (inbound messages do).
  if (seen) return { status: 200, body: { ...(JSON.parse(seen.result_json) as object), duplicate: true } };

  try {
    const result = await handle(deps, connection, body);
    run(
      deps.db,
      `INSERT INTO webhook_deliveries (id, company_id, delivery_id, result_json, created_at) VALUES (?, ?, ?, ?, ?)`,
      id("wh"),
      connection.company_id,
      deliveryId,
      JSON.stringify(result),
      deps.now().toISOString(),
    );
    logSync(deps.db, {
      companyId: connection.company_id,
      jobId: typeof result.jobId === "string" ? result.jobId : null,
      direction: "in",
      action: String(result.action ?? "webhook"),
      status: "ok",
      detail: result,
      now: deps.now(),
    });
    return { status: 200, body: result };
  } catch (error) {
    logSync(deps.db, {
      companyId: connection.company_id,
      direction: "in",
      action: "webhook",
      status: "failed",
      detail: { message: error instanceof Error ? error.message : "Webhook failed" },
      now: deps.now(),
    });
    if (error instanceof ApiError) {
      logGhlWebhookRejected({ status: error.status, code: error.code, locationId, body: raw });
      return { status: error.status, body: { error: { code: error.code, message: error.message } } };
    }
    logGhlWebhookRejected({ status: 500, code: "WEBHOOK_FAILED", locationId, body: raw });
    return { status: 500, body: { error: { code: "WEBHOOK_FAILED", message: "Webhook could not be processed." } } };
  }
}

/** The company's chosen default office, else its first office. No company-specific names. */
export function defaultOffice(db: DB, companyId: string): { id: string } | undefined {
  const chosen = one<{ id: string }>(db, `SELECT o.id FROM companies c JOIN offices o ON o.id = c.default_office_id AND o.company_id = c.id WHERE c.id = ?`, companyId);
  return chosen ?? one<{ id: string }>(db, `SELECT id FROM offices WHERE company_id = ? ORDER BY name LIMIT 1`, companyId);
}

async function handle(deps: AppDeps, connection: GhlConnectionRow, body: Json): Promise<Record<string, unknown>> {
  const type = (pick(body, ["type", "event"]) ?? "OpportunityStageUpdate").toLowerCase();
  if (type.includes("inbound") || type.includes("message")) return inbound(deps, connection, body);
  if (type.includes("contact")) return contactUpdate(deps, connection, body);
  if (type.includes("appointment")) return appointment(deps, connection, body);
  return opportunity(deps, connection, body);
}

async function opportunity(deps: AppDeps, connection: GhlConnectionRow, body: Json): Promise<Record<string, unknown>> {
  const opportunity = asRecord(body.opportunity);
  const stageId = pick(body, ["pipelineStageId", "pipeline_stage_id"]) ?? pick(opportunity, ["pipelineStageId", "pipeline_stage_id"]);
  const opportunityId = pick(body, ["opportunityId", "id"]) ?? pick(opportunity, ["id", "opportunityId"]);
  if (!opportunityId) return { action: "ignored", reason: "No opportunity id." };
  if (!stageId) return { action: "ignored", reason: "No pipeline stage id." };

  const existing = one<JobRow>(deps.db, `SELECT * FROM jobs WHERE company_id = ? AND ghl_opportunity_id = ?`, connection.company_id, opportunityId);
  if (stageId !== connection.job_scheduled_stage_id && !existing) {
    return { action: "ignored", reason: "Stage does not create a job, and no job exists for this opportunity." };
  }

  let contact = contactFrom(body);
  if (contact.id && !contact.firstName && !contact.phone) {
    const remote = await ghlFor(deps, connection.company_id).getContact({ locationId: connection.location_id, contactId: contact.id });
    if (remote) contact = { ...contact, ...remote, id: remote.id };
  }
  if (!contact.id) {
    const nested = pick(opportunity, ["contactId"]);
    if (nested) contact.id = nested;
  }

  const custom = asRecord(body.customFields) ?? {};
  const now = deps.now();
  const appointment = asRecord(body.appointment);
  const start = pick(appointment, ["startTime", "start_time"]) ?? pick(body, ["startTime"]);
  const end = pick(appointment, ["endTime", "end_time"]) ?? pick(body, ["endTime"]);
  const appointmentId = pick(appointment, ["id"]) ?? pick(body, ["appointmentId"]);
  let jobId = existing?.id ?? "";
  let created = false;
  let rescheduled = false;

  tx(deps.db, () => {
    const name = pick(opportunity, ["name"]) ?? pick(body, ["name", "opportunityName"]) ?? "Coating job";
    const customer = upsertCustomer(deps.db, connection.company_id, {
      ...contact,
      firstName: contact.firstName || name,
    }, now);
    const current = one<JobRow>(deps.db, `SELECT * FROM jobs WHERE company_id = ? AND ghl_opportunity_id = ?`, connection.company_id, opportunityId);
    if (!current) {
      jobId = id("job");
      const number = nextNumber(deps.db, connection.company_id);
      const office = defaultOffice(deps.db, connection.company_id);
      const sqftRaw = custom.squareFootage ?? custom.square_footage ?? custom.sqft;
      const sqft = typeof sqftRaw === "number" ? sqftRaw : typeof sqftRaw === "string" && sqftRaw.trim() ? Number(sqftRaw) : null;
      const area = areaType(text(custom.areaType) ?? text(custom.area_type) ?? text(custom.jobArea));
      run(
        deps.db,
        `INSERT INTO jobs (
          id, company_id, number, customer_id, office_id, crew_id, ghl_opportunity_id, ghl_appointment_id, title, status,
          work_type, area_type, square_footage, color, sales_notes, gate_code, monetary_value, address1, city, state, postal_code,
          scheduled_start, scheduled_end, source, needs_attention_reason, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, 'scheduled', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ghl', ?, ?, ?)`,
        jobId,
        connection.company_id,
        number,
        customer.id,
        office?.id ?? null,
        opportunityId,
        appointmentId,
        name,
        text(custom.workType) === "repair" ? "repair" : "install",
        area,
        sqft != null && Number.isFinite(sqft) ? sqft : null,
        text(custom.color) ?? text(custom.flake),
        text(custom.salesNotes) ?? text(custom.notes) ?? pick(body, ["notes"]),
        text(custom.gateCode) ?? text(custom.gate_code),
        typeof opportunity?.monetaryValue === "number" ? opportunity.monetaryValue : null,
        customer.address1,
        customer.city,
        customer.state,
        customer.postal_code,
        start,
        end,
        contact.phone ? null : "Contact phone was missing on the webhook.",
        now.toISOString(),
        now.toISOString(),
      );
      copyDefaultChecklist(deps.db, jobId, area);
      created = true;
      return;
    }

    jobId = current.id;
    const backward = current.status === "complete" && stageId !== connection.job_completed_stage_id;
    const officeMovedComplete = current.status !== "complete" && stageId === connection.job_completed_stage_id;
    let attention = current.needs_attention_reason;
    let status = current.status;
    if (backward) {
      status = "needs_attention";
      attention = "The GoHighLevel opportunity moved backward after the job was completed. The app did not reopen the job.";
    } else if (officeMovedComplete) {
      status = "needs_attention";
      attention = "GoHighLevel is on Job Completed, and the crew has not finished the job in ServiceProLink.";
    }
    const notStarted = current.status === "scheduled" || current.status === "needs_attention";
    if (notStarted && start && start !== current.scheduled_start) rescheduled = true;
    run(
      deps.db,
      `UPDATE jobs SET title = ?, ghl_appointment_id = COALESCE(?, ghl_appointment_id), monetary_value = COALESCE(?, monetary_value),
        scheduled_start = CASE WHEN ? IS NOT NULL AND ? THEN ? ELSE scheduled_start END,
        scheduled_end = CASE WHEN ? IS NOT NULL AND ? THEN ? ELSE scheduled_end END,
        status = ?, needs_attention_reason = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
      pick(opportunity, ["name"]) ?? current.title,
      appointmentId,
      typeof opportunity?.monetaryValue === "number" ? opportunity.monetaryValue : null,
      start,
      notStarted ? 1 : 0,
      start,
      end,
      notStarted ? 1 : 0,
      end,
      status,
      attention,
      now.toISOString(),
      current.id, connection.company_id,
    );
  });

  if (start && (created || rescheduled)) emitWebhookEvent(deps.db, connection.company_id, "job.scheduled", { kind: "job", id: jobId, extra: { rescheduled: !created } });
  let sms: string | null = null;
  if (created) {
    const job = one<JobRow>(deps.db, `SELECT * FROM jobs WHERE id = ?`, jobId) as JobRow;
    const sent = await sendJobMessage(deps, { user: null, job, templateKey: "job_scheduled", automated: true, dedupeKey: `job_scheduled:${job.id}` });
    sms = sent.status;
  }
  return { action: created ? "job_created" : "job_updated", jobId, created, sms };
}

async function inbound(deps: AppDeps, connection: GhlConnectionRow, body: Json): Promise<Record<string, unknown>> {
  const message = asRecord(body.message);
  const contactId = pick(body, ["contactId", "contact_id"]) ?? pick(message, ["contactId", "contact_id"]) ?? contactFrom(body).id;
  const textBody = pick(message, ["body", "text", "message"]) ?? pick(body, ["body", "message", "text"]) ?? "";
  const now = deps.now();
  const direction = (pick(message, ["direction"]) ?? pick(body, ["direction", "messageDirection"]) ?? "").toLowerCase();
  const type = (pick(body, ["type", "event"]) ?? "").toLowerCase();
  const outbound = direction === "outbound" || type.includes("outbound");
  if (!outbound && contactId && (isStopKeyword(textBody) || isStartKeyword(textBody) || isHelpKeyword(textBody))) {
    const known = one<CustomerRow>(deps.db, `SELECT * FROM customers WHERE company_id = ? AND ghl_contact_id = ?`, connection.company_id, contactId);
    if (!known && isStopKeyword(textBody)) {
      upsertCustomer(deps.db, connection.company_id, { id: contactId, firstName: "Customer", lastName: "", dnd: true }, now);
    }
    const matched = known ?? one<CustomerRow>(deps.db, `SELECT * FROM customers WHERE company_id = ? AND ghl_contact_id = ?`, connection.company_id, contactId);
    const senderPhone = contactFrom(body).phone ?? normalizePhone(pick(message, ["phone", "from"]) ?? pick(body, ["from", "phone"]));
    await handleInboundSmsKeywords(deps, connection.company_id, { customerId: matched?.id ?? null, phone: matched?.phone ?? senderPhone ?? null, body: textBody });
  } else if (!outbound && !contactId && (isStopKeyword(textBody) || isStartKeyword(textBody))) {
    const senderPhone = contactFrom(body).phone ?? normalizePhone(pick(message, ["phone", "from"]) ?? pick(body, ["from", "phone"]));
    if (senderPhone && !matchInboundCustomer(deps.db, connection.company_id, { phone: senderPhone })) {
      await handleInboundSmsKeywords(deps, connection.company_id, { phone: senderPhone, body: textBody });
    }
  }
  // Message center: match the sender inside this company only (GoHighLevel contact id, then phone number).
  const contact = contactFrom(body);
  const phone = contact.phone ?? normalizePhone(pick(message, ["phone", "from"]) ?? pick(body, ["from", "phone"]));
  const media = attachmentsFrom(body, message);
  const providerMessageId = pick(message, ["id", "messageId"]) ?? pick(body, ["messageId"]);
  const customer = matchInboundCustomer(deps.db, connection.company_id, { contactId, phone });
  if (outbound) {
    // A text the office sent from GoHighLevel (or our own send echoing back). Never a customer reply and never routed to the AI rep.
    if (!customer || (!textBody && !media.length)) return { action: "ignored", reason: "Outbound message." };
    const logged = recordProviderOutbound(deps, connection.company_id, customer, { body: textBody, media, providerMessageId });
    return { action: "outbound_logged", customerId: customer.id, duplicate: logged.duplicate };
  }
  const hasJob = customer ? Boolean(one<{ id: string }>(deps.db, `SELECT id FROM jobs WHERE customer_id = ? LIMIT 1`, customer.id)) : false;
  if (!hasJob) {
    // No job for this contact: if it's a lead the AI rep is talking to, the reply goes into that conversation.
    // Messages that match a job keep going to the job's customer thread. Our own outbound messages are never fed back in.
    const routed = await routeInboundToAiRep(deps, connection.company_id, {
      contactId,
      phone,
      email: contact.email ?? pick(message, ["email"]),
      body: textBody,
    });
    if (routed) {
      if (!contactId && customer && isStartKeyword(textBody)) {
        await handleInboundSmsKeywords(deps, connection.company_id, { customerId: customer.id, phone: phone ?? customer.phone ?? null, body: textBody });
      }
      return { action: "inbound_ai_rep", conversationId: routed.conversationId, conversationStatus: routed.status, optedOut: isStopKeyword(textBody) };
    }
  }
  if (!customer) return { action: "inbound_ignored", reason: "No customer for that contact." };
  if (!textBody && !media.length) return { action: "inbound_ignored", reason: "Empty message." };
  const stored = await recordInboundText(deps, connection.company_id, customer, { body: textBody, media, providerMessageId });
  return { action: "inbound_message", jobId: stored.jobId, customerId: customer.id, duplicate: stored.duplicate, notified: stored.notified, optedOut: isStopKeyword(textBody) };
}

/** MMS photo links on a GoHighLevel message event (attachments: string[] or [{ url }]). Only http(s) links are kept. */
function attachmentsFrom(body: Json, message: Json | null): { url: string; contentType: string | null }[] {
  const raw = (Array.isArray(message?.attachments) ? message?.attachments : Array.isArray(body.attachments) ? body.attachments : []) as unknown[];
  return raw
    .map((item) => {
      if (typeof item === "string") return { url: item, contentType: null };
      const record = asRecord(item);
      const url = pick(record, ["url", "link", "src"]);
      return url ? { url, contentType: pick(record, ["contentType", "type", "mimeType"]) } : null;
    })
    .filter((item): item is { url: string; contentType: string | null } => Boolean(item && /^https?:\/\//i.test(item.url)))
    .slice(0, 10);
}

async function contactUpdate(deps: AppDeps, connection: GhlConnectionRow, body: Json): Promise<Record<string, unknown>> {
  const contact = contactFrom(body);
  if (!contact.id) return { action: "ignored", reason: "No contact id." };
  const now = deps.now();
  const customer = upsertCustomer(deps.db, connection.company_id, contact, now);
  return { action: "contact_updated", customerId: customer.id };
}

async function appointment(deps: AppDeps, connection: GhlConnectionRow, body: Json): Promise<Record<string, unknown>> {
  const appointment = asRecord(body.appointment) ?? body;
  const appointmentId = pick(appointment, ["id", "appointmentId"]) ?? pick(body, ["appointmentId", "id"]);
  const contactId = pick(body, ["contactId"]) ?? pick(appointment, ["contactId"]);
  const status = (pick(appointment, ["status", "appointmentStatus"]) ?? pick(body, ["status"]) ?? "").toLowerCase();
  const now = deps.now();
  const job =
    (appointmentId
      ? one<JobRow>(deps.db, `SELECT * FROM jobs WHERE company_id = ? AND ghl_appointment_id = ?`, connection.company_id, appointmentId)
      : undefined) ??
    (contactId
      ? one<JobRow>(
          deps.db,
          `SELECT j.* FROM jobs j JOIN customers c ON c.id = j.customer_id
           WHERE j.company_id = ? AND c.ghl_contact_id = ? AND j.status != 'complete' ORDER BY j.created_at DESC LIMIT 1`,
          connection.company_id,
          contactId,
        )
      : undefined);
  if (!job) return { action: "ignored", reason: "No open job for that appointment." };
  if (job.status === "in_progress" || job.status === "complete") {
    return { action: "ignored", reason: "Field work already started, so the appointment change was not applied." };
  }
  if (status.includes("cancel")) {
    run(
      deps.db,
      `UPDATE jobs SET status = 'needs_attention', needs_attention_reason = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
      "The GoHighLevel appointment was cancelled.",
      now.toISOString(),
      job.id, connection.company_id,
    );
    return { action: "appointment_cancelled", jobId: job.id };
  }
  const start = pick(appointment, ["startTime", "start_time"]);
  const end = pick(appointment, ["endTime", "end_time"]);
  run(
    deps.db,
    `UPDATE jobs SET scheduled_start = COALESCE(?, scheduled_start), scheduled_end = COALESCE(?, scheduled_end), ghl_appointment_id = COALESCE(?, ghl_appointment_id), updated_at = ? WHERE id = ? AND company_id = ?`,
    start,
    end,
    appointmentId,
    now.toISOString(),
    job.id, connection.company_id,
  );
  return { action: "appointment_updated", jobId: job.id };
}
