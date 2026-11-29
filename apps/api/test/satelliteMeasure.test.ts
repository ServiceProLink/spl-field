import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login } from "./helpers";

// Sample geometry only (a made-up rectangle in a Pensacola street grid), no customer data.
const FT = 0.3048;
function rectangle(lat: number, lng: number, widthFt: number, depthFt: number) {
  const dLat = ((depthFt * FT) / 6378137) * (180 / Math.PI);
  const dLng = ((widthFt * FT) / (6378137 * Math.cos((lat * Math.PI) / 180))) * (180 / Math.PI);
  return [{ lat, lng }, { lat, lng: lng + dLng }, { lat: lat + dLat, lng: lng + dLng }, { lat: lat + dLat, lng }];
}
type Line = { id: string; name: string; qty: number; unitPrice: number; unitCost?: number; color: string | null };
type Est = { id: string; status: string; options: { id: string; lines: Line[] }[] };

async function setup() {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  const created = await ctx.app.request("/estimates", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Sample", lastName: "Measure", phone: "850-555-0199", email: "", address1: "100 Sample St", city: "Pensacola", state: "FL", postalCode: "32502", summary: "Driveway and patio", scheduledStart: null, scheduledEnd: null, assigneeUserId: null }),
  });
  assert.equal(created.status, 201);
  const estimate = ((await created.json()) as { estimate: Est }).estimate;
  const optionId = estimate.options[0].id;
  const saved = await ctx.app.request(`/estimates/${estimate.id}`, {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ optionId, lines: [{ kind: "service", name: "Full-broadcast flake system", color: "Domino", unit: "sq ft", qty: 1, unitPrice: 6.5, unitCost: 2.1 }, { kind: "service", name: "Crack repair", unit: "each", qty: 2, unitPrice: 150 }] }),
  });
  assert.equal(saved.status, 200);
  return { ctx, dawn, estimate, optionId };
}

const AREAS = [
  { label: "Driveway", kind: "driveway", source: "satellite", geometry: { type: "geo", points: rectangle(30.4113, -87.2169, 24, 40) } }, // 960
  { label: "Back patio", kind: "patio", source: "satellite", geometry: { type: "geo", points: rectangle(30.4111, -87.2166, 12, 20) } }, // 240
];

test("satellite areas save with the estimate, sq ft is computed on the server, and the job reads them", async () => {
  const { ctx, dawn, estimate } = await setup();
  const put = await ctx.app.request(`/estimates/${estimate.id}/measurements`, { method: "PUT", headers: auth(dawn.token), body: JSON.stringify({ areas: AREAS.map((a) => ({ ...a, sqFt: 5 })) }) });
  assert.equal(put.status, 200);
  const body = (await put.json()) as { areas: { id: string; sqFt: number; label: string }[]; totalSqFt: number; note: string };
  assert.equal(body.areas.length, 2);
  assert.ok(Math.abs(body.areas[0].sqFt - 960) < 2, `driveway ${body.areas[0].sqFt}`);
  assert.ok(Math.abs(body.areas[1].sqFt - 240) < 1);
  assert.ok(body.totalSqFt >= 1199 && body.totalSqFt <= 1202, `total ${body.totalSqFt}`);
  assert.match(body.note, /garage/i);

  // Reload keeps them; editing (drop one) replaces the set and keeps the id of the one left.
  const got = (await (await ctx.app.request(`/estimates/${estimate.id}/measurements`, { headers: auth(dawn.token) })).json()) as typeof body;
  assert.equal(got.areas.length, 2);
  const keep = got.areas[0];
  const edited = await ctx.app.request(`/estimates/${estimate.id}/measurements`, { method: "PUT", headers: auth(dawn.token), body: JSON.stringify({ areas: [{ ...AREAS[0], id: keep.id }] }) });
  const after = (await edited.json()) as typeof body;
  assert.equal(after.areas.length, 1);
  assert.equal(after.areas[0].id, keep.id);

  // Bad traces are refused.
  const bad = await ctx.app.request(`/estimates/${estimate.id}/measurements`, { method: "PUT", headers: auth(dawn.token), body: JSON.stringify({ areas: [{ source: "satellite", geometry: { type: "geo", points: [{ lat: 30, lng: -87 }, { lat: 30.1, lng: -87 }] } }] }) });
  assert.equal(bad.status, 400);

  // Copy to job: the job reads the same areas.
  const copy = await ctx.app.request(`/estimates/${estimate.id}/copy`, { method: "POST", headers: auth(dawn.token) });
  assert.equal(copy.status, 200);
  const { jobId } = (await copy.json()) as { jobId: string };
  const job = (await (await ctx.app.request(`/jobs/${jobId}/measurements`, { headers: auth(dawn.token) })).json()) as typeof body;
  assert.equal(job.areas.length, 1);
  assert.equal(job.areas[0].label, "Driveway");
});

test("apply puts the total into the picked line's qty and keeps price, cost and color", async () => {
  const { ctx, dawn, estimate, optionId } = await setup();
  await ctx.app.request(`/estimates/${estimate.id}/measurements`, { method: "PUT", headers: auth(dawn.token), body: JSON.stringify({ areas: AREAS }) });
  ctx.db.prepare(`UPDATE estimate_lines SET unit_cost = 2.1 WHERE name = 'Full-broadcast flake system' AND option_id = ?`).run(optionId);
  const flake = ((await (await ctx.app.request(`/estimates/${estimate.id}`, { headers: auth(dawn.token) })).json()) as { estimate: Est }).estimate.options[0].lines[0];
  const applied = await ctx.app.request(`/estimates/${estimate.id}/measurements/apply`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ optionId, lineId: flake.id }) });
  assert.equal(applied.status, 200);
  const result = (await applied.json()) as { applied: { qty: number; lineName: string }; estimate: Est };
  assert.ok(result.applied.qty >= 1199 && result.applied.qty <= 1202);
  const line = result.estimate.options[0].lines.find((l) => l.name === "Full-broadcast flake system")!;
  assert.equal(line.qty, result.applied.qty);
  assert.equal(line.unitPrice, 6.5);
  assert.equal(line.color, "Domino");
  const crack = result.estimate.options[0].lines.find((l) => l.name === "Crack repair")!;
  assert.equal(crack.qty, 2, "other lines untouched");
  const cost = ctx.db.prepare(`SELECT unit_cost FROM estimate_lines WHERE name = 'Full-broadcast flake system' AND option_id = ?`).get(optionId) as { unit_cost: number };
  assert.equal(cost.unit_cost, 2.1, "internal cost survives");

  // Only the driveway.
  const areas = ((await (await ctx.app.request(`/estimates/${estimate.id}/measurements`, { headers: auth(dawn.token) })).json()) as { areas: { id: string }[] }).areas;
  const one = (await (await ctx.app.request(`/estimates/${estimate.id}/measurements/apply`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ optionId, lineId: line.id, areaIds: [areas[0].id] }) })).json()) as { applied: { qty: number } };
  assert.ok(one.applied.qty >= 959 && one.applied.qty <= 962);

  // By row index (what the estimate screen sends): row 1 is Crack repair.
  const byRow = (await (await ctx.app.request(`/estimates/${estimate.id}/measurements/apply`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ optionId, lineIndex: 1 }) })).json()) as { applied: { lineName: string }; estimate: Est };
  assert.equal(byRow.applied.lineName, "Crack repair");
  assert.equal((await ctx.app.request(`/estimates/${estimate.id}/measurements/apply`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ optionId, lineIndex: 9 }) })).status, 404);

  // Or add a new line from the price book with that qty.
  const book = (await (await ctx.app.request("/price-book", { headers: auth(dawn.token) })).json()) as { services: { id: string; name: string; unitPrice: number }[] };
  const item = book.services[0];
  const added = (await (await ctx.app.request(`/estimates/${estimate.id}/measurements/apply`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ optionId, itemId: item.id }) })).json()) as { estimate: Est };
  const newLine = added.estimate.options[0].lines.at(-1)!;
  assert.equal(newLine.name, item.name);
  assert.equal(newLine.unitPrice, item.unitPrice);
  assert.ok(newLine.qty >= 1199 && newLine.qty <= 1202);
});

test("apply needs areas and a target, crew can't apply, other companies get 404, approved estimates are locked", async () => {
  const { ctx, dawn, estimate, optionId } = await setup();
  const none = await ctx.app.request(`/estimates/${estimate.id}/measurements/apply`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ optionId, itemId: "x" }) });
  assert.equal(none.status, 400);
  await ctx.app.request(`/estimates/${estimate.id}/measurements`, { method: "PUT", headers: auth(dawn.token), body: JSON.stringify({ areas: AREAS }) });
  const noTarget = await ctx.app.request(`/estimates/${estimate.id}/measurements/apply`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ optionId }) });
  assert.equal(noTarget.status, 400);

  const crew = await login(ctx.app, "concrete0079@gmail.com");
  assert.equal((await ctx.app.request(`/estimates/${estimate.id}/measurements/apply`, { method: "POST", headers: auth(crew.token), body: JSON.stringify({ optionId, itemId: "x" }) })).status, 403);
  assert.equal((await ctx.app.request(`/estimates/${estimate.id}/measurements`, { headers: auth(crew.token) })).status, 404, "unassigned crew can't read");

  const other = await login(ctx.app, "owner@demofloors.example");
  assert.equal((await ctx.app.request(`/estimates/${estimate.id}/measurements`, { headers: auth(other.token) })).status, 404);
  assert.equal((await ctx.app.request(`/estimates/${estimate.id}/measurements`, { method: "PUT", headers: auth(other.token), body: JSON.stringify({ areas: [] }) })).status, 404);

  ctx.db.prepare(`UPDATE estimates SET status = 'customer_approved' WHERE id = ?`).run(estimate.id);
  const lineId = (ctx.db.prepare(`SELECT id FROM estimate_lines WHERE option_id = ? ORDER BY position LIMIT 1`).get(optionId) as { id: string }).id;
  assert.equal((await ctx.app.request(`/estimates/${estimate.id}/measurements/apply`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ optionId, lineId }) })).status, 409);
});

test("AR areas (floor-plane meters) use the same model: saved next to satellite areas and counted in the total", async () => {
  const { ctx, dawn, estimate } = await setup();
  const ar = { label: "Garage (AR)", kind: "garage", source: "ar", geometry: { type: "local", units: "m", points: [{ x: 0, y: 0 }, { x: 6.1, y: 0 }, { x: 6.1, y: 7.3 }, { x: 0, y: 7.3 }] }, accuracy: { method: "lidar", estErrorPct: 2 }, capturedWith: "Sample iPhone Pro (LiDAR)" };
  const res = await ctx.app.request(`/estimates/${estimate.id}/measurements`, { method: "PUT", headers: auth(dawn.token), body: JSON.stringify({ areas: [AREAS[0], ar] }) });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { areas: { source: string; sqFt: number; accuracy: { method: string } | null }[]; totalSqFt: number };
  const garage = body.areas.find((a) => a.source === "ar")!;
  assert.ok(Math.abs(garage.sqFt - 479.3) < 0.2);
  assert.equal(garage.accuracy?.method, "lidar");
  assert.ok(body.totalSqFt >= 1439 && body.totalSqFt <= 1442, `total ${body.totalSqFt}`);
  const wrong = await ctx.app.request(`/estimates/${estimate.id}/measurements`, { method: "PUT", headers: auth(dawn.token), body: JSON.stringify({ areas: [{ ...ar, geometry: AREAS[0].geometry }] }) });
  assert.equal(wrong.status, 400, "an AR area must carry floor-plane points");
});
