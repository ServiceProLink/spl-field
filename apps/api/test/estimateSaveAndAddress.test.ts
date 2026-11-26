import assert from "node:assert/strict";
import test from "node:test";
import { clearAddressCache, expandStreetWords, suggestAddresses } from "../src/services/addressSuggest";
import { auth, createContext, login } from "./helpers";

type Line = { name: string; description: string | null; color: string | null; qty: number; unitPrice: number };
type EstimateBody = { estimate: { id: string; options: { id: string; lines: Line[] }[]; customer?: { address1?: string | null; city?: string | null; postalCode?: string | null } } };

test("an estimate saved the way the office does it keeps its address and lines after a reload", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const created = await ctx.app.request("/estimates", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Sample", lastName: "Estimate", phone: "850-555-0142", email: "", address1: "1200 Gulf Breeze Parkway", city: "Gulf Breeze", state: "FL", postalCode: "32561", summary: "Garage floor", scheduledStart: null, scheduledEnd: null, assigneeUserId: null }),
  });
  assert.equal(created.status, 201);
  const estimate = (await created.json()) as EstimateBody;
  const id = estimate.estimate.id;
  const saved = await ctx.app.request(`/estimates/${id}`, {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({
      optionId: estimate.estimate.options[0].id,
      lines: [
        { kind: "service", name: "Full-broadcast flake system", description: "Grind, crack fill, full flake. Sample note.", color: "Domino", unit: "sq ft", qty: "450", unitPrice: 6.5 },
        { kind: "material", name: "Sample stem wall", description: "", color: "", qty: 1, unitPrice: "" },
      ],
    }),
  });
  assert.equal(saved.status, 200);
  const reloaded = await ctx.app.request(`/estimates/${id}`, { headers: auth(dawn.token) });
  assert.equal(reloaded.status, 200);
  const body = (await reloaded.json()) as EstimateBody;
  const lines = body.estimate.options[0].lines;
  assert.equal(lines.length, 2);
  assert.equal(lines[0].color, "Domino");
  assert.match(lines[0].description ?? "", /Sample note/);
  assert.equal(lines[0].qty, 450);
  assert.equal(lines[1].unitPrice, 0);
});

test("lines sent without an option id land on the first option instead of being dropped", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const created = await ctx.app.request("/estimates", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ firstName: "Sample", address1: "100 Sample Court" }) });
  const estimate = (await created.json()) as EstimateBody;
  const saved = await ctx.app.request(`/estimates/${estimate.estimate.id}`, {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ optionId: "", lines: [{ kind: "service", name: "Sample coat", color: "Gray", description: "Sample", qty: 2, unitPrice: 10 }] }),
  });
  assert.equal(saved.status, 200);
  const body = (await saved.json()) as EstimateBody;
  assert.equal(body.estimate.options[0].lines[0].color, "Gray");
});

test("street abbreviations are spelled out for the keyless address lookup", () => {
  assert.equal(expandStreetWords("1200 Gulf Breeze Pkwy"), "1200 Gulf Breeze Parkway");
  assert.equal(expandStreetWords("5 Via De Luna Dr."), "5 Via De Luna Drive");
});

test("a half-typed street gets suggestions with city, state and ZIP from the keyless provider", async () => {
  clearAddressCache();
  const fakeFetch = (async (url: string | URL) => {
    const href = String(url);
    if (href.includes("photon")) {
      return new Response(JSON.stringify({ features: [
        { properties: { type: "street", name: "Gulf Breeze Parkway", city: "Gulf Breeze", state: "Florida", postcode: "32561", countrycode: "US" } },
        { properties: { type: "street", name: "Other Road", city: "Elsewhere", state: "Florida", postcode: "32000", countrycode: "US" } },
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ result: { addressMatches: [] } }), { status: 200 });
  }) as typeof fetch;
  const result = await suggestAddresses("1200 Gulf Breeze Pkwy", [], fakeFetch, { network: true });
  const match = result.find((item) => item.address1 === "1200 Gulf Breeze Parkway");
  assert.ok(match, JSON.stringify(result));
  assert.equal(match?.city, "Gulf Breeze");
  assert.equal(match?.state, "FL");
  assert.equal(match?.postalCode, "32561");
  assert.ok(!result.some((item) => item.address1.includes("Other Road")));
});

test("a provider that fails still leaves the saved and sample streets", async () => {
  clearAddressCache();
  const failing = (async () => { throw new Error("network down"); }) as typeof fetch;
  const result = await suggestAddresses("Jubilee", [], failing, { network: true });
  assert.ok(result.some((item) => item.address1.includes("Jubilee")));
});
