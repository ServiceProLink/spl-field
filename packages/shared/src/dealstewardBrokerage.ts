/**
 * Brokerage setup for DealSteward. These are realtor-facing labels and starter
 * content. They do not change contractor roles, quiet hours, or checklists.
 */

export const DEALSTEWARD_PRODUCTION_ORIGINS = [
  "https://dealsteward.ai",
  "https://www.dealsteward.ai",
  "https://dealsteward-web.fly.dev",
] as const;

export const DEALSTEWARD_PRODUCTION_API_URL = "https://serviceprolink-api.fly.dev";

export type RealtorRoleKey = "managing_broker" | "transaction_coordinator" | "agent";

export type RealtorRole = {
  key: RealtorRoleKey;
  label: string;
  summary: string;
};

const MANAGING_BROKER: RealtorRole = {
  key: "managing_broker",
  label: "Managing broker",
  summary: "Brokerage owner. Sees every deal, brokerage settings, compliance sign-off, and integrations.",
};

const TRANSACTION_COORDINATOR: RealtorRole = {
  key: "transaction_coordinator",
  label: "Transaction coordinator",
  summary: "Sees the deals assigned to them, reviews those files, and can update brokerage settings.",
};

const AGENT: RealtorRole = {
  key: "agent",
  label: "Agent",
  summary: "Sees and edits only the deals assigned to that agent.",
};

/** Maps the shared staff role onto a brokerage role. Unknown roles fail closed to agent. */
export function realtorRoleFor(role: string): RealtorRole {
  if (role === "owner") return MANAGING_BROKER;
  if (role === "dispatcher") return TRANSACTION_COORDINATOR;
  return AGENT;
}

/** Managing broker sees every file. A coordinator or agent sees only deals assigned to them. */
export function canSeeEveryDeal(role: string): boolean {
  return role === "owner";
}

export function canManageBrokerage(role: string): boolean {
  return role === "owner" || role === "dispatcher";
}

export function canSignOffCompliance(role: string): boolean {
  return role === "owner" || role === "dispatcher";
}

/**
 * Platform admins stay inside the company on their session. This list is the
 * explanation shown in DealSteward, not a second permission system.
 */
export const DEALSTEWARD_ROLE_GUIDE = [
  {
    key: "platform_admin",
    label: "Platform admin",
    summary: "ServiceProLink staff. A platform-admin sign-in still only opens the company on that session.",
  },
  MANAGING_BROKER,
  TRANSACTION_COORDINATOR,
  AGENT,
] as const;

/** Starter file checklist for a new brokerage. Each brokerage can replace it. */
export const STARTER_DEAL_CHECKLIST = [
  "Confirm buyer, seller, or both",
  "Add each person's name and how to reach them",
  "Log texting consent before any text",
  "Enter the effective date",
  "Watch escrow, inspection, financing, appraisal, title, and closing",
  "Read the draft against the brokerage's own form",
  "Approve the contract before a PDF is created",
] as const;

export type ComplianceTemplate = { name: string; note: string };

/** Names and notes only. DealSteward does not include association contract forms. */
export const STARTER_COMPLIANCE_TEMPLATES: ComplianceTemplate[] = [
  {
    name: "Office policy acknowledgment",
    note: "Replace this with your brokerage's own policy. DealSteward does not supply it.",
  },
  {
    name: "Agency disclosure cover",
    note: "Your cover sheet for the agency disclosure you already use.",
  },
  {
    name: "Wire-fraud warning",
    note: "The warning you give clients before anyone wires funds.",
  },
];

export function checklistLabels(stored: unknown): string[] {
  if (!Array.isArray(stored)) return [...STARTER_DEAL_CHECKLIST];
  const labels = stored
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item.length <= 200)
    .slice(0, 40);
  return labels.length > 0 ? labels : [...STARTER_DEAL_CHECKLIST];
}

export function complianceTemplates(stored: unknown): ComplianceTemplate[] {
  if (!Array.isArray(stored)) return STARTER_COMPLIANCE_TEMPLATES.map((item) => ({ ...item }));
  const templates = stored
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const record = item as { name?: unknown; note?: unknown };
      const name = typeof record.name === "string" ? record.name.trim() : "";
      if (!name || name.length > 120) return null;
      const note = typeof record.note === "string" ? record.note.trim().slice(0, 500) : "";
      return { name, note };
    })
    .filter((item): item is ComplianceTemplate => item !== null)
    .slice(0, 30);
  return templates.length > 0 ? templates : STARTER_COMPLIANCE_TEMPLATES.map((item) => ({ ...item }));
}

export type ContactFollowUp = { missingPhone: boolean; missingEmail: boolean; label: string | null };

export function contactFollowUp(input: { phone?: string | null; email?: string | null }): ContactFollowUp {
  const missingPhone = !input.phone?.trim();
  const missingEmail = !input.email?.trim();
  const label = missingPhone && missingEmail ? "Missing phone and email" : missingPhone ? "Missing phone" : missingEmail ? "Missing email" : null;
  return { missingPhone, missingEmail, label };
}

function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0];
  return first || "there";
}

/** Client-facing draft. The agent approves it before it is sent. */
export function followUpDraft(input: {
  agentName: string;
  partyName: string;
  address: string;
  deadline?: { type: string; dueDate: string } | null;
  instruction?: string | null;
}): string {
  const who = firstName(input.partyName);
  const agent = input.agentName.trim() || "your agent";
  const note = input.instruction?.trim();
  if (note) return `Hi ${who}, it's ${agent}. ${note}`;
  if (input.deadline) {
    const label = input.deadline.type.replaceAll("_", " ");
    return `Hi ${who}, it's ${agent}. Quick note on ${input.address}: the ${label} date is ${input.deadline.dueDate}. Call or text me if you want to walk through it.`;
  }
  return `Hi ${who}, it's ${agent}. Checking in on ${input.address}. What questions can I answer?`;
}

export function showingFeedbackRequest(input: { partyName: string; property: string }): string {
  const who = firstName(input.partyName);
  return `Hi ${who}, thanks for walking ${input.property} with your buyers. How did they feel about the house, and did the price seem right? A couple of lines back is plenty.`;
}

export function appointmentReminder(input: { partyName?: string | null; title: string; whenLabel: string; location?: string | null }): string {
  const who = input.partyName?.trim() ? firstName(input.partyName) : "";
  const hello = who ? `Hi ${who}, ` : "";
  const place = input.location?.trim() ? ` We'll meet at ${input.location.trim()}.` : "";
  return `${hello}a reminder for ${input.title} on ${input.whenLabel}.${place} Text me if that time no longer works.`;
}

export function esignInvite(input: { signerName: string; agentName: string; brokerageName: string; documentTitle: string }): string {
  const who = firstName(input.signerName);
  const agent = input.agentName.trim() || "your agent";
  const office = input.brokerageName.trim() || "the brokerage";
  return `Hi ${who}, it's ${agent} at ${office}. ${input.documentTitle} is ready for your signature. Open the link when you have a minute, and call me if anything looks off.`;
}

/** Production builds must not keep a loopback API origin. */
export function resolveDealStewardApiUrl(configured: string | undefined, production: boolean): string {
  const value = configured?.trim() ?? "";
  const local = !value || /localhost|127\.0\.0\.1/.test(value);
  if (production && local) return DEALSTEWARD_PRODUCTION_API_URL;
  return value || "http://127.0.0.1:4310";
}
