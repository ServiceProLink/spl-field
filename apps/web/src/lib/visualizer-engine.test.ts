import assert from "node:assert/strict";
import test from "node:test";
import { canvasPointToPhoto, photoContainRect, photoViewWindow } from "./visualizer-engine/camera-fit";
import { buildFlakeSilhouettes } from "./visualizer-engine/flake-shapes";
import { buildFlakeTile, chipPixelSize, chipStampCount, flakeColorCoverage, flakeRecipeKey } from "./visualizer-engine/flake-tile";
import { clampedPixelRatio, drawingBufferSize, MAX_DRAWING_PIXELS } from "./visualizer-engine/pixel-ratio";
import { buildFloorReflection, extractPhotoMaps, shadeFromRatio } from "./visualizer-engine/photo-maps";
import { footerHeightForWidth } from "./visualizer-engine/snapshot";

test("pixel ratio stays in 1..3 and under the 9.4 MP drawing-buffer cap", () => {
  assert.equal(clampedPixelRatio(800, 600, 0.5), 1);
  assert.equal(clampedPixelRatio(800, 600, 2), 2);
  assert.equal(clampedPixelRatio(800, 600, 4), 3);
  const huge = drawingBufferSize(3840, 2160, 3);
  assert.ok(huge.width * huge.height <= MAX_DRAWING_PIXELS + 4000);
  assert.ok(huge.pixelRatio < 3);
});

test("procedural flake silhouettes stay in the requested 15-20 range", () => {
  assert.equal(buildFlakeSilhouettes(18).length, 18);
  assert.ok(buildFlakeSilhouettes(4).length >= 15);
  assert.ok(buildFlakeSilhouettes(40).length <= 20);
});

test("flake tiles keep blend colors, shrink with chip size, and wrap at the edges", () => {
  const recipe = {
    chipSize: '1/4"' as const,
    chips: [
      { name: "F1050 Black", hex: "#3C3C3C", percent: 34 },
      { name: "F1090 Charcoal", hex: "#898A86", percent: 33 },
      { name: "F9964 Sky Blue", hex: "#A3B9C1", percent: 33 },
    ],
  };
  const large = buildFlakeTile(recipe);
  const small = buildFlakeTile({ ...recipe, chipSize: '1/32"' });
  assert.equal(large.width, 1024);
  assert.equal(large.height, 1024);
  assert.ok(chipPixelSize('1/4"') > chipPixelSize('1/32"'));
  assert.ok(chipStampCount('1/32"') > chipStampCount('1/4"'));
  assert.ok(chipStampCount('1/4"') <= 2200);
  assert.ok(flakeColorCoverage(large, "#3C3C3C") > 0.08);
  assert.ok(flakeColorCoverage(large, "#A3B9C1") > 0.08);
  assert.ok(flakeColorCoverage(large, "#D9C4A3") < 0.05);

  let leftHits = 0;
  let rightHits = 0;
  let leftCount = 0;
  let rightCount = 0;
  for (let y = 0; y < large.height; y += 8) {
    for (let x = 0; x < large.width; x += 8) {
      const i = (y * large.width + x) * 4;
      const black = large.data[i]! < 80 && large.data[i + 1]! < 80 && large.data[i + 2]! < 80;
      if (x < large.width / 2) {
        leftCount += 1;
        if (black) leftHits += 1;
      } else {
        rightCount += 1;
        if (black) rightHits += 1;
      }
    }
  }
  const leftShare = leftHits / leftCount;
  const rightShare = rightHits / rightCount;
  assert.ok(Math.abs(leftShare - rightShare) < 0.12, "chip colors must not band by x position");

  let wrapped = 0;
  for (let y = 0; y < large.height; y += 1) {
    if (large.data[(y * large.width) * 4 + 3]! > 40 && large.data[(y * large.width + 1023) * 4 + 3]! > 40) wrapped += 1;
  }
  assert.ok(wrapped > 8, "chips that meet the right edge should also appear on the left wrap");
  assert.notEqual(flakeRecipeKey(recipe), flakeRecipeKey({ ...recipe, chipSize: '1/8"' }));
  assert.ok(small.chipCount > large.chipCount);
});

test("branded snapshot footer grows on narrow exports so text is not cropped", () => {
  assert.ok(footerHeightForWidth(390) > footerHeightForWidth(1280));
});

test("neutral floor lighting keeps the selected blend at swatch brightness", () => {
  assert.ok(shadeFromRatio(1) > 0.99);
  assert.ok(shadeFromRatio(0.5) > 0.88);
  assert.ok(shadeFromRatio(0.5) < 1);
});

test("portrait photos letterbox and map canvas points back onto the photo", () => {
  const box = photoContainRect(390, 440, 720, 1280);
  assert.ok(box.w < 390);
  assert.equal(box.y, 0);
  const view = photoViewWindow(720, 1280, 1, 0, 0);
  const mapped = canvasPointToPhoto(box.x + box.w * 0.5, box.y + box.h * 0.5, box, view);
  assert.ok(Math.abs(mapped.x - 360) < 1);
  assert.ok(Math.abs(mapped.y - 640) < 1);
});

test("floor reflections mirror the room above the horizon onto the coated floor", () => {
  const width = 32;
  const height = 32;
  const pixels = new Uint8ClampedArray(width * height * 4);
  const mask = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      pixels[i] = y < 16 ? 240 : 40;
      pixels[i + 1] = y < 16 ? 240 : 40;
      pixels[i + 2] = y < 16 ? 250 : 40;
      pixels[i + 3] = 255;
      if (y >= 16) mask[y * width + x] = 1;
    }
  }
  const maps = extractPhotoMaps(pixels, width, height, mask);
  assert.equal(maps.horizon, 16);
  const reflection = buildFloorReflection(pixels, mask, width, height, 16);
  const lit = reflection[(20 * width + 16) * 4]!;
  assert.ok(lit > 80, `expected a bright mirrored reflection, got ${lit}`);
  assert.ok(maps.contact[(16 * width + 16)]! > maps.contact[(28 * width + 16)]!, "floor-wall contact should darken the back edge");
});

test("uploaded photos can drive contact AO and horizon from the depth fit", () => {
  const width = 24;
  const height = 24;
  const pixels = new Uint8ClampedArray(width * height * 4).fill(180);
  const mask = new Float32Array(width * height);
  const contactAo = new Float32Array(width * height);
  for (let y = 10; y < height; y += 1) {
    for (let x = 2; x < width - 2; x += 1) {
      mask[y * width + x] = 1;
      if (y === 10) contactAo[y * width + x] = 0.9;
    }
  }
  const maps = extractPhotoMaps(pixels, width, height, mask, { contactAo, horizon: 8 });
  assert.equal(maps.horizon, 8);
  assert.ok(maps.contact[10 * width + 12]! > 0.8);
});
