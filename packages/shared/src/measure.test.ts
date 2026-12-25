import assert from "node:assert/strict";
import test from "node:test";
import { areaLinearFt, floorPlanFromGeometry, geoAreaSqM, geoPerimeterFt, geometrySqFt, localAreaSqM, localEdgeLengthsFt, localPerimeterFt, normalizeArea, rectangleFromFeet, SQFT_PER_SQM, totalLinearFt, totalSqFt, type GeoPoint } from "./measure.js";

// Sample spot (public, not a customer): a rectangle near downtown Pensacola, 24 ft x 30 ft.
const FT = 0.3048;
function rectangle(lat: number, lng: number, widthFt: number, depthFt: number): GeoPoint[] {
  const dLat = (depthFt * FT) / 6378137 * (180 / Math.PI);
  const dLng = (widthFt * FT) / (6378137 * Math.cos((lat * Math.PI) / 180)) * (180 / Math.PI);
  return [
    { lat, lng },
    { lat, lng: lng + dLng },
    { lat: lat + dLat, lng: lng + dLng },
    { lat: lat + dLat, lng },
  ];
}

test("geodesic area of a 24 x 30 ft rectangle is ~720 sq ft", () => {
  const sqft = geoAreaSqM(rectangle(30.4113, -87.2169, 24, 30)) * SQFT_PER_SQM;
  assert.ok(Math.abs(sqft - 720) < 720 * 0.002, `got ${sqft}`);
});

test("area does not depend on corner order or direction", () => {
  const pts = rectangle(30.4, -87.2, 40, 20);
  assert.equal(geometrySqFt({ type: "geo", points: pts }), geometrySqFt({ type: "geo", points: [...pts].reverse() }));
});

test("L-shaped driveway: 20x40 + 20x20 = 1200 sq ft", () => {
  const lat = 30.4;
  const lng = -87.2;
  const r = rectangle(lat, lng, 40, 40);
  const a = r[0];
  const b = r[1];
  const c = r[2];
  const midLat = (a.lat + c.lat) / 2;
  const midLng = (a.lng + b.lng) / 2;
  const L = [a, b, { lat: midLat, lng: b.lng }, { lat: midLat, lng: midLng }, { lat: c.lat, lng: midLng }, { lat: c.lat, lng: a.lng }];
  const sqft = geometrySqFt({ type: "geo", points: L });
  assert.ok(Math.abs(sqft - 1200) < 3, `got ${sqft}`);
});

test("perimeter of 24 x 30 rectangle ~108 ft", () => {
  assert.ok(Math.abs(geoPerimeterFt(rectangle(30.4, -87.2, 24, 30)) - 108) < 0.5);
});

test("AR local polygon: 6.1 m x 7.3 m garage", () => {
  assert.ok(Math.abs(localAreaSqM([{ x: 0, y: 0 }, { x: 6.1, y: 0 }, { x: 6.1, y: 7.3 }, { x: 0, y: 7.3 }]) - 44.53) < 0.001);
  assert.ok(Math.abs(geometrySqFt({ type: "local", units: "m", points: [{ x: 0, y: 0 }, { x: 6.1, y: 0 }, { x: 6.1, y: 7.3 }, { x: 0, y: 7.3 }] }) - 479.3) < 0.2);
});

test("total sums areas, can pick ids, rounds up to whole sq ft", () => {
  const areas = [{ id: "a", sqFt: 400.2 }, { id: "b", sqFt: 250.1 }, { id: "c", sqFt: 99.9 }];
  assert.equal(totalSqFt(areas), 751);
  assert.equal(totalSqFt(areas, ["a", "b"]), 651);
  assert.equal(totalSqFt([]), 0);
});

test("normalizeArea recomputes sq ft from geometry and ignores a client-sent number", () => {
  const result = normalizeArea({ label: "Driveway", kind: "driveway", source: "satellite", geometry: { type: "geo", points: rectangle(30.4, -87.2, 24, 30) }, sqFt: 99999 }, () => "x1");
  assert.ok(result.ok);
  if (result.ok) {
    assert.ok(Math.abs(result.area.sqFt - 720) < 2);
    assert.equal(result.area.id, "x1");
  }
});

test("manual rectangle and stem wall keep linear feet", () => {
  const rect = rectangleFromFeet(20, 24);
  assert.ok(Math.abs(geometrySqFt({ type: "local", units: "m", points: rect }) - 480) < 0.2);
  assert.ok(Math.abs(localPerimeterFt(rect) - 88) < 0.2);
  const wall = normalizeArea({ label: "Stem wall", kind: "stem_wall", source: "manual", geometry: { type: "none" }, linearFt: 42, heightFt: 1.5 }, () => "wall1");
  assert.equal(wall.ok, true);
  if (wall.ok) {
    assert.equal(wall.area.linearFt, 42);
    assert.equal(wall.area.sqFt, 63);
  }
  const driveway = normalizeArea({ source: "satellite", geometry: { type: "geo", points: rectangle(30.4, -87.2, 24, 30) } }, () => "d1");
  assert.equal(driveway.ok, true);
  if (driveway.ok) {
    assert.ok(areaLinearFt(driveway.area) > 100);
    assert.ok(totalLinearFt([driveway.area]) > 100);
  }
});

test("pool deck cutout subtracts inner water from gross sq ft", () => {
  const outer = rectangleFromFeet(40, 30);
  const pool = rectangleFromFeet(20, 12).map((point) => ({ x: point.x + 2, y: point.y + 2 }));
  const result = normalizeArea({
    label: "Pool deck",
    kind: "pool_deck",
    source: "ar",
    geometry: { type: "local", units: "m", points: outer },
    cutouts: [{ id: "pool1", label: "Pool", geometry: { type: "local", units: "m", points: pool } }],
  }, () => "deck1");
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.ok(Math.abs((result.area.grossSqFt ?? 0) - 1200) < 1);
    assert.ok(Math.abs((result.area.cutoutSqFt ?? 0) - 240) < 1);
    assert.ok(Math.abs(result.area.sqFt - 960) < 1);
    assert.ok((result.area.innerLinearFt ?? 0) > 60);
    assert.equal(result.area.cutouts?.[0]?.label, "Pool");
  }
});

test("walk-around floor plan lists each side, sq ft, and perimeter", () => {
  const points = rectangleFromFeet(20, 24);
  const sides = localEdgeLengthsFt(points);
  assert.equal(sides.length, 4);
  assert.ok(Math.abs(sides[0]! - 20) < 0.2);
  assert.ok(Math.abs(sides[1]! - 24) < 0.2);
  const plan = floorPlanFromGeometry({ type: "local", units: "m", points });
  assert.ok(plan);
  assert.equal(plan!.sides.length, 4);
  assert.ok(Math.abs(plan!.sqFt - 480) < 0.2);
  assert.ok(Math.abs(plan!.perimeterFt - 88) < 0.2);
});

test("normalizeArea rejects bad input", () => {
  assert.equal(normalizeArea({ source: "satellite", geometry: { type: "geo", points: [{ lat: 1, lng: 1 }, { lat: 1, lng: 2 }] } }, () => "x").ok, false);
  assert.equal(normalizeArea({ source: "satellite", geometry: { type: "geo", points: [{ lat: 100, lng: 1 }, { lat: 1, lng: 2 }, { lat: 2, lng: 2 }] } }, () => "x").ok, false);
  assert.equal(normalizeArea({ source: "ar", geometry: { type: "geo", points: rectangle(30, -87, 10, 10) } }, () => "x").ok, false);
  assert.equal(normalizeArea({ source: "satellite", geometry: { type: "geo", points: rectangle(30, -87, 1000, 1000) } }, () => "x").ok, false);
});
