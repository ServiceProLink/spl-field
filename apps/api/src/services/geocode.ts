import { one, run, type DB } from "../db";
import { offlinePlace } from "./places";

const GULF_BREEZE = { lat: 30.357, lng: -87.164 };

export type Geocode = { lat: number; lng: number; source: "cache" | "nominatim" | "offline" | "fallback" };

/** Demo and tests never call an outside geocoder: they use the offline town/ZIP table. */
export function offlineGeocoding(): boolean {
  if (process.env.GEOCODER === "nominatim") return false;
  return process.env.DEMO_MODE === "1" || process.env.NODE_ENV === "test" || process.env.GEOCODER === "offline";
}

function fallback(query: string): { lat: number; lng: number } {
  let hash = 0;
  for (const char of query) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return {
    lat: GULF_BREEZE.lat + ((hash % 200) - 100) / 4000,
    lng: GULF_BREEZE.lng + (((hash >>> 8) % 200) - 100) / 4000,
  };
}

/**
 * Cache-first geocode. Nominatim is the free lookup. A miss or a network failure
 * stores a stable Gulf Breeze offset so sample addresses still pin on the map.
 */
export async function geocodeAddress(db: DB, query: string, fetchImpl: typeof fetch = fetch, now = new Date()): Promise<Geocode> {
  const key = query.trim().toLowerCase();
  if (!key) return { ...GULF_BREEZE, source: "fallback" };
  const cached = one<{ lat: number; lng: number }>(db, `SELECT lat, lng FROM geocodes WHERE query = ?`, key);
  if (cached) return { lat: cached.lat, lng: cached.lng, source: "cache" };
  let lat = 0;
  let lng = 0;
  let source: Geocode["source"] = "fallback";
  const offline = offlinePlace(query);
  if (offlineGeocoding()) {
    const point = offline ?? fallback(key);
    run(db, `INSERT INTO geocodes (query, lat, lng, source, created_at) VALUES (?, ?, ?, ?, ?)`, key, point.lat, point.lng, offline ? "offline" : "fallback", now.toISOString());
    return { lat: point.lat, lng: point.lng, source: offline ? "offline" : "fallback" };
  }
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query)}`;
    const response = await fetchImpl(url, { headers: { "user-agent": "ServiceProLink/0.1 (office map)", accept: "application/json" } });
    if (response.ok) {
      const rows = (await response.json()) as { lat?: string; lon?: string }[];
      if (rows[0]?.lat && rows[0]?.lon) {
        lat = Number(rows[0].lat);
        lng = Number(rows[0].lon);
        source = "nominatim";
      }
    }
  } catch {
    source = "fallback";
  }
  if (source !== "nominatim" || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    const point = offline ?? fallback(key);
    lat = point.lat;
    lng = point.lng;
    source = offline ? "offline" : "fallback";
  }
  run(db, `INSERT INTO geocodes (query, lat, lng, source, created_at) VALUES (?, ?, ?, ?, ?)`, key, lat, lng, source, now.toISOString());
  return { lat, lng, source };
}
