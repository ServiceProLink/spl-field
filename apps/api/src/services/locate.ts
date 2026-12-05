import { one, run, type DB } from "../db";
import { expandStreetWords } from "./addressSuggest";
import { offlinePlace } from "./places";

export type LocateConfidence = "high" | "medium" | "low";
export type Located =
  | {
      found: true;
      lat: number;
      lng: number;
      precision: "address" | "street" | "zip" | "town";
      source: "census" | "photon" | "offline" | "cache";
      /** high = a mapped house point on the typed street; medium = Census street-range estimate (can be a few houses off) or a street; low = town/ZIP guess. */
      confidence: LocateConfidence;
      /** True when the point is interpolated along a street's address range (Census), not a mapped building. */
      interpolated: boolean;
      /** Plain-words reason the pin may be off; shown on the satellite screen. Null when the match looks exact. */
      warning: string | null;
    }
  | { found: false; reason: "empty" | "not_found" };

const TIMEOUT_MS = 3500;
/** Census is the slower, more complete lookup: give it a real chance, then once more, before falling back. */
const CENSUS_TIMEOUTS_MS = [6000, 10000];

function networkAllowed(): boolean {
  return process.env.NODE_ENV !== "test" && process.env.ADDRESS_AUTOCOMPLETE !== "offline" && process.env.GEOCODER !== "offline";
}

const STREET_SUFFIX: Record<string, string> = {
  st: "street", str: "street", street: "street", rd: "road", road: "road", dr: "drive", drive: "drive", ave: "avenue", av: "avenue", avenue: "avenue",
  blvd: "boulevard", boulevard: "boulevard", ln: "lane", lane: "lane", ct: "court", court: "court", cir: "circle", circle: "circle",
  pkwy: "parkway", pky: "parkway", parkway: "parkway", hwy: "highway", highway: "highway", pl: "place", place: "place", ter: "terrace", terrace: "terrace",
  trl: "trail", trail: "trail", cv: "cove", cove: "cove", pt: "point", point: "point", way: "way", loop: "loop", bnd: "bend", bend: "bend",
  n: "north", north: "north", s: "south", south: "south", e: "east", east: "east", w: "west", west: "west",
};

/** "3128 Bay St." and "3128 Bay Street" both become "bay street" (house number and anything after the first comma dropped). */
export function normalizeStreet(raw: string): string {
  const firstPart = raw.split(",")[0] ?? "";
  return firstPart
    .toLowerCase()
    .replace(/^\s*\d+[a-z]?\s+/, "")
    .replace(/[.#]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => STREET_SUFFIX[word] ?? word)
    .join(" ")
    .replace(/^(?:apt|unit|ste|suite)\b.*$/, "")
    .trim();
}

/** True when the street Photon returned is the street the user typed (suffix spelling and case ignored). */
export function sameStreet(typed: string, found: string | null | undefined): boolean {
  if (!found) return false;
  const a = normalizeStreet(typed);
  // Photon house features carry the bare street name ("Birdseye Circle"), street features carry it as the name.
  const b = normalizeStreet(`1 ${found}`);
  if (!a || !b) return false;
  if (a === b) return true;
  // "Bay" typed without a suffix still matches "Bay Street"; both must start with the same name word(s).
  const aWords = a.split(" ");
  const bWords = b.split(" ");
  const shorter = aWords.length <= bWords.length ? aWords : bWords;
  const longer = aWords.length <= bWords.length ? bWords : aWords;
  const extra = longer.slice(shorter.length);
  return shorter.every((word, index) => word === longer[index]) && extra.every((word) => Object.values(STREET_SUFFIX).includes(word));
}

async function censusOnce(query: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<{ lat: number; lng: number } | null> {
  const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(query)}&benchmark=Public_AR_Current&format=json`;
  const response = await fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`census ${response.status}`);
  const body = (await response.json()) as { result?: { addressMatches?: { coordinates?: { x?: number; y?: number } }[] } };
  const point = body.result?.addressMatches?.[0]?.coordinates;
  return point && Number.isFinite(point.x) && Number.isFinite(point.y) ? { lat: Number(point.y), lng: Number(point.x) } : null;
}

/** One quick try, then a longer one if the first timed out or errored. A clean "no match" answer is not retried. */
async function census(query: string, fetchImpl: typeof fetch): Promise<{ lat: number; lng: number } | null> {
  let lastError: unknown = null;
  for (const timeoutMs of CENSUS_TIMEOUTS_MS) {
    try {
      return await censusOnce(query, fetchImpl, timeoutMs);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

type PhotonHit = { lat: number; lng: number; precision: "address" | "street"; streetMatched: boolean };

async function photon(query: string, fetchImpl: typeof fetch): Promise<PhotonHit | null> {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(expandStreetWords(query))}&limit=10&lang=en&lat=30.36&lon=-87.16`;
  const response = await fetchImpl(url, { headers: { accept: "application/json", "user-agent": "ServiceProLink/1.0 (estimate map)" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) return null;
  const body = (await response.json()) as { features?: { geometry?: { coordinates?: [number, number] }; properties?: { type?: string; countrycode?: string; street?: string; name?: string; housenumber?: string } }[] };
  const usable = (body.features ?? []).filter((feature) => (feature.properties?.countrycode ?? "US").toUpperCase() === "US" && Array.isArray(feature.geometry?.coordinates));
  const typedNumber = /^\s*(\d+[a-z]?)\s/i.exec(query)?.[1]?.toLowerCase();
  // A house only counts when it is on the street that was typed (and has the typed number): "3128 Bay St" must never
  // pin "3128 Birdseye Circle". A street feature only counts when its name is the typed street.
  const house = usable.find(
    (feature) => feature.properties?.type === "house" && sameStreet(query, feature.properties?.street) && (!typedNumber || String(feature.properties?.housenumber ?? "").toLowerCase() === typedNumber),
  );
  const street = usable.find((feature) => feature.properties?.type === "street" && sameStreet(query, feature.properties?.name ?? feature.properties?.street));
  const pick = house ?? street;
  if (!pick?.geometry?.coordinates) return null;
  const [lng, lat] = pick.geometry.coordinates;
  return { lat, lng, precision: house ? "address" : "street", streetMatched: true };
}

const WARNINGS = {
  census: "This spot is estimated from the street's address range, so it can be a few houses off. Check it against the roof and drag the pin if needed.",
  street: "We only found the street, not the exact house. Drag the pin onto the right roof before tracing.",
  area: "We could only place the town or ZIP code. Find the property, then drag the pin onto its roof before tracing.",
} as const;

/**
 * Where an address is, for the record maps (estimate, job, customer) and the satellite view. No API key.
 * Census (street-range estimate) and Photon/OpenStreetMap (mapped house points) are asked together; a Photon house on
 * the SAME street wins when it sits near the Census point, otherwise Census is used, then a same-street Photon street,
 * then the offline town/ZIP table. Only good matches are cached (a street-only or town guess is looked up again).
 */
export async function locateAddress(db: DB, query: string, fetchImpl: typeof fetch = fetch, options: { network?: boolean; now?: Date } = {}): Promise<Located> {
  const clean = query.replace(/\s+/g, " ").trim();
  if (!clean || clean.replace(/[,\s]/g, "").length < 3) return { found: false, reason: "empty" };
  const key = `locate:${clean.toLowerCase()}`;
  const cached = one<{ lat: number; lng: number; source: string }>(db, `SELECT lat, lng, source FROM geocodes WHERE query = ?`, key);
  if (cached) {
    const [from, precisionText] = cached.source.split(":");
    const precision = (precisionText as "address" | "street" | undefined) ?? "address";
    // Older rows (before the street-match check) were never verified; only ones saved as "photon:address" by the new code carry a verified house.
    const interpolated = from === "census";
    return {
      found: true, lat: cached.lat, lng: cached.lng, precision, source: "cache",
      confidence: precision === "address" && !interpolated ? "high" : "medium",
      interpolated,
      warning: interpolated ? WARNINGS.census : precision === "street" ? WARNINGS.street : null,
    };
  }
  const place = offlinePlace(clean);
  // A street name can exist in many towns; if we know the town or ZIP, ignore hits far away from it.
  const near = (point: { lat: number; lng: number }) => !place || kmBetween(point, place) <= 60;
  if (options.network ?? networkAllowed()) {
    const [censusResult, photonResult] = await Promise.allSettled([census(clean, fetchImpl), photon(clean, fetchImpl)]);
    const censusPoint = censusResult.status === "fulfilled" && censusResult.value && near(censusResult.value) ? censusResult.value : null;
    const photonHit = photonResult.status === "fulfilled" && photonResult.value && near(photonResult.value) && (place || (photonResult.value.precision === "address" && /^\d+\s/.test(clean))) ? photonResult.value : null;
    let hit: { lat: number; lng: number; precision: "address" | "street"; source: "census" | "photon"; interpolated: boolean } | null = null;
    if (photonHit?.precision === "address" && (!censusPoint || kmBetween(photonHit, censusPoint) <= 0.5)) {
      hit = { ...photonHit, source: "photon", interpolated: false };
    } else if (censusPoint) {
      hit = { ...censusPoint, precision: "address", source: "census", interpolated: true };
    } else if (photonHit) {
      hit = { ...photonHit, source: "photon", interpolated: false };
    }
    if (hit) {
      // Street-only matches are a guess at the block, not the house: show them, but don't remember them.
      if (hit.precision === "address") {
        run(db, `INSERT OR REPLACE INTO geocodes (query, lat, lng, source, created_at) VALUES (?, ?, ?, ?, ?)`, key, hit.lat, hit.lng, `${hit.source}:${hit.precision}`, (options.now ?? new Date()).toISOString());
      }
      return {
        found: true, lat: hit.lat, lng: hit.lng, precision: hit.precision, source: hit.source,
        confidence: hit.precision === "address" && !hit.interpolated ? "high" : "medium",
        interpolated: hit.interpolated,
        warning: hit.interpolated ? WARNINGS.census : hit.precision === "street" ? WARNINGS.street : null,
      };
    }
  }
  if (place) return { found: true, lat: place.lat, lng: place.lng, precision: place.precision === "zip" ? "zip" : "town", source: "offline", confidence: "low", interpolated: false, warning: WARNINGS.area };
  return { found: false, reason: "not_found" };
}

function kmBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
