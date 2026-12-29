import assert from "node:assert/strict";
import test from "node:test";
import { buildTextureMips, sampleTrilinear } from "./public-visualizer-render";

function checkerboard(size: number) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const on = (x + y) % 2 === 0;
      const i = (y * size + x) * 4;
      data[i] = on ? 255 : 0;
      data[i + 1] = on ? 255 : 0;
      data[i + 2] = on ? 255 : 0;
      data[i + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

test("mipmapped trilinear sampling averages a minified checkerboard instead of picking one texel", () => {
  const tex = checkerboard(8);
  const mips = buildTextureMips(tex);
  assert.ok(mips.levels.length >= 4);
  const nearest = sampleTrilinear(mips, 0.1, 0.1, 0);
  const filtered = sampleTrilinear(mips, 0.1, 0.1, 3);
  assert.ok(nearest[0] > 200, "LOD 0 should stay near the white checker square");
  assert.ok(filtered[0] > 90 && filtered[0] < 170, `high LOD should blend toward mid-gray, got ${filtered[0]}`);
});
