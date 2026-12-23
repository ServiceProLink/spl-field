/**
 * Esri World Imagery proxy. Browser and phone apps never talk to Esri directly, so an ArcGIS
 * token stays on the server. Keyless Esri is allowed in demo, tests, and local development.
 * Production without ESRI_API_KEY (or ARCGIS_TOKEN) hides satellite measuring.
 */

const IMAGERY = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile";
const LABELS = "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile";
const TIMEOUT_MS = 8000;

export function esriApiKey(): string {
  return (process.env.ESRI_API_KEY || process.env.ARCGIS_TOKEN || "").trim();
}

export function keylessEsriAllowed(): boolean {
  if (process.env.DEMO_MODE === "1") return true;
  if (process.env.NODE_ENV === "production") return false;
  return true;
}

export function esriImageryAllowed(): boolean {
  return Boolean(esriApiKey()) || keylessEsriAllowed();
}

export type EsriLayer = "imagery" | "labels";

function tileUrl(layer: EsriLayer, z: number, y: number, x: number): string {
  const base = layer === "labels" ? LABELS : IMAGERY;
  const key = esriApiKey();
  const token = key ? `?token=${encodeURIComponent(key)}` : "";
  return `${base}/${z}/${y}/${x}${token}`;
}

export function parseTileCoord(value: string, max: number): number | null {
  if (!/^\d{1,8}$/.test(value)) return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > max) return null;
  return n;
}

export async function fetchEsriTile(layer: EsriLayer, z: number, y: number, x: number, fetchImpl: typeof fetch = fetch): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!esriImageryAllowed()) return null;
  if (z < 0 || z > 21) return null;
  const max = 2 ** z;
  if (x >= max || y >= max) return null;
  try {
    const response = await fetchImpl(tileUrl(layer, z, y, x), {
      headers: { "user-agent": "SPL-Field/1.0 (satellite measure)" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const contentType = response.headers.get("content-type") || "image/jpeg";
    if (!/^image\//i.test(contentType) && contentType !== "application/octet-stream") return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 32 || bytes.length > 2_000_000) return null;
    return { bytes, contentType: contentType.startsWith("image/") ? contentType : "image/jpeg" };
  } catch {
    return null;
  }
}

/** Server-side Esri export URL for house photos. Token stays on the query the API sends, never the browser. */
export function esriExportUrl(bbox: string): string {
  const key = esriApiKey();
  const token = key ? `&token=${encodeURIComponent(key)}` : "";
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox=${bbox}&bboxSR=4326&imageSR=3857&size=640,400&format=jpg&f=image${token}`;
}
