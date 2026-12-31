/**
 * Server-side floor segmentation for uploaded visualizer photos.
 *
 * Uses ADE20K SegFormer-B2 (ONNX, fp16) to find walkable floor, then edge-aware
 * post-processing so the mask hugs walls, columns, and corners. If the model is
 * missing, times out, or fails, a luminance fallback still returns a usable mask.
 * Depth Anything V2 Small then fits a perspective floor quad and contact AO map.
 * Depth failures keep the heuristic quad so older clients still get a coating.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FloorQuad } from "@serviceprolink/shared";
import * as ort from "onnxruntime-node";
import { ApiError } from "./errors";
import { estimateFloorDepth } from "./floorDepth";
import { buildContactAo, fitFloorQuadFromDepth } from "./floorPlane";
import { decodeRaster, encodePng, sniffImage, type Raster } from "./floorVisualizerImage";

const MAX_BYTES = 8_000_000;
const MAX_EDGE = 1600;
const MODEL_EDGE = 512;
const TIMEOUT_MS = 12_000;
function segmentTimeoutMs(): number {
  const raw = Number(process.env.FLOOR_SEGMENT_TIMEOUT_MS);
  return Number.isFinite(raw) && raw >= 1_000 ? raw : TIMEOUT_MS;
}
const MODEL_SHA256 = "79209c2663c66b35af907b9bfeab79570d396ab7c4d0c22a54814288538a8d1b";
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/** ADE20K walkable surfaces. Outdoor concrete is often labeled road/sidewalk/path. */
const FLOOR_CLASSES = [3, 6, 11, 52];
/** Classes that must never be coated. */
const BLOCK_CLASSES = [0, 1, 2, 4, 5, 8, 9, 12, 14, 17, 20, 21, 25, 32, 42, 48, 58, 66, 109];

export type FloorSegmentResult = {
  mode: "segformer" | "heuristic";
  width: number;
  height: number;
  maskPngBase64: string;
  lightingPngBase64: string;
  quad: FloorQuad;
  latencyMs: number;
  /** Contact AO: 0 = open floor, 1 = wall/object contact. */
  aoPngBase64?: string;
  depthMode?: "depth-anything" | "none";
  horizonY?: number;
  depthLatencyMs?: number;
};

type SessionState = { session: ort.InferenceSession; input: string; output: string };

let sessionPromise: Promise<SessionState | null> | null = null;
let inferChain: Promise<unknown> = Promise.resolve();

function modelCandidates(): string[] {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return [
    process.env.FLOOR_SEGMENT_MODEL?.trim() || "",
    path.join(process.cwd(), "models", "segformer-b2-ade20k-fp16.onnx"),
    path.join(here, "..", "..", "models", "segformer-b2-ade20k-fp16.onnx"),
    path.join(here, "..", "models", "segformer-b2-ade20k-fp16.onnx"),
  ].filter(Boolean);
}

export function floorSegmentModelPath(): string | null {
  for (const candidate of modelCandidates()) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function loadSession(): Promise<SessionState | null> {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const modelPath = floorSegmentModelPath();
      if (!modelPath) return null;
      const hash = createHash("sha256").update(readFileSync(modelPath)).digest("hex");
      if (hash !== MODEL_SHA256) {
        console.error("Floor segmentation model hash mismatch; using fallback detector.");
        return null;
      }
      const session = await ort.InferenceSession.create(modelPath, {
        executionProviders: ["cpu"],
        intraOpNumThreads: 2,
        interOpNumThreads: 1,
        enableCpuMemArena: false,
      });
      return { session, input: session.inputNames[0] ?? "pixel_values", output: session.outputNames[0] ?? "logits" };
    })().catch((error) => {
      console.error("Floor segmentation model failed to load", error instanceof Error ? error.message : error);
      sessionPromise = null;
      return null;
    });
  }
  return sessionPromise;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Floor segmentation timed out.")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const run = inferChain.then(work, work);
  inferChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Serialize SegFormer and depth so both ONNX sessions never peak together. */
export function enqueueFloorVision<T>(work: () => Promise<T>): Promise<T> {
  return enqueue(work);
}

function resizeRgb(src: Raster, width: number, height: number): Raster {
  if (src.width === width && src.height === height) return src;
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    const fy = ((y + 0.5) * src.height) / height - 0.5;
    const y0 = Math.max(0, Math.floor(fy));
    const y1 = Math.min(src.height - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < width; x += 1) {
      const fx = ((x + 0.5) * src.width) / width - 0.5;
      const x0 = Math.max(0, Math.floor(fx));
      const x1 = Math.min(src.width - 1, x0 + 1);
      const wx = fx - x0;
      for (let c = 0; c < 3; c += 1) {
        const v00 = src.rgb[(y0 * src.width + x0) * 3 + c]!;
        const v01 = src.rgb[(y0 * src.width + x1) * 3 + c]!;
        const v10 = src.rgb[(y1 * src.width + x0) * 3 + c]!;
        const v11 = src.rgb[(y1 * src.width + x1) * 3 + c]!;
        rgb[(y * width + x) * 3 + c] = Math.round((v00 * (1 - wx) + v01 * wx) * (1 - wy) + (v10 * (1 - wx) + v11 * wx) * wy);
      }
    }
  }
  return { width, height, rgb };
}

function fitRaster(src: Raster): Raster {
  const edge = Math.max(src.width, src.height);
  if (edge <= MAX_EDGE) return src;
  const scale = MAX_EDGE / edge;
  return resizeRgb(src, Math.max(1, Math.round(src.width * scale)), Math.max(1, Math.round(src.height * scale)));
}

function toTensor(rgb: Buffer, size: number): ort.Tensor {
  const data = new Float32Array(3 * size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = (y * size + x) * 3;
      for (let c = 0; c < 3; c += 1) {
        data[c * size * size + y * size + x] = (rgb[i + c]! / 255 - MEAN[c]!) / STD[c]!;
      }
    }
  }
  return new ort.Tensor("float32", data, [1, 3, size, size]);
}

function floorProbability(logits: Float32Array, classes: number, height: number, width: number): Float32Array {
  const prob = new Float32Array(height * width);
  const plane = height * width;
  for (let p = 0; p < plane; p += 1) {
    let max = -Infinity;
    for (let c = 0; c < classes; c += 1) max = Math.max(max, logits[c * plane + p]!);
    let sum = 0;
    const exps = new Float32Array(classes);
    for (let c = 0; c < classes; c += 1) {
      exps[c] = Math.exp(logits[c * plane + p]! - max);
      sum += exps[c]!;
    }
    let floor = 0;
    let block = 0;
    for (const c of FLOOR_CLASSES) floor += (exps[c] ?? 0) / sum;
    for (const c of BLOCK_CLASSES) block += (exps[c] ?? 0) / sum;
    prob[p] = Math.max(0, Math.min(1, floor * (1 - Math.min(0.9, block))));
  }
  return prob;
}

function upsampleProb(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y += 1) {
    const fy = ((y + 0.5) * sh) / dh - 0.5;
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(fy)));
    const y1 = Math.max(0, Math.min(sh - 1, y0 + 1));
    const wy = Math.max(0, Math.min(1, fy - y0));
    for (let x = 0; x < dw; x += 1) {
      const fx = ((x + 0.5) * sw) / dw - 0.5;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(fx)));
      const x1 = Math.max(0, Math.min(sw - 1, x0 + 1));
      const wx = Math.max(0, Math.min(1, fx - x0));
      const v00 = src[y0 * sw + x0]!;
      const v01 = src[y0 * sw + x1]!;
      const v10 = src[y1 * sw + x0]!;
      const v11 = src[y1 * sw + x1]!;
      out[y * dw + x] = (v00 * (1 - wx) + v01 * wx) * (1 - wy) + (v10 * (1 - wx) + v11 * wx) * wy;
    }
  }
  return out;
}

function grayOf(rgb: Buffer, n: number): Float32Array {
  const gray = new Float32Array(n);
  for (let p = 0; p < n; p += 1) {
    gray[p] = (0.299 * rgb[p * 3]! + 0.587 * rgb[p * 3 + 1]! + 0.114 * rgb[p * 3 + 2]!) / 255;
  }
  return gray;
}

function boxBlur(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const w = radius * 2 + 1;
  for (let y = 0; y < height; y += 1) {
    let sum = 0;
    for (let x = -radius; x <= radius; x += 1) sum += src[y * width + Math.max(0, Math.min(width - 1, x))]!;
    for (let x = 0; x < width; x += 1) {
      tmp[y * width + x] = sum / w;
      sum += src[y * width + Math.max(0, Math.min(width - 1, x + radius + 1))]! - src[y * width + Math.max(0, Math.min(width - 1, x - radius))]!;
    }
  }
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let y = -radius; y <= radius; y += 1) sum += tmp[Math.max(0, Math.min(height - 1, y)) * width + x]!;
    for (let y = 0; y < height; y += 1) {
      out[y * width + x] = sum / w;
      sum += tmp[Math.max(0, Math.min(height - 1, y + radius + 1)) * width + x]! - tmp[Math.max(0, Math.min(height - 1, y - radius)) * width + x]!;
    }
  }
  return out;
}

function guidedFilter(prob: Float32Array, gray: Float32Array, width: number, height: number, radius: number, eps: number): Float32Array {
  const n = width * height;
  const ones = gray;
  const meanI = boxBlur(ones, width, height, radius);
  const meanP = boxBlur(prob, width, height, radius);
  const corrI = new Float32Array(n);
  const corrIP = new Float32Array(n);
  for (let p = 0; p < n; p += 1) {
    corrI[p] = gray[p]! * gray[p]!;
    corrIP[p] = gray[p]! * prob[p]!;
  }
  const meanII = boxBlur(corrI, width, height, radius);
  const meanIP = boxBlur(corrIP, width, height, radius);
  const a = new Float32Array(n);
  const b = new Float32Array(n);
  for (let p = 0; p < n; p += 1) {
    const varI = meanII[p]! - meanI[p]! * meanI[p]!;
    const cov = meanIP[p]! - meanI[p]! * meanP[p]!;
    a[p] = cov / (varI + eps);
    b[p] = meanP[p]! - a[p]! * meanI[p]!;
  }
  const meanA = boxBlur(a, width, height, radius);
  const meanB = boxBlur(b, width, height, radius);
  const out = new Float32Array(n);
  for (let p = 0; p < n; p += 1) out[p] = Math.max(0, Math.min(1, meanA[p]! * gray[p]! + meanB[p]!));
  return out;
}

function morph(src: Uint8Array, width: number, height: number, radius: number, dilate: boolean): Uint8Array {
  if (radius <= 0) return src;
  const tmp = new Uint8Array(src.length);
  const out = new Uint8Array(src.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let hit = dilate ? 0 : 1;
      for (let ox = -radius; ox <= radius; ox += 1) {
        const nx = Math.max(0, Math.min(width - 1, x + ox));
        const v = src[y * width + nx]!;
        if (dilate ? v : !v) {
          hit = dilate ? 1 : 0;
          break;
        }
      }
      tmp[y * width + x] = hit;
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let hit = dilate ? 0 : 1;
      for (let oy = -radius; oy <= radius; oy += 1) {
        const ny = Math.max(0, Math.min(height - 1, y + oy));
        const v = tmp[ny * width + x]!;
        if (dilate ? v : !v) {
          hit = dilate ? 1 : 0;
          break;
        }
      }
      out[y * width + x] = hit;
    }
  }
  return out;
}

function closeMask(src: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  return morph(morph(src, width, height, radius, true), width, height, radius, false);
}

function rowVariance(rgb: Buffer, width: number, y: number): { mean: number; variance: number } {
  let sum = 0;
  let sumSq = 0;
  for (let x = 0; x < width; x += 1) {
    const i = (y * width + x) * 3;
    const lum = 0.299 * rgb[i]! + 0.587 * rgb[i + 1]! + 0.114 * rgb[i + 2]!;
    sum += lum;
    sumSq += lum * lum;
  }
  const mean = sum / Math.max(1, width);
  return { mean, variance: sumSq / Math.max(1, width) - mean * mean };
}

function contentBounds(rgb: Buffer, width: number, height: number): { top: number; bottom: number } {
  const isPad = (y: number) => {
    const stats = rowVariance(rgb, width, y);
    return stats.variance < 18 && (stats.mean < 58 || stats.mean > 248);
  };
  let top = 0;
  let bottom = height - 1;
  while (top < height - 2 && isPad(top)) top += 1;
  while (bottom > top + 2 && isPad(bottom)) bottom -= 1;
  return { top, bottom };
}

function clearLetterbox(mask: Uint8Array, rgb: Buffer, width: number, height: number): Uint8Array {
  const bounds = contentBounds(rgb, width, height);
  if (bounds.top === 0 && bounds.bottom === height - 1) return mask;
  const out = new Uint8Array(mask);
  for (let y = 0; y < height; y += 1) {
    if (y >= bounds.top && y <= bounds.bottom) continue;
    out.fill(0, y * width, (y + 1) * width);
  }
  return out;
}

/**
 * Keep every walkable floor island on the ground plane.
 * Cars, tires, and cords often split a garage floor into left/center/right
 * regions; dropping all but the largest island leaves razor-straight bare strips.
 */
function keepGroundFloorComponents(mask: Uint8Array, width: number, height: number, rgb?: Buffer): Uint8Array {
  const n = width * height;
  const labels = new Int32Array(n);
  const areas: number[] = [0];
  const sumY: number[] = [0];
  const minY: number[] = [height];
  const maxY: number[] = [0];
  let next = 0;
  for (let start = 0; start < n; start += 1) {
    if (!mask[start] || labels[start]) continue;
    next += 1;
    let area = 0;
    let yTotal = 0;
    let top = height;
    let bot = 0;
    const queue = [start];
    labels[start] = next;
    while (queue.length) {
      const p = queue.pop()!;
      area += 1;
      const x = p % width;
      const y = (p / width) | 0;
      yTotal += y;
      if (y < top) top = y;
      if (y > bot) bot = y;
      for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + ox;
        const ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const np = ny * width + nx;
        if (!mask[np] || labels[np]) continue;
        labels[np] = next;
        queue.push(np);
      }
    }
    areas[next] = area;
    sumY[next] = yTotal;
    minY[next] = top;
    maxY[next] = bot;
  }
  const bounds = rgb ? contentBounds(rgb, width, height) : { top: 0, bottom: height - 1 };
  const span = Math.max(1, bounds.bottom - bounds.top);
  const groundY = bounds.top + span * 0.36;
  const lowerBand = bounds.top + span * 0.62;
  const minArea = n * 0.006;
  const keep = new Set<number>();
  for (let id = 1; id <= next; id += 1) {
    const area = areas[id] ?? 0;
    if (area < minArea) continue;
    const centroid = (sumY[id] ?? 0) / area;
    if (centroid < bounds.top || centroid > bounds.bottom + 1) continue;
    const reachesGround = (maxY[id] ?? 0) >= lowerBand || centroid >= groundY;
    if (reachesGround) keep.add(id);
  }
  if (!keep.size) {
    let best = 0;
    let bestScore = 0;
    for (let id = 1; id <= next; id += 1) {
      const area = areas[id] ?? 0;
      if (area < n * 0.02) continue;
      const centroid = (sumY[id] ?? 0) / Math.max(1, area);
      const lowness = centroid / Math.max(1, height - 1);
      const score = area * (0.4 + 0.6 * lowness);
      if (score > bestScore) {
        bestScore = score;
        best = id;
      }
    }
    if (best) keep.add(best);
  }
  const out = new Uint8Array(n);
  if (!keep.size) return out;
  for (let p = 0; p < n; p += 1) {
    const y = (p / width) | 0;
    if (keep.has(labels[p]!) && y >= bounds.top && y <= bounds.bottom) out[p] = 1;
  }
  return out;
}

function fillHoles(mask: Uint8Array, width: number, height: number): Uint8Array {
  const n = width * height;
  const seen = new Uint8Array(n);
  const queue: number[] = [];
  const push = (p: number) => {
    if (seen[p] || mask[p]) return;
    seen[p] = 1;
    queue.push(p);
  };
  for (let x = 0; x < width; x += 1) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    push(y * width);
    push(y * width + width - 1);
  }
  while (queue.length) {
    const p = queue.pop()!;
    const x = p % width;
    const y = (p / width) | 0;
    if (x > 0) push(p - 1);
    if (x + 1 < width) push(p + 1);
    if (y > 0) push(p - width);
    if (y + 1 < height) push(p + width);
  }
  const out = new Uint8Array(mask);
  for (let p = 0; p < n; p += 1) if (!mask[p] && !seen[p]) out[p] = 1;
  return out;
}

/** Fill compact interior gaps such as cords, oil stains, and small shadows. */
function fillSmallFloorHoles(mask: Uint8Array, width: number, height: number, maxArea: number): Uint8Array {
  const n = width * height;
  const labels = new Int32Array(n);
  const areas: number[] = [0];
  const touchesBorder: boolean[] = [false];
  let next = 0;
  for (let start = 0; start < n; start += 1) {
    if (mask[start] || labels[start]) continue;
    next += 1;
    let area = 0;
    let border = false;
    const queue = [start];
    labels[start] = next;
    while (queue.length) {
      const p = queue.pop()!;
      area += 1;
      const x = p % width;
      const y = (p / width) | 0;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) border = true;
      for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + ox;
        const ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const np = ny * width + nx;
        if (mask[np] || labels[np]) continue;
        labels[np] = next;
        queue.push(np);
      }
    }
    areas[next] = area;
    touchesBorder[next] = border;
  }
  const out = new Uint8Array(mask);
  for (let p = 0; p < n; p += 1) {
    const id = labels[p]!;
    if (!id || touchesBorder[id]) continue;
    if ((areas[id] ?? 0) <= maxArea) out[p] = 1;
  }
  return out;
}

function fillFloorSpeckle(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const out = new Uint8Array(mask);
  const need = Math.ceil((radius * 2 + 1) ** 2 * 0.58);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      if (mask[p]) continue;
      let votes = 0;
      for (let oy = -radius; oy <= radius; oy += 1) {
        const ny = y + oy;
        if (ny < 0 || ny >= height) continue;
        for (let ox = -radius; ox <= radius; ox += 1) {
          const nx = x + ox;
          if (nx < 0 || nx >= width) continue;
          votes += mask[ny * width + nx]!;
        }
      }
      if (votes >= need) out[p] = 1;
    }
  }
  return out;
}

function sobel(gray: Float32Array, width: number, height: number): Float32Array {
  const mag = new Float32Array(gray.length);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const gx =
        -gray[i - width - 1]! + gray[i - width + 1]! - 2 * gray[i - 1]! + 2 * gray[i + 1]! - gray[i + width - 1]! + gray[i + width + 1]!;
      const gy =
        -gray[i - width - 1]! - 2 * gray[i - width]! - gray[i - width + 1]! + gray[i + width - 1]! + 2 * gray[i + width]! + gray[i + width + 1]!;
      mag[i] = Math.hypot(gx, gy);
    }
  }
  return mag;
}

function snapToEdges(mask: Uint8Array, gray: Float32Array, width: number, height: number): Uint8Array {
  const mag = sobel(gray, width, height);
  const out = new Uint8Array(mask);
  const radius = 3;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const p = y * width + x;
      const here = mask[p]!;
      let boundary = false;
      for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        if (mask[(y + oy) * width + (x + ox)] !== here) boundary = true;
      }
      if (!boundary) continue;
      let best = 0;
      let bx = x;
      let by = y;
      for (let oy = -radius; oy <= radius; oy += 1) {
        for (let ox = -radius; ox <= radius; ox += 1) {
          const nx = x + ox;
          const ny = y + oy;
          if (nx < 1 || ny < 1 || nx >= width - 1 || ny >= height - 1) continue;
          const value = mag[ny * width + nx]!;
          if (value > best) {
            best = value;
            bx = nx;
            by = ny;
          }
        }
      }
      if (best < 0.18) continue;
      // Keep the side of the strong edge that already belongs to the larger local mask vote.
      let floorVotes = 0;
      let total = 0;
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          floorVotes += mask[(by + oy) * width + (bx + ox)]!;
          total += 1;
        }
      }
      const dist = Math.hypot(bx - x, by - y);
      if (dist <= 1.5) out[p] = floorVotes * 2 >= total ? 1 : 0;
    }
  }
  return out;
}

function feather(mask: Uint8Array, width: number, height: number): Float32Array {
  const out = new Float32Array(mask.length);
  const radius = 2;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      let count = 0;
      for (let oy = -radius; oy <= radius; oy += 1) {
        const ny = y + oy;
        if (ny < 0 || ny >= height) continue;
        for (let ox = -radius; ox <= radius; ox += 1) {
          const nx = x + ox;
          if (nx < 0 || nx >= width) continue;
          sum += mask[ny * width + nx]!;
          count += 1;
        }
      }
      out[y * width + x] = sum / count;
    }
  }
  return out;
}

export function maskBounds(mask: Float32Array, width: number, height: number, threshold = 0.45): { minX: number; minY: number; maxX: number; maxY: number; empty: boolean } {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (mask[y * width + x]! <= threshold) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return { minX, minY, maxX, maxY, empty: maxX < 0 };
}

/** Grow the perspective quad so it covers the full floor-mask bounding box with margin. */
export function expandFloorQuadToMask(quad: FloorQuad, mask: Float32Array, width: number, height: number): FloorQuad {
  const bounds = maskBounds(mask, width, height);
  if (bounds.empty) return quad;
  const marginX = Math.max(8, Math.round(width * 0.05));
  const marginY = Math.max(6, Math.round(height * 0.04));
  const left = bounds.minX - marginX;
  const right = bounds.maxX + marginX;
  const top = Math.max(0, bounds.minY - marginY);
  const bottom = Math.min(height - 1, bounds.maxY + marginY);
  const [bl, br, fr, fl] = quad.quadImage;
  const backY = Math.min(bl[1], br[1], top);
  const frontY = Math.max(fl[1], fr[1], bottom);
  return {
    quadImage: [
      [Math.min(bl[0], left), backY],
      [Math.max(br[0], right), backY],
      [Math.max(fr[0], right), frontY],
      [Math.min(fl[0], left), frontY],
    ],
    worldInches: {
      width: quad.worldInches.width,
      depth: Math.max(120, quad.worldInches.depth),
    },
  };
}

export function estimateFloorQuad(mask: Float32Array, width: number, height: number): FloorQuad {
  const rowSpan = (y: number) => {
    let left = width - 1;
    let right = 0;
    let hits = 0;
    const yy = Math.max(0, Math.min(height - 1, y));
    for (let x = 0; x < width; x += 1) {
      if (mask[yy * width + x]! > 0.45) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        hits += 1;
      }
    }
    return { left, right, hits, span: right > left ? right - left : 0 };
  };
  let maxSpan = 0;
  let top = height - 1;
  for (let y = 0; y < height; y += 1) {
    const row = rowSpan(y);
    if (row.hits > width / 18 && y < top) top = y;
    if (row.span > maxSpan) maxSpan = row.span;
  }
  const need = Math.max(width * 0.28, maxSpan * 0.42);
  let backY = top;
  let back = rowSpan(Math.min(height - 2, top + 2));
  for (let y = top; y < height - 2; y += 1) {
    const row = rowSpan(y);
    if (row.span >= need) {
      backY = y;
      back = row;
      break;
    }
  }
  let frontY = backY;
  for (let y = height - 1; y >= backY; y -= 1) {
    if (rowSpan(y).hits > width / 18) {
      frontY = y;
      break;
    }
  }
  const front = rowSpan(frontY);
  if (back.span < 8) back = { left: width * 0.18, right: width * 0.82, hits: 0, span: width * 0.64 };
  if (front.span < 8) front.left = 0, front.right = width - 1;
  const backWidth = Math.max(40, back.right - back.left);
  return expandFloorQuadToMask({
    quadImage: [
      [back.left, backY],
      [back.right, backY],
      [front.right, frontY],
      [front.left, frontY],
    ],
    worldInches: { width: 240, depth: Math.max(120, 240 * ((frontY - backY) / backWidth) * 0.55) },
  }, mask, width, height);
}

export function refineFloorMask(prob: Float32Array, rgb: Buffer, width: number, height: number): Float32Array {
  const gray = grayOf(rgb, width * height);
  const guided = guidedFilter(prob, gray, width, height, 3, 4e-3);
  const mixed = new Float32Array(prob.length);
  for (let p = 0; p < prob.length; p += 1) mixed[p] = prob[p]! * 0.55 + guided[p]! * 0.45;
  let binary: Uint8Array = new Uint8Array(mixed.length);
  for (let p = 0; p < mixed.length; p += 1) binary[p] = mixed[p]! >= 0.38 ? 1 : 0;
  const closeRadius = Math.max(3, Math.round(Math.min(width, height) * 0.008));
  binary = closeMask(binary, width, height, 3);
  binary = clearLetterbox(binary, rgb, width, height);
  binary = new Uint8Array(keepGroundFloorComponents(binary, width, height, rgb));
  binary = closeMask(binary, width, height, closeRadius);
  binary = new Uint8Array(fillHoles(binary, width, height));
  binary = new Uint8Array(fillSmallFloorHoles(binary, width, height, Math.round(width * height * 0.012)));
  binary = new Uint8Array(fillFloorSpeckle(binary, width, height, Math.min(4, Math.max(2, Math.round(closeRadius * 0.5)))));
  binary = new Uint8Array(snapToEdges(binary, gray, width, height));
  binary = new Uint8Array(keepGroundFloorComponents(binary, width, height, rgb));
  binary = closeMask(binary, width, height, Math.max(2, closeRadius - 1));
  binary = new Uint8Array(fillHoles(binary, width, height));
  let covered = 0;
  for (const v of binary) covered += v;
  if (covered < width * height * 0.08) {
    for (let p = 0; p < mixed.length; p += 1) binary[p] = mixed[p]! >= 0.28 ? 1 : 0;
    binary = new Uint8Array(keepGroundFloorComponents(binary, width, height, rgb));
    binary = closeMask(binary, width, height, closeRadius);
    binary = new Uint8Array(fillHoles(binary, width, height));
  }
  return feather(binary, width, height);
}

function heuristicMask(raster: Raster): Float32Array {
  const { width, height, rgb } = raster;
  const gray = grayOf(rgb, width * height);
  const bounds = contentBounds(rgb, width, height);
  const seedX = Math.floor(width / 2);
  const seedY = Math.max(bounds.top, bounds.bottom - 3);
  const seed = gray[seedY * width + seedX]!;
  const raw = new Uint8Array(width * height);
  const visited = new Uint8Array(width * height);
  const stack = [seedY * width + seedX];
  visited[stack[0]!] = 1;
  while (stack.length) {
    const p = stack.pop()!;
    const y = (p / width) | 0;
    if (Math.abs(gray[p]! - seed) > 0.22 && y < height - 8) continue;
    if (y < Math.max(bounds.top, Math.floor(height * 0.18)) || y > bounds.bottom) continue;
    raw[p] = 1;
    const x = p % width;
    for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + ox;
      const ny = y + oy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const np = ny * width + nx;
      if (visited[np]) continue;
      visited[np] = 1;
      if (Math.abs(gray[np]! - gray[p]!) < 0.12 || Math.abs(gray[np]! - seed) < 0.2) stack.push(np);
    }
  }
  const closed = clearLetterbox(closeMask(raw, width, height, 3), rgb, width, height);
  const kept = keepGroundFloorComponents(closed, width, height, rgb);
  const filled = fillHoles(kept, width, height);
  return feather(filled, width, height);
}

function encodeGrayPng(width: number, height: number, values: Float32Array): Buffer {
  const rgb = Buffer.alloc(width * height * 3);
  for (let p = 0; p < width * height; p += 1) {
    const v = Math.max(0, Math.min(255, Math.round(values[p]! * 255)));
    rgb[p * 3] = v;
    rgb[p * 3 + 1] = v;
    rgb[p * 3 + 2] = v;
  }
  return encodePng(width, height, rgb);
}

function lightingMap(raster: Raster): Float32Array {
  return grayOf(raster.rgb, raster.width * raster.height);
}

function decodeUpload(input: Record<string, unknown>): Raster {
  const bytes = Buffer.from(String(input.dataBase64 ?? input.photoBase64 ?? "").replace(/^data:[^;]+;base64,/, ""), "base64");
  if (!bytes.length) throw new ApiError(400, "BAD_FILE", "Add a photo of the bare concrete.");
  if (bytes.length > MAX_BYTES) throw new ApiError(413, "FILE_TOO_LARGE", "Photos need to be under 8 MB.");
  const sniffed = sniffImage(bytes);
  if (!sniffed) throw new ApiError(400, "BAD_FILE", "Use a JPEG, PNG, or WebP photo of the bare concrete.");
  const decoded = decodeRaster(bytes, sniffed.contentType);
  if (!decoded) throw new ApiError(400, "BAD_FILE", "That photo couldn't be read. Use a JPEG or PNG.");
  return fitRaster(decoded);
}

async function runSegformer(raster: Raster): Promise<Float32Array | null> {
  const loaded = await loadSession();
  if (!loaded) return null;
  const resized = resizeRgb(raster, MODEL_EDGE, MODEL_EDGE);
  const tensor = toTensor(resized.rgb, MODEL_EDGE);
  const result = await loaded.session.run({ [loaded.input]: tensor });
  const output = result[loaded.output];
  if (!output) return null;
  const [, classes, height, width] = output.dims;
  const low = floorProbability(output.data as Float32Array, Number(classes), Number(height), Number(width));
  tensor.dispose?.();
  output.dispose?.();
  return upsampleProb(low, Number(width), Number(height), raster.width, raster.height);
}

export async function segmentFloorPhoto(input: Record<string, unknown>): Promise<FloorSegmentResult> {
  const started = Date.now();
  const raster = decodeUpload(input);
  let mode: FloorSegmentResult["mode"] = "heuristic";
  let mask: Float32Array;
  try {
    const prob = await enqueue(() => withTimeout(runSegformer(raster), segmentTimeoutMs()));
    if (prob) {
      mask = refineFloorMask(prob, raster.rgb, raster.width, raster.height);
      mode = "segformer";
    } else {
      mask = heuristicMask(raster);
    }
  } catch (error) {
    console.error("Floor segmentation failed; using fallback detector.", error instanceof Error ? error.message : error);
    mask = heuristicMask(raster);
  }
  const lighting = lightingMap(raster);
  const fallbackQuad = estimateFloorQuad(mask, raster.width, raster.height);
  let quad = fallbackQuad;
  let contactAo = buildContactAo(mask, null, raster.width, raster.height);
  let depthMode: FloorSegmentResult["depthMode"] = "none";
  let horizonY = fallbackQuad.quadImage[0][1];
  let depthLatencyMs = 0;
  const depthStarted = Date.now();
  try {
    const depth = await enqueueFloorVision(() => estimateFloorDepth(raster));
    depthLatencyMs = Date.now() - depthStarted;
    if (depth) {
      const fitted = fitFloorQuadFromDepth(mask, depth, raster.width, raster.height, fallbackQuad);
      quad = fitted.quad;
      contactAo = fitted.contactAo;
      horizonY = fitted.horizonY;
      depthMode = "depth-anything";
    }
  } catch (error) {
    console.error("Floor depth fit failed; using heuristic quad.", error instanceof Error ? error.message : error);
    depthLatencyMs = Date.now() - depthStarted;
  }
  quad = expandFloorQuadToMask(quad, mask, raster.width, raster.height);
  return {
    mode,
    width: raster.width,
    height: raster.height,
    maskPngBase64: encodeGrayPng(raster.width, raster.height, mask).toString("base64"),
    lightingPngBase64: encodeGrayPng(raster.width, raster.height, lighting).toString("base64"),
    quad,
    latencyMs: Date.now() - started,
    aoPngBase64: encodeGrayPng(raster.width, raster.height, contactAo).toString("base64"),
    depthMode,
    horizonY,
    depthLatencyMs,
  };
}
