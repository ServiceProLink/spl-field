import assert from "node:assert/strict";
import test from "node:test";
import { estimateFloorQuad } from "../src/services/floorSegment";
import { buildContactAo, fitFloorQuadFromDepth, horizonFromDisparity, horizonFromPlane } from "../src/services/floorPlane";

function trapezoidScene(width: number, height: number) {
  const mask = new Float32Array(width * height);
  const depth = new Float32Array(width * height);
  const backY = Math.floor(height * 0.42);
  const frontY = height - 2;
  for (let y = 0; y < height; y += 1) {
    const t = (y - backY) / Math.max(1, frontY - backY);
    const inset = Math.round(width * (0.28 - 0.22 * Math.max(0, t)));
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      if (y >= backY && y <= frontY && x >= inset && x < width - inset) {
        mask[p] = 1;
        depth[p] = 0.7 + 4.4 * Math.max(0, t);
      } else {
        depth[p] = y < backY ? 0.55 : 5.2;
      }
    }
  }
  return { mask, depth, backY, frontY };
}

test("depth plane fit returns a perspective quad narrower at the back wall", () => {
  const width = 160;
  const height = 120;
  const { mask, depth, backY, frontY } = trapezoidScene(width, height);
  const fallback = estimateFloorQuad(mask, width, height);
  const fitted = fitFloorQuadFromDepth(mask, depth, width, height, fallback);
  const [bl, br, fr, fl] = fitted.quad.quadImage;
  assert.ok(br[0] - bl[0] < fr[0] - fl[0], "back edge should be narrower than the front edge");
  assert.ok(bl[1] >= backY - 4 && bl[1] <= backY + 10, `back y ${bl[1]}`);
  assert.ok(fr[1] >= frontY - 3, `front y ${fr[1]}`);
  assert.ok(fitted.quad.worldInches.depth >= 120);
  assert.ok(fitted.horizonY < bl[1] + 2);
});

test("contact AO is strongest where the floor meets a closer wall", () => {
  const width = 80;
  const height = 60;
  const { mask, depth } = trapezoidScene(width, height);
  const ao = buildContactAo(mask, depth, width, height);
  let edge = 0;
  let interior = 0;
  let edgeN = 0;
  let intN = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      if (mask[p]! < 0.5) continue;
      const border = mask[p - 1]! < 0.5 || mask[p + 1]! < 0.5 || mask[p - width]! < 0.5;
      if (border) {
        edge += ao[p]!;
        edgeN += 1;
      } else if (y > height * 0.7 && x > width * 0.4 && x < width * 0.6) {
        interior += ao[p]!;
        intN += 1;
      }
    }
  }
  assert.ok(edgeN > 8 && intN > 8);
  assert.ok(edge / edgeN > interior / intN + 0.15, `edge ${edge / edgeN} vs interior ${interior / intN}`);
});

test("horizonFromPlane stays above a typical floor band", () => {
  const y = horizonFromPlane({ nx: 0, ny: -0.82, nz: 0.57, d: 1.1 }, 1280, 720);
  assert.ok(y < 520);
});

test("disparity horizon sits above a receding floor", () => {
  const width = 160;
  const height = 120;
  const { mask, depth, backY } = trapezoidScene(width, height);
  const y = horizonFromDisparity(mask, depth, width, height);
  assert.ok(y != null && y < backY + 4, `horizon ${y} back ${backY}`);
});
