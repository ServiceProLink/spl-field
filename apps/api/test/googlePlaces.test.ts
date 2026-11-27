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
