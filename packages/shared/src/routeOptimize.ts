/**
 * Geographic stop ordering for SPL Field dispatch.
 * Works without a paid routing API: Haversine distance, nearest-neighbor seed, then 2-opt.
 * Drive miles are straight-line × 1.3; drive minutes assume 28 mph local roads.
 */

export type RoutePoint = { lat: number; lng: number };

const EARTH_MILES = 3958.8;
const DRIVE_FACTOR = 1.3;
const AVG_MPH = 28;

function rad(value: number): number {
  return (value * Math.PI) / 180;
}

/** Straight-line miles between two points. */
export function haversineMiles(a: RoutePoint, b: RoutePoint): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return EARTH_MILES * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Rough driving miles: straight line × 1.3. */
export function driveMilesBetween(a: RoutePoint, b: RoutePoint): number {
  return Math.round(haversineMiles(a, b) * DRIVE_FACTOR * 10) / 10;
}

export function driveMinutesForMiles(miles: number): number {
  if (miles <= 0) return 0;
  return Math.max(1, Math.round((miles / AVG_MPH) * 60));
}

function pathMiles<T extends RoutePoint>(stops: T[], start?: RoutePoint | null): number {
  let total = 0;
  let prev: RoutePoint | null = start ?? null;
  for (const stop of stops) {
    if (prev) total += haversineMiles(prev, stop);
    prev = stop;
  }
  return total;
}

/** Greedy nearest-neighbor tour. Starts at `start` when given, otherwise at the first stop. */
export function nearestNeighborOrder<T extends RoutePoint>(stops: T[], start?: RoutePoint | null): T[] {
  if (stops.length <= 1) return [...stops];
  const remaining = [...stops];
  const ordered: T[] = [];
  let current: RoutePoint = start ?? remaining[0]!;
  if (!start) {
    ordered.push(remaining.shift()!);
    current = ordered[0]!;
  }
  while (remaining.length) {
    let best = 0;
    let bestMiles = Number.POSITIVE_INFINITY;
    for (let i = 0; i < remaining.length; i += 1) {
      const miles = haversineMiles(current, remaining[i]!);
      if (miles < bestMiles) {
        bestMiles = miles;
        best = i;
      }
    }
    const next = remaining.splice(best, 1)[0]!;
    ordered.push(next);
    current = next;
  }
  return ordered;
}

/** 2-opt improvement. Reverses a segment when that shortens the path. */
export function twoOptOrder<T extends RoutePoint>(stops: T[], start?: RoutePoint | null): T[] {
  if (stops.length < 3) return [...stops];
  let best = [...stops];
  let improved = true;
  let guard = 0;
  while (improved && guard < 80) {
    improved = false;
    guard += 1;
    for (let i = 0; i < best.length - 1; i += 1) {
      for (let k = i + 1; k < best.length; k += 1) {
        const next = [...best.slice(0, i), ...best.slice(i, k + 1).reverse(), ...best.slice(k + 1)];
        if (pathMiles(next, start) + 1e-9 < pathMiles(best, start)) {
          best = next;
          improved = true;
        }
      }
    }
  }
  return best;
}

/** Nearest-neighbor seed, then 2-opt. */
export function optimizeStopOrder<T extends RoutePoint>(stops: T[], start?: RoutePoint | null): T[] {
  return twoOptOrder(nearestNeighborOrder(stops, start), start);
}

export function routeTotals(stops: RoutePoint[], start?: RoutePoint | null): { miles: number; minutes: number } {
  let miles = 0;
  let prev: RoutePoint | null = start ?? null;
  for (const stop of stops) {
    if (prev) miles += driveMilesBetween(prev, stop);
    prev = stop;
  }
  miles = Math.round(miles * 10) / 10;
  return { miles, minutes: driveMinutesForMiles(miles) };
}
