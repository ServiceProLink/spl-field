import { canSeeEveryDeal, dateKeyInZone, addDaysKey, zonedTimeToUtc } from "@serviceprolink/shared";
import { many, one, run, type DB } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { listEvents } from "./calendar";
import { brokerageZone } from "./clock";
import { reminderDraftsForDeal } from "./playbooks";
import { queueClientDraft } from "./service";

type PersonRow = {
  id: string;
  deal_id: string;
  role: string;
  name: string;
  email: string | null;
  phone: string | null;
  sms_consent_status: string;
  property_address: string;
  stage: string;
  side: string;
  agent_id: string;
  agent_name: string | null;
};

function scope(user: SessionUser): { sql: string; params: string[] } {
  if (canSeeEveryDeal(user.role)) return { sql: "", params: [] };
  return { sql: " AND d.agent_id = ?", params: [user.id] };
}

function zone(db: DB, companyId: string, userId?: string): string {
  return brokerageZone(db, companyId, userId);
}

function presentPerson(row: PersonRow) {
  const group = row.stage === "lead" ? "lead" : row.role === "buyer" ? "buyer" : row.role === "seller" ? "seller" : "client";
  return {
    id: row.id,
    dealId: row.deal_id,
    role: row.role,
    name: row.name,
    email: row.email,
    phone: row.phone,
    smsConsentStatus: row.sms_consent_status,
    propertyAddress: row.property_address,
    stage: row.stage,
    side: row.side,
    agentId: row.agent_id,
    agentName: row.agent_name,
    group,
  };
}

const PERSON_SQL = `
  SELECT p.id, p.deal_id, p.role, p.name, p.email, p.phone, p.sms_consent_status,
         d.property_address, d.stage, d.side, d.agent_id, u.name AS agent_name
  FROM deal_parties p
  JOIN deals d ON d.id = p.deal_id AND d.company_id = p.company_id
  LEFT JOIN users u ON u.id = d.agent_id AND u.company_id = d.company_id
  WHERE p.company_id = ?`;

export function listPeople(deps: AppDeps, user: SessionUser) {
  const visible = scope(user);
  const rows = many<PersonRow>(deps.db, `${PERSON_SQL}${visible.sql} ORDER BY p.name`, user.companyId, ...visible.params);
  return { people: rows.map(presentPerson) };
}

function personOrThrow(deps: AppDeps, user: SessionUser, partyId: string): PersonRow {
  const visible = scope(user);
  const row = one<PersonRow>(deps.db, `${PERSON_SQL} AND p.id = ?${visible.sql}`, user.companyId, partyId, ...visible.params);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Person not found.");
  return row;
}

export function getPerson(deps: AppDeps, user: SessionUser, partyId: string) {
  const person = personOrThrow(deps, user, partyId);
  const messages = many<Record<string, unknown>>(
    deps.db,
    `SELECT id, deal_id, party_id, channel, direction, body, subject, status, automated, ai_draft, created_at, read_at
     FROM deal_messages WHERE company_id = ? AND party_id = ? ORDER BY created_at`,
    user.companyId,
    partyId,
  );
  run(
    deps.db,
    `UPDATE deal_messages SET read_at = ? WHERE company_id = ? AND party_id = ? AND direction = 'inbound' AND read_at IS NULL`,
    deps.now().toISOString(),
    user.companyId,
    partyId,
  );
  const reminders = reminderDraftsForDeal(deps, user, person.deal_id).drafts;
  return {
    person: presentPerson(person),
    messages: messages.map(presentMessage),
    reminderDrafts: reminders,
  };
}

function presentMessage(row: Record<string, unknown>) {
  return {
    id: row.id,
    dealId: row.deal_id,
    partyId: row.party_id,
    channel: row.channel,
    direction: row.direction,
    body: row.body,
    subject: row.subject,
    status: row.status,
    automated: row.automated === 1,
    aiDraft: row.ai_draft === 1,
    createdAt: row.created_at,
    readAt: row.read_at ?? null,
  };
}

export function listInbox(deps: AppDeps, user: SessionUser) {
  const visible = scope(user);
  const rows = many<PersonRow & { last_body: string | null; last_channel: string | null; last_status: string | null; last_at: string | null; unread_count: number; draft_count: number }>(
    deps.db,
    `SELECT p.id, p.deal_id, p.role, p.name, p.email, p.phone, p.sms_consent_status,
            d.property_address, d.stage, d.side, d.agent_id, u.name AS agent_name,
            (SELECT body FROM deal_messages m WHERE m.company_id = p.company_id AND m.party_id = p.id ORDER BY m.created_at DESC LIMIT 1) AS last_body,
            (SELECT channel FROM deal_messages m WHERE m.company_id = p.company_id AND m.party_id = p.id ORDER BY m.created_at DESC LIMIT 1) AS last_channel,
            (SELECT status FROM deal_messages m WHERE m.company_id = p.company_id AND m.party_id = p.id ORDER BY m.created_at DESC LIMIT 1) AS last_status,
            (SELECT created_at FROM deal_messages m WHERE m.company_id = p.company_id AND m.party_id = p.id ORDER BY m.created_at DESC LIMIT 1) AS last_at,
            (SELECT COUNT(*) FROM deal_messages m WHERE m.company_id = p.company_id AND m.party_id = p.id AND m.direction = 'inbound' AND m.read_at IS NULL) AS unread_count,
            (SELECT COUNT(*) FROM deal_messages m WHERE m.company_id = p.company_id AND m.party_id = p.id AND m.status = 'draft') AS draft_count
     FROM deal_parties p
     JOIN deals d ON d.id = p.deal_id AND d.company_id = p.company_id
     LEFT JOIN users u ON u.id = d.agent_id AND u.company_id = d.company_id
     WHERE p.company_id = ?${visible.sql}
     ORDER BY last_at DESC, p.name`,
    user.companyId,
    ...visible.params,
  );
  const unread = rows.reduce((sum, row) => sum + Number(row.unread_count || 0), 0);
  const conversations = rows
    .filter((row) => row.last_at || row.draft_count)
    .map((row) => ({
      ...presentPerson(row),
      lastBody: row.last_body,
      lastChannel: row.last_channel,
      lastStatus: row.last_status,
      lastAt: row.last_at,
      unreadCount: Number(row.unread_count || 0),
      draftCount: Number(row.draft_count || 0),
    }));
  const known = new Set(conversations.map((row) => row.id));
  const reminders = many<{ party_id: string | null; body: string; created_at: string; deal_id: string }>(
    deps.db,
    `SELECT r.party_id, r.body, r.created_at, r.deal_id
     FROM deal_reminder_drafts r
     JOIN deals d ON d.id = r.deal_id AND d.company_id = r.company_id
     WHERE r.company_id = ? AND r.status = 'draft' AND r.party_id IS NOT NULL${visible.sql}
     ORDER BY r.created_at DESC`,
    user.companyId,
    ...visible.params,
  );
  for (const reminder of reminders) {
    if (!reminder.party_id || known.has(reminder.party_id)) {
      const existing = conversations.find((row) => row.id === reminder.party_id);
      if (existing) existing.draftCount += 1;
      continue;
    }
    const person = rows.find((row) => row.id === reminder.party_id);
    if (!person) continue;
    known.add(person.id);
    conversations.push({
      ...presentPerson(person),
      lastBody: reminder.body,
      lastChannel: "sms",
      lastStatus: "draft",
      lastAt: reminder.created_at,
      unreadCount: Number(person.unread_count || 0),
      draftCount: 1,
    });
  }
  conversations.sort((a, b) => (b.lastAt || "").localeCompare(a.lastAt || ""));
  return { unread, conversations };
}

export function homeFeed(deps: AppDeps, user: SessionUser) {
  const visible = scope(user);
  const timeZone = zone(deps.db, user.companyId, user.id);
  const today = dateKeyInZone(deps.now(), timeZone);
  const soon = addDaysKey(today, 7);
  const deadlines = many<{ id: string; type: string; due_date: string; deal_id: string; property_address: string }>(
    deps.db,
    `SELECT dl.id, dl.type, dl.due_date, dl.deal_id, d.property_address
     FROM deal_deadlines dl
     JOIN deals d ON d.id = dl.deal_id AND d.company_id = dl.company_id
     WHERE dl.company_id = ? AND dl.status = 'pending' AND d.status = 'active'${visible.sql}
     ORDER BY dl.due_date`,
    user.companyId,
    ...visible.params,
  );
  const leads = many<{ id: string; property_address: string; side: string; client_name: string | null }>(
    deps.db,
    `SELECT d.id, d.property_address, d.side,
            (SELECT p.name FROM deal_parties p WHERE p.deal_id = d.id AND p.company_id = d.company_id ORDER BY p.name LIMIT 1) AS client_name
     FROM deals d
     WHERE d.company_id = ? AND d.status = 'active' AND d.stage = 'lead'${visible.sql}
     ORDER BY d.updated_at DESC`,
    user.companyId,
    ...visible.params,
  );
  const unread = many<{ id: string; body: string; created_at: string; party_id: string; name: string; deal_id: string; property_address: string }>(
    deps.db,
    `SELECT m.id, m.body, m.created_at, p.id AS party_id, p.name, d.id AS deal_id, d.property_address
     FROM deal_messages m
     JOIN deal_parties p ON p.id = m.party_id AND p.company_id = m.company_id
     JOIN deals d ON d.id = m.deal_id AND d.company_id = m.company_id
     WHERE m.company_id = ? AND m.direction = 'inbound' AND m.read_at IS NULL${visible.sql}
     ORDER BY m.created_at DESC LIMIT 8`,
    user.companyId,
    ...visible.params,
  );
  const [year, month, day] = today.split("-").map(Number);
  const start = zonedTimeToUtc({ year, month, day, hour: 0, minute: 0, second: 0 }, timeZone).toISOString();
  const endKey = addDaysKey(today, 8);
  const [endYear, endMonth, endDay] = endKey.split("-").map(Number);
  const end = zonedTimeToUtc({ year: endYear, month: endMonth, day: endDay, hour: 0, minute: 0, second: 0 }, timeZone).toISOString();
  const events = listEvents(deps, user, { from: start, to: end }).events.slice(0, 8);
  const mapDeadline = (row: { id: string; type: string; due_date: string; deal_id: string; property_address: string }) => ({
    id: row.id,
    type: row.type,
    dueDate: row.due_date,
    dealId: row.deal_id,
    propertyAddress: row.property_address,
  });
  return {
    today,
    overdue: deadlines.filter((row) => row.due_date < today).slice(0, 8).map(mapDeadline),
    dueSoon: deadlines.filter((row) => row.due_date >= today && row.due_date <= soon).slice(0, 8).map(mapDeadline),
    leads: leads.slice(0, 8).map((row) => ({ id: row.id, propertyAddress: row.property_address, side: row.side, clientName: row.client_name })),
    unread: unread.map((row) => ({ id: row.id, partyId: row.party_id, name: row.name, body: row.body, dealId: row.deal_id, propertyAddress: row.property_address })),
    upcoming: events.map((event) => ({ id: event.id, title: event.title, startAt: event.startAt, eventType: event.eventType, location: event.location })),
  };
}

export function saveDraft(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  return queueClientDraft(deps, user, body);
}
