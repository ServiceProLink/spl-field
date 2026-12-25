import assert from "node:assert/strict";
import test from "node:test";
import {
  FLAKE_CHIP_COLORS,
  FLAKE_COLOR_FAMILIES,
  MAX_CUSTOM_BLEND_CHIPS,
  defaultCustomBlendChips,
  flakeChipByCode,
  flakeChipLabel,
  flakeChipsMatching,
} from "./flakeChipColors";

test("FloorWiz solid flake library has 124 unique coded colors and no fake white texture chips", () => {
  assert.equal(FLAKE_CHIP_COLORS.length, 124);
  assert.equal(new Set(FLAKE_CHIP_COLORS.map((chip) => chip.code)).size, 124);
  assert.equal(new Set(FLAKE_CHIP_COLORS.map((chip) => chip.name)).size, 124);
  assert.equal(FLAKE_CHIP_COLORS.some((chip) => chip.hex.toUpperCase() === "#FFFFFF"), false);
  assert.equal(flakeChipByCode("F1050")?.name, "Black");
  assert.equal(flakeChipByCode("f1820")?.hex, "#F0EFE8");
  assert.equal(flakeChipByCode("F1785")?.name, "Tan");
  assert.equal(flakeChipByCode("F1090")?.name, "Charcoal");
  assert.equal(flakeChipByCode("F9964")?.name, "Sky Blue");
  assert.equal(flakeChipLabel(flakeChipByCode("F1415")!), "F1415 Graphite");
  for (const family of FLAKE_COLOR_FAMILIES) {
    assert.ok(FLAKE_CHIP_COLORS.some((chip) => chip.family === family), family);
  }
  assert.equal(MAX_CUSTOM_BLEND_CHIPS, 12);
});

test("flake picker search matches code or name and family pills filter the library", () => {
  assert.deepEqual(flakeChipsMatching("F1090", null).map((chip) => chip.code), ["F1090"]);
  assert.ok(flakeChipsMatching("charcoal", null).some((chip) => chip.code === "F1090"));
  assert.ok(flakeChipsMatching("sky", "Blue").some((chip) => chip.code === "F9964"));
  assert.equal(flakeChipsMatching("sky", "Black").length, 0);
  assert.ok(flakeChipsMatching("", "Tan/Beige").every((chip) => chip.family === "Tan/Beige"));
  assert.ok(flakeChipsMatching("", "Tan/Beige").some((chip) => chip.code === "F1785"));
});

test("default custom blend uses real Torginol black, white, and charcoal chips", () => {
  const chips = defaultCustomBlendChips();
  assert.deepEqual(chips.map((chip) => chip.name), ["F1050 Black", "F1820 White", "F1090 Charcoal"]);
  assert.equal(chips.reduce((sum, chip) => sum + chip.percent, 0), 100);
});
