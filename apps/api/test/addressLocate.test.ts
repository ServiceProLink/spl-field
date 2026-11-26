import assert from "node:assert/strict";
import test from "node:test";
import { locateAddress } from "../src/services/locate";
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
  assert.deepEqual(first, { found: true, lat: 30.36, lng: -87.16, precision: "address", source: "census" });
  const again = await locateAddress(ctx.db, SAMPLE, fetchImpl, { network: true });
  assert.equal(again.found && again.source, "cache");
  assert.equal(again.found && again.precision, "address");
  assert.equal(calls.length, 1);
});

test("Photon street match is used when Census has nothing; far-away look-alike streets are ignored", async () => {
  const ctx = createContext();
  const street = await locateAddress(ctx.db, SAMPLE, fakeFetch([], { photon: { features: [{ geometry: { coordinates: [-87.15, 30.35] }, properties: { type: "street", countrycode: "US" } }] } }), { network: true });
  assert.equal(street.found && street.precision, "street");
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
