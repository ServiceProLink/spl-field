import { API_URL, getToken } from "@/lib/api";

export const ESRI_ATTRIBUTION = "Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community";

/** Leaflet / img URLs that stay on the SPL Field API. The ArcGIS token never reaches the browser. */
export function esriTileUrl(layer: "tile" | "labels" = "tile"): string {
  const token = getToken();
  const q = token ? `?access_token=${encodeURIComponent(token)}` : "";
  return `${API_URL}/maps/esri/${layer}/{z}/{y}/{x}${q}`;
}
