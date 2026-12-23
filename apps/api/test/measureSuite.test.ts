import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login } from "./helpers";

const FT = 0.3048;
function rectangle(lat: number, lng: number, widthFt: number, depthFt: number) {
  const dLat = ((depthFt * FT) / 6378137) * (180 / Math.PI);
  const dLng = ((widthFt * FT) / (6378137 * Math.cos((lat * Math.PI) / 180))) * (180 / Math.PI);
  return [{ lat, lng }, { lat, lng: lng + dLng }, { lat: lat + dLat, lng: lng + dLng }, { lat: lat + dLat, lng }];
}

test("Esri tiles require a session and stay on the API proxy", async () => {
  const ctx = createContext();
  const denied = await ctx.app.request("/maps/esri/tile/19/1/1");
  assert.equal(denied.status, 401);
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const previous = process.env.SATELLITE_MEASURE;
  process.env.SATELLITE_MEASURE = "1";
  try {
    const bad = await ctx.app.request("/maps/esri/tile/99/1/1", { headers: auth(dawn.token) });
    assert.equal(bad.status, 400);
    const config = await ctx.app.request("/maps/esri/config", { headers: auth(dawn.token) });
    assert.equal(config.status, 200);
    const body = (await config.json()) as { allowed: boolean };
    assert.equal(body.allowed, true);
  } finally {
    if (previous === undefined) delete process.env.SATELLITE_MEASURE;
    else process.env.SATELLITE_MEASURE = previous;
  }
});

test("production without an Esri token hides keyless satellite measuring", async () => {
  const saved = { node: process.env.NODE_ENV, demo: process.env.DEMO_MODE, sat: process.env.SATELLITE_MEASURE, key: process.env.ESRI_API_KEY, arc: process.env.ARCGIS_TOKEN };
  process.env.NODE_ENV = "production";
  delete process.env.DEMO_MODE;
  process.env.SATELLITE_MEASURE = "1";
  delete process.env.ESRI_API_KEY;
  delete process.env.ARCGIS_TOKEN;
  try {
    const { satelliteMeasureOn } = await import("../src/services/capabilities");
    assert.equal(satelliteMeasureOn(), false);
    process.env.ESRI_API_KEY = "test-esri-token";
    assert.equal(satelliteMeasureOn(), true);
  } finally {
    for (const [key, value] of Object.entries({ NODE_ENV: saved.node, DEMO_MODE: saved.demo, SATELLITE_MEASURE: saved.sat, ESRI_API_KEY: saved.key, ARCGIS_TOKEN: saved.arc })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("lead measurements save, keep history, and follow the lead onto the estimate", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const created = await ctx.app.request("/leads", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Sample", lastName: "Lead", phone: "850-555-0111", address1: "100 Sample St", city: "Pensacola", state: "FL", postalCode: "32502" }),
  });
  assert.equal(created.status, 201);
  const lead = ((await created.json()) as { lead: { id: string } }).lead;
  const areas = [{ label: "Driveway", kind: "driveway", source: "satellite", geometry: { type: "geo", points: rectangle(30.4113, -87.2169, 24, 40) } }];
  const put = await ctx.app.request(`/leads/${lead.id}/measurements`, { method: "PUT", headers: auth(dawn.token), body: JSON.stringify({ areas }) });
  assert.equal(put.status, 200);
  const saved = (await put.json()) as { areas: { sqFt: number; linearFt: number }[]; totalSqFt: number; totalLinearFt: number; history: unknown[] };
  assert.ok(saved.totalSqFt >= 959 && saved.totalSqFt <= 962);
  assert.ok(saved.totalLinearFt > 120);
  assert.ok(saved.history.length >= 1);
  const converted = await ctx.app.request(`/leads/${lead.id}/convert`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ target: "estimate" }) });
  assert.equal(converted.status, 201);
  const { estimateId } = (await converted.json()) as { estimateId: string };
  const onEstimate = (await (await ctx.app.request(`/estimates/${estimateId}/measurements`, { headers: auth(dawn.token) })).json()) as { areas: { label: string }[] };
  assert.equal(onEstimate.areas[0]?.label, "Driveway");
});

test("manual sq ft and stem wall save, calc uses company waste, Apply to Estimate writes material lines", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const created = await ctx.app.request("/estimates", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Sample", lastName: "Calc", phone: "850-555-0198", email: "", address1: "100 Sample St", city: "Pensacola", state: "FL", postalCode: "32502", summary: "Garage", scheduledStart: null, scheduledEnd: null, assigneeUserId: null }),
  });
  const estimate = ((await created.json()) as { estimate: { id: string; options: { id: string }[] } }).estimate;
  await ctx.app.request(`/estimates/${estimate.id}`, {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ optionId: estimate.options[0].id, lines: [{ kind: "service", name: "Full-broadcast flake system", unit: "sq ft", qty: 1, unitPrice: 6.5 }] }),
  });
  const put = await ctx.app.request(`/estimates/${estimate.id}/measurements`, {
    method: "PUT",
    headers: auth(dawn.token),
    body: JSON.stringify({
      areas: [
        { label: "Garage", kind: "garage", source: "manual", geometry: { type: "none" }, sqFt: 400 },
        { label: "Stem wall", kind: "stem_wall", source: "manual", geometry: { type: "none" }, linearFt: 40, heightFt: 1 },
      ],
    }),
  });
  assert.equal(put.status, 200);
  const measured = (await put.json()) as { totalSqFt: number; totalLinearFt: number };
  assert.equal(measured.totalSqFt, 440);
  assert.ok(measured.totalLinearFt >= 40);

  const settings = await ctx.app.request("/settings/measure", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ wasteFactorPct: 10, includePrimerDefault: true }) });
  assert.equal(settings.status, 200);

  const calc = await ctx.app.request(`/estimates/${estimate.id}/measurements/calc`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ includePrimer: true }) });
  assert.equal(calc.status, 200);
  const preview = (await calc.json()) as { calc: { billableSqFt: number; primerGallons: number; flakeBoxes: number; crewHours: number } };
  assert.ok(preview.calc.billableSqFt >= 484 && preview.calc.billableSqFt <= 484.2);
  assert.ok(preview.calc.primerGallons > 0);
  assert.ok(preview.calc.flakeBoxes >= 3);
  assert.ok(preview.calc.crewHours > 0);

  const applied = await ctx.app.request(`/estimates/${estimate.id}/measurements/apply-materials`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ optionId: estimate.options[0].id, includePrimer: true }),
  });
  assert.equal(applied.status, 200);
  const result = (await applied.json()) as { estimate: { options: { lines: { name: string; qty: number }[] }[] }; calc: { billableSqFt: number } };
  const lines = result.estimate.options[0].lines;
  assert.equal(lines.find((line) => line.name === "Full-broadcast flake system")?.qty, Math.ceil(result.calc.billableSqFt));
  assert.ok(lines.some((line) => /base coat|foundation/i.test(line.name)));
  assert.ok(lines.some((line) => /topcoat|final/i.test(line.name)));
  assert.ok(lines.some((line) => /flake/i.test(line.name) && line.name !== "Full-broadcast flake system"));
  const flakeLine = lines.find((line) => /flake/i.test(line.name) && line.name !== "Full-broadcast flake system") as { name: string; qty: number; unit?: string | null } | undefined;
  assert.ok(flakeLine && flakeLine.qty < 20, "flake qty is boxes, not square feet");
  const blob = JSON.stringify(result);
  assert.doesNotMatch(blob, /expansion joint|control joint/i);
});

test("Apply to Estimate leaves a flat-priced coating line alone and adds a sq ft line", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const created = await ctx.app.request("/estimates", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Sample", lastName: "Flat", phone: "850-555-0177", email: "", address1: "100 Sample St", city: "Pensacola", state: "FL", postalCode: "32502", summary: "Garage", scheduledStart: null, scheduledEnd: null, assigneeUserId: null }),
  });
  const estimate = ((await created.json()) as { estimate: { id: string; options: { id: string }[] } }).estimate;
  await ctx.app.request(`/estimates/${estimate.id}`, {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ optionId: estimate.options[0].id, lines: [{ kind: "service", name: "Garage floor coating", unit: "each", qty: 1, unitPrice: 1860 }] }),
  });
  await ctx.app.request(`/estimates/${estimate.id}/measurements`, {
    method: "PUT",
    headers: auth(dawn.token),
    body: JSON.stringify({ areas: [{ label: "Garage", kind: "garage", source: "manual", geometry: { type: "none" }, sqFt: 400 }] }),
  });
  const applied = await ctx.app.request(`/estimates/${estimate.id}/measurements/apply-materials`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ optionId: estimate.options[0].id }),
  });
  assert.equal(applied.status, 200);
  const lines = ((await applied.json()) as { estimate: { options: { lines: { name: string; qty: number; unitPrice: number }[] }[] } }).estimate.options[0].lines;
  const flat = lines.find((line) => line.name === "Garage floor coating")!;
  assert.equal(flat.qty, 1);
  assert.equal(flat.unitPrice, 1860);
  assert.ok(lines.some((line) => line.name !== "Garage floor coating" && line.qty >= 400 && line.qty < 500));
});
