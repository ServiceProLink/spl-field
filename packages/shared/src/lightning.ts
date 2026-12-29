/**
 * Lightning & Storm Safety math shared by the API, tests, web, and phone.
 * Distances are statute miles. The default 10-mile radius and 30-minute all-clear
 * follow the NWS/NOAA "30-30" rule. GLM is supplemental and incomplete.
 */

export const DEFAULT_LIGHTNING_RADIUS_MILES = 10;
export const DEFAULT_ALL_CLEAR_MINUTES = 30;
export const MIN_LIGHTNING_RADIUS_MILES = 1;
export const MAX_LIGHTNING_RADIUS_MILES = 50;
export const MIN_ALL_CLEAR_MINUTES = 10;
export const MAX_ALL_CLEAR_MINUTES = 60;

export const LIGHTNING_DISCLAIMER =
  'Supplemental alerts only. NOAA GOES GLM lightning has about 8–14 km resolution and can miss strikes. Crews follow: "When thunder roars, go indoors." This feature does not guarantee detection.';

export const LIGHTNING_SAFETY_LINE = "When thunder roars, go indoors.";

export type StormStatus = "clear" | "watch" | "stop_work";

export type LightningFlash = {
  id?: string;
  lat: number;
  lng: number;
  observedAt: string;
  energy?: number | null;
  source?: string;
};

export type NwsStormAlert = {
  id: string;
  event: string;
  headline: string | null;
  onset: string | null;
  ends: string | null;
  polygons: number[][][];
};

export type JobStormInput = {
  now: Date;
  job: { lat: number; lng: number };
  radiusMiles: number;
  allClearMinutes: number;
  flashes: LightningFlash[];
  nwsAlerts: NwsStormAlert[];
};

export type JobStormResult = {
  status: StormStatus;
  lastStrikeAt: string | null;
  allClearAt: string | null;
  countdownSeconds: number | null;
  nearestStrikeMiles: number | null;
  nearestWatchStrikeMiles: number | null;
  watchReasons: string[];
  radiusMiles: number;
  watchRadiusMiles: number;
  allClearMinutes: number;
};

const EARTH_MILES = 3958.7613;
const WATCH_EVENTS = new Set(["Severe Thunderstorm Warning", "Special Weather Statement"]);

export function milesBetween(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_MILES * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Wider ring used for Watch: twice the stop-work radius, at least 10 miles beyond it. */
export function watchRadiusMiles(radiusMiles: number): number {
  return Math.max(radiusMiles * 2, radiusMiles + 10);
}

export function clampRadiusMiles(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LIGHTNING_RADIUS_MILES;
  return Math.min(MAX_LIGHTNING_RADIUS_MILES, Math.max(MIN_LIGHTNING_RADIUS_MILES, Math.round(value * 10) / 10));
}

export function clampAllClearMinutes(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ALL_CLEAR_MINUTES;
  return Math.min(MAX_ALL_CLEAR_MINUTES, Math.max(MIN_ALL_CLEAR_MINUTES, Math.round(value)));
}

export function stormStatusLabel(status: StormStatus): string {
  if (status === "stop_work") return "Stop Work";
  if (status === "watch") return "Watch";
  return "Clear";
}

export function formatCountdown(seconds: number | null | undefined): string | null {
  if (seconds == null || seconds <= 0) return null;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins <= 0) return `${secs}s`;
  return `${mins} min`;
}

function pointInRing(lat: number, lng: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]?.[0] ?? 0;
    const yi = ring[i]?.[1] ?? 0;
    const xj = ring[j]?.[0] ?? 0;
    const yj = ring[j]?.[1] ?? 0;
    const intersect = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + Number.EPSILON) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInPolygons(lat: number, lng: number, polygons: number[][][]): boolean {
  return polygons.some((ring) => ring.length >= 3 && pointInRing(lat, lng, ring));
}

function nearestPolygonMiles(lat: number, lng: number, polygons: number[][][]): number | null {
  if (!polygons.length) return null;
  if (pointInPolygons(lat, lng, polygons)) return 0;
  let best = Infinity;
  for (const ring of polygons) {
    for (const point of ring) {
      const plat = point[1];
      const plng = point[0];
      if (!Number.isFinite(plat) || !Number.isFinite(plng)) continue;
      best = Math.min(best, milesBetween(lat, lng, plat, plng));
    }
  }
  return Number.isFinite(best) ? best : null;
}

function nwsActive(alert: NwsStormAlert, now: Date): boolean {
  if (!WATCH_EVENTS.has(alert.event)) return false;
  const t = now.getTime();
  if (alert.onset && Date.parse(alert.onset) > t) return false;
  if (alert.ends && Date.parse(alert.ends) <= t) return false;
  return true;
}

/**
 * Stop Work when a strike is inside the radius and the all-clear countdown has not finished.
 * Every newer strike inside the radius resets the countdown from that strike's time.
 * Watch when a strike or a Severe Thunderstorm Warning / Special Weather Statement is inside the wider ring.
 */
export function evaluateJobStormStatus(input: JobStormInput): JobStormResult {
  const radiusMiles = clampRadiusMiles(input.radiusMiles);
  const allClearMinutes = clampAllClearMinutes(input.allClearMinutes);
  const watchMiles = watchRadiusMiles(radiusMiles);
  const nowMs = input.now.getTime();
  const windowMs = allClearMinutes * 60_000;

  let lastStrikeAt: string | null = null;
  let lastStrikeMs = 0;
  let nearestStrikeMiles: number | null = null;
  let nearestWatchStrikeMiles: number | null = null;

  for (const flash of input.flashes) {
    if (!Number.isFinite(flash.lat) || !Number.isFinite(flash.lng)) continue;
    const observed = Date.parse(flash.observedAt);
    if (!Number.isFinite(observed) || observed > nowMs + 60_000) continue;
    const miles = milesBetween(input.job.lat, input.job.lng, flash.lat, flash.lng);
    if (observed >= nowMs - windowMs && (nearestStrikeMiles == null || miles < nearestStrikeMiles)) nearestStrikeMiles = miles;
    if (miles <= watchMiles && observed >= nowMs - windowMs && (nearestWatchStrikeMiles == null || miles < nearestWatchStrikeMiles)) nearestWatchStrikeMiles = miles;
    if (miles <= radiusMiles && observed >= nowMs - windowMs && observed >= lastStrikeMs) {
      lastStrikeMs = observed;
      lastStrikeAt = new Date(observed).toISOString();
    }
  }

  const allClearAt = lastStrikeAt ? new Date(lastStrikeMs + windowMs).toISOString() : null;
  const countdownSeconds = allClearAt ? Math.max(0, Math.ceil((Date.parse(allClearAt) - nowMs) / 1000)) : null;
  const inStopWork = Boolean(lastStrikeAt && countdownSeconds && countdownSeconds > 0);

  const watchReasons: string[] = [];
  if (!inStopWork && nearestWatchStrikeMiles != null && nearestWatchStrikeMiles <= watchMiles) {
    watchReasons.push(`Lightning ${nearestWatchStrikeMiles.toFixed(1)} mi away`);
  }
  for (const alert of input.nwsAlerts) {
    if (!nwsActive(alert, input.now)) continue;
    const miles = nearestPolygonMiles(input.job.lat, input.job.lng, alert.polygons);
    if (miles != null && miles <= watchMiles) {
      watchReasons.push(alert.headline || alert.event);
    }
  }

  const status: StormStatus = inStopWork ? "stop_work" : watchReasons.length ? "watch" : "clear";
  return {
    status,
    lastStrikeAt: inStopWork ? lastStrikeAt : lastStrikeAt,
    allClearAt: inStopWork ? allClearAt : null,
    countdownSeconds: inStopWork ? countdownSeconds : null,
    nearestStrikeMiles,
    nearestWatchStrikeMiles,
    watchReasons,
    radiusMiles,
    watchRadiusMiles: watchMiles,
    allClearMinutes,
  };
}
