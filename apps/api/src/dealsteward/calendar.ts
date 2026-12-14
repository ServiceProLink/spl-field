import {
  DEADLINE_TYPES,
  DEAL_EVENT_STATUSES,
  DEAL_EVENT_TYPES,
  appointmentReminder,
  buildIcs,
  canSeeEveryDeal,
  dateKeyInZone,
  type DealEventStatus,
  type DealEventType,
  type IcsItem,
  zonedTimeToUtc,
} from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal } from "./access";
import { brokerageZone } from "./clock";
import { inspectionVendorsByDeal } from "./vendors";
import { queueShowingFeedback } from "./feedback";
import { explainSmsGate, queueSmsDraft, sendDealMessage } from "./service";

type EventRow = {
  id: string;
  company_id: string;
  deal_id: string | null;
  agent_id: string;
  event_type: string;
  title: string;
  start_at: string;
  end_at: string;
  timezone: string;
  location: string | null;
  notes: string | null;
  party_ids_json: string;
  status: string;
  reminder_enabled: number;
  reminder_minutes_before: number;
  reminder_sent_at: string | null;
  feedback_draft_id: string | null;
  created_at: string;
  updated_at: string;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function present(row: EventRow) {
  return {
    id: row.id,
    companyId: row.company_id,
    dealId: row.deal_id,
    agentId: row.agent_id,
    eventType: row.event_type,
    title: row.title,
    startAt: row.start_at,
    endAt: row.end_at,
    timezone: row.timezone,
    location: row.location,
    notes: row.notes,
    partyIds: JSON.parse(row.party_ids_json) as string[],
    status: row.status,
    reminderEnabled: row.reminder_enabled === 1,
    reminderMinutesBefore: row.reminder_minutes_before,
    reminderSentAt: row.reminder_sent_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function visibleSql(user: SessionUser): { sql: string; params: string[] } {
  if (canSeeEveryDeal(user.role)) return { sql: "", params: [] };
  return { sql: " AND agent_id = ?", params: [user.id] };
}

function eventOrThrow(db: DB, user: SessionUser, eventId: string): EventRow {
  const scope = visibleSql(user);
  const row = one<EventRow>(db, `SELECT * FROM deal_events WHERE id = ? AND company_id = ?${scope.sql}`, eventId, user.companyId, ...scope.params);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Event not found.");
  return row;
}

function companyZone(db: DB, companyId: string, userId?: string): string {
  return brokerageZone(db, companyId, userId);
}

function toIso(value: string, timeZone: string): string {
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(value)) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new ApiError(400, "BAD_REQUEST", "Start and end must be dates.");
    return date.toISOString();
  }
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!match) throw new ApiError(400, "BAD_REQUEST", "Start and end must be dates.");
  return zonedTimeToUtc(
    { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]), hour: Number(match[4]), minute: Number(match[5]), second: 0 },
    timeZone,
  ).toISOString();
}

function partyIds(db: DB, user: SessionUser, dealId: string | null, raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const ids = raw.filter((item): item is string => typeof item === "string" && item.length > 0);
  for (const partyId of ids) {
    const party = one<{ deal_id: string }>(db, `SELECT deal_id FROM deal_parties WHERE id = ? AND company_id = ?`, partyId, user.companyId);
    if (!party || (dealId && party.deal_id !== dealId)) throw new ApiError(400, "BAD_REQUEST", "A party on this event is not on the deal.");
  }
  return ids;
}

export function listEvents(deps: AppDeps, user: SessionUser, query: { from?: string; to?: string; dealId?: string; eventType?: string; agentId?: string }) {
  const scope = visibleSql(user);
  const filters = ["company_id = ?"];
  const params: string[] = [user.companyId];
  if (query.from) {
    filters.push("end_at >= ?");
    params.push(query.from);
  }
  if (query.to) {
    filters.push("start_at < ?");
    params.push(query.to);
  }
  if (query.dealId) {
    assertDeal(deps.db, user, query.dealId);
    filters.push("deal_id = ?");
    params.push(query.dealId);
  }
  if (query.eventType) {
    if (!DEAL_EVENT_TYPES.includes(query.eventType as DealEventType)) throw new ApiError(400, "BAD_REQUEST", "Unknown event type.");
    filters.push("event_type = ?");
    params.push(query.eventType);
  }
  if (query.agentId && canSeeEveryDeal(user.role)) {
    filters.push("agent_id = ?");
    params.push(query.agentId);
  }
  const rows = many<EventRow>(deps.db, `SELECT * FROM deal_events WHERE ${filters.join(" AND ")}${scope.sql} ORDER BY start_at`, ...params, ...scope.params);
  return { events: rows.map(present) };
}

export function createEvent(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const eventType = text(body.eventType);
  if (!DEAL_EVENT_TYPES.includes(eventType as DealEventType)) throw new ApiError(400, "BAD_REQUEST", "Unknown event type.");
  const title = text(body.title);
  if (!title) throw new ApiError(400, "BAD_REQUEST", "Title is required.");
  const dealId = text(body.dealId) || null;
  if (dealId) assertDeal(deps.db, user, dealId);
  let agentId = text(body.agentId) || user.id;
  if (!canSeeEveryDeal(user.role)) agentId = user.id;
  else if (!one(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ?`, agentId, user.companyId)) throw new ApiError(400, "BAD_REQUEST", "That agent is not in this brokerage.");
  const timezone = text(body.timezone) || companyZone(deps.db, user.companyId);
  const startAt = toIso(text(body.startAt), timezone);
  const endAt = toIso(text(body.endAt), timezone);
  if (endAt <= startAt) throw new ApiError(400, "BAD_REQUEST", "The end must be after the start.");
  const now = deps.now().toISOString();
  const eventId = id("devt");
  run(
    deps.db,
    `INSERT INTO deal_events (
      id, company_id, deal_id, agent_id, event_type, title, start_at, end_at, timezone, location, notes, party_ids_json, status,
      reminder_enabled, reminder_minutes_before, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?)`,
    eventId,
    user.companyId,
    dealId,
    agentId,
    eventType,
    title,
    startAt,
    endAt,
    timezone,
    text(body.location) || null,
    text(body.notes) || null,
    JSON.stringify(partyIds(deps.db, user, dealId, body.partyIds)),
    body.reminderEnabled === false ? 0 : 1,
    typeof body.reminderMinutesBefore === "number" ? body.reminderMinutesBefore : 60,
    now,
    now,
  );
  return { event: present(eventOrThrow(deps.db, user, eventId)) };
}

export function updateEvent(deps: AppDeps, user: SessionUser, eventId: string, body: Record<string, unknown>) {
  const current = eventOrThrow(deps.db, user, eventId);
  const eventType = body.eventType === undefined ? current.event_type : text(body.eventType);
  if (!DEAL_EVENT_TYPES.includes(eventType as DealEventType)) throw new ApiError(400, "BAD_REQUEST", "Unknown event type.");
  const status = body.status === undefined ? current.status : text(body.status);
  if (!DEAL_EVENT_STATUSES.includes(status as DealEventStatus)) throw new ApiError(400, "BAD_REQUEST", "Unknown event status.");
  const timezone = body.timezone === undefined ? current.timezone : text(body.timezone) || current.timezone;
  const startAt = body.startAt === undefined ? current.start_at : toIso(text(body.startAt), timezone);
  const endAt = body.endAt === undefined ? current.end_at : toIso(text(body.endAt), timezone);
  if (endAt <= startAt) throw new ApiError(400, "BAD_REQUEST", "The end must be after the start.");
  const dealId = body.dealId === undefined ? current.deal_id : text(body.dealId) || null;
  if (dealId) assertDeal(deps.db, user, dealId);
  const now = deps.now().toISOString();
  run(
    deps.db,
    `UPDATE deal_events SET event_type = ?, title = ?, start_at = ?, end_at = ?, timezone = ?, location = ?, notes = ?, party_ids_json = ?, status = ?, reminder_enabled = ?, reminder_minutes_before = ?, deal_id = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    eventType,
    body.title === undefined ? current.title : text(body.title) || current.title,
    startAt,
    endAt,
    timezone,
    body.location === undefined ? current.location : text(body.location) || null,
    body.notes === undefined ? current.notes : text(body.notes) || null,
    body.partyIds === undefined ? current.party_ids_json : JSON.stringify(partyIds(deps.db, user, dealId, body.partyIds)),
    status,
    body.reminderEnabled === undefined ? current.reminder_enabled : body.reminderEnabled === false ? 0 : 1,
    typeof body.reminderMinutesBefore === "number" ? body.reminderMinutesBefore : current.reminder_minutes_before,
    dealId,
    now,
    eventId,
    user.companyId,
  );
  let feedback: unknown = null;
  if (status === "completed" && current.status !== "completed" && (eventType === "showing" || eventType === "open_house")) {
    try {
      feedback = queueShowingFeedback(deps, user, eventId);
    } catch (error) {
      feedback = { draftId: null, reason: error instanceof ApiError ? error.message : "Feedback draft was not queued." };
    }
  }
  return { event: present(eventOrThrow(deps.db, user, eventId)), feedback };
}

export function deleteEvent(deps: AppDeps, user: SessionUser, eventId: string) {
  eventOrThrow(deps.db, user, eventId);
  run(deps.db, `DELETE FROM deal_events WHERE id = ? AND company_id = ?`, eventId, user.companyId);
  return { deleted: true };
}

export function calendarFeed(deps: AppDeps, user: SessionUser, query: { from?: string; to?: string; dealId?: string; eventType?: string }) {
  if (!query.from || !query.to) throw new ApiError(400, "BAD_REQUEST", "from and to are required.");
  const eventType = query.eventType && DEAL_EVENT_TYPES.includes(query.eventType as DealEventType) ? query.eventType : undefined;
  const events = listEvents(deps, user, { ...query, eventType }).events.filter((event) => event.status !== "canceled");
  const scope = canSeeEveryDeal(user.role) ? "" : " AND d.agent_id = ?";
  const params: string[] = [user.companyId, query.from.slice(0, 10), query.to.slice(0, 10)];
  if (!canSeeEveryDeal(user.role)) params.push(user.id);
  let dealFilter = "";
  if (query.dealId) {
    assertDeal(deps.db, user, query.dealId);
    dealFilter = " AND dl.deal_id = ?";
    params.push(query.dealId);
  }
  const deadlines = many<{ id: string; deal_id: string; type: string; due_date: string; status: string; property_address: string }>(
    deps.db,
    `SELECT dl.id, dl.deal_id, dl.type, dl.due_date, dl.status, d.property_address
     FROM deal_deadlines dl JOIN deals d ON d.id = dl.deal_id AND d.company_id = dl.company_id
     WHERE dl.company_id = ? AND dl.due_date >= ? AND dl.due_date < ?${scope}${dealFilter}
     ORDER BY dl.due_date`,
    ...params,
  );
  const deadlineItems = deadlines
    .filter((row) => !query.eventType || row.type === query.eventType)
    .map((row) => ({
      kind: "deadline" as const,
      id: row.id,
      dealId: row.deal_id,
      eventType: row.type,
      title: `${row.type.replaceAll("_", " ")} deadline`,
      startAt: `${row.due_date}T12:00:00.000Z`,
      endAt: `${row.due_date}T12:00:00.000Z`,
      allDay: true,
      status: row.status,
      location: row.property_address,
    }));
  const eventItems = events
    .filter((event) => !query.eventType || event.eventType === query.eventType)
    .map((event) => ({ kind: "event" as const, ...event, allDay: false }));
  const inspectionDeals = [...new Set(eventItems.filter((event) => event.eventType === "inspection" && event.dealId).map((event) => event.dealId as string))];
  const inspectors = inspectionVendorsByDeal(deps.db, user.companyId, user.id, inspectionDeals);
  const withInspectors = eventItems.map((event) => {
    const vendor = event.eventType === "inspection" && event.dealId ? inspectors.get(event.dealId) ?? null : null;
    return vendor ? { ...event, vendor } : event;
  });
  return { items: [...withInspectors, ...deadlineItems].sort((a, b) => a.startAt.localeCompare(b.startAt)) };
}

function deadlineOrThrow(db: DB, user: SessionUser, deadlineId: string) {
  const row = one<{ id: string; deal_id: string; type: string; due_date: string; status: string }>(
    db,
    `SELECT id, deal_id, type, due_date, status FROM deal_deadlines WHERE id = ? AND company_id = ?`,
    deadlineId,
    user.companyId,
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "Deadline not found.");
  assertDeal(db, user, row.deal_id);
  return row;
}

function deadlineItem(row: { id: string; deal_id: string; type: string; due_date: string; status: string }) {
  return {
    kind: "deadline" as const,
    id: row.id,
    dealId: row.deal_id,
    eventType: row.type,
    title: `${row.type.replaceAll("_", " ")} deadline`,
    startAt: `${row.due_date}T12:00:00.000Z`,
    endAt: `${row.due_date}T12:00:00.000Z`,
    allDay: true,
    status: row.status,
  };
}

/** A contract date moved from the calendar. Showings and tasks use updateEvent instead. */
export function updateDeadline(deps: AppDeps, user: SessionUser, deadlineId: string, body: Record<string, unknown>) {
  const current = deadlineOrThrow(deps.db, user, deadlineId);
  const dueDate = text(body.dueDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new ApiError(400, "BAD_REQUEST", "Choose a day for this deadline.");
  run(deps.db, `UPDATE deal_deadlines SET due_date = ? WHERE id = ? AND company_id = ?`, dueDate, deadlineId, user.companyId);
  return { deadline: deadlineItem({ ...current, due_date: dueDate }) };
}

/** A deadline added from a day on the calendar. It has to belong to a deal this person can open. */
export function createDeadline(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const dealId = text(body.dealId);
  if (!dealId) throw new ApiError(400, "BAD_REQUEST", "Pick the deal this deadline belongs to.");
  assertDeal(deps.db, user, dealId);
  const type = text(body.type);
  if (!DEADLINE_TYPES.includes(type as (typeof DEADLINE_TYPES)[number])) throw new ApiError(400, "BAD_REQUEST", "Unknown deadline type.");
  const dueDate = text(body.dueDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new ApiError(400, "BAD_REQUEST", "Choose a day for this deadline.");
  const deadlineId = id("ddl");
  run(
    deps.db,
    `INSERT INTO deal_deadlines (id, deal_id, company_id, type, due_date, status, basis, origin) VALUES (?, ?, ?, ?, ?, 'pending', 'Added on the calendar', 'calendar')`,
    deadlineId,
    dealId,
    user.companyId,
    type,
    dueDate,
  );
  return { deadline: deadlineItem({ id: deadlineId, deal_id: dealId, type, due_date: dueDate, status: "pending" }) };
}

function icsItems(deps: AppDeps, user: SessionUser, query: { from?: string; to?: string; dealId?: string; eventId?: string }): IcsItem[] {
  if (query.eventId) {
    const event = present(eventOrThrow(deps.db, user, query.eventId));
    return [{ uid: `${event.id}@dealsteward`, title: event.title, start: event.startAt, end: event.endAt, location: event.location ?? undefined, description: event.notes ?? undefined, status: event.status as IcsItem["status"] }];
  }
  const feed = calendarFeed(deps, user, { from: query.from, to: query.to, dealId: query.dealId });
  return feed.items.map((item) => ({
    uid: `${item.kind}-${item.id}@dealsteward`,
    title: item.title,
    start: item.startAt,
    end: item.kind === "deadline" ? undefined : item.endAt,
    allDay: item.kind === "deadline",
    location: item.location ?? undefined,
    status: item.status === "canceled" || item.status === "completed" || item.status === "scheduled" ? item.status : "scheduled",
  }));
}

export function eventIcs(deps: AppDeps, user: SessionUser, eventId: string): string {
  return buildIcs(icsItems(deps, user, { eventId }), "DealSteward", deps.now(), companyZone(deps.db, user.companyId, user.id));
}

export function calendarIcs(deps: AppDeps, user: SessionUser, query: { from?: string; to?: string; dealId?: string }): string {
  return buildIcs(icsItems(deps, user, query), "DealSteward", deps.now(), companyZone(deps.db, user.companyId, user.id));
}

function reminderParty(db: DB, user: SessionUser, event: EventRow, partyId: string) {
  const party = one<{ id: string; deal_id: string; name: string }>(db, `SELECT id, deal_id, name FROM deal_parties WHERE id = ? AND company_id = ?`, partyId, user.companyId);
  if (!party || (event.deal_id && party.deal_id !== event.deal_id)) throw new ApiError(404, "NOT_FOUND", "Party not found.");
  return party;
}

function reminderBody(event: EventRow, partyName?: string | null): string {
  const when = `${dateKeyInZone(new Date(event.start_at), event.timezone)} ${event.timezone}`;
  return appointmentReminder({ partyName, title: event.title, whenLabel: when, location: event.location });
}

export function previewEventReminder(deps: AppDeps, user: SessionUser, eventId: string, partyId: string) {
  const event = eventOrThrow(deps.db, user, eventId);
  const party = reminderParty(deps.db, user, event, partyId);
  const gate = explainSmsGate(deps, user, party.id);
  return { body: reminderBody(event, party.name), ...gate };
}

export async function sendEventReminder(deps: AppDeps, user: SessionUser, eventId: string, partyId: string, confirm = false) {
  const event = eventOrThrow(deps.db, user, eventId);
  if (!event.reminder_enabled) throw new ApiError(409, "REMINDER_OFF", "Reminders are off for this appointment.");
  if (event.status === "canceled") throw new ApiError(409, "CANCELED", "This appointment is canceled.");
  const party = reminderParty(deps.db, user, event, partyId);
  if (!confirm) {
    const queued = queueSmsDraft(deps, user, party.deal_id, party.id, reminderBody(event, party.name));
    return { event: present(eventOrThrow(deps.db, user, eventId)), message: queued.message, needsApproval: true };
  }
  const sent = await sendDealMessage(deps, user, party.deal_id, { partyId: party.id, channel: "sms", body: reminderBody(event, party.name), automated: true });
  if (sent.message.status === "sent") {
    run(deps.db, `UPDATE deal_events SET reminder_sent_at = ?, updated_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), deps.now().toISOString(), eventId, user.companyId);
  }
  return { event: present(eventOrThrow(deps.db, user, eventId)), message: sent.message };
}
