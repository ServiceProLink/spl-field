import { canDispatch, dateKeyInZone, driveMinutesForMiles, optimizeStopOrder, routeTotals, type RoutePoint } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { geocodeAddress } from "./geocode";
import { loadCompany } from "./office";
import { offlinePlace } from "./places";
import type { AppDeps, SessionUser } from "./types";

export type DispatchStop = {
  id: string;
  kind: "job" | "estimate";
  number: string;
  name: string;
  start: string | null;
  address: string | null;
  lat: number;
  lng: number;
  seq: number | null;
};

type LocatedStop = DispatchStop & RoutePoint;

function requireOffice(user: SessionUser): void {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can optimize a dispatch route.");
}

function addressOf(row: { address1?: string | null; city?: string | null; state?: string | null; postal_code?: string | null }): string {
  return [row.address1, row.city, row.state, row.postal_code].filter(Boolean).join(", ");
}

async function locateStop(
  db: DB,
  row: { pin_lat?: number | null; pin_lng?: number | null; pin_status?: string | null; address1?: string | null; city?: string | null; state?: string | null; postal_code?: string | null },
): Promise<RoutePoint | null> {
  if (row.pin_lat != null && row.pin_lng != null && (row.pin_status ?? "confirmed") !== "suggested") {
    return { lat: row.pin_lat, lng: row.pin_lng };
  }
  const query = addressOf(row);
  if (!query) return null;
  const geo = await geocodeAddress(db, query);
  if (geo) return { lat: geo.lat, lng: geo.lng };
  const offline = offlinePlace(query);
  return offline ? { lat: offline.lat, lng: offline.lng } : null;
}

function companyStart(db: DB, companyId: string): RoutePoint | null {
  const company = one<{ city: string | null; postal_code: string | null; address1: string | null }>(db, `SELECT address1, city, postal_code FROM companies WHERE id = ?`, companyId);
  const query = [company?.address1, company?.city, company?.postal_code].filter(Boolean).join(", ");
  const offline = query ? offlinePlace(query) : null;
  if (offline) return { lat: offline.lat, lng: offline.lng };
  const city = company?.city ? offlinePlace(company.city) : null;
  return city ? { lat: city.lat, lng: city.lng } : null;
}

function googleKey(): string {
  return process.env.GOOGLE_ROUTES_API_KEY?.trim() || process.env.GOOGLE_MAPS_API_KEY?.trim() || "";
}

function googleAllowed(): boolean {
  if (process.env.NODE_ENV === "test" || process.env.DEMO_MODE === "1") return false;
  return Boolean(googleKey());
}

async function googleOptimize(stops: LocatedStop[], start: RoutePoint | null): Promise<{ order: LocatedStop[]; miles: number; minutes: number } | null> {
  if (!googleAllowed() || stops.length < 2) return null;
  const origin = start ?? stops[0]!;
  const intermediates = start ? stops : stops.slice(1);
  if (!intermediates.length) return null;
  try {
    const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Goog-Api-Key": googleKey(),
        "X-Goog-FieldMask": "routes.optimizedIntermediateWaypointIndex,routes.distanceMeters,routes.duration",
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
        destination: { location: { latLng: { latitude: intermediates[intermediates.length - 1]!.lat, longitude: intermediates[intermediates.length - 1]!.lng } } },
        intermediates: intermediates.slice(0, -1).map((stop) => ({ location: { latLng: { latitude: stop.lat, longitude: stop.lng } } })),
        travelMode: "DRIVE",
        optimizeWaypointOrder: intermediates.length > 2,
      }),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { routes?: { optimizedIntermediateWaypointIndex?: number[]; distanceMeters?: number; duration?: string }[] };
    const route = data.routes?.[0];
    if (!route) return null;
    const indexes = route.optimizedIntermediateWaypointIndex ?? intermediates.slice(0, -1).map((_, index) => index);
    const middle = indexes.map((index) => intermediates[index]!).filter(Boolean);
    const last = intermediates[intermediates.length - 1]!;
    const order = start ? [...middle, last] : [stops[0]!, ...middle, last];
    const unique = order.filter((stop, index, list) => list.findIndex((item) => item.id === stop.id && item.kind === stop.kind) === index);
    if (unique.length !== stops.length) return null;
    const miles = Math.round(((route.distanceMeters ?? 0) / 1609.34) * 10) / 10;
    const seconds = Number(String(route.duration ?? "0s").replace(/s$/, "")) || 0;
    return { order: unique, miles, minutes: Math.max(1, Math.round(seconds / 60) || driveMinutesForMiles(miles)) };
  } catch {
    return null;
  }
}

async function loadStops(db: DB, companyId: string, userId: string, dateKey: string, zone: string): Promise<{ located: LocatedStop[]; skipped: { id: string; kind: string; number: string; reason: string }[] }> {
  const jobs = many<{
    id: string;
    number: string;
    scheduled_start: string | null;
    dispatch_seq: number | null;
    address1: string | null;
    city: string | null;
    state: string | null;
    postal_code: string | null;
    first_name: string | null;
    last_name: string | null;
  }>(
    db,
    `SELECT j.id, j.number, j.scheduled_start, j.dispatch_seq, j.address1, j.city, j.state, j.postal_code, c.first_name, c.last_name
     FROM jobs j LEFT JOIN customers c ON c.id = j.customer_id
     WHERE j.company_id = ? AND j.scheduled_start IS NOT NULL AND j.status NOT IN ('complete', 'canceled', 'cancelled')
       AND (j.assignee_user_id = ? OR EXISTS (SELECT 1 FROM job_assignees ja WHERE ja.job_id = j.id AND ja.user_id = ?) OR EXISTS (SELECT 1 FROM crew_members cm WHERE cm.crew_id = j.crew_id AND cm.user_id = ?))`,
    companyId,
    userId,
    userId,
    userId,
  );
  const estimates = many<{
    id: string;
    number: string;
    scheduled_start: string | null;
    dispatch_seq: number | null;
    pin_lat: number | null;
    pin_lng: number | null;
    pin_status: string | null;
    address1: string | null;
    city: string | null;
    state: string | null;
    postal_code: string | null;
    first_name: string | null;
    last_name: string | null;
  }>(
    db,
    `SELECT e.id, e.number, e.scheduled_start, e.dispatch_seq, e.pin_lat, e.pin_lng, e.pin_status, c.address1, c.city, c.state, c.postal_code, c.first_name, c.last_name
     FROM estimates e LEFT JOIN customers c ON c.id = e.customer_id
     WHERE e.company_id = ? AND e.assignee_user_id = ? AND e.scheduled_start IS NOT NULL AND e.status NOT IN ('canceled', 'lost', 'declined')`,
    companyId,
    userId,
  );
  const located: LocatedStop[] = [];
  const skipped: { id: string; kind: string; number: string; reason: string }[] = [];
  const consider = async (
    kind: "job" | "estimate",
    row: {
      id: string;
      number: string;
      scheduled_start: string | null;
      dispatch_seq: number | null;
      pin_lat?: number | null;
      pin_lng?: number | null;
      pin_status?: string | null;
      address1: string | null;
      city: string | null;
      state: string | null;
      postal_code: string | null;
      first_name: string | null;
      last_name: string | null;
    },
  ) => {
    if (!row.scheduled_start || dateKeyInZone(new Date(row.scheduled_start), zone) !== dateKey) return;
    const point = await locateStop(db, row);
    const name = `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim() || row.number;
    if (!point) {
      skipped.push({ id: row.id, kind, number: row.number, reason: "No map location for this address." });
      return;
    }
    located.push({
      id: row.id,
      kind,
      number: row.number,
      name,
      start: row.scheduled_start,
      address: addressOf(row) || null,
      lat: point.lat,
      lng: point.lng,
      seq: row.dispatch_seq,
    });
  };
  for (const job of jobs) await consider("job", job);
  for (const estimate of estimates) await consider("estimate", estimate);
  located.sort((a, b) => (a.seq ?? 999) - (b.seq ?? 999) || String(a.start).localeCompare(String(b.start)));
  return { located, skipped };
}

export async function previewDispatchRoute(deps: AppDeps, user: SessionUser, query: { date?: string; userId?: string }) {
  requireOffice(user);
  const zone = loadCompany(deps.db, user.companyId).timezone || "America/Chicago";
  const date = query.date && /^\d{4}-\d{2}-\d{2}$/.test(query.date) ? query.date : dateKeyInZone(deps.now(), zone);
  const userId = String(query.userId ?? "");
  if (!userId) throw new ApiError(400, "NO_ASSIGNEE", "Pick a crew member or estimator.");
  const person = one<{ id: string; name: string }>(deps.db, `SELECT id, name FROM users WHERE id = ? AND company_id = ? AND active = 1`, userId, user.companyId);
  if (!person) throw new ApiError(404, "NOT_FOUND", "That team member isn't on this company.");
  const { located, skipped } = await loadStops(deps.db, user.companyId, userId, date, zone);
  const start = companyStart(deps.db, user.companyId);
  const localOrder = optimizeStopOrder(located, start);
  const google = await googleOptimize(localOrder, start);
  const ordered = google?.order ?? localOrder;
  const totals = google ? { miles: google.miles, minutes: google.minutes } : routeTotals(ordered, start);
  const saved = one<{ stops_json: string; applied_at: string | null }>(
    deps.db,
    `SELECT stops_json, applied_at FROM dispatch_route_orders WHERE company_id = ? AND assignee_user_id = ? AND date_key = ?`,
    user.companyId,
    userId,
    date,
  );
  return {
    date,
    assignee: person,
    engine: google ? "google_routes" : "haversine_2opt",
    start: start ? { lat: start.lat, lng: start.lng } : null,
    stops: ordered.map((stop, index) => ({ ...stop, order: index + 1 })),
    skipped,
    totalMiles: totals.miles,
    totalMinutes: totals.minutes,
    savedOrder: saved ? (JSON.parse(saved.stops_json) as { id: string; kind: string }[]) : null,
    appliedAt: saved?.applied_at ?? null,
    note: google
      ? "Order uses Google Routes drive times."
      : "Order uses saved pins or geocoding, then nearest-neighbor and 2-opt. Drive time is estimated from distance.",
  };
}

export async function applyDispatchRoute(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireOffice(user);
  const preview = await previewDispatchRoute(deps, user, { date: String(input.date ?? ""), userId: String(input.userId ?? "") });
  const requested = Array.isArray(input.stops) ? input.stops : preview.stops;
  const wanted = requested.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { id?: unknown; kind?: unknown };
    const idValue = String(row.id ?? "");
    const kind = row.kind === "estimate" ? "estimate" : row.kind === "job" ? "job" : "";
    if (!idValue || !kind) return [];
    return [{ id: idValue, kind: kind as "job" | "estimate" }];
  });
  const allowed = new Map(preview.stops.map((stop) => [`${stop.kind}:${stop.id}`, stop]));
  const ordered = wanted.filter((item) => allowed.has(`${item.kind}:${item.id}`));
  if (!ordered.length) throw new ApiError(400, "NO_STOPS", "There are no located stops to apply for that day.");
  const now = deps.now().toISOString();
  for (const [index, stop] of ordered.entries()) {
    if (stop.kind === "job") run(deps.db, `UPDATE jobs SET dispatch_seq = ?, updated_at = ? WHERE id = ? AND company_id = ?`, index + 1, now, stop.id, user.companyId);
    else run(deps.db, `UPDATE estimates SET dispatch_seq = ?, updated_at = ? WHERE id = ? AND company_id = ?`, index + 1, now, stop.id, user.companyId);
  }
  const existing = one<{ id: string }>(
    deps.db,
    `SELECT id FROM dispatch_route_orders WHERE company_id = ? AND assignee_user_id = ? AND date_key = ?`,
    user.companyId,
    preview.assignee.id,
    preview.date,
  );
  if (existing) {
    run(
      deps.db,
      `UPDATE dispatch_route_orders SET stops_json = ?, total_miles = ?, total_minutes = ?, engine = ?, applied_by = ?, applied_at = ? WHERE id = ? AND company_id = ?`,
      JSON.stringify(ordered),
      preview.totalMiles,
      preview.totalMinutes,
      preview.engine,
      user.id,
      now,
      existing.id, user.companyId,
    );
  } else {
    run(
      deps.db,
      `INSERT INTO dispatch_route_orders (id, company_id, assignee_user_id, date_key, stops_json, total_miles, total_minutes, engine, applied_by, applied_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id("rte"),
      user.companyId,
      preview.assignee.id,
      preview.date,
      JSON.stringify(ordered),
      preview.totalMiles,
      preview.totalMinutes,
      preview.engine,
      user.id,
      now,
    );
  }
  return { ok: true, ...preview, appliedAt: now, stops: ordered.map((stop, index) => ({ ...allowed.get(`${stop.kind}:${stop.id}`)!, order: index + 1 })) };
}
