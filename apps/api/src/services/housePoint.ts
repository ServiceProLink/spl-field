/**
 * Where to point the house photo. Fix for "wrong home" (Dec 8, 2026): the photo used to geocode the address TEXT
 * with the keyless Census/Photon lookup. Census interpolates along the street's address range (often several lots
 * off, worst on waterfront streets with uneven lots) and the satellite crop was ~150 m wide with no marker, so
 * the picture centered on a neighbor's house. Now, in order:
 *   1. the estimate's confirmed satellite pin (someone put it on the roof),
 *   2. the rooftop point Google gave for the exact place the user picked (saved when the suggestion is picked),
 *   3. Google's rooftop point for the typed address (Places Text Search, address-level matches only),
 *   4. the old keyless lookup as a last resort.
 * Points are keyed by the normalized address, so editing the address always looks it up again.
 */
import { one, run, type DB } from "../db";
import { googleAddressPoint } from "./addressSuggest";
import { locateAddress, normalizeStreet } from "./locate";

export type HousePoint = { lat: number; lng: number; source: "pin" | "place" | "google" | "lookup"; exact: boolean };

/** "3128 Bay St., Pensacola, FL 32503" and "3128 bay street, pensacola fl" share a key (number + street + ZIP, else town). */
export function placeKey(address: string): string | null {
  const text = address.replace(/\s+/g, " ").trim();
  const first = text.split(",")[0] ?? "";
  const number = /^\s*(\d+[a-z]?)\b/i.exec(first)?.[1]?.toLowerCase();
  const street = normalizeStreet(first);
  if (!number || !street) return null;
  const zip = /\b(\d{5})(?:-\d{4})?\b(?![\s\S]*\b\d{5}\b)/.exec(text.slice(first.length))?.[1];
  const town = (text.split(",")[1] ?? "").toLowerCase().replace(/[^a-z ]/g, "").trim();
  if (!zip && !town) return null;
  return `place:${number} ${street}|${zip ?? town}`;
}

export function rememberPlacePoint(db: DB, address: string, lat: number, lng: number, now = new Date()): void {
  const key = placeKey(address);
  if (!key || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
  run(db, `INSERT OR REPLACE INTO geocodes (query, lat, lng, source, created_at) VALUES (?, ?, ?, 'google:place', ?)`, key, lat, lng, now.toISOString());
}

/** Google said this address is not a house. Remember that so Text Search is not billed again. */
export function rememberGoogleMiss(db: DB, address: string, now = new Date()): void {
  const key = placeKey(address);
  if (!key) return;
  if (one(db, `SELECT query FROM geocodes WHERE query = ?`, key)) return;
  run(db, `INSERT INTO geocodes (query, lat, lng, source, created_at) VALUES (?, 0, 0, 'google:none', ?)`, key, now.toISOString());
}

export async function resolveHousePoint(
  db: DB,
  input: { address: string; companyId: string; estimateId?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<HousePoint | null> {
  if (input.estimateId) {
    const pin = one<{ pin_lat: number | null; pin_lng: number | null; pin_status: string | null }>(db, `SELECT pin_lat, pin_lng, pin_status FROM estimates WHERE id = ? AND company_id = ?`, input.estimateId, input.companyId);
    if (pin?.pin_lat != null && pin.pin_lng != null && (pin.pin_status ?? "confirmed") !== "suggested") return { lat: pin.pin_lat, lng: pin.pin_lng, source: "pin", exact: true };
  }
  const key = placeKey(input.address);
  if (key) {
    const saved = one<{ lat: number; lng: number; source: string }>(db, `SELECT lat, lng, source FROM geocodes WHERE query = ?`, key);
    if (saved && saved.source !== "google:none") return { lat: saved.lat, lng: saved.lng, source: "place", exact: true };
    if (!saved) {
      const google = await googleAddressPoint(input.address, fetchImpl).catch(() => ({ status: "unavailable" as const }));
      if (google.status === "point") {
        rememberPlacePoint(db, input.address, google.lat, google.lng);
        return { lat: google.lat, lng: google.lng, source: "google", exact: true };
      }
      if (google.status === "miss") rememberGoogleMiss(db, input.address);
    }
  }
  const located = await locateAddress(db, input.address, fetchImpl);
  if (!located.found) return null;
  return { lat: located.lat, lng: located.lng, source: "lookup", exact: located.confidence === "high" };
}
