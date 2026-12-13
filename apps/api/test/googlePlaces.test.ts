import assert from "node:assert/strict";
import test from "node:test";
import { clearAddressCache, googlePlaceAddress, suggestAddresses } from "../src/services/addressSuggest";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("with a Places key set, half-typed lines use Google (New) and the pick fills the ZIP; a Google failure falls back to keyless", async () => {
  const before = process.env.GOOGLE_PLACES_API_KEY;
  process.env.GOOGLE_PLACES_API_KEY = "test-only-placeholder";
  try {
    clearAddressCache();
    const seen: { url: string; body?: Record<string, unknown>; key?: string | null }[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const href = String(url);
      seen.push({ url: href, body: init?.body ? JSON.parse(String(init.body)) : undefined, key: new Headers(init?.headers).get("x-goog-api-key") });
      if (href.endsWith("places:autocomplete")) {
        return json({ suggestions: [{ placePrediction: { placeId: "ChIJsample2430", text: { text: "2430 Airport Blvd, Pensacola, FL, USA" }, structuredFormat: { mainText: { text: "2430 Airport Blvd" }, secondaryText: { text: "Pensacola, FL, USA" } } } }] });
      }
      if (href.includes("/v1/places/ChIJsample2430")) {
        return json({ addressComponents: [
          { longText: "2430", shortText: "2430", types: ["street_number"] },
          { longText: "Airport Boulevard", shortText: "Airport Blvd", types: ["route"] },
          { longText: "Pensacola", shortText: "Pensacola", types: ["locality", "political"] },
          { longText: "Florida", shortText: "FL", types: ["administrative_area_level_1", "political"] },
          { longText: "32504", shortText: "32504", types: ["postal_code"] },
        ] });
      }
      return json({ result: { addressMatches: [] }, features: [] });
    }) as typeof fetch;
    const result = await suggestAddresses("2430 airp", [], fetchImpl, { network: true, session: "sess-1" });
    assert.equal(result[0]?.label, "2430 Airport Blvd, Pensacola, FL");
    assert.equal(result[0]?.city, "Pensacola");
    assert.equal(result[0]?.placeId, "ChIJsample2430");
    const auto = seen.find((call) => call.url.endsWith("places:autocomplete"));
    assert.equal(auto?.key, "test-only-placeholder", "key goes in a header, not the URL");
    assert.ok(!auto?.url.includes("test-only-placeholder"));
    assert.deepEqual(auto?.body?.includedRegionCodes, ["us"]);
    assert.equal(auto?.body?.sessionToken, "sess-1");
    assert.equal(seen.filter((call) => call.url.endsWith("places:autocomplete")).length, 1, "a hit inside the service area is one autocomplete call");
    const picked = await googlePlaceAddress("ChIJsample2430", fetchImpl, "sess-1");
    assert.deepEqual(picked && { address1: picked.address1, city: picked.city, state: picked.state, postalCode: picked.postalCode }, { address1: "2430 Airport Blvd", city: "Pensacola", state: "FL", postalCode: "32504" });

    clearAddressCache();
    const googleDown = (async (url: string | URL) => {
      const href = String(url);
      if (href.includes("places.googleapis.com")) return json({ error: { status: "PERMISSION_DENIED" } }, 403);
      if (href.includes("census.gov")) return json({ result: { addressMatches: [{ coordinates: { x: -87.19, y: 30.5 }, addressComponents: { streetName: "CREIGHTON", suffixType: "RD", city: "PENSACOLA", state: "FL", zip: "32504" } }] } });
      return json({ features: [] });
    }) as typeof fetch;
    const fallback = await suggestAddresses("1750 Creighton Rd", [], googleDown, { network: true });
    assert.equal(fallback[0]?.label, "1750 Creighton Rd, Pensacola, FL 32504");
  } finally {
    if (before === undefined) delete process.env.GOOGLE_PLACES_API_KEY;
    else process.env.GOOGLE_PLACES_API_KEY = before;
  }
});

test("Places autocomplete stays on one session and only widens the search when the service area is empty", async () => {
  const before = process.env.GOOGLE_PLACES_API_KEY;
  process.env.GOOGLE_PLACES_API_KEY = "test-only-placeholder";
  try {
    clearAddressCache();
    const bodies: Record<string, unknown>[] = [];
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      bodies.push(body);
      const inside = "locationRestriction" in body;
      if (inside) return json({ suggestions: [] });
      return json({ suggestions: [{ placePrediction: { placeId: "ChIJwide", text: { text: "9 Far St, Atlanta, GA, USA" }, structuredFormat: { mainText: { text: "9 Far St" }, secondaryText: { text: "Atlanta, GA, USA" } } } }] });
    }) as typeof fetch;
    const result = await suggestAddresses("9 far", [], fetchImpl, { network: true, session: "sess-wide" });
    assert.equal(result[0]?.placeId, "ChIJwide");
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0]?.sessionToken, "sess-wide");
    assert.equal(bodies[1]?.sessionToken, "sess-wide");
    assert.ok("locationRestriction" in bodies[0]!);
    assert.ok(!("locationRestriction" in bodies[1]!));
  } finally {
    if (before === undefined) delete process.env.GOOGLE_PLACES_API_KEY;
    else process.env.GOOGLE_PLACES_API_KEY = before;
    clearAddressCache();
  }
});

test("the same Google place is fetched once", async () => {
  const before = process.env.GOOGLE_PLACES_API_KEY;
  process.env.GOOGLE_PLACES_API_KEY = "test-only-placeholder";
  const { createContext } = await import("./helpers");
  const ctx = createContext();
  try {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return json({ addressComponents: [
        { longText: "18", shortText: "18", types: ["street_number"] },
        { longText: "Seagrape Lane", shortText: "Seagrape Ln", types: ["route"] },
        { longText: "Jacksonville", shortText: "Jacksonville", types: ["locality"] },
        { longText: "Florida", shortText: "FL", types: ["administrative_area_level_1"] },
        { longText: "32250", shortText: "32250", types: ["postal_code"] },
      ], location: { latitude: 30.28, longitude: -81.39 } });
    }) as typeof fetch;
    const first = await googlePlaceAddress("ChIJonceplace1", fetchImpl, "sess-a", ctx.db);
    const second = await googlePlaceAddress("ChIJonceplace1", fetchImpl, "sess-b", ctx.db);
    assert.equal(first?.postalCode, "32250");
    assert.equal(second?.address1, first?.address1);
    assert.equal(calls, 1);
  } finally {
    if (before === undefined) delete process.env.GOOGLE_PLACES_API_KEY;
    else process.env.GOOGLE_PLACES_API_KEY = before;
  }
});
