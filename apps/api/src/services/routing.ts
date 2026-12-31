import { canDispatch, dateKeyInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { loadCompany } from "./office";
import { driveMiles, offlinePlace, type Place } from "./places";
import type { AppDeps, SessionUser } from "./types";

/**
 * Route-based estimator scheduling (demo, Phase 2). Ranks open estimate times by how close the lead
 * is to where each estimator already is that day (their other estimates and jobs), or to the
 * estimator's home base on an open day. Locations come from the geocode cache and the offline
 * town/ZIP table only (services/places.ts): no network call and no API key. Distances are straight
 * line x 1.3, not real drive times. A live rollout needs a geocoding + routing provider (README).
 */

export type EstimatorRoute = { userId: string; homeBase: string; territory: string[]; maxDriveMiles: number | null };
export type RoutingSettings = { enabled: boolean; maxDriveMiles: number; estimators: EstimatorRoute[] };
export type BookingWindow = { weekdays: number[]; startHour: number; endHour: number; slotMinutes: number; minNoticeHours: number; maxDays: number; slotsToOffer: number };
export type Nearby = { number: string; kind: string; place: string; time: string; miles: number };
export type RankedSlot = {
  start: string;
  end: string;
  label: string;
  estimatorId: string | null;
  estimatorName: string | null;
  miles: number | null;
  reason: string;
  nearby: Nearby[];
  place: string | null;
  score: number;
};
export type Stop = {
  id: string;
  kind: "estimate" | "job" | "event";
  number: string;
  name: string;
  start: string;
  end: string;
  address: string | null;
  place: string | null;
  lat: number | null;
  lng: number | null;
  held: boolean;
};

export const DEFAULT_ROUTING: RoutingSettings = { enabled: true, maxDriveMiles: 40, estimators: [] };

function parse<T>(json: string | null | undefined, fallback: T): T {
  if (!json) return fallback;
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

export function loadRouting(db: DB, companyId: string): RoutingSettings {
  const row = one<{ routing_json: string | null }>(db, `SELECT routing_json FROM ai_rep_settings WHERE company_id = ?`, companyId);
  const raw = parse<Partial<RoutingSettings>>(row?.routing_json, {});
  return {
    enabled: raw.enabled !== false,
    maxDriveMiles: Number(raw.maxDriveMiles) > 0 ? Number(raw.maxDriveMiles) : DEFAULT_ROUTING.maxDriveMiles,
    estimators: Array.isArray(raw.estimators) ? raw.estimators : [],
  };
}

/** Validates the Settings › AI rep "Estimators and territories" input. */
export function normalizeRouting(db: DB, companyId: string, input: unknown, current: RoutingSettings): RoutingSettings {
  if (!input || typeof input !== "object") return current;
  const raw = input as Record<string, unknown>;
  const miles = (value: unknown, min: number, max: number) => {
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? Math.round(number) : null;
  };
  const next: RoutingSettings = {
    enabled: raw.enabled === undefined ? current.enabled : Boolean(raw.enabled),
    maxDriveMiles: raw.maxDriveMiles === undefined ? current.maxDriveMiles : miles(raw.maxDriveMiles, 1, 300) ?? current.maxDriveMiles,
    estimators: current.estimators,
  };
  if (Array.isArray(raw.estimators)) {
    const seen = new Set<string>();
    next.estimators = raw.estimators.slice(0, 20).flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const entry = item as Record<string, unknown>;
      const userId = String(entry.userId ?? "");
      if (!userId || seen.has(userId)) return [];
      if (!one(db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, userId, companyId)) throw new ApiError(400, "BAD_ESTIMATOR", "Pick active team members as estimators.");
      const homeBase = String(entry.homeBase ?? "").trim().slice(0, 120);
      if (homeBase && !offlinePlace(homeBase)) throw new ApiError(400, "BAD_HOME_BASE", `We couldn't place "${homeBase}". Use a town and ZIP, like "Gulf Breeze 32561".`);
      const territory = (Array.isArray(entry.territory) ? entry.territory : String(entry.territory ?? "").split(","))
        .map((value) => String(value).trim())
        .filter(Boolean)
        .slice(0, 30);
      seen.add(userId);
      return [{ userId, homeBase, territory, maxDriveMiles: entry.maxDriveMiles === null || entry.maxDriveMiles === "" || entry.maxDriveMiles === undefined ? null : miles(entry.maxDriveMiles, 1, 300) }];
    });
  }
  return next;
}

/** Cache first (same key format as the schedule map), then the offline table. Never calls the network. */
export function locate(db: DB, parts: (string | null | undefined)[]): Place | null {
  const query = parts.filter((part) => part && String(part).trim()).join(", ").toLowerCase().trim();
  if (!query) return null;
  const offline = offlinePlace(query);
  const cached = one<{ lat: number; lng: number }>(db, `SELECT lat, lng FROM geocodes WHERE query = ?`, query);
  if (cached) return { lat: cached.lat, lng: cached.lng, place: offline?.place ?? String(parts[1] ?? parts[0] ?? ""), precision: "zip" };
  return offline;
}

function companyHome(db: DB, companyId: string): string {
  const company = one<{ city: string | null; postal_code: string | null }>(db, `SELECT city, postal_code FROM companies WHERE id = ?`, companyId);
  return [company?.city, company?.postal_code].filter(Boolean).join(" ");
}

/** Everything on an estimator's calendar: estimates and open jobs (with locations) and blocking events. */
export function estimatorStops(db: DB, companyId: string, userId: string, excludeEstimateId?: string | null): Stop[] {
  const estimates = many<{ id: string; number: string; s: string; e: string | null; hold: string | null; first_name: string | null; last_name: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null }>(
    db,
    `SELECT e.id, e.number, e.scheduled_start AS s, e.scheduled_end AS e, e.booking_hold AS hold, c.first_name, c.last_name, c.address1, c.city, c.state, c.postal_code
     FROM estimates e LEFT JOIN customers c ON c.id = e.customer_id
     WHERE e.company_id = ? AND e.assignee_user_id = ? AND e.scheduled_start IS NOT NULL AND e.id != ?`,
    companyId,
    userId,
    excludeEstimateId ?? "",
  );
  const jobs = many<{ id: string; number: string; s: string; e: string | null; first_name: string | null; last_name: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null }>(
    db,
    `SELECT j.id, j.number, j.scheduled_start AS s, j.scheduled_end AS e, c.first_name, c.last_name, j.address1, j.city, j.state, j.postal_code
     FROM jobs j LEFT JOIN customers c ON c.id = j.customer_id
     WHERE j.company_id = ? AND (j.assignee_user_id = ? OR EXISTS (SELECT 1 FROM job_assignees ja WHERE ja.job_id = j.id AND ja.user_id = ?)) AND j.scheduled_start IS NOT NULL AND j.status NOT IN ('complete', 'canceled')`,
    companyId,
    userId,
    userId,
  );
  const events = many<{ id: string; name: string; location: string | null; s: string; e: string }>(
    db,
    `SELECT id, name, location, starts_at AS s, ends_at AS e FROM calendar_events WHERE company_id = ? AND (assignee_user_id = ? OR assignee_user_id IS NULL)`,
    companyId,
    userId,
  );
  const stop = (kind: Stop["kind"], row: { id: string; s: string; e: string | null; first_name?: string | null; last_name?: string | null; address1?: string | null; city?: string | null; state?: string | null; postal_code?: string | null }, number: string, held = false): Stop => {
    const point = locate(db, [row.address1, row.city, row.state, row.postal_code]);
    return {
      id: row.id,
      kind,
      number,
      name: `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim() || number,
      start: row.s,
      end: row.e && row.e > row.s ? row.e : new Date(new Date(row.s).getTime() + 3600_000).toISOString(),
      address: [row.address1, row.city].filter(Boolean).join(", ") || null,
      place: point?.place ?? row.city ?? null,
      lat: point?.lat ?? null,
      lng: point?.lng ?? null,
      held,
    };
  };
  return [
    ...estimates.map((row) => stop("estimate", row, row.number, row.hold === "pending")),
    ...jobs.map((row) => stop("job", row, row.number)),
    ...events.map((row) => {
      const point = row.location ? offlinePlace(row.location) : null;
      return { id: row.id, kind: "event" as const, number: row.name, name: row.name, start: row.s, end: row.e, address: row.location, place: point?.place ?? null, lat: point?.lat ?? null, lng: point?.lng ?? null, held: false };
    }),
  ].sort((a, b) => a.start.localeCompare(b.start));
}

export function conflictsFor(db: DB, companyId: string, userId: string, start: string, end: string, excludeEstimateId?: string | null): Stop[] {
  const s = new Date(start).getTime();
  const e = new Date(end).getTime();
  return estimatorStops(db, companyId, userId, excludeEstimateId).filter((stop) => s < new Date(stop.end).getTime() && e > new Date(stop.start).getTime());
}

export function conflictMessage(db: DB, companyId: string, userId: string, conflict: Stop): string {
  const zone = loadCompany(db, companyId).timezone || "America/Chicago";
  const name = one<{ name: string }>(db, `SELECT name FROM users WHERE id = ?`, userId)?.name ?? "That estimator";
  return `${name} already has ${conflict.kind === "event" ? conflict.name : conflict.number} at ${timeLabel(conflict.start, zone)}${conflict.place ? ` (${conflict.place})` : ""}. Pick another time or estimator.`;
}

function timeLabel(iso: string, zone: string): string {
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone }).format(new Date(iso));
}

export function slotLabel(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone }).format(new Date(iso)).replace(",", "").replace(/, (\d)/, " at $1");
}

function weekdayName(iso: string, zone: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: zone }).format(new Date(iso));
}

type Roster = { userId: string; name: string; first: string; home: Place | null; homeLabel: string; territory: string[]; maxDriveMiles: number };

function roster(db: DB, companyId: string, routing: RoutingSettings, defaultEstimatorId: string | null, useRoster: boolean): Roster[] {
  const entries: EstimatorRoute[] = useRoster && routing.enabled && routing.estimators.length
    ? routing.estimators
    : defaultEstimatorId
      ? [routing.estimators.find((item) => item.userId === defaultEstimatorId) ?? { userId: defaultEstimatorId, homeBase: "", territory: [], maxDriveMiles: null }]
      : [];
  return entries.flatMap((entry) => {
    const user = one<{ name: string }>(db, `SELECT name FROM users WHERE id = ? AND company_id = ? AND active = 1`, entry.userId, companyId);
    if (!user) return [];
    const homeLabel = entry.homeBase || companyHome(db, companyId);
    return [{ userId: entry.userId, name: user.name, first: user.name, home: offlinePlace(homeLabel), homeLabel, territory: entry.territory, maxDriveMiles: entry.maxDriveMiles ?? routing.maxDriveMiles }];
  });
}

function inTerritory(territory: string[], target: Place, query: string): boolean {
  const lower = query.toLowerCase();
  return territory.some((item) => {
    const value = item.toLowerCase();
    return value === target.place.toLowerCase() || (/^\d{5}$/.test(value) && lower.includes(value));
  });
}

/** Why this estimator at this time: nearest stop that day, or home base on an open day. */
function explain(stops: Stop[], person: Roster, target: Place, start: Date, end: Date, zone: string, query: string, offset: number) {
  const day = dateKeyInZone(start, zone);
  const located = stops.filter((stop) => stop.lat !== null && stop.lng !== null && dateKeyInZone(new Date(stop.start), zone) === day);
  const point = (stop: Stop) => ({ lat: stop.lat as number, lng: stop.lng as number });
  const nearby: Nearby[] = located
    .map((stop) => ({ number: stop.number, kind: stop.kind, place: stop.place ?? "", time: timeLabel(stop.start, zone), miles: driveMiles(point(stop), target) }))
    .sort((a, b) => a.miles - b.miles)
    .slice(0, 3);
  const territory = inTerritory(person.territory, target, query);
  let miles: number | null;
  let score: number;
  let reason: string;
  if (located.length) {
    const before = located.filter((stop) => new Date(stop.end).getTime() <= start.getTime()).sort((a, b) => b.end.localeCompare(a.end))[0];
    const after = located.filter((stop) => new Date(stop.start).getTime() >= end.getTime()).sort((a, b) => a.start.localeCompare(b.start))[0];
    const legs = [before, after].filter((stop): stop is Stop => Boolean(stop));
    const options = (legs.length ? legs : located).map((stop) => ({ stop, miles: driveMiles(point(stop), target) })).sort((a, b) => a.miles - b.miles);
    const best = options[0];
    const gapHours = Math.min(Math.abs(start.getTime() - new Date(best.stop.end).getTime()), Math.abs(new Date(best.stop.start).getTime() - end.getTime())) / 3600_000;
    miles = best.miles;
    score = best.miles + gapHours * 0.4 + offset * 0.6;
    reason = `${person.first} is already in ${best.stop.place ?? "the area"} ${weekdayName(start.toISOString(), zone)} (${best.stop.number} at ${timeLabel(best.stop.start, zone)}), about ${best.miles} mi from the lead`;
  } else {
    miles = person.home ? driveMiles(person.home, target) : null;
    score = (miles ?? 25) + 6 + offset * 0.6;
    reason = `${person.first} has an open day; about ${miles ?? "?"} mi from home base (${person.home?.place ?? person.homeLabel})`;
  }
  if (territory) {
    score -= 3;
    reason += `. ${target.place} is in ${person.first}'s territory`;
  }
  return { miles, score, reason, nearby };
}

/**
 * Open estimate times, best first. With a lead location and routing on, every estimator on the
 * roster is considered and each slot carries a reason. Without a location, the single default
 * estimator's first open time per day is offered (the old behavior).
 */
export function rankSlots(
  db: DB,
  companyId: string,
  input: { booking: BookingWindow; defaultEstimatorId: string | null; now: Date; target: Place | null; targetQuery?: string; skip?: string[]; limit?: number; excludeEstimateId?: string | null; onlyUserId?: string | null },
): RankedSlot[] {
  const zone = loadCompany(db, companyId).timezone || "America/Chicago";
  const routing = loadRouting(db, companyId);
  const routed = Boolean(input.target && routing.enabled);
  const people = roster(db, companyId, routing, input.onlyUserId ?? input.defaultEstimatorId, routed && !input.onlyUserId);
  const { booking } = input;
  const limit = input.limit ?? booking.slotsToOffer;
  const earliest = input.now.getTime() + booking.minNoticeHours * 3600_000;
  const today = dateKeyInZone(input.now, zone).split("-").map(Number);
  const out: RankedSlot[] = [];
  for (const person of people) {
    const target = input.target;
    if (routed && target && person.home && driveMiles(person.home, target) > person.maxDriveMiles) continue;
    const stops = estimatorStops(db, companyId, person.userId, input.excludeEstimateId);
    const busy = stops.map((stop) => [new Date(stop.start).getTime(), new Date(stop.end).getTime()] as const);
    for (let offset = 0; offset <= booking.maxDays; offset += 1) {
      if (!routed && out.length >= limit) break;
      const date = new Date(Date.UTC(today[0], today[1] - 1, today[2] + offset));
      if (!booking.weekdays.includes(date.getUTCDay())) continue;
      let best: RankedSlot | null = null;
      for (let minutes = booking.startHour * 60; minutes + booking.slotMinutes <= booking.endHour * 60; minutes += booking.slotMinutes) {
        const start = zonedTimeToUtc({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour: Math.floor(minutes / 60), minute: minutes % 60, second: 0 }, zone);
        const end = new Date(start.getTime() + booking.slotMinutes * 60_000);
        if (start.getTime() < earliest) continue;
        if (input.skip?.includes(start.toISOString())) continue;
        if (busy.some(([s, e]) => start.getTime() < e && end.getTime() > s)) continue;
        const base = { start: start.toISOString(), end: end.toISOString(), label: slotLabel(start.toISOString(), zone), estimatorId: person.userId, estimatorName: person.name };
        if (!routed || !target) {
          best = { ...base, miles: null, reason: input.target ? "Route ranking is off: first open time" : "No lead location yet: first open time", nearby: [], place: null, score: offset * 100 + minutes / 1000 };
          break; // one slot per day so the lead gets real choices
        }
        const why = explain(stops, person, target, start, end, zone, input.targetQuery ?? target.place, offset);
        if (!best || why.score < best.score) best = { ...base, ...why, place: target.place };
      }
      if (best) out.push(best);
    }
  }
  return out.sort((a, b) => a.score - b.score).slice(0, limit).map((slot) => ({ ...slot, score: Math.round(slot.score * 10) / 10 }));
}

/** Explains one specific time for one estimator (used when the office reschedules or books by hand). */
export function explainTime(db: DB, companyId: string, userId: string, start: string, end: string, target: Place | null, targetQuery: string, excludeEstimateId: string | null): Omit<RankedSlot, "score"> | null {
  if (!target) return null;
  const zone = loadCompany(db, companyId).timezone || "America/Chicago";
  const routing = loadRouting(db, companyId);
  const person = roster(db, companyId, routing, userId, false)[0];
  if (!person) return null;
  const why = explain(estimatorStops(db, companyId, userId, excludeEstimateId), person, target, new Date(start), new Date(end), zone, targetQuery, 0);
  return { start, end, label: slotLabel(start, zone), estimatorId: userId, estimatorName: person.name, miles: why.miles, reason: why.reason, nearby: why.nearby, place: target.place };
}

export function routeNoteJson(slot: Omit<RankedSlot, "score"> | null, by: string, now: Date): string | null {
  if (!slot || !slot.reason) return null;
  return JSON.stringify({ reason: slot.reason, miles: slot.miles, nearby: slot.nearby, place: slot.place, estimatorName: slot.estimatorName, by, at: now.toISOString() });
}

export function parseRouteNote(json: string | null | undefined) {
  return parse<{ reason: string; miles: number | null; nearby: Nearby[]; place: string | null; estimatorName: string | null; by: string; at: string } | null>(json, null);
}

/* ---------------- office API (mounted under /ai/routing, so the Phase 2 gate applies) ---------------- */

function requireOffice(user: SessionUser): void {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can plan estimator routes.");
}

type EstimateLocRow = { id: string; number: string; scheduled_start: string | null; scheduled_end: string | null; assignee_user_id: string | null; booking_hold: string | null; address1: string | null; city: string | null; state: string | null; postal_code: string | null; first_name: string | null; last_name: string | null };

function estimateLocation(db: DB, companyId: string, estimateId: string) {
  const row = one<EstimateLocRow>(
    db,
    `SELECT e.id, e.number, e.scheduled_start, e.scheduled_end, e.assignee_user_id, e.booking_hold, c.address1, c.city, c.state, c.postal_code, c.first_name, c.last_name
     FROM estimates e LEFT JOIN customers c ON c.id = e.customer_id WHERE e.id = ? AND e.company_id = ?`,
    estimateId,
    companyId,
  );
  if (!row) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  const parts = [row.address1, row.city, row.state, row.postal_code];
  return { row, target: locate(db, parts) ?? locate(db, [row.city, row.postal_code]), query: parts.filter(Boolean).join(", ") };
}

export function routeSuggestions(deps: AppDeps, user: SessionUser, query: { estimateId?: string; q?: string }, booking: BookingWindow, defaultEstimatorId: string | null) {
  requireOffice(user);
  let target: Place | null = null;
  let text = "";
  let exclude: string | null = null;
  if (query.estimateId) {
    const loc = estimateLocation(deps.db, user.companyId, query.estimateId);
    target = loc.target;
    text = loc.query;
    exclude = loc.row.id;
  } else if (query.q) {
    text = String(query.q).slice(0, 200);
    target = locate(deps.db, [text]);
  }
  const routing = loadRouting(deps.db, user.companyId);
  const slots = rankSlots(deps.db, user.companyId, { booking, defaultEstimatorId, now: deps.now(), target, targetQuery: text, limit: 6, excludeEstimateId: exclude });
  const people = roster(deps.db, user.companyId, routing, defaultEstimatorId, Boolean(target && routing.enabled));
  return {
    target: target ? { lat: target.lat, lng: target.lng, place: target.place, query: text } : null,
    routing: { enabled: routing.enabled, maxDriveMiles: routing.maxDriveMiles },
    estimators: people.map((person) => ({
      id: person.userId,
      name: person.name,
      home: person.home ? { lat: person.home.lat, lng: person.home.lng, place: person.home.place } : null,
      milesFromHome: target && person.home ? driveMiles(person.home, target) : null,
      maxDriveMiles: person.maxDriveMiles,
      outOfRange: Boolean(target && person.home && driveMiles(person.home, target) > person.maxDriveMiles),
    })),
    slots,
  };
}

/** One estimator's day as ordered map pins, plus the estimate being planned. */
export function routeDay(deps: AppDeps, user: SessionUser, query: { userId?: string; date?: string; estimateId?: string }) {
  requireOffice(user);
  const zone = loadCompany(deps.db, user.companyId).timezone || "America/Chicago";
  let planned: { id: string; number: string; start: string | null; lat: number; lng: number; place: string; name: string; held: boolean } | null = null;
  let userId = query.userId ?? null;
  let date = query.date ?? null;
  if (query.estimateId) {
    const loc = estimateLocation(deps.db, user.companyId, query.estimateId);
    userId = userId ?? loc.row.assignee_user_id;
    date = date ?? (loc.row.scheduled_start ? dateKeyInZone(new Date(loc.row.scheduled_start), zone) : null);
    if (loc.target) planned = { id: loc.row.id, number: loc.row.number, start: loc.row.scheduled_start, lat: loc.target.lat, lng: loc.target.lng, place: loc.target.place, name: `${loc.row.first_name ?? ""} ${loc.row.last_name ?? ""}`.trim(), held: loc.row.booking_hold === "pending" };
  }
  if (!userId) throw new ApiError(400, "NO_ESTIMATOR", "Pick an estimator.");
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) date = dateKeyInZone(deps.now(), zone);
  const person = one<{ name: string }>(deps.db, `SELECT name FROM users WHERE id = ? AND company_id = ?`, userId, user.companyId);
  if (!person) throw new ApiError(404, "NOT_FOUND", "Estimator not found.");
  const routing = loadRouting(deps.db, user.companyId);
  const entry = routing.estimators.find((item) => item.userId === userId);
  const homeLabel = entry?.homeBase || companyHome(deps.db, user.companyId);
  const home = offlinePlace(homeLabel);
  const stops = estimatorStops(deps.db, user.companyId, userId, planned?.id)
    .filter((stop) => dateKeyInZone(new Date(stop.start), zone) === date)
    .map((stop) => ({ ...stop, time: timeLabel(stop.start, zone) }));
  return {
    estimator: { id: userId, name: person.name, home: home ? { lat: home.lat, lng: home.lng, place: home.place } : null },
    date,
    stops,
    planned: planned ? { ...planned, time: planned.start ? timeLabel(planned.start, zone) : null } : null,
    note: "Pins use the offline town/ZIP table (demo). Distances are straight line x 1.3, not drive times.",
  };
}

/** Office books an estimate at a suggested (or any) time with conflict checks. Held estimates use the hold reschedule. */
export function routeBook(deps: AppDeps, user: SessionUser, estimateId: string, input: Record<string, unknown>, slotMinutes: number) {
  requireOffice(user);
  const loc = estimateLocation(deps.db, user.companyId, estimateId);
  if (loc.row.booking_hold === "pending") throw new ApiError(409, "HELD", "This estimate is a pending AI hold. Use Reschedule on the hold.");
  const at = new Date(String(input.start ?? ""));
  if (Number.isNaN(at.getTime())) throw new ApiError(400, "BAD_TIME", "Pick the date and time.");
  if (at.getTime() < deps.now().getTime()) throw new ApiError(400, "BAD_TIME", "Pick a time in the future.");
  const userId = String(input.estimatorUserId ?? loc.row.assignee_user_id ?? "");
  if (!userId || !one(deps.db, `SELECT id FROM users WHERE id = ? AND company_id = ? AND active = 1`, userId, user.companyId)) throw new ApiError(400, "BAD_ESTIMATOR", "Pick an active estimator.");
  const start = at.toISOString();
  const end = new Date(at.getTime() + slotMinutes * 60_000).toISOString();
  const conflict = conflictsFor(deps.db, user.companyId, userId, start, end, estimateId)[0];
  if (conflict) throw new ApiError(409, "CONFLICT", conflictMessage(deps.db, user.companyId, userId, conflict));
  const why = explainTime(deps.db, user.companyId, userId, start, end, loc.target, loc.query, estimateId);
  const stamp = deps.now().toISOString();
  run(
    deps.db,
    `UPDATE estimates SET scheduled_start = ?, scheduled_end = ?, assignee_user_id = ?, route_note = ?, status = CASE WHEN status IN ('unscheduled', 'needs_scheduling') THEN 'scheduled' ELSE status END, pipeline_stage = CASE WHEN booking_hold = 'declined' THEN 'Scheduled' ELSE pipeline_stage END, updated_at = ? WHERE id = ? AND company_id = ?`,
    start,
    end,
    userId,
    routeNoteJson(why, user.name, deps.now()),
    stamp,
    estimateId, user.companyId,
  );
  run(deps.db, `INSERT INTO estimate_activity (id, company_id, estimate_id, actor_id, type, detail, created_at) VALUES (?, ?, ?, ?, 'route_booked', ?, ?)`, id("eact"), user.companyId, estimateId, user.id, `${user.name} booked ${why?.label ?? start} with ${why?.estimatorName ?? "the estimator"}${why ? `. ${why.reason}.` : "."}`, stamp);
  return { ok: true, start, end, estimatorUserId: userId, route: why };
}
