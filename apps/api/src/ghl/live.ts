import { GHL_CUSTOM_FIELDS, type CustomFieldMap } from "@serviceprolink/shared";
import { GhlRequestError, type AppointmentUpdate, type ContactLookupInput, type ContactUpdate, type EmailInput, type GhlClient, type GhlContact, type GhlCustomField, type OpportunityUpdate, type SmsInput } from "./types";

type FetchImpl = typeof fetch;

const BASE = "https://services.leadconnectorhq.com";

function fieldPayload(snapshot: CustomFieldMap, ids: Record<string, string> | undefined): { fields: { id: string; field_value: string }[]; missing: string[] } {
  const missing: string[] = [];
  const fields: { id: string; field_value: string }[] = [];
  for (const field of GHL_CUSTOM_FIELDS) {
    const id = ids?.[field.key];
    const value = snapshot[field.appKey];
    if (!id) {
      if (value != null && value !== "") missing.push(field.key);
      continue;
    }
    if (value == null || value === "") continue;
    fields.push({ id, field_value: String(value) });
  }
  return { fields, missing };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export class LiveGhlClient implements GhlClient {
  readonly mode = "live" as const;

  constructor(
    private readonly options: {
      token: string;
      locationId: string;
      fetchImpl?: FetchImpl;
      customFieldIds?: Record<string, string>;
      sleepImpl?: (ms: number) => Promise<void>;
    },
  ) {
    if (!options.token || !options.locationId) {
      throw new Error("Live GHL requires a private integration token and location id");
    }
  }

  private assertLocation(locationId: string): void {
    if (locationId !== this.options.locationId) {
      throw new GhlRequestError("Refusing a GHL call for a location that does not match GHL_LOCATION_ID", 409);
    }
  }

  private assertNotSample(id: string, what: string): void {
    if (id.startsWith("sample")) {
      throw new GhlRequestError(`Refusing to ${what} a sample record through live GHL`, 409);
    }
  }

  private async request(path: string, init: { method: string; body?: unknown }): Promise<unknown> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const send = async () => {
      const response = await fetchImpl(`${BASE}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${this.options.token}`,
          Version: "2021-07-28",
          Accept: "application/json",
          ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
      const text = await response.text();
      if (response.status === 429 || response.status === 503) {
        throw new GhlRequestError(`GHL ${response.status}`, response.status);
      }
      if (!response.ok) {
        throw new GhlRequestError(`GHL ${response.status}: ${text.slice(0, 280)}`, response.status);
      }
      if (!text) return null;
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return null;
      }
    };

    const pause = this.options.sleepImpl ?? sleep;
    let last: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await send();
      } catch (error) {
        last = error;
        const retry = error instanceof GhlRequestError && (error.status === 429 || error.status === 503);
        if (!retry || attempt === 3) throw error;
        await pause(250 * 2 ** attempt);
      }
    }
    throw last;
  }

  async updateOpportunity(input: OpportunityUpdate): Promise<{ missingFieldIds: string[] }> {
    this.assertLocation(input.locationId);
    this.assertNotSample(input.opportunityId, "update");
    const { fields, missing } = fieldPayload(input.customFields, input.customFieldIds ?? this.options.customFieldIds);
    const body: Record<string, unknown> = { pipelineId: input.pipelineId };
    if (input.pipelineStageId) body.pipelineStageId = input.pipelineStageId;
    if (fields.length) body.customFields = fields;
    if (!input.pipelineStageId && fields.length === 0) return { missingFieldIds: missing };
    await this.request(`/opportunities/${encodeURIComponent(input.opportunityId)}`, { method: "PUT", body });
    return { missingFieldIds: missing };
  }

  async updateContact(input: ContactUpdate): Promise<{ missingFieldIds: string[] }> {
    this.assertLocation(input.locationId);
    this.assertNotSample(input.contactId, "update");
    const { fields, missing } = fieldPayload(input.customFields, input.customFieldIds ?? this.options.customFieldIds);
    if (fields.length === 0) return { missingFieldIds: missing };
    await this.request(`/contacts/${encodeURIComponent(input.contactId)}`, {
      method: "PUT",
      body: { customFields: fields },
    });
    return { missingFieldIds: missing };
  }

  async addNote(input: { locationId: string; contactId: string; body: string }): Promise<void> {
    this.assertLocation(input.locationId);
    this.assertNotSample(input.contactId, "note");
    await this.request(`/contacts/${encodeURIComponent(input.contactId)}/notes`, {
      method: "POST",
      body: { body: input.body },
    });
  }

  async addTags(input: { locationId: string; contactId: string; tags: string[] }): Promise<void> {
    this.assertLocation(input.locationId);
    this.assertNotSample(input.contactId, "tag");
    await this.request(`/contacts/${encodeURIComponent(input.contactId)}/tags`, {
      method: "POST",
      body: { tags: input.tags },
    });
  }

  async sendSms(input: SmsInput): Promise<{ messageId: string; conversationId: string }> {
    this.assertLocation(input.locationId);
    this.assertNotSample(input.contactId, "text");
    // Callers must also require the per-company ghl_direct_send flag. This client only
    // enforces the process-wide outbound switch. Default company mode is a local draft.
    if (process.env.GHL_ALLOW_OUTBOUND !== "1") {
      throw new GhlRequestError("Outbound SMS, email, and calls are disabled. ServiceProLink will not text, email, or call a GoHighLevel contact.", 403);
    }
    const payload = await this.request("/conversations/messages", {
      method: "POST",
      body: {
        type: "SMS",
        contactId: input.contactId,
        message: input.message,
        fromNumber: input.fromNumber,
        ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      },
    });
    const record = (payload ?? {}) as { messageId?: string; id?: string; conversationId?: string };
    return {
      messageId: record.messageId || record.id || `live_${Date.now()}`,
      conversationId: record.conversationId || "",
    };
  }

  async sendEmail(input: EmailInput): Promise<{ messageId: string; conversationId: string }> {
    this.assertLocation(input.locationId);
    this.assertNotSample(input.contactId, "email");
    if (process.env.GHL_ALLOW_OUTBOUND !== "1") {
      throw new GhlRequestError("Outbound SMS, email, and calls are disabled. ServiceProLink will not text, email, or call a GoHighLevel contact.", 403);
    }
    const payload = await this.request("/conversations/messages", {
      method: "POST",
      body: {
        type: "Email",
        contactId: input.contactId,
        subject: input.subject,
        html: input.html,
        message: input.message,
        ...(input.emailTo ? { emailTo: input.emailTo } : {}),
      },
    });
    const record = (payload ?? {}) as { messageId?: string; emailMessageId?: string; id?: string; conversationId?: string };
    return {
      messageId: record.messageId || record.emailMessageId || record.id || `live_${Date.now()}`,
      conversationId: record.conversationId || "",
    };
  }

  async updateAppointment(input: AppointmentUpdate): Promise<void> {
    this.assertLocation(input.locationId);
    this.assertNotSample(input.appointmentId, "reschedule");
    await this.request(`/calendars/events/appointments/${encodeURIComponent(input.appointmentId)}`, {
      method: "PUT",
      body: { startTime: input.startTime, endTime: input.endTime },
    });
  }

  async getContact(input: { locationId: string; contactId: string }): Promise<GhlContact | null> {
    this.assertLocation(input.locationId);
    try {
      const payload = (await this.request(`/contacts/${encodeURIComponent(input.contactId)}`, { method: "GET" })) as {
        contact?: Record<string, unknown>;
      } & Record<string, unknown>;
      const contact = (payload.contact ?? payload) as Record<string, unknown>;
      return {
        id: String(contact.id ?? input.contactId),
        firstName: String(contact.firstName ?? ""),
        lastName: String(contact.lastName ?? ""),
        phone: contact.phone ? String(contact.phone) : null,
        email: contact.email ? String(contact.email) : null,
        address1: contact.address1 ? String(contact.address1) : null,
        city: contact.city ? String(contact.city) : null,
        state: contact.state ? String(contact.state) : null,
        postalCode: contact.postalCode ? String(contact.postalCode) : null,
        dnd: Boolean(contact.dnd),
      };
    } catch (error) {
      if (error instanceof GhlRequestError && error.status === 404) return null;
      throw error;
    }
  }

  async findOrCreateContact(input: ContactLookupInput): Promise<{ contactId: string; created: boolean }> {
    this.assertLocation(input.locationId);
    const email = input.email?.trim().toLowerCase() || "";
    const phone = input.phone?.trim() || "";
    if (!email && !phone) throw new GhlRequestError("A contact needs an email or a phone number.", 422);
    // 1) Read-only duplicate check, so an existing contact is reused as it is (nothing on it is overwritten).
    const query = new URLSearchParams({ locationId: input.locationId });
    if (email) query.set("email", email);
    if (phone) query.set("number", phone);
    try {
      const found = (await this.request(`/contacts/search/duplicate?${query.toString()}`, { method: "GET" })) as { contact?: { id?: string } | null } | null;
      const existing = found?.contact?.id ? String(found.contact.id) : "";
      if (existing) return { contactId: existing, created: false };
    } catch (error) {
      // A token without the search scope (or an older location) falls through to upsert, which also matches by email/phone.
      if (!(error instanceof GhlRequestError) || ![400, 401, 403, 404, 422].includes(error.status)) throw error;
    }
    // 2) Upsert: GoHighLevel matches on email/phone itself, so even a missed search cannot make a duplicate.
    const body: Record<string, unknown> = { locationId: input.locationId, source: "ServiceProLink Field" };
    if (input.firstName.trim()) body.firstName = input.firstName.trim();
    if (input.lastName.trim()) body.lastName = input.lastName.trim();
    if (email) body.email = email;
    if (phone) body.phone = phone;
    if (input.address1) body.address1 = input.address1;
    if (input.city) body.city = input.city;
    if (input.state) body.state = input.state;
    if (input.postalCode) body.postalCode = input.postalCode;
    const payload = (await this.request("/contacts/upsert", { method: "POST", body })) as { contact?: { id?: string }; new?: boolean } | null;
    const contactId = payload?.contact?.id ? String(payload.contact.id) : "";
    if (!contactId) throw new GhlRequestError("GoHighLevel did not return a contact id.", 502);
    return { contactId, created: payload?.new !== false };
  }

  async getCustomFields(input: { locationId: string; model: "contact" | "opportunity" }): Promise<GhlCustomField[]> {
    this.assertLocation(input.locationId);
    const payload = (await this.request(
      `/locations/${encodeURIComponent(input.locationId)}/customFields?model=${encodeURIComponent(input.model)}`,
      { method: "GET" },
    )) as { customFields?: Record<string, unknown>[] };
    return (payload.customFields ?? []).map((field) => ({
      id: String(field.id ?? ""),
      name: String(field.name ?? ""),
      fieldKey: String(field.fieldKey ?? field.field_key ?? ""),
      model: customFieldModel(field, input.model),
      dataType: field.dataType ? String(field.dataType) : field.data_type ? String(field.data_type) : undefined,
    })).filter((field) => field.id && field.fieldKey);
  }

  async getPipelines(input: { locationId: string }): Promise<{ id: string; name: string; stages: { id: string; name: string }[] }[]> {
    this.assertLocation(input.locationId);
    const payload = (await this.request(`/opportunities/pipelines?locationId=${encodeURIComponent(input.locationId)}`, {
      method: "GET",
    })) as { pipelines?: { id: string; name: string; stages?: { id: string; name: string }[] }[] };
    return (payload.pipelines ?? []).map((pipeline) => ({
      id: pipeline.id,
      name: pipeline.name,
      stages: pipeline.stages ?? [],
    }));
  }
}

function customFieldModel(field: Record<string, unknown>, requested: "contact" | "opportunity"): "contact" | "opportunity" {
  const model = String(field.model ?? "").toLowerCase();
  if (model === "contact" || model === "opportunity") return model;
  const key = String(field.fieldKey ?? field.field_key ?? "").toLowerCase();
  if (key.startsWith("contact.")) return "contact";
  if (key.startsWith("opportunity.")) return "opportunity";
  return requested;
}
