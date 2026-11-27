import assert from "node:assert/strict";
import test from "node:test";
import { clearAddressCache, resetPhotonPause, suggestAddresses } from "../src/services/addressSuggest";
import { auth, createContext, login } from "./helpers";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const house = (number: string, street: string, city: string | undefined, state: string, postcode: string, lng: number, lat: number) => ({
  geometry: { coordinates: [lng, lat] },
  properties: { type: "house", housenumber: number, street, city, state, postcode, countrycode: "US" },
});

test("service-area addresses list before same-numbered streets in other states", async () => {
  clearAddressCache();
  const fetchImpl = (async (url: string | URL) => {
    const href = String(url);
    if (href.includes("census.gov")) return json({ result: { addressMatches: [{ coordinates: { x: -84.49, y: 34.23 }, addressComponents: { streetName: "MAIN", preDirection: "W", suffixType: "ST", city: "CANTON", state: "GA", zip: "30114" } }] } });
    if (href.includes("bbox=")) return json({ features: [house("222", "West Main Street", "Pensacola", "Florida", "32501", -87.22, 30.41)] });
    return json({ features: [house("222", "West Main Street", "Blytheville", "Arkansas", "72315", -89.9, 35.9)] });
  }) as typeof fetch;
  const result = await suggestAddresses("222 W Main St", [], fetchImpl, { network: true });
  assert.equal(result[0]?.label, "222 West Main Street, Pensacola, FL 32501", JSON.stringify(result));
  assert.ok(result.some((item) => item.city === "Canton"), "far matches still offered after local ones");
});

test("a typed direction keeps S Palafox, and a street with no city in OpenStreetMap gets its ZIP's town", async () => {
  clearAddressCache();
  const fetchImpl = (async (url: string | URL) => {
    const href = decodeURIComponent(String(url));
    if (href.includes("census.gov")) return json({ result: { addressMatches: [] } });
    if (href.includes("Palafox")) return json({ features: [house("400", "South Palafox Street", "Pensacola", "Florida", "32502", -87.21, 30.41)] });
    return json({ features: [{ geometry: { coordinates: [-87.25, 30.42] }, properties: { type: "street", name: "Mobile Highway", state: "Florida", postcode: "32502", countrycode: "US" } }] });
  }) as typeof fetch;
  const palafox = await suggestAddresses("400 S Palafox St", [], fetchImpl, { network: true });
  assert.equal(palafox[0]?.address1, "400 South Palafox Street");
  const mobile = await suggestAddresses("4200 Mobile Hwy", [], fetchImpl, { network: true });
  assert.equal(mobile[0]?.label, "4200 Mobile Highway, Pensacola, FL 32502", JSON.stringify(mobile));
});

test("a dropped Photon request is retried once", async () => {
  clearAddressCache();
  resetPhotonPause();
  let photonCalls = 0;
  const fetchImpl = (async (url: string | URL) => {
    const href = String(url);
    if (href.includes("census.gov")) return json({ result: { addressMatches: [] } });
    photonCalls += 1;
    if (photonCalls === 1) return json({ message: "busy" }, 503);
    return json({ features: [house("1750", "Creighton Road", "Pensacola", "Florida", "32504", -87.19, 30.5)] });
  }) as typeof fetch;
  const result = await suggestAddresses("1750 Creighton Rd", [], fetchImpl, { network: true });
  assert.equal(result[0]?.label, "1750 Creighton Road, Pensacola, FL 32504");
});

test("a 400 sq ft flake line saves its quantity and totals $2,600 at $6.50 / sq ft", async () => {
  const ctx = createContext();
  const { token } = await login(ctx.app, "dmenke2222@gmail.com");
  const created = (await (await ctx.app.request("/estimates", { method: "POST", headers: auth(token), body: JSON.stringify({ firstName: "Sample", lastName: "Qty" }) })).json()) as { estimate: { id: string; options: { id: string }[] } };
  const id = created.estimate.id;
  const saved = await ctx.app.request(`/estimates/${id}`, {
    method: "PATCH",
    headers: auth(token),
    body: JSON.stringify({ optionId: created.estimate.options[0].id, lines: [{ kind: "service", name: "Full-broadcast flake system", color: "Domino", unit: "sq ft", qty: 400, unitPrice: 6.5 }] }),
  });
  assert.equal(saved.status, 200);
  const body = (await (await ctx.app.request(`/estimates/${id}`, { headers: auth(token) })).json()) as { estimate: { subtotal: number; options: { lines: { qty: number; total?: number; color: string | null }[] }[] } };
  const line = body.estimate.options[0].lines[0];
  assert.equal(line.qty, 400);
  assert.equal(line.color, "Domino");
  assert.equal(body.estimate.subtotal, 2600);
});

test("when Photon refuses the connection, Census (with the service-area state added) still finds the house, and Photon is paused", async () => {
  clearAddressCache();
  resetPhotonPause();
  const calls: string[] = [];
  const fetchImpl = (async (url: string | URL) => {
    const href = decodeURIComponent(String(url));
    calls.push(href);
    if (href.includes("photon")) throw new TypeError("fetch failed");
    if (href.includes("Creighton Rd, FL")) return json({ result: { addressMatches: [{ coordinates: { x: -87.19, y: 30.5 }, addressComponents: { streetName: "CREIGHTON", suffixType: "RD", city: "PENSACOLA", state: "FL", zip: "32504" } }] } });
    return json({ result: { addressMatches: [] } });
  }) as typeof fetch;
  const result = await suggestAddresses("1750 Creighton Rd", [], fetchImpl, { network: true });
  assert.equal(result[0]?.label, "1750 Creighton Rd, Pensacola, FL 32504", JSON.stringify(result));
  const photonBefore = calls.filter((href) => href.includes("photon")).length;
  clearAddressCache();
  await suggestAddresses("1750 Creighton Road", [], fetchImpl, { network: true });
  assert.equal(calls.filter((href) => href.includes("photon")).length, photonBefore, "Photon is not asked again while paused");
  resetPhotonPause();
});

test("a direction letter (400 S Palafox St) still gets the Census lookup with the state added", async () => {
  clearAddressCache();
  resetPhotonPause();
  const asked: string[] = [];
  const fetchImpl = (async (url: string | URL) => {
    const href = decodeURIComponent(String(url));
    asked.push(href);
    if (href.includes("photon")) return json({ features: [] });
    if (href.includes("400 S Palafox St, FL")) return json({ result: { addressMatches: [{ coordinates: { x: -87.21, y: 30.41 }, addressComponents: { preDirection: "S", streetName: "PALAFOX", suffixType: "ST", city: "PENSACOLA", state: "FL", zip: "32502" } }] } });
    return json({ result: { addressMatches: [] } });
  }) as typeof fetch;
  const result = await suggestAddresses("400 S Palafox St", [], fetchImpl, { network: true });
  assert.equal(result[0]?.label, "400 S Palafox St, Pensacola, FL 32502", JSON.stringify({ result, asked }));
});
