import {
  addDaysKey,
  canSeeEveryDeal,
  dateKeyInZone,
  isDealQuickAddKind,
  partyRoleForQuickAdd,
  showingEventType,
  sideForQuickAdd,
  stageForQuickAdd,
  zonedTimeToUtc,
  type DealQuickAddKind,
} from "@serviceprolink/shared";
import { one } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { scoreAndDraftLead } from "./aiFeatures";
import { brokerageZone } from "./clock";
import { createEvent } from "./calendar";
import { ensureListingForDeal } from "./listings";
import { addParty, createDeal, saveDealNote } from "./service";
import { createVendor } from "./vendors";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function companyZone(db: AppDeps["db"], companyId: string, userId?: string): string {
  return brokerageZone(db, companyId, userId);
}

function windowFrom(now: Date, timeZone: string, dayOffset: number, hour: number, minutes: number) {
  const key = dateKeyInZone(new Date(now.getTime() + dayOffset * 86_400_000), timeZone);
  const [year, month, day] = key.split("-").map(Number);
  const start = zonedTimeToUtc({ year, month, day, hour, minute: 0, second: 0 }, timeZone);
  return { startAt: start.toISOString(), endAt: new Date(start.getTime() + minutes * 60_000).toISOString(), timeZone };
}

function plusMinutes(value: string, minutes: number): string {
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(value)) return new Date(new Date(value).getTime() + minutes * 60_000).toISOString();
  const match = value.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/);
  if (!match) return value;
  const total = Number(match[2]) * 60 + Number(match[3]) + minutes;
  const date = addDaysKey(match[1], Math.floor(total / 1440));
  const mins = ((total % 1440) + 1440) % 1440;
  return `${date}T${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
}

function requireName(body: Record<string, unknown>): string {
  const name = text(body.name);
  if (!name) throw new ApiError(400, "BAD_REQUEST", "Name is required.");
  return name;
}

function personDeal(deps: AppDeps, user: SessionUser, kind: "lead" | "buyer" | "seller" | "deal", body: Record<string, unknown>) {
  const name = kind === "deal" ? text(body.name) : requireName(body);
  const side = sideForQuickAdd(kind, text(body.want) || text(body.side));
  const stage = stageForQuickAdd(kind);
  const address = text(body.propertyAddress);
  if (kind === "deal" && !address) throw new ApiError(400, "BAD_REQUEST", "Property address is required.");
  const zone = companyZone(deps.db, user.companyId);
  const created = createDeal(deps, user, {
    side,
    stage,
    propertyAddress: address,
    agentId: text(body.agentId) || undefined,
    effectiveDate: kind === "deal" ? (text(body.effectiveDate) || dateKeyInZone(deps.now(), zone)) : undefined,
    purchasePrice: typeof body.purchasePrice === "number" ? body.purchasePrice : undefined,
  }, { allowBlankAddress: kind !== "deal" });
  const party = name
    ? addParty(deps, user, created.deal.id, {
      name,
      role: partyRoleForQuickAdd(side),
      phone: text(body.phone),
      email: text(body.email),
    })
    : null;
  return { kind, deal: created.deal, party, checklist: created.checklist, deadlines: created.deadlines };
}

function addShowing(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const address = text(body.propertyAddress) || text(body.location);
  if (!address) throw new ApiError(400, "BAD_REQUEST", "Property address is required.");
  const openHouse = body.openHouse === true || text(body.eventType) === "open_house";
  const zone = companyZone(deps.db, user.companyId);
  const fallback = windowFrom(deps.now(), zone, 1, 10, 60);
  const startAt = text(body.startAt) || fallback.startAt;
  const endAt = text(body.endAt) || (text(body.startAt) ? plusMinutes(startAt, 60) : fallback.endAt);
  let dealId = text(body.dealId);
  let partyId = "";
  if (!dealId && text(body.name)) {
    const person = personDeal(deps, user, "lead", { ...body, propertyAddress: address, want: openHouse ? "sell" : text(body.want) });
    dealId = person.deal.id;
    partyId = person.party?.id ?? "";
  }
  const event = createEvent(deps, user, {
    eventType: showingEventType(openHouse),
    title: text(body.title) || `${openHouse ? "Open house" : "Showing"} at ${address}`,
    dealId: dealId || undefined,
    agentId: text(body.agentId) || undefined,
    startAt,
    endAt,
    timezone: zone,
    location: address,
    notes: text(body.notes) || text(body.want) || null,
    partyIds: partyId ? [partyId] : undefined,
  });
  return { kind: "showing" as const, event: event.event, dealId: dealId || null };
}

function addTask(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const title = text(body.title) || text(body.body) || text(body.name);
  if (!title) throw new ApiError(400, "BAD_REQUEST", "Say what the task is.");
  const zone = companyZone(deps.db, user.companyId);
  const fallback = windowFrom(deps.now(), zone, 1, 9, 30);
  const startAt = text(body.startAt) || fallback.startAt;
  const endAt = text(body.endAt) || (text(body.startAt) ? plusMinutes(startAt, 30) : fallback.endAt);
  const event = createEvent(deps, user, {
    eventType: "task",
    title,
    dealId: text(body.dealId) || undefined,
    agentId: text(body.agentId) || undefined,
    startAt,
    endAt,
    timezone: zone,
    location: text(body.propertyAddress) || null,
    notes: text(body.notes) || null,
  });
  return { kind: "task" as const, event: event.event };
}

function addVendor(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const saved = createVendor(deps, user, {
    company: text(body.company) || text(body.title),
    contactName: text(body.name) || text(body.contactName),
    phone: text(body.phone),
    email: text(body.email),
    category: text(body.category) || "home_inspector",
    serviceArea: text(body.serviceArea),
    notes: text(body.notes) || text(body.body),
    website: text(body.website),
    licenseNumber: text(body.licenseNumber),
  });
  return { kind: "vendor" as const, vendor: saved.vendor };
}

function addNote(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const note = text(body.body) || text(body.notes);
  if (!note) throw new ApiError(400, "BAD_REQUEST", "Write the note before saving it.");
  let partyId = text(body.partyId);
  let dealId = text(body.dealId);
  if (!partyId) {
    const person = personDeal(deps, user, "lead", body);
    partyId = person.party?.id ?? "";
    dealId = person.deal.id;
  }
  const saved = saveDealNote(deps, user, partyId, note);
  return { kind: "note" as const, message: saved.message, party: saved.party, dealId };
}

/** One short form for the + button. Company-scoped. Does not text or email anyone. */
export async function quickAdd(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const kind = text(body.kind);
  if (!isDealQuickAddKind(kind)) throw new ApiError(400, "BAD_REQUEST", "Choose a lead, buyer, seller, showing, deal, task, note, or vendor.");
  const requestedAgent = text(body.agentId);
  if (requestedAgent && requestedAgent !== user.id && !canSeeEveryDeal(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "You can only assign new work to yourself.");
  }
  if (kind === "showing") return addShowing(deps, user, body);
  if (kind === "task") return addTask(deps, user, body);
  if (kind === "note") return addNote(deps, user, body);
  if (kind === "vendor") return addVendor(deps, user, body);
  const created = personDeal(deps, user, kind, body);
  if (kind === "seller" || (kind === "deal" && created.deal.side === "seller")) {
    ensureListingForDeal(deps, user, created.deal.id, { sellerName: created.party?.name, listPrice: created.deal.purchasePrice ?? null });
  }
  if (kind === "lead" && created.party) {
    const intel = await scoreAndDraftLead(deps, user, {
      dealId: created.deal.id,
      partyId: created.party.id,
      name: created.party.name,
      notes: text(body.notes) || text(body.body),
      address: created.deal.propertyAddress,
      source: text(body.source) || "Quick add",
    }).catch(() => null);
    return { ...created, leadScore: intel?.score ?? null, leadReasons: intel?.reasons ?? [], draftId: intel?.draftId ?? null, reply: intel?.reply ?? null, sent: false as const };
  }
  return created;
}

export type { DealQuickAddKind };
