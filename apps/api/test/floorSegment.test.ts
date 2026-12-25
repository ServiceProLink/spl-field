import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodeRaster, encodePng } from "../src/services/floorVisualizerImage";
import { decodePng } from "../src/services/png";
import { floorDepthModelPath } from "../src/services/floorDepth";
import { estimateFloorQuad, expandFloorQuadToMask, floorSegmentModelPath, maskBounds, refineFloorMask, segmentFloorPhoto } from "../src/services/floorSegment";
import { createContext, login } from "./helpers";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const GARAGE = path.join(ROOT, "apps/web/public/visualizer/rooms/2car-garage.jpg");
const PATIO = path.join(ROOT, "apps/web/public/visualizer/rooms/patio.jpg");

function coverage(maskPngBase64: string): { width: number; height: number; cover: number; top: number } {
  const decoded = decodePng(Buffer.from(maskPngBase64, "base64"));
  let cover = 0;
  let top = decoded.height;
  for (let y = 0; y < decoded.height; y += 1) {
    for (let x = 0; x < decoded.width; x += 1) {
      if (decoded.rgb[(y * decoded.width + x) * 3]! > 120) {
        cover += 1;
        if (y < top) top = y;
      }
    }
  }
  return { width: decoded.width, height: decoded.height, cover: cover / (decoded.width * decoded.height), top };
}

test("refineFloorMask keeps a bottom-connected floor and estimates a perspective quad", () => {
  const width = 40;
  const height = 30;
  const prob = new Float32Array(width * height);
  const rgb = Buffer.alloc(width * height * 3, 180);
  for (let y = 16; y < height; y += 1) {
    for (let x = 4; x < 36; x += 1) prob[y * width + x] = 0.92;
  }
  const mask = refineFloorMask(prob, rgb, width, height);
  let cover = 0;
  for (const value of mask) if (value > 0.5) cover += 1;
  assert.ok(cover > width * height * 0.2);
  const quad = estimateFloorQuad(mask, width, height);
  assert.equal(quad.quadImage.length, 4);
  assert.ok(quad.quadImage[0][1] <= 16);
  assert.ok(quad.worldInches.depth >= 120);
});

test("refineFloorMask keeps left, center, and right floor islands split by tires", () => {
  const width = 90;
  const height = 60;
  const prob = new Float32Array(width * height);
  const rgb = Buffer.alloc(width * height * 3, 176);
  for (let y = 28; y < height; y += 1) {
    for (let x = 4; x < 86; x += 1) prob[y * width + x] = 0.93;
  }
  // Two tire columns punch through the floor from mid-frame to the bottom edge.
  for (let y = 30; y < height; y += 1) {
    for (let x = 24; x <= 30; x += 1) prob[y * width + x] = 0.04;
    for (let x = 58; x <= 64; x += 1) prob[y * width + x] = 0.04;
  }
  const mask = refineFloorMask(prob, rgb, width, height);
  const sample = (x: number, y: number) => mask[y * width + x]!;
  assert.ok(sample(12, 48) > 0.5, `left island ${sample(12, 48)}`);
  assert.ok(sample(44, 48) > 0.5, `center island ${sample(44, 48)}`);
  assert.ok(sample(76, 48) > 0.5, `right island ${sample(76, 48)}`);
});

test("refineFloorMask fills small interior holes from cords and stains", () => {
  const width = 80;
  const height = 50;
  const prob = new Float32Array(width * height);
  const rgb = Buffer.alloc(width * height * 3, 168);
  for (let y = 22; y < height; y += 1) {
    for (let x = 6; x < 74; x += 1) prob[y * width + x] = 0.94;
  }
  for (let x = 18; x < 62; x += 1) prob[36 * width + x] = 0.05;
  for (let y = 32; y < 38; y += 1) {
    for (let x = 40; x < 46; x += 1) prob[y * width + x] = 0.08;
  }
  const mask = refineFloorMask(prob, rgb, width, height);
  assert.ok(mask[36 * width + 40]! > 0.5, "cord gap should be filled");
  assert.ok(mask[35 * width + 43]! > 0.5, "stain hole should be filled");
});

test("floorQuad covers the full mask bounding box with margin", () => {
  const width = 100;
  const height = 70;
  const mask = new Float32Array(width * height);
  for (let y = 30; y < 66; y += 1) {
    for (let x = 10; x < 90; x += 1) mask[y * width + x] = 1;
  }
  const tight = {
    quadImage: [
      [30, 34],
      [70, 34],
      [72, 60],
      [28, 60],
    ] as [[number, number], [number, number], [number, number], [number, number]],
    worldInches: { width: 240, depth: 160 },
  };
  const expanded = expandFloorQuadToMask(tight, mask, width, height);
  const bounds = maskBounds(mask, width, height);
  assert.ok(expanded.quadImage[0][0] <= bounds.minX, `left ${expanded.quadImage[0][0]} vs ${bounds.minX}`);
  assert.ok(expanded.quadImage[3][0] <= bounds.minX, `front left ${expanded.quadImage[3][0]}`);
  assert.ok(expanded.quadImage[1][0] >= bounds.maxX, `right ${expanded.quadImage[1][0]} vs ${bounds.maxX}`);
  assert.ok(expanded.quadImage[2][0] >= bounds.maxX, `front right ${expanded.quadImage[2][0]}`);
  assert.ok(expanded.quadImage[0][1] <= bounds.minY, `back ${expanded.quadImage[0][1]} vs ${bounds.minY}`);
  assert.ok(expanded.quadImage[2][1] >= bounds.maxY, `front ${expanded.quadImage[2][1]} vs ${bounds.maxY}`);
  const estimated = estimateFloorQuad(mask, width, height);
  assert.ok(estimated.quadImage[0][0] <= bounds.minX);
  assert.ok(estimated.quadImage[1][0] >= bounds.maxX);
  assert.ok(estimated.quadImage[2][1] >= bounds.maxY);
});

test("estimateFloorQuad keeps the front edge on the mask instead of the image bottom", () => {
  const width = 40;
  const height = 60;
  const mask = new Float32Array(width * height);
  for (let y = 22; y <= 38; y += 1) {
    for (let x = 6; x < 34; x += 1) mask[y * width + x] = 1;
  }
  const quad = estimateFloorQuad(mask, width, height);
  assert.ok(quad.quadImage[2][1] >= 38, `front y ${quad.quadImage[2][1]}`);
  assert.ok(quad.quadImage[3][1] >= 38, `front y ${quad.quadImage[3][1]}`);
  assert.ok(quad.quadImage[2][1] <= 46, `front y should stay near the mask, got ${quad.quadImage[2][1]}`);
  assert.ok(quad.quadImage[3][1] <= 46, `front y should stay near the mask, got ${quad.quadImage[3][1]}`);
});

test("public and estimator segment-floor endpoints return an AI mask for a garage photo", async () => {
  assert.ok(floorSegmentModelPath(), "SegFormer model file must be present for floor segmentation");
  const ctx = createContext();
  const photo = readFileSync(GARAGE).toString("base64");
  const started = Date.now();
  const publicRes = await ctx.app.request("/public/visualizer/fortress/segment-floor", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dataBase64: photo }),
  });
  const publicBody = JSON.parse(await publicRes.text()) as { mode: string; width: number; height: number; maskPngBase64: string; lightingPngBase64: string; aoPngBase64?: string; depthMode?: string; horizonY?: number; quad: { quadImage: number[][] }; latencyMs: number };
  assert.equal(publicRes.status, 200);
  assert.equal(publicBody.mode, "segformer");
  assert.equal(publicBody.width, 1280);
  assert.equal(publicBody.height, 720);
  assert.ok(publicBody.lightingPngBase64.length > 100);
  assert.equal(publicBody.quad.quadImage.length, 4);
  assert.ok(floorDepthModelPath(), "Depth Anything model file must be present");
  assert.equal(publicBody.depthMode, "depth-anything");
  assert.ok((publicBody.aoPngBase64 ?? "").length > 100);
  assert.ok(typeof publicBody.horizonY === "number");
  const backWidth = (publicBody.quad.quadImage[1]?.[0] ?? 0) - (publicBody.quad.quadImage[0]?.[0] ?? 0);
  const frontWidth = (publicBody.quad.quadImage[2]?.[0] ?? 0) - (publicBody.quad.quadImage[3]?.[0] ?? 0);
  assert.ok(backWidth > 80 && frontWidth > backWidth * 0.9, `quad widths back=${backWidth} front=${frontWidth}`);
  const garage = coverage(publicBody.maskPngBase64);
  assert.ok(garage.cover > 0.22 && garage.cover < 0.55, `garage coverage ${garage.cover}`);
  assert.ok(garage.top > 280, `garage mask should start near the back wall, got y=${garage.top}`);
  assert.ok(Date.now() - started < 25_000);

  const owner = await login(ctx.app, "rickmauro1@hotmail.com");
  const authed = await ctx.app.request("/visualizer/segment-floor", {
    method: "POST",
    headers: { authorization: `Bearer ${owner.token}`, "content-type": "application/json" },
    body: JSON.stringify({ dataBase64: photo }),
  });
  assert.equal(authed.status, 200);
  const authedBody = JSON.parse(await authed.text()) as { mode: string };
  assert.equal(authedBody.mode, "segformer");
});

test("segment-floor detects outdoor patio concrete and rejects a missing company", async () => {
  const ctx = createContext();
  const photo = readFileSync(PATIO).toString("base64");
  const response = await ctx.app.request("/public/visualizer/fortress/segment-floor", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dataBase64: photo }),
  });
  const body = JSON.parse(await response.text()) as { mode: string; maskPngBase64: string };
  assert.equal(response.status, 200);
  assert.equal(body.mode, "segformer");
  const patio = coverage(body.maskPngBase64);
  assert.ok(patio.cover > 0.28, `patio coverage ${patio.cover}`);
  const missing = await ctx.app.request("/public/visualizer/not-a-company/segment-floor", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dataBase64: photo }),
  });
  assert.equal(missing.status, 404);
});

test("segment-floor keeps a portrait upload mask on the photo floor instead of the letterbox", async () => {
  const ctx = createContext();
  const decoded = decodeRaster(readFileSync(GARAGE), "image/jpeg");
  assert.ok(decoded);
  const width = 720;
  const height = 1280;
  const rgb = Buffer.alloc(width * height * 3, 42);
  const scaledH = Math.round((width * decoded.height) / decoded.width);
  const top = 280;
  for (let y = 0; y < scaledH; y += 1) {
    const sy = Math.min(decoded.height - 1, Math.floor((y + 0.5) * decoded.height / scaledH));
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(decoded.width - 1, Math.floor((x + 0.5) * decoded.width / width));
      const src = (sy * decoded.width + sx) * 3;
      const dst = ((top + y) * width + x) * 3;
      rgb[dst] = decoded.rgb[src]!;
      rgb[dst + 1] = decoded.rgb[src + 1]!;
      rgb[dst + 2] = decoded.rgb[src + 2]!;
    }
  }
  const png = encodePng(width, height, rgb);
  const response = await ctx.app.request("/public/visualizer/fortress/segment-floor", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dataBase64: png.toString("base64") }),
  });
  const body = JSON.parse(await response.text()) as { maskPngBase64: string; height: number; quad: { quadImage: number[][] } };
  assert.equal(response.status, 200);
  const decodedMask = decodePng(Buffer.from(body.maskPngBase64, "base64"));
  let floorHits = 0;
  let padHits = 0;
  const floorTop = top + Math.floor(scaledH * 0.62);
  const floorBottom = top + scaledH - 2;
  for (let y = 0; y < decodedMask.height; y += 1) {
    for (let x = 0; x < decodedMask.width; x += 2) {
      const on = decodedMask.rgb[(y * decodedMask.width + x) * 3]! > 120;
      if (!on) continue;
      if (y >= floorTop && y <= floorBottom) floorHits += 1;
      if (y > floorBottom + 8) padHits += 1;
    }
  }
  assert.ok(floorHits > 800, `floor hits ${floorHits}`);
  assert.ok(padHits < floorHits * 0.15, `letterbox hits ${padHits} vs floor ${floorHits}`);
  assert.ok((body.quad.quadImage[2]?.[1] ?? height) < height - 40);
});

test("segment-floor rejects a non-image upload", async () => {
  const ctx = createContext();
  const response = await ctx.app.request("/public/visualizer/fortress/segment-floor", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dataBase64: Buffer.from("not-an-image").toString("base64") }),
  });
  assert.equal(response.status, 400);
});
