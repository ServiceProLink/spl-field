import assert from "node:assert/strict";
import test from "node:test";
import { driveMilesBetween, haversineMiles, nearestNeighborOrder, optimizeStopOrder, routeTotals, twoOptOrder } from "./routeOptimize.js";

const gulf = { id: "gulf", lat: 30.357, lng: -87.164 };
const pensacola = { id: "pcola", lat: 30.421, lng: -87.217 };
const navarre = { id: "navarre", lat: 30.401, lng: -86.863 };
const destin = { id: "destin", lat: 30.394, lng: -86.496 };

test("haversine is zero for the same point and grows with distance", () => {
  assert.equal(haversineMiles(gulf, gulf), 0);
  assert.ok(haversineMiles(gulf, pensacola) < haversineMiles(gulf, destin));
  assert.ok(driveMilesBetween(gulf, pensacola) > haversineMiles(gulf, pensacola));
});

test("nearest neighbor from Gulf Breeze visits Pensacola before Destin", () => {
  const ordered = nearestNeighborOrder([destin, pensacola, navarre], gulf);
  assert.deepEqual(
    ordered.map((stop) => stop.id),
    ["pcola", "navarre", "destin"],
  );
});

test("2-opt shortens a crossed path", () => {
  const crossed = [pensacola, destin, navarre];
  const improved = twoOptOrder(crossed, gulf);
  assert.ok(routeTotals(improved, gulf).miles <= routeTotals(crossed, gulf).miles);
  const optimized = optimizeStopOrder([destin, pensacola, navarre], gulf);
  assert.equal(optimized.length, 3);
  assert.ok(routeTotals(optimized, gulf).minutes > 0);
});
