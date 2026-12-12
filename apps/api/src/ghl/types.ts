import type { CustomFieldMap } from "@serviceprolink/shared";

export type GhlContact = {
  id: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  dnd: boolean;
};

export type OpportunityUpdate = {
  locationId: string;
  opportunityId: string;
  pipelineId: string;
  pipelineStageId?: string;
  customFields: CustomFieldMap;
  customFieldIds?: Record<string, string>;
};

export type ContactUpdate = {
  locationId: string;
  contactId: string;
  customFields: CustomFieldMap;
  customFieldIds?: Record<string, string>;
};

export type SmsInput = {
  locationId: string;
  contactId: string;
  message: string;
  fromNumber: string;
  /** Photo links (MMS). Must be public URLs the provider can fetch. */
  attachments?: string[];
};

export type EmailInput = {
  locationId: string;
  contactId: string;
  subject: string;
  html: string;
  /** Plain-text copy of the email. */
  message: string;
  /** Only when it differs from the contact's main email (GoHighLevel requires it to belong to the contact). */
  emailTo?: string;
};

/** What GoHighLevel needs to find or make a contact. Blank fields are left out. */
export type ContactLookupInput = {
  locationId: string;
  firstName: string;
  lastName: string;
  email: string | null;
  /** E.164, e.g. +18505550144. */
  phone: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
};

export type AppointmentUpdate = {
  locationId: string;
  appointmentId: string;
  startTime: string;
  endTime: string | null;
};

export type GhlCall = { op: string; at: string; input: unknown };

export class GhlRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GhlRequestError";
  }
}

/**
 * The app never creates pipelines or stages. In Progress is configured by id
 * after someone adds that stage in the GoHighLevel UI.
 */
export interface GhlClient {
  readonly mode: "mock" | "live";
  updateOpportunity(input: OpportunityUpdate): Promise<{ missingFieldIds: string[] }>;
  updateContact(input: ContactUpdate): Promise<{ missingFieldIds: string[] }>;
  addNote(input: { locationId: string; contactId: string; body: string }): Promise<void>;
  addTags(input: { locationId: string; contactId: string; tags: string[] }): Promise<void>;
  sendSms(input: SmsInput): Promise<{ messageId: string; conversationId: string }>;
  /** Email through the company's own GoHighLevel location (its LC Email / mail provider). Same outbound gates as texts. */
  sendEmail(input: EmailInput): Promise<{ messageId: string; conversationId: string }>;
  updateAppointment(input: AppointmentUpdate): Promise<void>;
  getContact(input: { locationId: string; contactId: string }): Promise<GhlContact | null>;
  /**
   * Finds the contact in this location by email or phone and returns it; only when none exists, creates one.
   * Never makes a second contact for an email or phone that is already in the location.
   */
  findOrCreateContact(input: ContactLookupInput): Promise<{ contactId: string; created: boolean }>;
  getPipelines(input: { locationId: string }): Promise<{ id: string; name: string; stages: { id: string; name: string }[] }[]>;
  getCustomFields(input: { locationId: string; model: "contact" | "opportunity" }): Promise<GhlCustomField[]>;
}

export type GhlCustomField = {
  id: string;
  name: string;
  fieldKey: string;
  model: "contact" | "opportunity";
  dataType?: string;
};
