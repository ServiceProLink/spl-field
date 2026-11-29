/**
 * Measured areas: one model for every way the app measures a floor or slab.
 * - "satellite": traced on overhead imagery, geometry in lat/lng (WGS84).
 * - "ar": walked with the phone camera (ARKit / ARCore), geometry in local floor-plane meters.
 * - "manual": typed in, no geometry.
 * Whatever the source, the server recomputes sqFt from the geometry, and the total flows
 * into an estimate line quantity the same way.
 */

export type MeasureSource = "satellite" | "ar" | "manual";
export type MeasureKind = "driveway" | "patio" | "pool_deck" | "garage" | "walkway" | "other";

export type GeoPoint = { lat: number; lng: number };
export type LocalPoint = { x: number; y: number };

export type MeasureGeometry =
  | { type: "geo"; points: GeoPoint[] }
  | { type: "local"; units: "m"; points: LocalPoint[] }
  | { type: "none" };

export type MeasureAccuracy = {
  /** How the shape was captured, e.g. imagery, lidar, arkit_plane, arcore_plane, depth_api. */
  method: string;
  /** Rough expected error, percent of area (e.g. 3 for LiDAR, 8 for imagery). */
  estErrorPct?: number;
};

export type MeasuredArea = {
  id: string;
  label: string;
  kind: MeasureKind;
  source: MeasureSource;
  geometry: MeasureGeometry;
  /** Square feet, rounded to 0.1. Recomputed from geometry when there is geometry. */
  sqFt: number;
  accuracy?: MeasureAccuracy | null;
  /** Device or imagery note, e.g. "iPhone 15 Pro (LiDAR)" or "Esri World Imagery". */
  capturedWith?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

export const MEASURE_KINDS: { value: MeasureKind; label: string }[] = [
  { value: "driveway", label: "Driveway" },
  { value: "patio", label: "Patio" },
  { value: "pool_deck", label: "Pool deck" },
  { value: "garage", label: "Garage (confirm on site)" },
  { value: "walkway", label: "Walkway" },
  { value: "other", label: "Other" },
];

/** Same constant Leaflet.draw and Google Maps geometry use. */
export const EARTH_RADIUS_M = 6378137;
export const SQFT_PER_SQM = 1 / 0.09290304;
export const MAX_AREA_POINTS = 200;
export const MAX_AREAS = 30;
/** Anything bigger than ~4 acres is almost certainly a mis-trace for a coating job. */
export const MAX_AREA_SQFT = 200000;

function rad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/** Geodesic polygon area in square meters (spherical approximation, fine to well under 0.1% at job scale). */
export function geoAreaSqM(points: GeoPoint[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += rad(b.lng - a.lng) * (2 + Math.sin(rad(a.lat)) + Math.sin(rad(b.lat)));
  }
  return Math.abs((sum * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

/** Shoelace area for floor-plane points in meters (what an AR session returns). */
export function localAreaSqM(points: LocalPoint[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum / 2);
}

export function roundSqFt(value: number): number {
  return Math.round(value * 10) / 10;
}

export function geometrySqFt(geometry: MeasureGeometry): number {
  if (geometry.type === "geo") return roundSqFt(geoAreaSqM(geometry.points) * SQFT_PER_SQM);
  if (geometry.type === "local") return roundSqFt(localAreaSqM(geometry.points) * SQFT_PER_SQM);
  return 0;
}

/** Perimeter in feet (handy for cove base / edge work later). */
export function geoPerimeterFt(points: GeoPoint[]): number {
  if (points.length < 2) return 0;
  let meters = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    meters += 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  return Math.round((meters / 0.3048) * 10) / 10;
}

/** Total sq ft, optionally only the picked area ids. Rounded up to the next whole sq ft for estimating. */
export function totalSqFt(areas: Pick<MeasuredArea, "id" | "sqFt">[], onlyIds?: string[] | null): number {
  const picked = onlyIds && onlyIds.length ? areas.filter((area) => onlyIds.includes(area.id)) : areas;
  const sum = picked.reduce((acc, area) => acc + (Number(area.sqFt) || 0), 0);
  return Math.ceil(Math.round(sum * 10) / 10);
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Validates and normalizes untrusted input. Returns an error message or the clean area (sqFt recomputed). */
export function normalizeArea(input: unknown, fallbackId: () => string): { ok: true; area: MeasuredArea } | { ok: false; error: string } {
  if (!input || typeof input !== "object") return { ok: false, error: "Each area must be an object." };
  const raw = input as Record<string, unknown>;
  const source: MeasureSource = raw.source === "ar" || raw.source === "manual" ? raw.source : "satellite";
  const kinds = MEASURE_KINDS.map((kind) => kind.value);
  const kind: MeasureKind = kinds.includes(raw.kind as MeasureKind) ? (raw.kind as MeasureKind) : "other";
  const label = typeof raw.label === "string" && raw.label.trim() ? raw.label.trim().slice(0, 60) : MEASURE_KINDS.find((k) => k.value === kind)!.label.replace(/ \(.*\)$/, "");
  const id = typeof raw.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(raw.id) ? raw.id : fallbackId();
  const g = (raw.geometry ?? {}) as Record<string, unknown>;
  let geometry: MeasureGeometry;
  if (g.type === "geo") {
    const points = Array.isArray(g.points) ? g.points : [];
    if (points.length < 3 || points.length > MAX_AREA_POINTS) return { ok: false, error: `An area needs 3 to ${MAX_AREA_POINTS} corners.` };
    const clean: GeoPoint[] = [];
    for (const point of points) {
      const p = point as Record<string, unknown>;
      if (!finite(p.lat) || !finite(p.lng) || Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) return { ok: false, error: "A corner has a bad latitude or longitude." };
      clean.push({ lat: Math.round(p.lat * 1e7) / 1e7, lng: Math.round(p.lng * 1e7) / 1e7 });
    }
    geometry = { type: "geo", points: clean };
  } else if (g.type === "local") {
    const points = Array.isArray(g.points) ? g.points : [];
    if (points.length < 3 || points.length > MAX_AREA_POINTS) return { ok: false, error: `An area needs 3 to ${MAX_AREA_POINTS} corners.` };
    const clean: LocalPoint[] = [];
    for (const point of points) {
      const p = point as Record<string, unknown>;
      if (!finite(p.x) || !finite(p.y) || Math.abs(p.x) > 1000 || Math.abs(p.y) > 1000) return { ok: false, error: "A corner is out of range." };
      clean.push({ x: Math.round(p.x * 1000) / 1000, y: Math.round(p.y * 1000) / 1000 });
    }
    geometry = { type: "local", units: "m", points: clean };
  } else {
    geometry = { type: "none" };
  }
  if (source === "satellite" && geometry.type !== "geo") return { ok: false, error: "A satellite area needs lat/lng corners." };
  if (source === "ar" && geometry.type !== "local") return { ok: false, error: "An AR area needs floor-plane corners in meters." };
  const sqFt = geometry.type === "none" ? roundSqFt(Number(raw.sqFt) || 0) : geometrySqFt(geometry);
  if (!(sqFt > 0)) return { ok: false, error: "That area measures 0 sq ft. Add more corners." };
  if (sqFt > MAX_AREA_SQFT) return { ok: false, error: "That area is too big to be one job area. Check the trace." };
  const acc = raw.accuracy as Record<string, unknown> | null | undefined;
  const accuracy: MeasureAccuracy | null = acc && typeof acc.method === "string" ? { method: acc.method.slice(0, 40), ...(finite(acc.estErrorPct) ? { estErrorPct: Math.max(0, Math.min(100, acc.estErrorPct)) } : {}) } : null;
  const capturedWith = typeof raw.capturedWith === "string" && raw.capturedWith.trim() ? raw.capturedWith.trim().slice(0, 80) : null;
  return { ok: true, area: { id, label, kind, source, geometry, sqFt, accuracy, capturedWith } };
}
