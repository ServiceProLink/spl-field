export type AddressSuggestion = {
  label: string;
  address1: string;
  city: string;
  state: string;
  postalCode: string;
};

/** Sample streets already used on the demo board. Not real customer homes. */
const SAMPLES: AddressSuggestion[] = [
  row("120 Shoreline Dr", "Gulf Breeze", "FL", "32563"),
  row("455 Jubilee Pkwy", "Gulf Breeze", "FL", "32563"),
  row("88 Ortega St", "Gulf Breeze", "FL", "32561"),
  row("640 Cervantes St", "Pensacola", "FL", "32501"),
  row("22 Palafox St", "Pensacola", "FL", "32502"),
  row("301 Navarre St", "Navarre", "FL", "32566"),
  row("14 Baybridge Dr", "Gulf Breeze", "FL", "32563"),
  row("900 Fairpoint Dr", "Gulf Breeze", "FL", "32561"),
  row("100 Sample Court", "Gulf Breeze", "FL", "32561"),
  row("200 Sample Court", "Gulf Breeze", "FL", "32561"),
];

function row(address1: string, city: string, state: string, postalCode: string): AddressSuggestion {
  return { address1, city, state, postalCode, label: `${address1}, ${city}, ${state} ${postalCode}` };
}

function titleCase(value: string): string {
  return value.toLowerCase().replace(/\b[a-z]/g, (char) => char.toUpperCase());
}

function matchLocal(query: string, known: AddressSuggestion[]): AddressSuggestion[] {
  const needle = query.trim().toLowerCase();
  if (needle.length < 2) return [];
  const seen = new Set<string>();
  const matches: AddressSuggestion[] = [];
  for (const item of [...known, ...SAMPLES]) {
    const key = item.label.toLowerCase();
    if (seen.has(key)) continue;
    if (!key.includes(needle) && !item.address1.toLowerCase().includes(needle) && !item.postalCode.startsWith(needle)) continue;
    seen.add(key);
    matches.push(item);
    if (matches.length >= 8) break;
  }
  return matches;
}

type CensusMatch = {
  matchedAddress?: string;
  addressComponents?: {
    fromAddress?: string;
    preDirection?: string;
    streetName?: string;
    suffixType?: string;
    city?: string;
    state?: string;
    zip?: string;
  };
};

async function censusSuggest(query: string, fetchImpl: typeof fetch): Promise<AddressSuggestion[]> {
  const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(query)}&benchmark=Public_AR_Current&vintage=Current_Current&format=json`;
  const response = await fetchImpl(url, { headers: { accept: "application/json" } });
  if (!response.ok) return [];
  const body = (await response.json()) as { result?: { addressMatches?: CensusMatch[] } };
  return (body.result?.addressMatches ?? []).slice(0, 5).map((match) => {
    const part = match.addressComponents ?? {};
    const street = [part.fromAddress, part.preDirection, part.streetName, part.suffixType].filter(Boolean).join(" ");
    const address1 = titleCase(street || match.matchedAddress?.split(",")[0] || query);
    const city = titleCase(part.city || "");
    const state = (part.state || "").toUpperCase();
    const postalCode = part.zip || "";
    return row(address1, city, state, postalCode);
  }).filter((item) => item.address1 && item.city && item.postalCode);
}

type GooglePrediction = { place_id?: string; description?: string };
type GoogleComponent = { long_name?: string; short_name?: string; types?: string[] };

async function googleSuggest(query: string, key: string, fetchImpl: typeof fetch): Promise<AddressSuggestion[]> {
  const auto = await fetchImpl(`https://maps.googleapis.com/maps/api/place/autocomplete/json?input=${encodeURIComponent(query)}&types=address&components=country:us&key=${encodeURIComponent(key)}`);
  if (!auto.ok) return [];
  const predictions = ((await auto.json()) as { predictions?: GooglePrediction[] }).predictions ?? [];
  const suggestions: AddressSuggestion[] = [];
  for (const prediction of predictions.slice(0, 5)) {
    if (!prediction.place_id) continue;
    const details = await fetchImpl(`https://maps.googleapis.com/maps/api/place/details/json?place_id=${encodeURIComponent(prediction.place_id)}&fields=address_component&key=${encodeURIComponent(key)}`);
    if (!details.ok) continue;
    const components = ((await details.json()) as { result?: { address_components?: GoogleComponent[] } }).result?.address_components ?? [];
    const find = (type: string, short = false) => {
      const component = components.find((item) => item.types?.includes(type));
      return (short ? component?.short_name : component?.long_name) || "";
    };
    const address1 = [find("street_number"), find("route")].filter(Boolean).join(" ");
    const city = find("locality") || find("postal_town") || find("sublocality");
    const state = find("administrative_area_level_1", true);
    const postalCode = find("postal_code");
    if (!address1 || !city || !postalCode) continue;
    suggestions.push(row(address1, city, state, postalCode));
  }
  return suggestions;
}

/**
 * Street suggestions for the office forms. Local sample and saved customer
 * addresses always work. Census (no key) runs outside tests. Google Places
 * runs only when GOOGLE_PLACES_API_KEY is set, and a failure falls back.
 */
export async function suggestAddresses(query: string, known: AddressSuggestion[] = [], fetchImpl: typeof fetch = fetch): Promise<AddressSuggestion[]> {
  const local = matchLocal(query, known);
  if (query.trim().length < 3) return local;
  const remote: AddressSuggestion[] = [];
  const allowNetwork = process.env.NODE_ENV !== "test" && process.env.ADDRESS_AUTOCOMPLETE !== "offline";
  const googleKey = process.env.GOOGLE_PLACES_API_KEY?.trim();
  if (allowNetwork && googleKey) {
    try {
      remote.push(...await googleSuggest(query, googleKey, fetchImpl));
    } catch {
      /* fall through to Census and local rows */
    }
  }
  if (allowNetwork && remote.length === 0) {
    try {
      remote.push(...await censusSuggest(query, fetchImpl));
    } catch {
      /* local rows still answer */
    }
  }
  const seen = new Set<string>();
  const merged: AddressSuggestion[] = [];
  for (const item of [...remote, ...local]) {
    const key = `${item.address1}|${item.postalCode}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
    if (merged.length >= 8) break;
  }
  return merged;
}
