import assert from "node:assert/strict";
import test from "node:test";
import { buildCustomFlakeTexture, customFlakeColorCoverage } from "./custom-flake-texture";

test("custom flake textures keep requested chip colors and shrink with chip size", () => {
  const recipe = {
    chipSize: '1/4"' as const,
    chips: [
      { name: "F1050 Black", hex: "#3C3C3C", percent: 34 },
      { name: "F1090 Charcoal", hex: "#898A86", percent: 33 },
      { name: "F9964 Sky Blue", hex: "#A3B9C1", percent: 33 },
    ],
  };
  const large = buildCustomFlakeTexture(recipe);
  const small = buildCustomFlakeTexture({ ...recipe, chipSize: '1/32"' });
  assert.equal(large.width, large.height);
  assert.ok(customFlakeColorCoverage(large, "#3C3C3C") > 0.12);
  assert.ok(customFlakeColorCoverage(large, "#898A86") > 0.12);
  assert.ok(customFlakeColorCoverage(large, "#A3B9C1") > 0.12);
  assert.ok(customFlakeColorCoverage(large, "#D9C4A3") < 0.04, "Tan should not appear unless it was chosen");

  const sample = (tex: typeof large, x: number, y: number) => {
    const i = (y * tex.width + x) * 4;
    return `${tex.data[i]},${tex.data[i + 1]},${tex.data[i + 2]}`;
  };
  let largeRuns = 0;
  let smallRuns = 0;
  for (let y = 20; y < 80; y += 1) {
    let prevL = sample(large, 0, y);
    let prevS = sample(small, 0, y);
    for (let x = 1; x < large.width; x += 1) {
      const nextL = sample(large, x, y);
      const nextS = sample(small, x, y);
      if (nextL !== prevL) largeRuns += 1;
      if (nextS !== prevS) smallRuns += 1;
      prevL = nextL;
      prevS = nextS;
    }
  }
  assert.ok(smallRuns > largeRuns, `1/32" chips should change color more often than 1/4" (${smallRuns} vs ${largeRuns})`);
});
