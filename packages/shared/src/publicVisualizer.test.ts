import assert from "node:assert/strict";
import test from "node:test";
import { COLOR_FILTERS, SAMPLE_ROOMS, defaultFloorCatalog, normalizeCustomBlend } from "./publicVisualizer";

test("default catalog covers every floor system and color filter", () => {
  const catalog = defaultFloorCatalog();
  for (const system of ["flake", "quartz", "metallic", "solid", "stain"] as const) {
    assert.ok(catalog.some((item) => item.system === system), system);
  }
  for (const filter of COLOR_FILTERS) {
    assert.ok(catalog.some((item) => item.filters.includes(filter)), filter);
  }
  assert.equal(SAMPLE_ROOMS.length, 6);
  const flakeNames = catalog.filter((item) => item.system === "flake").map((item) => item.name);
  assert.equal(flakeNames.filter((name) => name === "Granite").length, 1);
  assert.equal(new Set(flakeNames).size, flakeNames.length);
  const granite = catalog.find((item) => item.system === "flake" && item.name === "Granite");
  assert.equal(granite?.id, "preset_granite");
  assert.equal(granite?.image, "/flake/granite.jpg");
});

test("basement floor mask cuts the left column out of the coating", () => {
  const basement = SAMPLE_ROOMS.find((item) => item.id === "basement");
  assert.ok(basement);
  const leftWall = basement.mask.filter((point) => point[0] <= 0.13 && point[1] < 0.9);
  assert.ok(leftWall.some((point) => point[0] >= 0.10 && point[0] <= 0.12 && point[1] <= 0.56), "mask should meet the floor just right of the column");
  assert.ok(leftWall.some((point) => point[0] >= 0.10 && point[0] <= 0.12 && point[1] >= 0.60), "mask should follow the column down to its base");
  assert.ok(basement.mask.some((point) => point[0] === 0 && point[1] >= 0.63 && point[1] <= 0.64), "floor in front of the column stays inside the mask");
  assert.equal(basement.mask.some((point) => point[0] === 0 && point[1] < 0.63), false);
});

test("custom blend validation normalizes shares to 100 and rejects bad mixes", () => {
  const ok = normalizeCustomBlend({
    chipSize: '1/8"',
    chips: [
      { name: "Black", hex: "#1A1A1A", percent: 1 },
      { name: "White", hex: "F4F1EA", percent: 1 },
    ],
  });
  assert.ok(ok);
  assert.equal(ok.chips.reduce((sum, chip) => sum + chip.percent, 0), 100);
  assert.equal(normalizeCustomBlend({ chipSize: "1/2\"", chips: [{ name: "Black", hex: "#1A1A1A", percent: 100 }] }), null);
  assert.equal(normalizeCustomBlend({ chipSize: '1/16"', chips: [] }), null);
  assert.equal(normalizeCustomBlend({ chipSize: '1/4"', chips: [{ name: "Bad", hex: "nope", percent: 100 }] }), null);
});
