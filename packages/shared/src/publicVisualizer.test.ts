import assert from "node:assert/strict";
import test from "node:test";
import {
  CHIP_COLORS,
  COLOR_FILTERS,
  FLAKE_CHIP_SIZES,
  PREMIUM_FLAKE_NAMES,
  REMOVED_GENERIC_FLAKE_NAMES,
  DEFAULT_SAMPLE_ROOM_ID,
  SAMPLE_ROOMS,
  STOCKED_FLAKE_NAMES,
  type FloorSegmentDepthMode,
  defaultFloorCatalog,
  flakeBlendsInTier,
  normalizeCustomBlend,
  stockedFlakesHeading,
} from "./publicVisualizer";

test("default catalog covers every floor system and color filter", () => {
  const catalog = defaultFloorCatalog();
  for (const system of ["flake", "quartz", "metallic", "solid", "stain"] as const) {
    assert.ok(catalog.some((item) => item.system === system), system);
  }
  for (const filter of COLOR_FILTERS) {
    assert.ok(catalog.some((item) => item.filters.includes(filter)), filter);
  }
  assert.equal(SAMPLE_ROOMS.length, 6);
  assert.equal(SAMPLE_ROOMS[0]?.id, DEFAULT_SAMPLE_ROOM_ID);
  assert.deepEqual(SAMPLE_ROOMS.map((item) => item.label), [
    "2-Car Garage",
    "3-Car Garage",
    "Covered Patio",
    "Pool Deck",
    "Covered Porch",
    "Basement",
  ]);
  for (const room of SAMPLE_ROOMS) {
    assert.ok(room.maskImage?.startsWith("/visualizer/masks/"), room.id);
    assert.ok(room.floorQuad, room.id);
    assert.equal(room.image.includes("3d"), false, room.id);
  }
  const flake = catalog.filter((item) => item.system === "flake");
  const flakeNames = flake.map((item) => item.name);
  assert.equal(new Set(flakeNames).size, flakeNames.length);
  for (const banned of REMOVED_GENERIC_FLAKE_NAMES) {
    assert.equal(flakeNames.includes(banned), false, banned);
  }
  assert.deepEqual(flakeBlendsInTier(catalog, "stocked").map((item) => item.name), [...STOCKED_FLAKE_NAMES]);
  assert.deepEqual(flakeBlendsInTier(catalog, "premium").map((item) => item.name), [...PREMIUM_FLAKE_NAMES]);
  assert.ok(flakeBlendsInTier(catalog, "catalog").some((item) => item.name === "Gravel"));
  assert.ok(flakeBlendsInTier(catalog, "catalog").some((item) => item.name === "Nightfall"));
  for (const blend of flake) {
    assert.ok(blend.image?.startsWith("/flake/"), blend.name);
    assert.ok(blend.tier === "stocked" || blend.tier === "premium" || blend.tier === "catalog", blend.name);
  }
  assert.equal(stockedFlakesHeading("Fortress Floor Coatings", "fortress"), "Fortress Stocked Flakes");
  assert.equal(stockedFlakesHeading("Bayou Floors", "bayou-floors"), "Bayou Floors Stocked Flakes");
});

test("approved preset rooms keep pixel masks and the garage stem-wall maps", () => {
  const garage = SAMPLE_ROOMS.find((item) => item.id === "garage-2");
  const basement = SAMPLE_ROOMS.find((item) => item.id === "basement");
  const pool = SAMPLE_ROOMS.find((item) => item.id === "pool-deck");
  assert.equal(garage?.floorMaskImage, "/visualizer/masks/2car-garage-floor-mask.png");
  assert.equal(garage?.stemMaskImage, "/visualizer/masks/2car-garage-stem-baseboard-mask.png");
  assert.equal(basement?.maskImage, "/visualizer/masks/basement-mask.png");
  assert.equal(pool?.maskImage, "/visualizer/masks/pool-deck-mask.png");
  assert.ok(pool?.holes?.length);
});

test("segment-floor depth mode stays additive for older visualizer clients", () => {
  const modes: FloorSegmentDepthMode[] = ["depth-anything", "none"];
  assert.deepEqual(modes, ["depth-anything", "none"]);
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
  assert.ok(normalizeCustomBlend({ chipSize: '1/32"', chips: [{ name: "F1050 Black", hex: "#3C3C3C", percent: 100 }] }));
  const twelve = normalizeCustomBlend({
    chipSize: '1/4"',
    chips: Array.from({ length: 12 }, (_, index) => ({ name: `Chip ${index + 1}`, hex: "#3C3C3C", percent: 1 })),
  });
  assert.ok(twelve);
  assert.equal(twelve.chips.length, 12);
  assert.equal(normalizeCustomBlend({
    chipSize: '1/4"',
    chips: Array.from({ length: 13 }, (_, index) => ({ name: `Chip ${index + 1}`, hex: "#3C3C3C", percent: 1 })),
  }), null);
});

test("custom chip catalog is the 124-color Torginol library and all four chip sizes", () => {
  assert.equal(CHIP_COLORS.length, 124);
  assert.ok(CHIP_COLORS.some((chip) => chip.code === "F1050" && chip.name === "F1050 Black"));
  assert.equal(CHIP_COLORS.some((chip) => chip.name === "Tan" && chip.hex === "#C4A574"), false);
  assert.deepEqual([...FLAKE_CHIP_SIZES], ['1/4"', '1/8"', '1/16"', '1/32"']);
});
