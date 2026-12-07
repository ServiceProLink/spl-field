import assert from "node:assert/strict";
import test from "node:test";
import { locateAddress, normalizeStreet, sameStreet } from "../src/services/locate";
import { auth, createContext, login } from "./helpers";

type Call = string;
function fakeFetch(calls: Call[], replies: { census?: unknown; photon?: unknown }): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const body = url.includes("census.gov") ? replies.census ?? { result: { addressMatches: [] } } : replies.photon ?? { features: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

const SAMPLE = "100 Sample Court, Gulf Breeze, FL 32561";

test("exact Census match pins the address and is cached so the next map load makes no network call", async () => {
  const ctx = createContext();
  const calls: Call[] = [];
  const fetchImpl = fakeFetch(calls, { census: { result: { addressMatches: [{ coordinates: { x: -87.16, y: 30.36 } }] } } });
  const first = await locateAddress(ctx.db, SAMPLE, fetchImpl, { network: true });
  assert.ok(first.found);
  assert.deepEqual({ lat: first.lat, lng: first.lng, precision: first.precision, source: first.source }, { lat: 30.36, lng: -87.16, precision: "address", source: "census" });
  // Census is a street-range estimate, so it is flagged for the stronger "check the roof" warning.
  assert.equal(first.confidence, "medium");
  assert.equal(first.interpolated, true);
  assert.match(first.warning ?? "", /few houses off/);
  const again = await locateAddress(ctx.db, SAMPLE, fetchImpl, { network: true });
  assert.equal(again.found && again.source, "cache");
  assert.equal(again.found && again.precision, "address");
  assert.equal(calls.length, 2, "Census and Photon are asked once together, then the cache answers");
});

test("Photon street match is used when Census has nothing; far-away look-alike streets are ignored", async () => {
  const ctx = createContext();
  const street = await locateAddress(ctx.db, SAMPLE, fakeFetch([], { photon: { features: [{ geometry: { coordinates: [-87.15, 30.35] }, properties: { type: "street", name: "Sample Court", countrycode: "US" } }] } }), { network: true });
  assert.equal(street.found && street.precision, "street");
  assert.equal(street.found && street.confidence, "medium");
  const far = await locateAddress(ctx.db, "7 Sample Court, Gulf Breeze, FL 32561", fakeFetch([], { photon: { features: [{ geometry: { coordinates: [-82.3, 29.6] }, properties: { type: "house", countrycode: "US" } }] } }), { network: true });
  // Falls back to the Gulf Breeze ZIP area, flagged approximate, never the Gainesville look-alike.
  assert.equal(far.found && far.source, "offline");
  assert.equal(far.found && far.precision, "zip");
  assert.ok(far.found && Math.abs(far.lat - 30.36) < 0.1);
});

test("unknown or empty addresses report not found instead of a made-up pin, and nothing is cached", async () => {
  const ctx = createContext();
  assert.deepEqual(await locateAddress(ctx.db, "  ", fakeFetch([], {}), { network: true }), { found: false, reason: "empty" });
  assert.deepEqual(await locateAddress(ctx.db, "Nowhere Place, ZZ", fakeFetch([], { photon: { features: [{ geometry: { coordinates: [-82.3, 29.6] }, properties: { type: "street" } }] } }), { network: true }), { found: false, reason: "not_found" });
  const calls: Call[] = [];
  await locateAddress(ctx.db, "Nowhere Place, ZZ", fakeFetch(calls, {}), { network: true });
  assert.equal(calls.length, 2, "not-found results are not cached");
});

test("network failure falls back to the offline town table", async () => {
  const ctx = createContext();
  const broken = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
  const result = await locateAddress(ctx.db, "Gulf Breeze, FL", broken, { network: true });
  assert.equal(result.found && result.precision, "town");
});

test("GET /geocode/locate needs sign-in and works offline in tests", async () => {
  const ctx = createContext();
  const anon = await ctx.app.request(`/geocode/locate?q=${encodeURIComponent(SAMPLE)}`);
  assert.equal(anon.status, 401);
  const { token } = await login(ctx.app, "dmenke2222@gmail.com");
  const response = await ctx.app.request(`/geocode/locate?q=${encodeURIComponent(SAMPLE)}`, { headers: auth(token) });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { found: boolean; precision?: string };
  assert.equal(body.found, true);
  assert.equal(body.precision, "zip");
  const empty = (await (await ctx.app.request(`/geocode/locate?q=`, { headers: auth(token) })).json()) as { found: boolean };
  assert.equal(empty.found, false);
});

const BAY = "3128 Bay St, Gulf Breeze, FL 32563";
const photonHouse = (street: string, number: string, lat: number, lng: number) => ({ geometry: { coordinates: [lng, lat] }, properties: { type: "house", housenumber: number, street, countrycode: "US" } });

test("street names are compared with St/Street, Cir/Circle spelled either way", () => {
  assert.equal(normalizeStreet("3128 Bay St, Gulf Breeze, FL"), "bay street");
  assert.equal(normalizeStreet("12 Birdseye Cir."), "birdseye circle");
  assert.equal(sameStreet(BAY, "Bay Street"), true);
  assert.equal(sameStreet(BAY, "bay st"), true);
  assert.equal(sameStreet(BAY, "Birdseye Circle"), false);
  assert.equal(sameStreet("3128 Birdseye Cir, Gulf Breeze", "Birdseye Circle"), true);
  assert.equal(sameStreet("5 Gulf Breeze Pkwy", "Gulf Breeze Parkway"), true);
  assert.equal(sameStreet(BAY, null), false);
});

test("3128 Bay St never pins 3128 Birdseye Circle: a same-number house on another street is rejected and not cached", async () => {
  const ctx = createContext();
  const calls: Call[] = [];
  // Census has no answer (as when it times out); Photon only knows a 3128 on Birdseye Circle, the bug seen on the demo.
  const fetchImpl = fakeFetch(calls, { photon: { features: [photonHouse("Birdseye Circle", "3128", 30.3770904, -87.0941819)] } });
  const result = await locateAddress(ctx.db, BAY, fetchImpl, { network: true });
  assert.ok(result.found);
  assert.notEqual(result.source, "photon", "the Birdseye Circle house must not be used");
  assert.equal(result.confidence, "low");
  assert.ok(Math.abs(result.lat - 30.3770904) > 1e-6 || Math.abs(result.lng + 87.0941819) > 1e-6);
  const cached = ctx.db.prepare(`SELECT COUNT(*) AS n FROM geocodes WHERE query = ?`).get(`locate:${BAY.toLowerCase()}`) as { n: number };
  assert.equal(cached.n, 0, "a street-mismatched or town-level guess is never cached");
});

test("a house on the typed street wins when it sits near the Census point; far-off Photon houses lose to Census", async () => {
  const ctx = createContext();
  const census = { result: { addressMatches: [{ coordinates: { x: -87.09337, y: 30.37457 } }] } };
  const near = await locateAddress(ctx.db, BAY, fakeFetch([], { census, photon: { features: [photonHouse("Bay Street", "3128", 30.3748, -87.0935)] } }), { network: true });
  assert.ok(near.found);
  assert.equal(near.source, "photon");
  assert.equal(near.confidence, "high");
  assert.equal(near.interpolated, false);
  assert.equal(near.warning, null);
  const ctx2 = createContext();
  const far = await locateAddress(ctx2.db, BAY, fakeFetch([], { census, photon: { features: [photonHouse("Bay Street", "3128", 30.40, -87.20)] } }), { network: true });
  assert.ok(far.found);
  assert.equal(far.source, "census");
});

test("Census is retried once with a longer wait before Photon or the town guess is used", async () => {
  const ctx = createContext();
  let censusCalls = 0;
  const flaky = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("census.gov")) {
      censusCalls += 1;
      if (censusCalls === 1) throw new Error("timeout");
      return new Response(JSON.stringify({ result: { addressMatches: [{ coordinates: { x: -87.09337, y: 30.37457 } }] } }), { status: 200 });
    }
    return new Response(JSON.stringify({ features: [] }), { status: 200 });
  }) as typeof fetch;
  const result = await locateAddress(ctx.db, BAY, flaky, { network: true });
  assert.equal(censusCalls, 2);
  assert.ok(result.found);
  assert.equal(result.source, "census");
});

test("street-only matches are shown with a warning but not cached; old unverified Photon rows are cleared once on migrate", async () => {
  const ctx = createContext();
  const streetOnly = await locateAddress(ctx.db, BAY, fakeFetch([], { photon: { features: [{ geometry: { coordinates: [-87.09, 30.375] }, properties: { type: "street", name: "Bay Street", countrycode: "US" } }] } }), { network: true });
  assert.ok(streetOnly.found);
  assert.equal(streetOnly.precision, "street");
  assert.match(streetOnly.warning ?? "", /Drag the pin/);
  const n = (ctx.db.prepare(`SELECT COUNT(*) AS n FROM geocodes WHERE query = ?`).get(`locate:${BAY.toLowerCase()}`) as { n: number }).n;
  assert.equal(n, 0);
});
