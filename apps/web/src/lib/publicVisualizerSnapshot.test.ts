import assert from "node:assert/strict";
import test from "node:test";
import {
  companyInitials,
  customRecipeTokens,
  formatCustomFinishTitle,
  formatCustomRecipe,
  formatPresetFinish,
  kebabCase,
  snapshotAccent,
  snapshotFilename,
  snapshotFinishLines,
  wrapRecipeTokens,
  type SnapshotFinish,
} from "./public-visualizer-snapshot";

const fortress = {
  name: "Fortress Floor Coatings of NWFL",
  slug: "fortress",
  phone: "(850) 860-1181",
  logoUrl: "http://127.0.0.1:4310/public/companies/fortress/logo",
  accent: "#ff7a1a",
};

test("snapshot filenames are sanitized lowercase kebab-case", () => {
  assert.equal(kebabCase("Fortress Floor Coatings of NWFL"), "fortress-floor-coatings-of-nwfl");
  assert.equal(
    snapshotFilename("Fortress", { kind: "preset", blendName: "Domino", system: "flake" }),
    "fortress-domino-preview.png",
  );
  assert.equal(
    snapshotFilename("acme coatings", { kind: "custom", blendName: "Custom 1/4\"", system: "flake", chipSize: '1/4"' }),
    "acme-coatings-custom-preview.png",
  );
  assert.equal(
    snapshotFilename("***", { kind: "preset", blendName: "???", blendId: "stock_domino", system: "flake" }),
    "floor-stock-domino-preview.png",
  );
});

test("preset footer lines include blend name and flake chip size", () => {
  const finish: SnapshotFinish = { kind: "preset", blendName: "Domino", system: "flake" };
  assert.equal(formatPresetFinish(finish), 'Domino • 1/4" Flake');
  assert.deepEqual(snapshotFinishLines(finish), { title: 'Domino • 1/4" Flake', recipe: "" });
  assert.equal(formatPresetFinish({ kind: "preset", blendName: "Shoreline Quartz", system: "quartz" }), "Shoreline Quartz • Quartz");
});

test("custom footer lines use the active chip size and Torginol recipe", () => {
  const chips = [
    { name: "F1050 Black", hex: "#3C3C3C", percent: 40 },
    { name: "F1820 White", hex: "#F0EFE8", percent: 30 },
    { name: "F1415 Graphite", hex: "#5C5F63", percent: 30 },
  ];
  assert.equal(formatCustomFinishTitle('1/4"'), 'Custom Blend • 1/4" Flake');
  assert.equal(formatCustomRecipe(chips), "F1050 Black 40% · F1820 White 30% · F1415 Graphite 30%");
  assert.deepEqual(
    snapshotFinishLines({ kind: "custom", blendName: "Custom", system: "flake", chipSize: '1/8"', chips }),
    { title: 'Custom Blend • 1/8" Flake', recipe: "F1050 Black 40% · F1820 White 30% · F1415 Graphite 30%" },
  );
});

test("custom recipes keep up to 12 chips and wrap onto extra lines", () => {
  const chips = Array.from({ length: 14 }, (_, index) => ({
    name: `F${1000 + index} Color${index}`,
    hex: "#336699",
    percent: index === 13 ? 4 : 8,
  }));
  const tokens = customRecipeTokens(chips);
  assert.equal(tokens.length, 12);
  const lines = wrapRecipeTokens(tokens, 220, (text) => text.length * 7, { dot: 10, gap: 6, separator: 10 });
  assert.ok(lines.length >= 2, "long recipes should wrap");
  assert.equal(lines.flat().length, 12);
  assert.ok(lines.every((line) => line.length >= 1));
});

test("company initials and accent fall back cleanly for any contractor", () => {
  assert.equal(companyInitials(fortress.name), "FF");
  assert.equal(companyInitials("Acme"), "AC");
  assert.equal(snapshotAccent(fortress), "#ff7a1a");
  assert.equal(snapshotAccent({ ...fortress, accent: null, accentColor: "#112233" }), "#112233");
  assert.equal(snapshotAccent({ ...fortress, accent: "orange", brandColor: "#445566" }), "#445566");
  assert.equal(snapshotAccent({ name: "X", slug: "x" }), "#ff7a1a");
});
