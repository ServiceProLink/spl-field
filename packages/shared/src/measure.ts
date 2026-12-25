/**
 * Measured areas: one model for every way the app measures a floor or slab.
 * - "satellite": traced on overhead imagery, geometry in lat/lng (WGS84).
 * - "ar": walked with the phone camera (ARKit / ARCore), geometry in local floor-plane meters.
 * - "manual": typed in, no geometry.
 * Whatever the source, the server recomputes sqFt from the geometry, and the total flows
 * into an estimate line quantity the same way.
 */

export type MeasureSource = "satellite" | "ar" | "manual";
export type MeasureKind = "driveway" | "patio" | "pool_deck" | "garage" | "walkway" | "stem_wall" | "apron" | "room" | "other";

export type GeoPoint = { lat: number; lng: number };
export type LocalPoint = { x: number; y: number };

export type MeasureGeometry =
  | { type: "geo"; points: GeoPoint[] }
  | { type: "local"; units: "m"; points: LocalPoint[] }
  | { type: "none" };

export type MeasureCutout = {
  id: string;
  label: string;
  geometry: MeasureGeometry;
};

export const MAX_CUTOUTS = 12;
export const CUTOUT_LABELS = ["Pool", "Island", "Planter", "Spa", "Other"] as const;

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
  /** Perimeter (or run length for a stem wall), in feet, rounded to 0.1. */
  linearFt?: number;
  /** Stem-wall height in feet, when the estimator typed or measured it. */
  heightFt?: number | null;
  accuracy?: MeasureAccuracy | null;
  /** Device or imagery note, e.g. "iPhone 15 Pro (LiDAR)" or "Esri World Imagery". */
  capturedWith?: string | null;
  createdAt?: string;
  updatedAt?: string;
  /** Inner holes such as a pool, island, or planter. Subtracted from gross area. */
  cutouts?: MeasureCutout[];
  /** Outer polygon sq ft before cutouts. */
  grossSqFt?: number;
  /** Combined cutout sq ft. */
  cutoutSqFt?: number;
  /** Inner cutout edge length, e.g. pool coping. */
  innerLinearFt?: number;
};

export const MEASURE_KINDS: { value: MeasureKind; label: string }[] = [
  { value: "driveway", label: "Driveway" },
  { value: "patio", label: "Patio" },
  { value: "pool_deck", label: "Pool deck" },
  { value: "garage", label: "Garage (confirm on site)" },
  { value: "walkway", label: "Walkway" },
  { value: "room", label: "Room / interior" },
  { value: "apron", label: "Apron" },
  { value: "stem_wall", label: "Stem wall" },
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

export function geometryLinearFt(geometry: MeasureGeometry, kind: MeasureKind = "other"): number {
  if (geometry.type === "geo") return geoPerimeterFt(geometry.points);
  if (geometry.type === "local") return kind === "stem_wall" ? localRunFt(geometry.points) : localPerimeterFt(geometry.points);
  return 0;
}

export function cutoutSqFt(cutouts: MeasureCutout[] | null | undefined): number {
  const sum = (cutouts ?? []).reduce((acc, cutout) => acc + geometrySqFt(cutout.geometry), 0);
  return roundSqFt(sum);
}

export function cutoutLinearFt(cutouts: MeasureCutout[] | null | undefined): number {
  const sum = (cutouts ?? []).reduce((acc, cutout) => acc + geometryLinearFt(cutout.geometry), 0);
  return Math.round(sum * 10) / 10;
}

export function netCoatableSqFt(grossSqFt: number, subtractedSqFt: number): number {
  return roundSqFt(Math.max(0, (Number(grossSqFt) || 0) - (Number(subtractedSqFt) || 0)));
}

export function areaBreakdown(area: Pick<MeasuredArea, "sqFt" | "grossSqFt" | "cutoutSqFt" | "cutouts" | "geometry" | "linearFt" | "innerLinearFt" | "kind">) {
  const grossSqFt = area.grossSqFt ?? (geometrySqFt(area.geometry) || area.sqFt);
  const subtracted = area.cutoutSqFt ?? cutoutSqFt(area.cutouts);
  const netSqFt = area.cutouts?.length ? netCoatableSqFt(grossSqFt, subtracted) : area.sqFt;
  return {
    grossSqFt,
    cutoutSqFt: subtracted,
    netSqFt,
    outerLinearFt: area.linearFt ?? geometryLinearFt(area.geometry, area.kind),
    innerLinearFt: area.innerLinearFt ?? cutoutLinearFt(area.cutouts),
  };
}

const FT_PER_M = 1 / 0.3048;

const roundFt = (value: number) => Math.round(value * 10) / 10;

/** Each closed-ring side length in feet, in corner order. */
export function localEdgeLengthsFt(points: LocalPoint[]): number[] {
  if (points.length < 2) return [];
  return points.map((point, index) => {
    const next = points[(index + 1) % points.length]!;
    return roundFt(Math.hypot(next.x - point.x, next.y - point.y) * FT_PER_M);
  });
}

function geoSegmentFt(a: GeoPoint, b: GeoPoint): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  const meters = 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
  return roundFt(meters / 0.3048);
}

/** Each closed-ring geodesic side length in feet, in corner order. */
export function geoEdgeLengthsFt(points: GeoPoint[]): number[] {
  if (points.length < 2) return [];
  return points.map((point, index) => geoSegmentFt(point, points[(index + 1) % points.length]!));
}

export type FloorPlanSide = { index: number; lengthFt: number; label: string };

export type FloorPlan = {
  points: LocalPoint[];
  sides: FloorPlanSide[];
  sqFt: number;
  perimeterFt: number;
  cutouts?: { label: string; points: LocalPoint[]; sqFt: number }[];
  grossSqFt?: number;
  cutoutSqFt?: number;
  innerLinearFt?: number;
};

/** Top-down 2D plan from local floor-plane meters. Geo traces are projected around the first corner. */
export function floorPlanFromGeometry(geometry: MeasureGeometry): FloorPlan | null {
  let points: LocalPoint[] = [];
  if (geometry.type === "local") points = geometry.points;
  else if (geometry.type === "geo" && geometry.points.length >= 3) {
    const origin = geometry.points[0]!;
    const metersPerDegLat = 111_320;
    const metersPerDegLng = 111_320 * Math.cos(rad(origin.lat));
    points = geometry.points.map((point) => ({
      x: (point.lng - origin.lng) * metersPerDegLng,
      y: (point.lat - origin.lat) * metersPerDegLat,
    }));
  } else {
    return null;
  }
  if (points.length < 3) return null;
  const sides = localEdgeLengthsFt(points).map((lengthFt, index) => ({
    index: index + 1,
    lengthFt,
    label: `Side ${index + 1}`,
  }));
  return {
    points,
    sides,
    sqFt: geometrySqFt({ type: "local", units: "m", points }),
    perimeterFt: localPerimeterFt(points),
  };
}

function projectGeometry(geometry: MeasureGeometry, origin?: GeoPoint | LocalPoint): LocalPoint[] {
  if (geometry.type === "local") return geometry.points;
  if (geometry.type !== "geo" || geometry.points.length < 3) return [];
  const start = (origin && "lat" in origin ? origin : geometry.points[0]!) as GeoPoint;
  const metersPerDegLat = 111_320;
  const metersPerDegLng = 111_320 * Math.cos(rad(start.lat));
  return geometry.points.map((point) => ({
    x: (point.lng - start.lng) * metersPerDegLng,
    y: (point.lat - start.lat) * metersPerDegLat,
  }));
}

export function floorPlanFromArea(area: Pick<MeasuredArea, "geometry" | "cutouts" | "kind" | "sqFt" | "grossSqFt" | "cutoutSqFt" | "linearFt" | "innerLinearFt">): FloorPlan | null {
  const plan = floorPlanFromGeometry(area.geometry);
  if (!plan) return null;
  const origin = area.geometry.type === "geo" ? area.geometry.points[0] : undefined;
  const cutouts = (area.cutouts ?? []).map((cutout) => ({
    label: cutout.label,
    points: projectGeometry(cutout.geometry, origin),
    sqFt: geometrySqFt(cutout.geometry),
  })).filter((cutout) => cutout.points.length >= 3);
  const breakdown = areaBreakdown(area);
  return {
    ...plan,
    cutouts,
    sqFt: breakdown.netSqFt,
    grossSqFt: breakdown.grossSqFt,
    cutoutSqFt: breakdown.cutoutSqFt,
    innerLinearFt: breakdown.innerLinearFt,
    perimeterFt: breakdown.outerLinearFt,
  };
}

/** Closed-ring perimeter of floor-plane points, in feet. */
export function localPerimeterFt(points: LocalPoint[]): number {
  if (points.length < 2) return 0;
  let meters = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    meters += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return Math.round(meters * FT_PER_M * 10) / 10;
}

/** Open run length (stem wall), in feet. Does not close back to the first point. */
export function localRunFt(points: LocalPoint[]): number {
  if (points.length < 2) return 0;
  let meters = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    meters += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return Math.round(meters * FT_PER_M * 10) / 10;
}

/** Axis-aligned rectangle in floor-plane meters from typed length and width in feet. */
export function rectangleFromFeet(lengthFt: number, widthFt: number): LocalPoint[] {
  const lengthM = Math.max(0, lengthFt) * 0.3048;
  const widthM = Math.max(0, widthFt) * 0.3048;
  return [
    { x: 0, y: 0 },
    { x: lengthM, y: 0 },
    { x: lengthM, y: widthM },
    { x: 0, y: widthM },
  ];
}

/** Linear feet for one saved area: stem-wall run, otherwise the closed perimeter. */
export function areaLinearFt(area: Pick<MeasuredArea, "kind" | "geometry" | "linearFt">): number {
  if (typeof area.linearFt === "number" && Number.isFinite(area.linearFt) && area.linearFt > 0) return Math.round(area.linearFt * 10) / 10;
  if (area.geometry.type === "geo") return geoPerimeterFt(area.geometry.points);
  if (area.geometry.type === "local") return area.kind === "stem_wall" ? localRunFt(area.geometry.points) : localPerimeterFt(area.geometry.points);
  return 0;
}

export function totalLinearFt(areas: Pick<MeasuredArea, "id" | "kind" | "geometry" | "linearFt">[], onlyIds?: string[] | null): number {
  const picked = onlyIds && onlyIds.length ? areas.filter((area) => onlyIds.includes(area.id)) : areas;
  const sum = picked.reduce((acc, area) => acc + areaLinearFt(area), 0);
  return Math.round(sum * 10) / 10;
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
  const heightFt = finite(Number(raw.heightFt)) && Number(raw.heightFt) > 0 ? Math.round(Number(raw.heightFt) * 10) / 10 : null;
  let linearFt = geometry.type === "none" ? Math.round((Number(raw.linearFt) || 0) * 10) / 10 : areaLinearFt({ kind, geometry });
  if (kind === "stem_wall" && geometry.type === "none" && !(linearFt > 0) && Number(raw.sqFt) > 0 && heightFt) {
    linearFt = Math.round((Number(raw.sqFt) / heightFt) * 10) / 10;
  }
  let sqFt = geometry.type === "none" ? roundSqFt(Number(raw.sqFt) || 0) : geometrySqFt(geometry);
  if (kind === "stem_wall") {
    if (!(linearFt > 0) && geometry.type === "local") linearFt = localRunFt(geometry.points);
    if (!(linearFt > 0)) return { ok: false, error: "A stem wall needs a length in linear feet." };
    sqFt = heightFt ? roundSqFt(linearFt * heightFt) : sqFt > 0 ? sqFt : 0;
  } else if (!(sqFt > 0)) {
    return { ok: false, error: "That area measures 0 sq ft. Add more corners." };
  }
  const cutouts = normalizeCutouts(raw.cutouts, geometry.type, fallbackId);
  if (!cutouts.ok) return cutouts;
  const grossSqFt = sqFt;
  const subtracted = cutoutSqFt(cutouts.cutouts);
  if (kind !== "stem_wall" && cutouts.cutouts.length) sqFt = netCoatableSqFt(grossSqFt, subtracted);
  if (sqFt > MAX_AREA_SQFT) return { ok: false, error: "That area is too big to be one job area. Check the trace." };
  if (linearFt > 20000) return { ok: false, error: "That run is too long to be one job edge. Check the measurement." };
  const acc = raw.accuracy as Record<string, unknown> | null | undefined;
  const accuracy: MeasureAccuracy | null = acc && typeof acc.method === "string" ? { method: acc.method.slice(0, 40), ...(finite(acc.estErrorPct) ? { estErrorPct: Math.max(0, Math.min(100, acc.estErrorPct)) } : {}) } : null;
  const capturedWith = typeof raw.capturedWith === "string" && raw.capturedWith.trim() ? raw.capturedWith.trim().slice(0, 80) : null;
  return {
    ok: true,
    area: {
      id, label, kind, source, geometry, sqFt, linearFt, heightFt, accuracy, capturedWith,
      cutouts: cutouts.cutouts,
      grossSqFt,
      cutoutSqFt: subtracted,
      innerLinearFt: cutoutLinearFt(cutouts.cutouts),
    },
  };
}

function normalizeCutouts(input: unknown, outerType: MeasureGeometry["type"], fallbackId: () => string): { ok: true; cutouts: MeasureCutout[] } | { ok: false; error: string } {
  if (input == null) return { ok: true, cutouts: [] };
  if (!Array.isArray(input)) return { ok: false, error: "Cutouts must be a list." };
  if (input.length > MAX_CUTOUTS) return { ok: false, error: `Up to ${MAX_CUTOUTS} cutouts per area.` };
  const cutouts: MeasureCutout[] = [];
  for (const [index, item] of input.entries()) {
    if (!item || typeof item !== "object") return { ok: false, error: `Cutout ${index + 1} must be an object.` };
    const raw = item as Record<string, unknown>;
    const nested = normalizeArea({ source: outerType === "geo" ? "satellite" : outerType === "local" ? "ar" : "manual", kind: "other", label: raw.label ?? "Pool", geometry: raw.geometry, id: raw.id }, fallbackId);
    if (!nested.ok) return { ok: false, error: `Cutout ${index + 1}: ${nested.error}` };
    if (outerType !== "none" && nested.area.geometry.type !== outerType) return { ok: false, error: `Cutout ${index + 1} must use the same corner type as the outer area.` };
    cutouts.push({
      id: nested.area.id,
      label: typeof raw.label === "string" && raw.label.trim() ? raw.label.trim().slice(0, 40) : "Pool",
      geometry: nested.area.geometry,
    });
  }
  return { ok: true, cutouts };
}
