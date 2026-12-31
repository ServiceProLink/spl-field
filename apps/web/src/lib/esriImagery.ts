import { mapTileTemplate } from "@serviceprolink/shared";
import { API_URL } from "@/lib/api";
import { mediaUrls } from "@/lib/media";

export const ESRI_ATTRIBUTION = "Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community";

/** Leaflet / img URLs that stay on the SPL Field API. The ArcGIS token never reaches the browser. */
export async function esriTileUrl(layer: "tile" | "labels" = "tile"): Promise<string> {
  const signed = await mediaUrls.get("/maps/esri");
  return mapTileTemplate(API_URL, signed, layer);
}
