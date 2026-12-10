import type { AppointmentUpdate, ContactUpdate, EmailInput, GhlCall, GhlClient, GhlContact, GhlCustomField, OpportunityUpdate, SmsInput } from "./types";

export class MockGhlClient implements GhlClient {
  readonly mode = "mock" as const;
  opportunityWrites: OpportunityUpdate[] = [];
  contactWrites: ContactUpdate[] = [];
  notes: { locationId: string; contactId: string; body: string }[] = [];
  tags: { locationId: string; contactId: string; tags: string[] }[] = [];
  messages: (SmsInput & { messageId: string; conversationId: string })[] = [];
  emails: (EmailInput & { messageId: string; conversationId: string })[] = [];
  appointments: AppointmentUpdate[] = [];
  contacts = new Map<string, GhlContact>();
  calls: GhlCall[] = [];
  pipelines: { id: string; name: string; stages: { id: string; name: string }[] }[] = [
    {
      id: "SGVSTRxbNr26MyqYdkg2",
      name: "Field Management",
      stages: [
        { id: "b1efe1dd-7b72-441b-9515-1b61a2ab1b6a", name: "Job Scheduled" },
        { id: "ad029c37-f95f-4021-80f1-86dc47930139", name: "Job Completed" },
      ],
    },
  ];
  customFields: { contact: GhlCustomField[]; opportunity: GhlCustomField[] } = { contact: [], opportunity: [] };
  failNext: { op: string; error: Error } | null = null;

  private hit(op: string, input: unknown): void {
    this.calls.push({ op, at: new Date().toISOString(), input });
    if (this.failNext?.op === op) {
      const error = this.failNext.error;
      this.failNext = null;
      throw error;
    }
  }

  async updateOpportunity(input: OpportunityUpdate): Promise<{ missingFieldIds: string[] }> {
    this.hit("updateOpportunity", input);
    this.opportunityWrites.push(structuredClone(input));
    return { missingFieldIds: [] };
  }

  async updateContact(input: ContactUpdate): Promise<{ missingFieldIds: string[] }> {
    this.hit("updateContact", input);
    this.contactWrites.push(structuredClone(input));
    return { missingFieldIds: [] };
  }

  async addNote(input: { locationId: string; contactId: string; body: string }): Promise<void> {
    this.hit("addNote", input);
    this.notes.push({ ...input });
  }

  async addTags(input: { locationId: string; contactId: string; tags: string[] }): Promise<void> {
    this.hit("addTags", input);
    this.tags.push({ locationId: input.locationId, contactId: input.contactId, tags: [...input.tags] });
  }

  async sendSms(input: SmsInput): Promise<{ messageId: string; conversationId: string }> {
    this.hit("sendSms", input);
    const messageId = `msg_${this.messages.length + 1}`;
    const conversationId = `conv_${input.contactId}`;
    this.messages.push({ ...input, messageId, conversationId });
    return { messageId, conversationId };
  }

  async sendEmail(input: EmailInput): Promise<{ messageId: string; conversationId: string }> {
    this.hit("sendEmail", input);
    const messageId = `email_${this.emails.length + 1}`;
    const conversationId = `conv_${input.contactId}`;
    this.emails.push({ ...input, messageId, conversationId });
    return { messageId, conversationId };
  }

  async updateAppointment(input: AppointmentUpdate): Promise<void> {
    this.hit("updateAppointment", input);
    this.appointments.push({ ...input });
  }

  async getContact(input: { locationId: string; contactId: string }): Promise<GhlContact | null> {
    this.hit("getContact", input);
    return this.contacts.get(input.contactId) ?? null;
  }

  async getPipelines(): Promise<{ id: string; name: string; stages: { id: string; name: string }[] }[]> {
    this.hit("getPipelines", {});
    return this.pipelines;
  }

  async getCustomFields(input: { locationId: string; model: "contact" | "opportunity" }): Promise<GhlCustomField[]> {
    this.hit("getCustomFields", input);
    return this.customFields[input.model];
  }
}
