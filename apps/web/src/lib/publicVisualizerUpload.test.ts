import assert from "node:assert/strict";
import test from "node:test";
import { publicPreviewRequestBody, validateVisualizerPhoto } from "./public-visualizer-upload";

test("upload validation rejects photos over 8 MB and non-image files", () => {
  assert.equal(validateVisualizerPhoto({ name: "garage.jpg", type: "image/jpeg", size: 8_000_001 }), "Photos need to be under 8 MB.");
  assert.equal(validateVisualizerPhoto({ name: "notes.txt", type: "text/plain", size: 1200 }), "Use a JPEG, PNG, or WebP photo.");
  assert.equal(validateVisualizerPhoto({ name: "floor.webp", type: "image/webp", size: 2400 }), null);
  assert.equal(validateVisualizerPhoto({ name: "patio.PNG", type: "", size: 2400 }), null);
});

test("preview requests omit customBlend unless a custom recipe is active", () => {
  const omitted = publicPreviewRequestBody({ dataBase64: "abc", blendId: "preset_granite", floorSystem: "flake", customBlend: null });
  assert.equal("customBlend" in omitted, false);
  const custom = publicPreviewRequestBody({
    dataBase64: "abc",
    blendId: "custom",
    floorSystem: "flake",
    customBlend: { chipSize: '1/8"', chips: [{ name: "Black", hex: "#1A1A1A", percent: 100 }] },
  });
  assert.ok(custom.customBlend);
});
