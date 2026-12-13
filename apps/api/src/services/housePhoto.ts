/**
 * Photo of the house at an address, for the customer / job / estimate screens.
 *
 * Preferred: Google Street View Static API, using GOOGLE_STREET_VIEW_API_KEY,
 * GOOGLE_MAPS_API_KEY, or the existing GOOGLE_PLACES_API_KEY. Street View is a
 * separate Google API from Places. The free metadata call always runs before
 * the paid static image. If it is not enabled, Google answers REQUEST_DENIED
 * and we fall back.
 *
 * Fallback: Esri World Imagery (satellite), the same keyless tiles the satellite
 * measure screen already uses.
 *
 * A resolved image (or the decision that Street View has no photo) is stored
 * per address and point, so Google is asked at most once for that property.
 * A satellite picture saved before a key existed can still be upgraded once.
 *
 * STREET_VIEW_ENABLED=off skips Street View entirely. Default is auto: try it
 * when a key is present, and remember a denial for the life of the process so
 * we don't keep calling an API that isn't turned on.
 */
import { one, run, type DB } from "../db";
import { placeKey } from "./housePoint";

export type HousePhotoSource = "streetview" | "satellite";

export type HousePhoto = {
  source: HousePhotoSource;
  contentType: string;
  bytes: Buffer;
  attribution: string;
};

const TIMEOUT_MS = 8000;
let streetViewDenied = false;

export function resetStreetViewDenial(): void {
  streetViewDenied = false;
}

function streetViewKey(): string {
  return (
    process.env.GOOGLE_STREET_VIEW_API_KEY?.trim() ||
    process.env.GOOGLE_MAPS_API_KEY?.trim() ||
    process.env.GOOGLE_PLACES_API_KEY?.trim() ||
    ""
  );
}

function streetViewWanted(): boolean {
  const flag = (process.env.STREET_VIEW_ENABLED || "auto").trim().toLowerCase();
  if (flag === "0" || flag === "off" || flag === "false" || flag === "no") return false;
  if (streetViewDenied) return false;
  return Boolean(streetViewKey());
}

function isJpeg(bytes: Buffer): boolean {
  return bytes.length > 100 && bytes[0] === 0xff && bytes[1] === 0xd8;
}

function isPng(bytes: Buffer): boolean {
  return bytes.length > 100 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
}

async function readImage(response: Response): Promise<{ contentType: string; bytes: Buffer } | null> {
  if (!response.ok) return null;
  const contentType = (response.headers.get("content-type") || "").split(";")[0]!.trim().toLowerCase();
  const bytes = Buffer.from(await response.arrayBuffer());
  if (isJpeg(bytes)) return { contentType: "image/jpeg", bytes };
  if (isPng(bytes)) return { contentType: "image/png", bytes };
  if (contentType.startsWith("image/") && bytes.length > 100) return { contentType, bytes };
  return null;
}

type StreetAttempt = { photo: HousePhoto | null; decided: boolean };

async function tryStreetView(lat: number, lng: number, fetchImpl: typeof fetch): Promise<StreetAttempt> {
  if (!streetViewWanted()) return { photo: null, decided: false };
  const key = streetViewKey();
  const location = `${lat},${lng}`;
  // Metadata is free. The static image (the paid call) runs only after status OK.
  const metaUrl = `https://maps.googleapis.com/maps/api/streetview/metadata?location=${encodeURIComponent(location)}&source=outdoor&key=${encodeURIComponent(key)}`;
  let status = "";
  let pano: { lat: number; lng: number } | null = null;
  try {
    const meta = await fetchImpl(metaUrl, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = (await meta.json().catch(() => ({}))) as { status?: string; location?: { lat?: number; lng?: number } };
    status = String(body.status || "");
    if (Number.isFinite(body.location?.lat) && Number.isFinite(body.location?.lng)) pano = { lat: Number(body.location!.lat), lng: Number(body.location!.lng) };
  } catch {
    return { photo: null, decided: false };
  }
  if (status === "REQUEST_DENIED" || status === "OVER_QUERY_LIMIT") {
    streetViewDenied = true;
    return { photo: null, decided: false };
  }
  if (status !== "OK") return { photo: null, decided: true };
  // Face the house: heading from the camera (the nearest outdoor panorama, out on the street) toward the house point.
  const heading = pano ? Math.round(bearing(pano, { lat, lng })) : null;
  const imageUrl = `https://maps.googleapis.com/maps/api/streetview?size=640x400&location=${encodeURIComponent(location)}&fov=70&pitch=5${heading === null ? "" : `&heading=${heading}`}&source=outdoor&key=${encodeURIComponent(key)}`;
  try {
    const image = await fetchImpl(imageUrl, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const parsed = await readImage(image);
    if (!parsed) return { photo: null, decided: true };
    return { photo: { source: "streetview", contentType: parsed.contentType, bytes: parsed.bytes, attribution: "© Google" }, decided: true };
  } catch {
    return { photo: null, decided: true };
  }
}

/** Compass bearing in degrees from a to b. */
export function bearing(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const y = Math.sin((b.lng - a.lng) * rad) * Math.cos(b.lat * rad);
  const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lng - a.lng) * rad);
  return ((Math.atan2(y, x) / rad) + 360) % 360;
}

/**
 * Satellite box centered on the house, about map zoom 20 (≈ 107 m × 67 m at 640×400), so the lot fills the frame.
 * The app draws the marker at the center. Esri refuses (HTTP 500) boxes finer than its imagery, so callers retry wider.
 */
export function satelliteBox(lat: number, lng: number, dLat = 0.0003): string {
  const dLng = (dLat * 640) / 400 / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const f = (value: number) => value.toFixed(6);
  return `${f(lng - dLng)},${f(lat - dLat)},${f(lng + dLng)},${f(lat + dLat)}`;
}

async function satellite(lat: number, lng: number, fetchImpl: typeof fetch): Promise<HousePhoto | null> {
  for (const dLat of [0.0003, 0.0006]) {
    const url =
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export" +
      `?bbox=${satelliteBox(lat, lng, dLat)}&bboxSR=4326&imageSR=3857&size=640,400&format=jpg&f=image`;
    try {
      const response = await fetchImpl(url, {
        headers: { "user-agent": "ServiceProLink/1.0 (house photo)" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const parsed = await readImage(response);
      if (parsed) return { source: "satellite", contentType: parsed.contentType, bytes: parsed.bytes, attribution: "Satellite imagery © Esri" };
    } catch {
      // try the wider box
    }
  }
  return null;
}

/** Street View when Google allows it, otherwise a satellite crop of the same point. Metadata always precedes the static image. */
export async function housePhotoAt(lat: number, lng: number, fetchImpl: typeof fetch = fetch): Promise<HousePhoto | null> {
  const street = await tryStreetView(lat, lng, fetchImpl);
  if (street.photo) return street.photo;
  return satellite(lat, lng, fetchImpl);
}

type CachedRow = { google_checked: number; source: string | null; content_type: string | null; image_base64: string | null; attribution: string | null };

/** Same house, same point: one cache row. A moved pin is a different picture. */
export function housePhotoCacheKey(address: string, lat: number, lng: number): string {
  const place = placeKey(address) ?? address.replace(/\s+/g, " ").trim().toLowerCase();
  return `${place}|${lat.toFixed(5)},${lng.toFixed(5)}`;
}

function photoFromRow(row: CachedRow): HousePhoto | null {
  if (!row.image_base64 || !row.content_type || (row.source !== "streetview" && row.source !== "satellite")) return null;
  return { source: row.source, contentType: row.content_type, bytes: Buffer.from(row.image_base64, "base64"), attribution: row.attribution || "" };
}

function saveHousePhoto(db: DB, key: string, photo: HousePhoto | null, googleChecked: boolean, now = new Date()): void {
  run(
    db,
    `INSERT OR REPLACE INTO house_photo_cache (cache_key, google_checked, source, content_type, image_base64, attribution, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    key,
    googleChecked ? 1 : 0,
    photo?.source ?? "none",
    photo?.contentType ?? null,
    photo ? photo.bytes.toString("base64") : null,
    photo?.attribution ?? null,
    now.toISOString(),
  );
}

/**
 * The stored picture for this property, or a fresh one. Google Street View metadata (then the static
 * image, only when metadata says a photo exists) runs at most once per address and point.
 */
export async function cachedHousePhoto(db: DB, address: string, lat: number, lng: number, fetchImpl: typeof fetch = fetch): Promise<HousePhoto | null> {
  const key = housePhotoCacheKey(address, lat, lng);
  const row = one<CachedRow>(db, `SELECT google_checked, source, content_type, image_base64, attribution FROM house_photo_cache WHERE cache_key = ?`, key);
  const want = streetViewWanted();
  const saved = row ? photoFromRow(row) : null;
  if (row && (row.google_checked || !want)) return saved;
  if (saved && want && row && !row.google_checked) {
    const street = await tryStreetView(lat, lng, fetchImpl);
    if (street.photo) {
      saveHousePhoto(db, key, street.photo, true);
      return street.photo;
    }
    if (street.decided) saveHousePhoto(db, key, saved, true);
    return saved;
  }
  const street = await tryStreetView(lat, lng, fetchImpl);
  if (street.photo) {
    saveHousePhoto(db, key, street.photo, true);
    return street.photo;
  }
  const sky = await satellite(lat, lng, fetchImpl);
  if (street.decided || sky) saveHousePhoto(db, key, sky, street.decided);
  return sky;
}
