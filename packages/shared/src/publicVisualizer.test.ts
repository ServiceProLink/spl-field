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
