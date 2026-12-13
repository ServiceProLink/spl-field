import { one, run, type DB } from "../db";
import { zipTown } from "./places";

export type AddressSuggestion = {
  /** Only on a picked Google place: its rooftop point. */
  lat?: number;
  lng?: number;
  label: string;
  address1: string;
  city: string;
  state: string;
  postalCode: string;
  /** Google place id; the ZIP is filled in by GET /geocode/place when the user picks the row. */
  placeId?: string;
};

/** Provider rows carry where they are so the closest ones to the service area list first. */
type Located = AddressSuggestion & { lat?: number; lng?: number };

/** Center of the service area (Gulf Breeze / Pensacola by default). SERVICE_AREA_CENTER="lat,lng" overrides. */
function serviceCenter(): { lat: number; lng: number } {
  const [lat, lng] = String(process.env.SERVICE_AREA_CENTER ?? "").split(",").map(Number);
  return Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng) ? { lat, lng } : { lat: 30.36, lng: -87.16 };
}
const LOCAL_KM = 160;
function kmFrom(center: { lat: number; lng: number }, item: Located): number {
  if (item.lat === undefined || item.lng === undefined) return Number.POSITIVE_INFINITY;
  const rad = Math.PI / 180;
  const h = Math.sin(((item.lat - center.lat) * rad) / 2) ** 2 + Math.cos(center.lat * rad) * Math.cos(item.lat * rad) * Math.sin(((item.lng - center.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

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

const REMOTE_TIMEOUT_MS = 3500;

const STATE_CODES: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT", delaware: "DE",
  "district of columbia": "DC", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA",
  kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN",
  mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ",
  "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR",
  pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT",
  vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
};

export function stateCode(value: string): string {
  const trimmed = value.trim();
  if (/^[A-Za-z]{2}$/.test(trimmed)) return trimmed.toUpperCase();
  return STATE_CODES[trimmed.toLowerCase()] ?? trimmed.toUpperCase().slice(0, 2);
}

type PhotonFeature = {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    housenumber?: string;
    name?: string;
    street?: string;
    city?: string;
    district?: string;
    locality?: string;
    county?: string;
    state?: string;
    postcode?: string;
    type?: string;
    countrycode?: string;
  };
};

/**
 * Photon (OpenStreetMap, no key) understands half-typed addresses, which Census
 * does not. Results are biased toward the Gulf Breeze / Pensacola service area.
 * When the user typed a house number and Photon only knows the street, the
 * typed number is kept in front of the street name.
 */
const STREET_WORDS: Record<string, string> = {
  pkwy: "Parkway", pky: "Parkway", dr: "Drive", st: "Street", rd: "Road", ave: "Avenue", av: "Avenue", blvd: "Boulevard",
  ln: "Lane", ct: "Court", cir: "Circle", hwy: "Highway", pl: "Place", ter: "Terrace", trl: "Trail", cv: "Cove", pt: "Point",
  n: "North", s: "South", e: "East", w: "West",
};

/** "1200 Gulf Breeze Pkwy" -> "1200 Gulf Breeze Parkway": OpenStreetMap stores full street words. */
export function expandStreetWords(query: string): string {
  return query.replace(/\b([A-Za-z]+)\.?(?=\s|,|$)/g, (word, bare: string) => STREET_WORDS[bare.toLowerCase()] ?? word);
}

async function photonFetchOnce(query: string, fetchImpl: typeof fetch, bbox?: string): Promise<PhotonFeature[]> {
  const center = serviceCenter();
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=10&lang=en&lat=${center.lat}&lon=${center.lng}${bbox ? `&bbox=${bbox}` : ""}`;
  const response = await fetchImpl(url, { headers: { accept: "application/json", "user-agent": "ServiceProLink/1.0 (field app address suggestions)" }, signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`photon ${response.status}`);
  return ((await response.json()) as { features?: PhotonFeature[] }).features ?? [];
}

// When Photon refuses our connection (its public servers block busy IPs for a while), stop asking for a
// few minutes so every keystroke isn't held up by it; Census still answers.
let photonPausedUntil = 0;
const PHOTON_PAUSE_MS = 5 * 60 * 1000;

/** Exposed for tests. */
export function resetPhotonPause(): void {
  photonPausedUntil = 0;
}

/** The public Photon servers drop the odd request; one quick retry on a busy reply makes the list steady. */
async function photonFetch(query: string, fetchImpl: typeof fetch, bbox?: string): Promise<PhotonFeature[]> {
  if (Date.now() < photonPausedUntil) return [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await photonFetchOnce(query, fetchImpl, bbox);
    } catch (err) {
      const refused = err instanceof TypeError || /ECONNREFUSED|ENOTFOUND|EAI_AGAIN/.test(String((err as { cause?: { code?: string } })?.cause?.code ?? ""));
      if (refused) {
        photonPausedUntil = Date.now() + PHOTON_PAUSE_MS;
        return [];
      }
    }
  }
  return [];
}

/** About 160 km around the service area, as Photon's minLon,minLat,maxLon,maxLat. */
function serviceBox(): string {
  const { lat, lng } = serviceCenter();
  return [lng - 1.7, lat - 1.45, lng + 1.7, lat + 1.45].map((value) => value.toFixed(3)).join(",");
}

const DIRECTIONS = new Set(["north", "south", "east", "west"]);

export async function photonSuggest(query: string, fetchImpl: typeof fetch): Promise<Located[]> {
  const expanded = expandStreetWords(query.trim());
  const typedNumber = /^\s*(\d+[A-Za-z]?)\b/.exec(expanded)?.[1] ?? "";
  const streetOnly = typedNumber ? expanded.slice(expanded.indexOf(typedNumber) + typedNumber.length).trim() : "";
  const box = serviceBox();
  // The whole line inside the service area, and when a house number was typed, the street alone there too
  // (OSM rarely has every house number).
  const [local, street] = await Promise.all([
    photonFetch(expanded, fetchImpl, box),
    streetOnly.length >= 3 ? photonFetch(streetOnly, fetchImpl, box) : Promise.resolve([] as PhotonFeature[]),
  ]);
  // Only look outside the service area when nothing local matched (out-of-town customers).
  const anywhere = local.length === 0 && street.length === 0 ? await photonFetch(expanded, fetchImpl) : [];
  // The first real word of the street ("Palafox" in "S Palafox St") must be in the result's street name.
  const firstWord = streetOnly.toLowerCase().split(/[\s,]+/).find((word) => word && !DIRECTIONS.has(word)) ?? "";
  const out: Located[] = [];
  for (const feature of [...local, ...street, ...anywhere]) {
    const p = feature.properties ?? {};
    const streetName = (p.type === "house" ? p.street : p.name) ?? "";
    if (firstWord && !streetName.toLowerCase().includes(firstWord)) continue;
    if (p.countrycode && p.countrycode.toUpperCase() !== "US") continue;
    let address1 = "";
    if (p.type === "house" && p.street) {
      if (typedNumber && p.housenumber && !p.housenumber.startsWith(typedNumber)) continue;
      address1 = [p.housenumber || typedNumber, p.street].filter(Boolean).join(" ");
    }
    else if (p.type === "street" && p.name) address1 = [typedNumber, p.name].filter(Boolean).join(" ");
    else continue;
    const postalCode = (p.postcode || "").slice(0, 5);
    // Unincorporated streets (e.g. Mobile Highway) often have no city in OSM; use the ZIP's town.
    const city = p.city || p.locality || p.district || zipTown(postalCode) || "";
    const state = stateCode(p.state || "");
    if (!address1 || !city || !state) continue;
    const [lng, lat] = feature.geometry?.coordinates ?? [];
    out.push({ ...row(address1, city, state, postalCode), ...(Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : {}) });
  }
  return out;
}

type CacheEntry = { at: number; value: Located[] };
const remoteCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX = 500;

/** Exposed for tests. */
export function clearAddressCache(): void {
  remoteCache.clear();
}

async function cached(key: string, load: () => Promise<Located[]>, now = Date.now(), keepEmpty = false): Promise<Located[]> {
  const hit = remoteCache.get(key);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.value;
  const value = await load();
  if (value.length > 0 || keepEmpty) {
    if (remoteCache.size >= CACHE_MAX) remoteCache.delete(remoteCache.keys().next().value as string);
    remoteCache.set(key, { at: now, value });
  }
  return value;
}

type CensusMatch = {
  matchedAddress?: string;
  coordinates?: { x?: number; y?: number };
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

async function censusSuggest(query: string, fetchImpl: typeof fetch): Promise<Located[]> {
  const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(query)}&benchmark=Public_AR_Current&vintage=Current_Current&format=json`;
  const response = await fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS) });
  if (!response.ok) return [];
  const body = (await response.json()) as { result?: { addressMatches?: CensusMatch[] } };
  const typedNumber = /^\s*(\d+[A-Za-z]?)\b/.exec(query)?.[1] ?? "";
  return (body.result?.addressMatches ?? []).slice(0, 20).map((match) => {
    const part = match.addressComponents ?? {};
    // fromAddress is the start of the block range, not the house; keep the number the user typed.
    const street = [typedNumber || part.fromAddress, part.preDirection, part.streetName, part.suffixType].filter(Boolean).join(" ");
    const address1 = titleCase(street || match.matchedAddress?.split(",")[0] || query);
    const city = titleCase(part.city || "");
    const state = (part.state || "").toUpperCase();
    const postalCode = part.zip || "";
    const x = Number(match.coordinates?.x);
    const y = Number(match.coordinates?.y);
    return { ...row(address1, city, state, postalCode), ...(Number.isFinite(x) && Number.isFinite(y) && match.coordinates ? { lat: y, lng: x } : {}) } as Located;
  }).filter((item) => item.address1 && item.city && item.postalCode);
}

type GoogleSuggestion = { placePrediction?: { placeId?: string; text?: { text?: string }; structuredFormat?: { mainText?: { text?: string }; secondaryText?: { text?: string } } } };
type GoogleComponent = { longText?: string; shortText?: string; types?: string[] };

/**
 * Google Places API (New) autocomplete, biased to the service area and limited to US street addresses.
 * Only predictions here (no per-row details call); the pick resolves the ZIP once via googlePlaceAddress.
 */
async function googleSuggest(query: string, key: string, fetchImpl: typeof fetch, session?: string): Promise<Located[]> {
  // One autocomplete request per keystroke. The wider US search runs only when the service area has nothing,
  // and it reuses the same session token so both calls stay on one Places bill.
  const local = await googleAutocomplete(query, key, fetchImpl, session, true).catch(() => [] as Located[]);
  if (local.length > 0) return local;
  return googleAutocomplete(query, key, fetchImpl, session, false);
}

async function googleAutocomplete(query: string, key: string, fetchImpl: typeof fetch, session: string | undefined, insideArea: boolean): Promise<Located[]> {
  const center = serviceCenter();
  const area = insideArea
    ? { locationRestriction: { rectangle: { low: { latitude: center.lat - 1.45, longitude: center.lng - 1.7 }, high: { latitude: center.lat + 1.45, longitude: center.lng + 1.7 } } } }
    : { locationBias: { circle: { center: { latitude: center.lat, longitude: center.lng }, radius: 50000 } } };
  const response = await fetchImpl("https://places.googleapis.com/v1/places:autocomplete", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Goog-Api-Key": key },
    body: JSON.stringify({
      input: query,
      includedRegionCodes: ["us"],
      includedPrimaryTypes: ["street_address", "premise", "subpremise", "route"],
      ...area,
      ...(session ? { sessionToken: session } : {}),
    }),
    signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`google ${response.status}`);
  const suggestions = ((await response.json()) as { suggestions?: GoogleSuggestion[] }).suggestions ?? [];
  const out: Located[] = [];
  for (const item of suggestions.slice(0, 6)) {
    const prediction = item.placePrediction;
    const address1 = prediction?.structuredFormat?.mainText?.text ?? "";
    // "Pensacola, FL, USA" -> city and state; the ZIP comes with the pick.
    const [city = "", state = ""] = (prediction?.structuredFormat?.secondaryText?.text ?? "").split(",").map((part) => part.trim());
    if (!prediction?.placeId || !address1 || !city) continue;
    out.push({ label: prediction.text?.text?.replace(/, USA$/, "") || `${address1}, ${city}, ${state}`, address1, city, state: stateCode(state), postalCode: "", placeId: prediction.placeId });
  }
  return out;
}

/** Full street, city, state and ZIP for a picked Google suggestion (ends the billing session). The same place is stored, so Google is asked once. */
export async function googlePlaceAddress(placeId: string, fetchImpl: typeof fetch = fetch, session?: string, db?: DB): Promise<AddressSuggestion | null> {
  const key = process.env.GOOGLE_PLACES_API_KEY?.trim();
  if (!key || !/^[A-Za-z0-9_-]{10,300}$/.test(placeId)) return null;
  if (db) {
    const hit = one<{ payload: string }>(db, `SELECT payload FROM place_details_cache WHERE place_id = ?`, placeId);
    if (hit?.payload) {
      try {
        const saved = JSON.parse(hit.payload) as AddressSuggestion;
        if (saved?.address1 && saved.city) return saved;
      } catch {
        /* a bad row is looked up again */
      }
    }
  }
  const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}${session ? `?sessionToken=${encodeURIComponent(session)}` : ""}`;
  // "location" = the rooftop point for this exact place. The house photo uses it, so it shows the picked home.
  const response = await fetchImpl(url, { headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": "addressComponents,location" }, signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS) });
  if (!response.ok) return null;
  const details = (await response.json()) as { addressComponents?: GoogleComponent[]; location?: { latitude?: number; longitude?: number } };
  const components = details.addressComponents ?? [];
  const find = (type: string, short = false) => {
    const component = components.find((item) => item.types?.includes(type));
    return (short ? component?.shortText : component?.longText) || "";
  };
  const address1 = [find("street_number"), find("route", true)].filter(Boolean).join(" ");
  const city = find("locality") || find("postal_town") || find("sublocality") || find("administrative_area_level_3");
  const state = find("administrative_area_level_1", true);
  const postalCode = find("postal_code");
  if (!address1 || !city) return null;
  const lat = Number(details.location?.latitude);
  const lng = Number(details.location?.longitude);
  const address = { ...row(address1, city, state, postalCode), ...(Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0) ? { lat, lng } : {}) };
  if (db) run(db, `INSERT OR REPLACE INTO place_details_cache (place_id, payload, created_at) VALUES (?, ?, ?)`, placeId, JSON.stringify(address), new Date().toISOString());
  return address;
}

/**
 * Rooftop point for a typed address (no suggestion picked) from Google Places Text Search.
 * Only accepted when Google matched an actual address (street_address / premise / subpremise), never a street or town.
 * "miss" is a real answer (no house) and is safe to cache. "unavailable" is no key, a test run, or a network error.
 */
export type GooglePointResult =
  | { status: "point"; lat: number; lng: number }
  | { status: "miss" }
  | { status: "unavailable" };

export async function googleAddressPoint(query: string, fetchImpl: typeof fetch = fetch): Promise<GooglePointResult> {
  const key = process.env.GOOGLE_PLACES_API_KEY?.trim();
  if (!key || query.trim().length < 6) return { status: "unavailable" };
  // Tests pass their own fetch when they mean to exercise this. The default fetch must not call Google during the suite.
  if (process.env.NODE_ENV === "test" && fetchImpl === fetch) return { status: "unavailable" };
  try {
    const response = await fetchImpl("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: { "content-type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "places.location,places.types" },
      body: JSON.stringify({ textQuery: query, regionCode: "US", pageSize: 1 }),
      signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
    });
    if (!response.ok) return { status: "unavailable" };
    const place = ((await response.json()) as { places?: { location?: { latitude?: number; longitude?: number }; types?: string[] }[] }).places?.[0];
    const types = place?.types ?? [];
    if (!types.some((type) => type === "street_address" || type === "premise" || type === "subpremise")) return { status: "miss" };
    const lat = Number(place?.location?.latitude);
    const lng = Number(place?.location?.longitude);
    return Number.isFinite(lat) && Number.isFinite(lng) ? { status: "point", lat, lng } : { status: "miss" };
  } catch {
    return { status: "unavailable" };
  }
}

/**
 * Street suggestions for the office forms. Local sample and saved customer
 * addresses always work. Outside tests the keyless providers run: Photon
 * (OpenStreetMap, handles half-typed lines) and the US Census geocoder
 * (complete addresses), each with a short timeout and a 6-hour cache.
 * Google Places API (New) runs only when GOOGLE_PLACES_API_KEY is set; any failure falls back to the keyless ones.
 */
export async function suggestAddresses(
  query: string,
  known: AddressSuggestion[] = [],
  fetchImpl: typeof fetch = fetch,
  options: { network?: boolean; session?: string } = {},
): Promise<AddressSuggestion[]> {
  const local = matchLocal(query, known);
  if (query.trim().length < 3) return local;
  const remote: Located[] = [];
  const allowNetwork = options.network ?? (process.env.NODE_ENV !== "test" && process.env.ADDRESS_AUTOCOMPLETE !== "offline");
  const googleKey = process.env.GOOGLE_PLACES_API_KEY?.trim();
  const cacheKey = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (allowNetwork && googleKey) {
    try {
      remote.push(...await cached(`g:${cacheKey}`, () => googleSuggest(query, googleKey, fetchImpl, options.session), Date.now(), true));
    } catch {
      /* fall through to the keyless providers and local rows */
    }
  }
  if (allowNetwork && remote.length === 0) {
    // Census only matches complete addresses; Photon handles half-typed ones. Ask both at once.
    // Census needs a state to find most street addresses; add the service-area state unless one was typed.
    const homeState = (process.env.SERVICE_AREA_STATE || "FL").trim();
    const typedPlace = /,\s*[A-Za-z .]+\s*(\d{5})?\s*$|\b\d{5}\s*$/.test(query.trim()) || /\b[A-Z]{2}\b\s*(\d{5})?\s*$/.test(query.trim());
    const withState = typedPlace || !/^\s*\d+[A-Za-z]?\s+\S.*[A-Za-z]{2,}/.test(query) ? "" : `${query.trim()}, ${homeState}`;
    // ...and the service area's main city, which Census matches when the state alone returns other towns.
    const homeCity = (process.env.SERVICE_AREA_CITY || "Pensacola").trim();
    const withCity = withState && homeCity ? `${query.trim()}, ${homeCity}, ${homeState}` : "";
    const [censusTyped, censusState, censusCity, photon] = await Promise.all([
      cached(`c:${cacheKey}`, () => censusSuggest(query, fetchImpl)).catch(() => [] as Located[]),
      withState ? cached(`cs:${cacheKey}`, () => censusSuggest(withState, fetchImpl)).catch(() => [] as Located[]) : Promise.resolve([] as Located[]),
      withCity ? cached(`cc:${cacheKey}`, () => censusSuggest(withCity, fetchImpl)).catch(() => [] as Located[]) : Promise.resolve([] as Located[]),
      cached(`p:${cacheKey}`, () => photonSuggest(query, fetchImpl)).catch(() => [] as Located[]),
    ]);
    const census = [...censusState, ...censusCity, ...censusTyped];
    // Exact house matches before street-level guesses; within each, service-area rows before far-away ones.
    const center = serviceCenter();
    // A typed direction ("W Main St") should beat the same number on the plain street ("Main St").
    const typedDirection = expandStreetWords(query).toLowerCase().split(/[\s,]+/).find((word) => DIRECTIONS.has(word));
    // Every typed street word ("pensacola", "boulevard") should be in the result; fuzzy look-alikes go lower.
    const typedWords = expandStreetWords(query).toLowerCase().split(/,/)[0].split(/\s+/).filter((word) => word && !/^\d/.test(word) && !DIRECTIONS.has(word));
    const ranked = [...census, ...photon].map((item, index) => {
      const words = expandStreetWords(item.address1).toLowerCase().split(/\s+/);
      const km = kmFrom(center, item);
      return {
        item,
        index,
        local: km <= LOCAL_KM,
        // Partly typed last word ("airp") counts when a result word starts with it.
        named: typedWords.every((word, at) => words.includes(word) || (at === typedWords.length - 1 && words.some((have) => have.startsWith(word)))),
        direction: !typedDirection || words.includes(typedDirection),
        ring: Number.isFinite(km) ? Math.floor(km / 40) : 99,
      };
    });
    ranked.sort((a, b) => Number(b.local) - Number(a.local) || Number(b.named) - Number(a.named) || Number(b.direction) - Number(a.direction) || a.ring - b.ring || a.index - b.index);
    remote.push(...ranked.map((entry) => entry.item));
  }
  const seen = new Set<string>();
  const merged: AddressSuggestion[] = [];
  for (const item of [...remote, ...local]) {
    // One row per street address and town; ZIP variants of the same street segment collapse.
    const key = `${expandStreetWords(item.address1)}|${item.city}`.toLowerCase().replace(/\b(street|st|drive|dr|road|rd|avenue|ave|boulevard|blvd|parkway|pkwy|highway|hwy|lane|ln|court|ct)\b/g, "").replace(/\s+/g, " ");
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ label: item.label, address1: item.address1, city: item.city, state: item.state, postalCode: item.postalCode, ...(item.placeId ? { placeId: item.placeId } : {}) });
    if (merged.length >= 8) break;
  }
  return merged;
}
