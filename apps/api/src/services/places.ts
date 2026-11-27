/**
 * Offline geocoder for the Pensacola / Northwest Florida area (plus a few nearby out-of-area
 * towns). Town and ZIP centroids are approximate and public. No network and no API key: the demo
 * and tests never call a geocoding service. A street address gets a small, stable offset around its
 * ZIP or town so separate stops get separate map pins. Live use needs a real geocoder (see README).
 */

export type Place = { lat: number; lng: number; place: string; precision: "zip" | "town" };

const TOWNS: Record<string, [number, number]> = {
  "gulf breeze": [30.357, -87.164],
  "pensacola beach": [30.333, -87.142],
  pensacola: [30.421, -87.217],
  navarre: [30.401, -86.863],
  "navarre beach": [30.379, -86.861],
  midway: [30.405, -87.0],
  "tiger point": [30.378, -87.085],
  pace: [30.599, -87.161],
  milton: [30.632, -87.04],
  "bagdad": [30.598, -87.032],
  cantonment: [30.608, -87.34],
  "perdido key": [30.292, -87.47],
  "warrington": [30.384, -87.275],
  "ferry pass": [30.51, -87.212],
  "mary esther": [30.41, -86.665],
  "fort walton beach": [30.42, -86.617],
  destin: [30.394, -86.496],
  crestview: [30.762, -86.57],
  niceville: [30.517, -86.482],
  mobile: [30.695, -88.04],
};

const ZIPS: Record<string, [number, number, string]> = {
  "32561": [30.357, -87.164, "Gulf Breeze"],
  "32563": [30.389, -87.085, "Gulf Breeze"],
  "32566": [30.401, -86.863, "Navarre"],
  "32501": [30.422, -87.224, "Pensacola"],
  "32502": [30.41, -87.215, "Pensacola"],
  "32503": [30.457, -87.211, "Pensacola"],
  "32504": [30.484, -87.191, "Pensacola"],
  "32505": [30.448, -87.261, "Pensacola"],
  "32506": [30.392, -87.317, "Pensacola"],
  "32507": [30.36, -87.327, "Pensacola"],
  "32514": [30.528, -87.218, "Pensacola"],
  "32526": [30.476, -87.325, "Pensacola"],
  "32534": [30.531, -87.28, "Pensacola"],
  "32533": [30.608, -87.34, "Cantonment"],
  "32571": [30.599, -87.161, "Pace"],
  "32570": [30.632, -87.04, "Milton"],
  "32583": [30.585, -87.043, "Milton"],
  "32569": [30.41, -86.665, "Mary Esther"],
  "32548": [30.42, -86.617, "Fort Walton Beach"],
  "32541": [30.394, -86.496, "Destin"],
  "32536": [30.762, -86.57, "Crestview"],
  "36602": [30.695, -88.04, "Mobile, AL"],
};

function title(text: string): string {
  return text.replace(/\b\w/g, (char) => char.toUpperCase());
}

function hash(text: string): number {
  let value = 0;
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) >>> 0;
  return value;
}

/** Best offline match for free text such as "455 Jubilee Pkwy, Gulf Breeze, FL, 32563" or "Pace 32571". */
export function offlinePlace(query: string | null | undefined): Place | null {
  const text = String(query ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!text) return null;
  const zip = text.match(/\b(\d{5})(?:-\d{4})?\b/)?.[1];
  let base: Place | null = null;
  const town = Object.keys(TOWNS).sort((a, b) => b.length - a.length).find((name) => new RegExp(`\\b${name}\\b`).test(text));
  if (zip && ZIPS[zip]) base = { lat: ZIPS[zip][0], lng: ZIPS[zip][1], place: town ? title(town) : ZIPS[zip][2], precision: "zip" };
  else if (town) base = { lat: TOWNS[town][0], lng: TOWNS[town][1], place: title(town), precision: "town" };
  if (!base) return null;
  // A street number means a real stop: spread it a little so pins don't stack.
  if (/^\d+\s+\S/.test(text)) {
    const h = hash(text);
    return { ...base, lat: base.lat + ((h % 200) - 100) / 9000, lng: base.lng + (((h >>> 8) % 200) - 100) / 9000 };
  }
  return base;
}

/** Town name for a ZIP in the offline table, or "" when unknown. */
export function zipTown(zip: string | null | undefined): string {
  const key = String(zip ?? "").slice(0, 5);
  return ZIPS[key]?.[2] ?? "";
}

/** Straight-line miles between two points. */
export function milesBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (value: number) => (value * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

/** Rough driving miles: straight line x 1.3 (bridges and bays). A routing provider would replace this on live. */
export function driveMiles(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  return Math.round(milesBetween(a, b) * 1.3 * 10) / 10;
}
