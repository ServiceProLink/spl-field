import { canManageBrokerage, realtorRoleFor } from "@serviceprolink/shared";
import type { Hono } from "hono";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal } from "./access";

/**
 * In-app team chat for a brokerage (GB-205): one brokerage-wide channel, direct messages, and small groups
 * for agents, brokers, and transaction coordinators. Everything stays inside DealSteward. Nothing here is
 * texted, emailed, or sent to a client, so SMS consent and quiet hours do not apply.
 * Scoped by company on every query. SPL Field screens do not call these routes.
 */

type ChannelRow = { id: string; company_id: string; kind: string; name: string | null; direct_key: string | null; created_by: string; created_at: string; last_message_at: string | null };
type MessageRow = { id: string; channel_id: string; author_id: string; kind: string; body: string; deal_id: string | null; event_id: string | null; created_at: string; deleted_at: string | null };

export const TEAM_CHANNEL_KEY = "team";
export const CHAT_BODY_LIMIT = 4000;
const GROUP_MEMBER_LIMIT = 50;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function names(db: DB, companyId: string, ids: string[]): Map<string, { name: string; role: string }> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const rows = many<{ id: string; name: string; role: string }>(db, "SELECT id, name, role FROM users WHERE company_id = ? AND id IN (" + placeholders(unique.length) + ")", companyId, ...unique);
  return new Map(rows.map((row) => [row.id, { name: row.name, role: row.role }]));
}

function activeMember(db: DB, companyId: string, userId: string) {
  return one<{ id: string; name: string; role: string }>(db, "SELECT id, name, role FROM users WHERE id = ? AND company_id = ? AND active = 1", userId, companyId);
}

function channelByKey(db: DB, companyId: string, key: string): ChannelRow | undefined {
  return one<ChannelRow>(db, "SELECT * FROM dealsteward_chat_channels WHERE company_id = ? AND direct_key = ?", companyId, key);
}

/** The brokerage-wide channel. Every active person in the company is in it. */
export function ensureTeamChannel(db: DB, companyId: string, now: Date, createdBy: string): ChannelRow {
  const existing = channelByKey(db, companyId, TEAM_CHANNEL_KEY);
  if (existing) return existing;
  run(db, "INSERT OR IGNORE INTO dealsteward_chat_channels (id, company_id, kind, name, direct_key, created_by, created_at) VALUES (?, ?, 'team', 'Brokerage team', ?, ?, ?)", id("dchat"), companyId, TEAM_CHANNEL_KEY, createdBy, now.toISOString());
  return channelByKey(db, companyId, TEAM_CHANNEL_KEY)!;
}

function isMember(db: DB, user: SessionUser, channelId: string): boolean {
  return Boolean(one(db, "SELECT 1 AS ok FROM dealsteward_chat_members WHERE channel_id = ? AND company_id = ? AND user_id = ?", channelId, user.companyId, user.id));
}

function channelOrThrow(db: DB, user: SessionUser, channelId: string): ChannelRow {
  const row = one<ChannelRow>(db, "SELECT * FROM dealsteward_chat_channels WHERE id = ? AND company_id = ?", channelId, user.companyId);
  if (!row || (row.kind !== "team" && !isMember(db, user, channelId))) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
  return row;
}

function addMember(db: DB, companyId: string, channelId: string, userId: string, now: string): void {
  run(db, "INSERT OR IGNORE INTO dealsteward_chat_members (channel_id, company_id, user_id, last_read_at, joined_at) VALUES (?, ?, ?, NULL, ?)", channelId, companyId, userId, now);
}

function lastReadAt(db: DB, user: SessionUser, channelId: string): string | null {
  return one<{ last_read_at: string | null }>(db, "SELECT last_read_at FROM dealsteward_chat_members WHERE channel_id = ? AND user_id = ? AND company_id = ?", channelId, user.id, user.companyId)?.last_read_at ?? null;
}

function unreadIn(db: DB, user: SessionUser, channelId: string): number {
  const since = lastReadAt(db, user, channelId);
  const sql = "SELECT COUNT(*) AS n FROM dealsteward_chat_messages WHERE company_id = ? AND channel_id = ? AND author_id != ? AND deleted_at IS NULL" + (since ? " AND created_at > ?" : "");
  const row = one<{ n: number }>(db, sql, user.companyId, channelId, user.id, ...(since ? [since] : []));
  return Number(row?.n ?? 0);
}

function visibleChannels(db: DB, user: SessionUser): ChannelRow[] {
  return many<ChannelRow>(
    db,
    "SELECT c.* FROM dealsteward_chat_channels c " +
      "WHERE c.company_id = ? AND (c.kind = 'team' OR EXISTS (SELECT 1 FROM dealsteward_chat_members m WHERE m.channel_id = c.id AND m.user_id = ? AND m.company_id = c.company_id)) " +
      "ORDER BY CASE c.kind WHEN 'team' THEN 0 ELSE 1 END, COALESCE(c.last_message_at, c.created_at) DESC",
    user.companyId,
    user.id,
  );
}

function channelMembers(db: DB, companyId: string, channelId: string): string[] {
  return many<{ user_id: string }>(db, "SELECT user_id FROM dealsteward_chat_members WHERE channel_id = ? AND company_id = ?", channelId, companyId).map((row) => row.user_id);
}

function presentChannel(db: DB, user: SessionUser, row: ChannelRow) {
  const members = row.kind === "team" ? [] : channelMembers(db, user.companyId, row.id);
  const people = names(db, user.companyId, members);
  const others = members.filter((memberId) => memberId !== user.id);
  const title = row.kind === "direct" ? people.get(others[0] ?? "")?.name ?? "Former teammate" : row.name ?? "Group";
  const last = one<MessageRow>(db, "SELECT * FROM dealsteward_chat_messages WHERE company_id = ? AND channel_id = ? ORDER BY created_at DESC LIMIT 1", user.companyId, row.id);
  const lastAuthor = last ? names(db, user.companyId, [last.author_id]).get(last.author_id)?.name ?? "Former teammate" : null;
  return {
    id: row.id,
    kind: row.kind as "team" | "direct" | "group",
    title,
    memberIds: row.kind === "team" ? null : members,
    memberNames: row.kind === "team" ? null : members.map((memberId) => people.get(memberId)?.name ?? "Former teammate"),
    lastMessage: last ? { body: last.deleted_at ? "Message deleted" : last.body, authorName: lastAuthor, createdAt: last.created_at, kind: last.kind } : null,
    unread: unreadIn(db, user, row.id),
  };
}

export function listChannels(deps: AppDeps, user: SessionUser) {
  ensureTeamChannel(deps.db, user.companyId, deps.now(), user.id);
  const channels = visibleChannels(deps.db, user).map((row) => presentChannel(deps.db, user, row));
  return { channels, unread: channels.reduce((sum, channel) => sum + channel.unread, 0) };
}

/** Read-only: does not create the team channel. */
export function chatUnread(deps: AppDeps, user: SessionUser) {
  return { unread: visibleChannels(deps.db, user).reduce((sum, row) => sum + unreadIn(deps.db, user, row.id), 0) };
}

/** Everyone in the brokerage a person can message: names and brokerage role only. */
export function chatDirectory(deps: AppDeps, user: SessionUser) {
  const people = many<{ id: string; name: string; role: string }>(deps.db, "SELECT id, name, role FROM users WHERE company_id = ? AND active = 1 AND id != ? ORDER BY name", user.companyId, user.id);
  return { people: people.map((person) => ({ id: person.id, name: person.name, roleLabel: realtorRoleFor(person.role).label, roleKey: realtorRoleFor(person.role).key })) };
}

function directKey(a: string, b: string): string {
  return "dm:" + [a, b].sort().join(":");
}

function ensureDirectChannel(db: DB, companyId: string, fromId: string, toId: string, now: Date): ChannelRow {
  const key = directKey(fromId, toId);
  const at = now.toISOString();
  let channel = channelByKey(db, companyId, key);
  if (!channel) {
    run(db, "INSERT OR IGNORE INTO dealsteward_chat_channels (id, company_id, kind, name, direct_key, created_by, created_at) VALUES (?, ?, 'direct', NULL, ?, ?, ?)", id("dchat"), companyId, key, fromId, at);
    channel = channelByKey(db, companyId, key)!;
  }
  addMember(db, companyId, channel.id, fromId, at);
  addMember(db, companyId, channel.id, toId, at);
  return channel;
}

export function openDirect(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const targetId = text(body.userId);
  if (!targetId || targetId === user.id) throw new ApiError(400, "BAD_REQUEST", "Pick a teammate to message.");
  const target = activeMember(deps.db, user.companyId, targetId);
  if (!target) throw new ApiError(400, "BAD_REQUEST", "That person is not in this brokerage.");
  const channel = ensureDirectChannel(deps.db, user.companyId, user.id, target.id, deps.now());
  return { channel: presentChannel(deps.db, user, channel) };
}

export function createGroup(deps: AppDeps, user: SessionUser, body: Record<string, unknown>) {
  const name = text(body.name).slice(0, 60);
  if (!name) throw new ApiError(400, "BAD_REQUEST", "Give the group a name.");
  const requested = Array.isArray(body.memberIds) ? body.memberIds.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()) : [];
  const memberIds = [...new Set([user.id, ...requested])];
  if (memberIds.length < 2) throw new ApiError(400, "BAD_REQUEST", "Add at least one teammate.");
  if (memberIds.length > GROUP_MEMBER_LIMIT) throw new ApiError(400, "BAD_REQUEST", "A group can have up to " + GROUP_MEMBER_LIMIT + " people.");
  for (const memberId of memberIds) {
    if (!activeMember(deps.db, user.companyId, memberId)) throw new ApiError(400, "BAD_REQUEST", "Someone in that list is not in this brokerage.");
  }
  const now = deps.now().toISOString();
  const channelId = id("dchat");
  run(deps.db, "INSERT INTO dealsteward_chat_channels (id, company_id, kind, name, direct_key, created_by, created_at) VALUES (?, ?, 'group', ?, NULL, ?, ?)", channelId, user.companyId, name, user.id, now);
  for (const memberId of memberIds) addMember(deps.db, user.companyId, channelId, memberId, now);
  return { channel: presentChannel(deps.db, user, channelOrThrow(deps.db, user, channelId)) };
}

function presentMessages(db: DB, user: SessionUser, rows: MessageRow[]) {
  const people = names(db, user.companyId, rows.map((row) => row.author_id));
  const dealIds = [...new Set(rows.map((row) => row.deal_id).filter((value): value is string => Boolean(value)))];
  const deals = dealIds.length
    ? new Map(many<{ id: string; property_address: string }>(db, "SELECT id, property_address FROM deals WHERE company_id = ? AND id IN (" + placeholders(dealIds.length) + ")", user.companyId, ...dealIds).map((row) => [row.id, row.property_address]))
    : new Map<string, string>();
  return rows.map((row) => {
    const author = people.get(row.author_id);
    return {
      id: row.id,
      channelId: row.channel_id,
      kind: row.kind,
      authorId: row.author_id,
      authorName: author?.name ?? "Former teammate",
      authorRole: author ? realtorRoleFor(author.role).label : null,
      mine: row.author_id === user.id,
      body: row.deleted_at ? "" : row.body,
      deleted: Boolean(row.deleted_at),
      dealId: row.deleted_at ? null : row.deal_id,
      dealAddress: row.deleted_at || !row.deal_id ? null : deals.get(row.deal_id) ?? null,
      eventId: row.deleted_at ? null : row.event_id,
      createdAt: row.created_at,
    };
  });
}

export function listMessages(deps: AppDeps, user: SessionUser, channelId: string, query: { after?: string; before?: string; limit?: string }) {
  const channel = channelOrThrow(deps.db, user, channelId);
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
  const filters = ["company_id = ?", "channel_id = ?"];
  const params: string[] = [user.companyId, channel.id];
  if (query.after) {
    filters.push("created_at > ?");
    params.push(query.after);
  }
  if (query.before) {
    filters.push("created_at < ?");
    params.push(query.before);
  }
  // Polling (after) reads forward; a page load reads the newest page, then shows it oldest to newest.
  const order = query.after ? "ASC" : "DESC";
  const rows = many<MessageRow>(deps.db, "SELECT * FROM dealsteward_chat_messages WHERE " + filters.join(" AND ") + " ORDER BY created_at " + order + ", id " + order + " LIMIT ?", ...params, limit);
  const ordered = query.after ? rows : rows.reverse();
  return { channel: presentChannel(deps.db, user, channel), messages: presentMessages(deps.db, user, ordered), hasMore: rows.length === limit };
}

function nextStamp(db: DB, companyId: string, channelId: string, now: Date): string {
  // Keep messages strictly ordered even when two land in the same millisecond.
  const last = one<{ created_at: string }>(db, "SELECT created_at FROM dealsteward_chat_messages WHERE company_id = ? AND channel_id = ? ORDER BY created_at DESC LIMIT 1", companyId, channelId)?.created_at;
  const stamp = now.toISOString();
  if (last && stamp <= last) return new Date(new Date(last).getTime() + 1).toISOString();
  return stamp;
}

function insertMessage(db: DB, input: { companyId: string; channelId: string; authorId: string; kind: "message" | "booking"; body: string; dealId: string | null; eventId: string | null; now: Date }): string {
  const messageId = id("dmsg");
  const stamp = nextStamp(db, input.companyId, input.channelId, input.now);
  run(
    db,
    "INSERT INTO dealsteward_chat_messages (id, channel_id, company_id, author_id, kind, body, deal_id, event_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    messageId,
    input.channelId,
    input.companyId,
    input.authorId,
    input.kind,
    input.body,
    input.dealId,
    input.eventId,
    stamp,
  );
  run(db, "UPDATE dealsteward_chat_channels SET last_message_at = ? WHERE id = ? AND company_id = ?", stamp, input.channelId, input.companyId);
  // The author has read their own message.
  addMember(db, input.companyId, input.channelId, input.authorId, stamp);
  run(db, "UPDATE dealsteward_chat_members SET last_read_at = ? WHERE channel_id = ? AND user_id = ? AND company_id = ?", stamp, input.channelId, input.authorId, input.companyId);
  return messageId;
}

export function postMessage(deps: AppDeps, user: SessionUser, channelId: string, body: Record<string, unknown>) {
  const channel = channelOrThrow(deps.db, user, channelId);
  const message = text(body.body);
  if (!message) throw new ApiError(400, "BAD_REQUEST", "Type a message first.");
  if (message.length > CHAT_BODY_LIMIT) throw new ApiError(400, "BAD_REQUEST", "Messages can be up to " + CHAT_BODY_LIMIT + " characters.");
  const dealId = text(body.dealId) || null;
  if (dealId) assertDeal(deps.db, user, dealId);
  const messageId = insertMessage(deps.db, { companyId: user.companyId, channelId: channel.id, authorId: user.id, kind: "message", body: message, dealId, eventId: null, now: deps.now() });
  const row = one<MessageRow>(deps.db, "SELECT * FROM dealsteward_chat_messages WHERE id = ? AND company_id = ?", messageId, user.companyId)!;
  return { message: presentMessages(deps.db, user, [row])[0] };
}

export function markRead(deps: AppDeps, user: SessionUser, channelId: string) {
  const channel = channelOrThrow(deps.db, user, channelId);
  const latest = one<{ created_at: string }>(deps.db, "SELECT created_at FROM dealsteward_chat_messages WHERE company_id = ? AND channel_id = ? ORDER BY created_at DESC LIMIT 1", user.companyId, channel.id)?.created_at;
  const now = deps.now().toISOString();
  const stamp = latest && latest > now ? latest : now;
  addMember(deps.db, user.companyId, channel.id, user.id, now);
  run(deps.db, "UPDATE dealsteward_chat_members SET last_read_at = ? WHERE channel_id = ? AND user_id = ? AND company_id = ?", stamp, channel.id, user.id, user.companyId);
  return { ok: true };
}

/** The author, or a managing broker or coordinator, can remove a message. It stays as "Message deleted". */
export function deleteMessage(deps: AppDeps, user: SessionUser, channelId: string, messageId: string) {
  const channel = channelOrThrow(deps.db, user, channelId);
  const row = one<MessageRow>(deps.db, "SELECT * FROM dealsteward_chat_messages WHERE id = ? AND channel_id = ? AND company_id = ?", messageId, channel.id, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Message not found.");
  if (row.author_id !== user.id && !canManageBrokerage(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the sender or a broker can delete that message.");
  run(deps.db, "UPDATE dealsteward_chat_messages SET deleted_at = ? WHERE id = ? AND company_id = ?", deps.now().toISOString(), row.id, user.companyId);
  return { deleted: true };
}

/** A note in the direct conversation between two teammates, e.g. "Maya booked time on your calendar". */
export function postBookingNote(deps: AppDeps, from: SessionUser, toUserId: string, body: string, refs: { dealId: string | null; eventId: string }): void {
  if (toUserId === from.id) return;
  const channel = ensureDirectChannel(deps.db, from.companyId, from.id, toUserId, deps.now());
  insertMessage(deps.db, { companyId: from.companyId, channelId: channel.id, authorId: from.id, kind: "booking", body: body.slice(0, CHAT_BODY_LIMIT), dealId: refs.dealId, eventId: refs.eventId, now: deps.now() });
}

function actor(c: { get: (key: string) => unknown }) {
  return c.get("user") as SessionUser;
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "BAD_JSON", "JSON object required.");
  return body as Record<string, unknown>;
}

export function registerDealStewardTeamChat(app: Hono, deps: AppDeps): void {
  app.get("/dealsteward/team-chat", (c) => c.json(listChannels(deps, actor(c))));
  app.get("/dealsteward/team-chat/unread", (c) => c.json(chatUnread(deps, actor(c))));
  app.get("/dealsteward/team-chat/people", (c) => c.json(chatDirectory(deps, actor(c))));
  app.post("/dealsteward/team-chat/direct", async (c) => c.json(openDirect(deps, actor(c), await readJson(c))));
  app.post("/dealsteward/team-chat/groups", async (c) => c.json(createGroup(deps, actor(c), await readJson(c)), 201));
  app.get("/dealsteward/team-chat/:channelId/messages", (c) => c.json(listMessages(deps, actor(c), c.req.param("channelId"), { after: c.req.query("after"), before: c.req.query("before"), limit: c.req.query("limit") })));
  app.post("/dealsteward/team-chat/:channelId/messages", async (c) => c.json(postMessage(deps, actor(c), c.req.param("channelId"), await readJson(c)), 201));
  app.post("/dealsteward/team-chat/:channelId/read", (c) => c.json(markRead(deps, actor(c), c.req.param("channelId"))));
  app.delete("/dealsteward/team-chat/:channelId/messages/:messageId", (c) => c.json(deleteMessage(deps, actor(c), c.req.param("channelId"), c.req.param("messageId"))));
}
