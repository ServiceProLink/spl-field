/**
 * Quick-add and client-message helpers for DealSteward.
 * Text only. Nothing here sends a text or an email.
 */

import type { DealSide, DealStage, PartyRole } from "./dealsteward";

export const DEAL_QUICK_ADD_KINDS = ["lead", "buyer", "seller", "showing", "deal", "task", "note", "vendor"] as const;
export type DealQuickAddKind = (typeof DEAL_QUICK_ADD_KINDS)[number];

export const DEAL_QUICK_ADD_LABEL: Record<DealQuickAddKind, string> = {
  lead: "New Lead",
  buyer: "Buyer",
  seller: "Seller",
  showing: "Showing / Open House",
  deal: "Deal / Offer",
  task: "Task",
  note: "Note",
  vendor: "Vendor",
};

export function isDealQuickAddKind(value: string): value is DealQuickAddKind {
  return (DEAL_QUICK_ADD_KINDS as readonly string[]).includes(value);
}

/**
 * Where a new person or offer starts.
 * A lead is an inquiry. A buyer is ready for showings. A seller is a new listing file.
 * A deal starts at Offer so the stage playbook can fill documents and dates.
 */
export function stageForQuickAdd(kind: "lead" | "buyer" | "seller" | "deal"): DealStage {
  if (kind === "buyer") return "showing";
  if (kind === "deal") return "offer";
  return "lead";
}

export function sideForQuickAdd(kind: "lead" | "buyer" | "seller" | "deal", want?: string | null): DealSide {
  if (kind === "buyer") return "buyer";
  if (kind === "seller") return "seller";
  const intent = (want ?? "").trim().toLowerCase();
  if (intent === "sell" || intent === "seller" || intent === "list" || intent === "listing") return "seller";
  if (intent === "both" || intent === "dual") return "dual";
  return "buyer";
}

export function partyRoleForQuickAdd(side: DealSide): PartyRole {
  return side === "seller" ? "seller" : "buyer";
}

export function showingEventType(openHouse: boolean): "showing" | "open_house" {
  return openHouse ? "open_house" : "showing";
}

/** Agents assign only themselves. Brokers and transaction coordinators may pick someone in the brokerage. */
export function assignedAgentId(input: { actorId: string; canAssignOthers: boolean; requestedId?: string | null; memberIds: readonly string[] }): string {
  const requested = input.requestedId?.trim() ?? "";
  if (!requested || requested === input.actorId) return input.actorId;
  if (!input.canAssignOthers) {
    throw new Error("You can only assign new work to yourself.");
  }
  if (!input.memberIds.includes(requested)) {
    throw new Error("That agent is not in this brokerage.");
  }
  return requested;
}

export const CLIENT_MESSAGE_TEMPLATES = [
  { id: "showing_confirmation", label: "Showing confirmation", channel: "sms" },
  { id: "inspection_scheduled", label: "Inspection scheduled", channel: "sms" },
  { id: "needs_signature", label: "Document needs signature", channel: "email" },
  { id: "closing_reminder", label: "Closing reminder", channel: "sms" },
] as const;

export type ClientMessageTemplateId = (typeof CLIENT_MESSAGE_TEMPLATES)[number]["id"];

function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0];
  return first || "there";
}

function streetLine(address: string): string {
  const line = address.split(",")[0]?.trim();
  return line || "the property";
}

/** "Friday, Dec 25" when a template was given a calendar date. Other phrases stay as written. */
function humanWhen(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return value;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
}

/** Fills a quick template. The caller stores it as a draft until a person approves it. */
export function clientMessageTemplate(input: {
  id: string;
  agentName: string;
  partyName: string;
  address: string;
  whenLabel?: string | null;
}): { channel: "sms" | "email"; subject: string | null; body: string } | null {
  const template = CLIENT_MESSAGE_TEMPLATES.find((item) => item.id === input.id);
  if (!template) return null;
  const who = firstName(input.partyName);
  const agent = input.agentName.trim() || "your agent";
  const place = streetLine(input.address);
  const when = humanWhen(input.whenLabel?.trim() || "the time we discussed");
  if (template.id === "showing_confirmation") {
    return {
      channel: "sms",
      subject: null,
      body: `Hi ${who}, it's ${agent}. You're confirmed for a showing at ${place} on ${when}. Text me if you need to move it.`,
    };
  }
  if (template.id === "inspection_scheduled") {
    return {
      channel: "sms",
      subject: null,
      body: `Hi ${who}, it's ${agent}. The inspection at ${place} is set for ${when}. I'll be there and will send you what the inspector finds.`,
    };
  }
  if (template.id === "needs_signature") {
    return {
      channel: "email",
      subject: `Signature needed for ${place}`,
      body: `Hi ${who}, it's ${agent}. A document for ${place} still needs your signature. Open it when you have a minute, and call me if anything looks off.`,
    };
  }
  return {
    channel: "sms",
    subject: null,
    body: `Hi ${who}, it's ${agent}. A reminder that closing for ${place} is ${when}. Call me if you want to walk through what's left.`,
  };
}
