import assert from "node:assert/strict";
import test from "node:test";
import { applyHomography, getPerspectiveTransform, invertMat3 } from "./visualizer-geometry";

test("perspective transform maps quad corners onto the destination", () => {
  const src: [[number, number], [number, number], [number, number], [number, number]] = [
    [0, 0],
    [240, 0],
    [240, 160],
    [0, 160],
  ];
  const dst: [[number, number], [number, number], [number, number], [number, number]] = [
    [228, 470],
    [1058, 470],
    [1686, 719],
    [-398, 719],
  ];
  const h = getPerspectiveTransform(src, dst);
  for (let i = 0; i < 4; i += 1) {
    const mapped = applyHomography(h, src[i]![0], src[i]![1]);
    assert.ok(Math.abs(mapped[0] - dst[i]![0]) < 0.05, `x ${i}`);
    assert.ok(Math.abs(mapped[1] - dst[i]![1]) < 0.05, `y ${i}`);
  }
  const inv = invertMat3(h);
  const back = applyHomography(inv, dst[0]![0], dst[0]![1]);
  assert.ok(Math.abs(back[0] - src[0]![0]) < 0.05);
  assert.ok(Math.abs(back[1] - src[0]![1]) < 0.05);
});
