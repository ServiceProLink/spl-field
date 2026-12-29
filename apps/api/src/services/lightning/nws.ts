import type { NwsStormAlert } from "@serviceprolink/shared";

const USER_AGENT = "SPL Field (https://serviceprolink.io, admin@serviceprolink.io)";
const EVENTS = ["Severe Thunderstorm Warning", "Special Weather Statement"];

type GeoJson = {
  type?: string;
  coordinates?: unknown;
};

function ringsFromGeometry(geometry: GeoJson | null | undefined): number[][][] {
  if (!geometry?.coordinates) return [];
  if (geometry.type === "Polygon" && Array.isArray(geometry.coordinates)) {
    return (geometry.coordinates as number[][][]).filter((ring) => Array.isArray(ring) && ring.length >= 3);
  }
  if (geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates)) {
    return (geometry.coordinates as number[][][][]).flatMap((polygon) => polygon.filter((ring) => Array.isArray(ring) && ring.length >= 3));
  }
  return [];
}

export async function fetchNwsStormAlerts(fetchImpl: typeof fetch = fetch): Promise<NwsStormAlert[]> {
  const alerts: NwsStormAlert[] = [];
  for (const event of EVENTS) {
    const url = `https://api.weather.gov/alerts/active?status=actual&message_type=alert&event=${encodeURIComponent(event)}`;
    const response = await fetchImpl(url, {
      headers: { accept: "application/geo+json", "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) continue;
    const body = (await response.json()) as { features?: { id?: string; properties?: Record<string, unknown>; geometry?: GeoJson | null }[] };
    for (const feature of body.features ?? []) {
      const props = feature.properties ?? {};
      const id = String(feature.id || props.id || props["@id"] || "");
      if (!id) continue;
      alerts.push({
        id,
        event: String(props.event || event),
        headline: props.headline ? String(props.headline) : null,
        onset: props.onset ? String(props.onset) : props.effective ? String(props.effective) : null,
        ends: props.ends ? String(props.ends) : props.expires ? String(props.expires) : null,
        polygons: ringsFromGeometry(feature.geometry ?? null),
      });
    }
  }
  return alerts;
}
