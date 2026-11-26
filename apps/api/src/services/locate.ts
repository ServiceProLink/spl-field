import { one, run, type DB } from "../db";
import { expandStreetWords } from "./addressSuggest";
import { offlinePlace } from "./places";

export type Located =
  | { found: true; lat: number; lng: number; precision: "address" | "street" | "zip" | "town"; source: "census" | "photon" | "offline" | "cache" }
  | { found: false; reason: "empty" | "not_found" };

const TIMEOUT_MS = 3500;

function networkAllowed(): boolean {
  return process.env.NODE_ENV !== "test" && process.env.ADDRESS_AUTOCOMPLETE !== "offline" && process.env.GEOCODER !== "offline";
}

async function census(query: string, fetchImpl: typeof fetch): Promise<{ lat: number; lng: number } | null> {
  const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(query)}&benchmark=Public_AR_Current&format=json`;
  const response = await fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) return null;
  const body = (await response.json()) as { result?: { addressMatches?: { coordinates?: { x?: number; y?: number } }[] } };
  const point = body.result?.addressMatches?.[0]?.coordinates;
  return point && Number.isFinite(point.x) && Number.isFinite(point.y) ? { lat: Number(point.y), lng: Number(point.x) } : null;
}

async function photon(query: string, fetchImpl: typeof fetch): Promise<{ lat: number; lng: number; precision: "address" | "street" } | null> {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(expandStreetWords(query))}&limit=5&lang=en&lat=30.36&lon=-87.16`;
  const response = await fetchImpl(url, { headers: { accept: "application/json", "user-agent": "ServiceProLink/1.0 (estimate map)" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) return null;
  const body = (await response.json()) as { features?: { geometry?: { coordinates?: [number, number] }; properties?: { type?: string; countrycode?: string } }[] };
  const usable = (body.features ?? []).filter((feature) => (feature.properties?.countrycode ?? "US").toUpperCase() === "US" && Array.isArray(feature.geometry?.coordinates));
  const pick = usable.find((feature) => feature.properties?.type === "house") ?? usable.find((feature) => feature.properties?.type === "street");
  if (!pick?.geometry?.coordinates) return null;
  const [lng, lat] = pick.geometry.coordinates;
  return { lat, lng, precision: pick.properties?.type === "house" ? "address" : "street" };
}

/**
 * Where an address is, for the record maps (estimate, job, customer). No API key: US Census for
 * exact addresses, then Photon (OpenStreetMap), then the offline town/ZIP table as an approximate
 * pin. Network hits are cached in the geocodes table so each address is looked up once.
 */
export async function locateAddress(db: DB, query: string, fetchImpl: typeof fetch = fetch, options: { network?: boolean; now?: Date } = {}): Promise<Located> {
  const clean = query.replace(/\s+/g, " ").trim();
  if (!clean || clean.replace(/[,\s]/g, "").length < 3) return { found: false, reason: "empty" };
  const key = `locate:${clean.toLowerCase()}`;
  const cached = one<{ lat: number; lng: number; source: string }>(db, `SELECT lat, lng, source FROM geocodes WHERE query = ?`, key);
  if (cached) {
    const precision = cached.source.split(":")[1] as "address" | "street" | undefined;
    return { found: true, lat: cached.lat, lng: cached.lng, precision: precision ?? "address", source: "cache" };
  }
  const place = offlinePlace(clean);
  // A street name can exist in many towns; if we know the town or ZIP, ignore hits far away from it.
  const near = (point: { lat: number; lng: number }) => !place || kmBetween(point, place) <= 60;
  if (options.network ?? networkAllowed()) {
    let hit: { lat: number; lng: number; precision: "address" | "street"; source: "census" | "photon" } | null = null;
    try {
      const exact = await census(clean, fetchImpl);
      if (exact && near(exact)) hit = { ...exact, precision: "address", source: "census" };
    } catch { /* try the next one */ }
    if (!hit) {
      try {
        const guess = await photon(clean, fetchImpl);
        // Without a known town or ZIP, only trust Photon for a numbered house match, not a look-alike street elsewhere.
        const trusted = guess && near(guess) && (place || (guess.precision === "address" && /^\d+\s/.test(clean)));
        if (guess && trusted) hit = { ...guess, source: "photon" };
      } catch { /* fall back to the offline table */ }
    }
    if (hit) {
      run(db, `INSERT OR REPLACE INTO geocodes (query, lat, lng, source, created_at) VALUES (?, ?, ?, ?, ?)`, key, hit.lat, hit.lng, `${hit.source}:${hit.precision}`, (options.now ?? new Date()).toISOString());
      return { found: true, lat: hit.lat, lng: hit.lng, precision: hit.precision, source: hit.source };
    }
  }
  if (place) return { found: true, lat: place.lat, lng: place.lng, precision: place.precision === "zip" ? "zip" : "town", source: "offline" };
  return { found: false, reason: "not_found" };
}

function kmBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
