import {
  SWATCH_INCHES,
  seamlessFlakePath,
  type CustomBlendRecipe,
  type FloorBlend,
  type FloorQuad,
  type SampleRoom,
} from "@serviceprolink/shared";
import {
  GARAGE_STEM_POLYGONS,
  GARAGE_WALLS,
  applyHomography,
  getPerspectiveTransform,
  invertMat3,
  lineY,
  type Mat3,
  type Point,
  type Quad,
} from "./visualizer-geometry";
import { buildCustomFlakeTexture, customFlakeRecipeKey } from "./custom-flake-texture";

export type UploadScene = {
  mask: Float32Array;
  quad: FloorQuad;
  width: number;
  height: number;
  lighting?: Float32Array;
  contactAo?: Float32Array;
  horizonY?: number;
};

export type RenderTarget = {
  image: HTMLImageElement;
  room?: SampleRoom | null;
  blend: FloorBlend;
  recipe?: CustomBlendRecipe | null;
  system: string;
  uploadScene?: UploadScene | null;
};

type Pixels = { width: number; height: number; data: Uint8ClampedArray };
type Lighting = { shade: Float32Array; highlight: Float32Array; ao: Float32Array };
type MipChain = { levels: Pixels[]; width: number; height: number };
type FlakeMaps = { tex: Pixels; texPxPerInch: number; mips: MipChain };

const imageCache = new Map<string, Promise<HTMLImageElement | null>>();
const pixelCache = new Map<string, Promise<Pixels | null>>();
const maskCache = new Map<string, Promise<Float32Array | null>>();
const lightingCache = new Map<string, Lighting>();
const customFlakeCache = new Map<string, FlakeMaps>();
const mipCache = new WeakMap<Pixels, MipChain>();

function loadImage(src: string): Promise<HTMLImageElement | null> {
  const cached = imageCache.get(src);
  if (cached) return cached;
  const pending = new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
  imageCache.set(src, pending);
  return pending;
}

function readPixels(image: HTMLImageElement): Pixels | null {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || !canvas.width || !canvas.height) return null;
  ctx.drawImage(image, 0, 0);
  return { width: canvas.width, height: canvas.height, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
}

async function loadPixels(src: string): Promise<Pixels | null> {
  const cached = pixelCache.get(src);
  if (cached) return cached;
  const pending = loadImage(src).then((image) => (image ? readPixels(image) : null));
  pixelCache.set(src, pending);
  return pending;
}

function wrap(value: number, size: number): number {
  const mod = value % size;
  return mod < 0 ? mod + size : mod;
}

function sampleBilinear(tex: Pixels, u: number, v: number): [number, number, number] {
  const x = wrap(u, tex.width);
  const y = wrap(v, tex.height);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = (x0 + 1) % tex.width;
  const y1 = (y0 + 1) % tex.height;
  const tx = x - x0;
  const ty = y - y0;
  const i00 = (y0 * tex.width + x0) * 4;
  const i10 = (y0 * tex.width + x1) * 4;
  const i01 = (y1 * tex.width + x0) * 4;
  const i11 = (y1 * tex.width + x1) * 4;
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  const topR = mix(tex.data[i00]!, tex.data[i10]!, tx);
  const topG = mix(tex.data[i00 + 1]!, tex.data[i10 + 1]!, tx);
  const topB = mix(tex.data[i00 + 2]!, tex.data[i10 + 2]!, tx);
  const botR = mix(tex.data[i01]!, tex.data[i11]!, tx);
  const botG = mix(tex.data[i01 + 1]!, tex.data[i11 + 1]!, tx);
  const botB = mix(tex.data[i01 + 2]!, tex.data[i11 + 2]!, tx);
  return [mix(topR, botR, ty), mix(topG, botG, ty), mix(topB, botB, ty)];
}

function downsampleWrapped(src: Pixels): Pixels {
  const width = Math.max(1, src.width >> 1);
  const height = Math.max(1, src.height >> 1);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const y0 = (y * 2) % src.height;
    const y1 = (y0 + 1) % src.height;
    for (let x = 0; x < width; x += 1) {
      const x0 = (x * 2) % src.width;
      const x1 = (x0 + 1) % src.width;
      const i00 = (y0 * src.width + x0) * 4;
      const i10 = (y0 * src.width + x1) * 4;
      const i01 = (y1 * src.width + x0) * 4;
      const i11 = (y1 * src.width + x1) * 4;
      const o = (y * width + x) * 4;
      for (let channel = 0; channel < 4; channel += 1) {
        data[o + channel] = (src.data[i00 + channel]! + src.data[i10 + channel]! + src.data[i01 + channel]! + src.data[i11 + channel]! + 2) >> 2;
      }
    }
  }
  return { width, height, data };
}

/** Build a wrapping mip chain so perspective minification can filter a full footprint. */
export function buildTextureMips(tex: Pixels): MipChain {
  const cached = mipCache.get(tex);
  if (cached) return cached;
  const levels = [tex];
  let current = tex;
  while (current.width > 1 || current.height > 1) {
    current = downsampleWrapped(current);
    levels.push(current);
  }
  const chain = { levels, width: tex.width, height: tex.height };
  mipCache.set(tex, chain);
  return chain;
}

function sampleMipLevel(chain: MipChain, level: number, u: number, v: number): [number, number, number] {
  const tex = chain.levels[level]!;
  const scaleX = tex.width / chain.width;
  const scaleY = tex.height / chain.height;
  return sampleBilinear(tex, u * scaleX, v * scaleY);
}

/** Trilinear sample: bilinear within a mip, then blend neighboring mips by LOD. */
export function sampleTrilinear(chain: MipChain, u: number, v: number, lod: number): [number, number, number] {
  const maxLod = chain.levels.length - 1;
  const clamped = Math.max(0, Math.min(maxLod, lod));
  const lo = Math.floor(clamped);
  const hi = Math.min(maxLod, lo + 1);
  const t = clamped - lo;
  const a = sampleMipLevel(chain, lo, u, v);
  if (hi === lo || t <= 0.001) return a;
  const b = sampleMipLevel(chain, hi, u, v);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function textureLod(inv: Mat3, x: number, y: number): number {
  const px = x + 0.5;
  const py = y + 0.5;
  const X = inv[0]! * px + inv[1]! * py + inv[2]!;
  const Y = inv[3]! * px + inv[4]! * py + inv[5]!;
  const W = inv[6]! * px + inv[7]! * py + inv[8]!;
  const iw = Math.abs(W) < 1e-12 ? 0 : 1 / W;
  const iw2 = iw * iw;
  const dudx = (inv[0]! * W - X * inv[6]!) * iw2;
  const dvdx = (inv[3]! * W - Y * inv[6]!) * iw2;
  const dudy = (inv[1]! * W - X * inv[7]!) * iw2;
  const dvdy = (inv[4]! * W - Y * inv[7]!) * iw2;
  const footprint = Math.max(Math.hypot(dudx, dvdx), Math.hypot(dudy, dvdy));
  return Math.log2(Math.max(1e-6, footprint));
}

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  return [parseInt(clean.slice(0, 2), 16) || 0, parseInt(clean.slice(2, 4), 16) || 0, parseInt(clean.slice(4, 6), 16) || 0];
}

function maskFromImage(image: HTMLImageElement, width: number, height: number): Float32Array | null {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  const mask = new Float32Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) mask[p] = data[i]! / 255;
  return mask;
}

async function loadPngMask(src: string, width: number, height: number): Promise<Float32Array | null> {
  const key = `${src}|${width}x${height}`;
  const cached = maskCache.get(key);
  if (cached) return cached;
  const pending = loadImage(src).then((image) => (image ? maskFromImage(image, width, height) : null));
  maskCache.set(key, pending);
  return pending;
}

function rasterPolygons(polys: Point[][], width: number, height: number): Float32Array {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const mask = new Float32Array(width * height);
  if (!ctx) return mask;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#fff";
  for (const poly of polys) {
    ctx.beginPath();
    poly.forEach(([x, y], index) => {
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fill();
  }
  const data = ctx.getImageData(0, 0, width, height).data;
  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) mask[p] = data[i]! / 255;
  return mask;
}

function polygonMask(room: SampleRoom, width: number, height: number): Float32Array {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const mask = new Float32Array(width * height);
  if (!ctx) return mask;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  room.mask.forEach(([x, y], index) => {
    if (index === 0) ctx.moveTo(x * width, y * height);
    else ctx.lineTo(x * width, y * height);
  });
  ctx.closePath();
  for (const hole of room.holes ?? []) {
    hole.forEach(([x, y], index) => {
      if (index === 0) ctx.moveTo(x * width, y * height);
      else ctx.lineTo(x * width, y * height);
    });
    ctx.closePath();
  }
  ctx.fill("evenodd");
  const data = ctx.getImageData(0, 0, width, height).data;
  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) mask[p] = data[i]! / 255;
  return mask;
}

function gaussianKernel(sigma: number): Float32Array {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const value = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = value;
    sum += value;
  }
  for (let i = 0; i < kernel.length; i += 1) kernel[i]! /= sum;
  return kernel;
}

function blurGray(src: Float32Array, width: number, height: number, sigma: number): Float32Array {
  if (sigma <= 0.05) return src;
  const kernel = gaussianKernel(sigma);
  const radius = (kernel.length - 1) >> 1;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = Math.max(0, Math.min(width - 1, x + k));
        sum += src[y * width + sx]! * kernel[k + radius]!;
      }
      tmp[y * width + x] = sum;
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = Math.max(0, Math.min(height - 1, y + k));
        sum += tmp[sy * width + x]! * kernel[k + radius]!;
      }
      out[y * width + x] = sum;
    }
  }
  return out;
}

function levels(value: number, inB: number, gamma: number, inW: number): number {
  const x = Math.max(0, Math.min(1, (value - inB) / Math.max(inW - inB, 1e-6)));
  return gamma > 0 ? x ** (1 / gamma) : x;
}

function median(values: number[]): number {
  if (!values.length) return 0.55;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function buildLighting(
  original: ImageData,
  region: Float32Array,
  width: number,
  height: number,
  shadeSigma: number,
  aoFrom: Float32Array | null,
): Lighting {
  const gray = new Float32Array(width * height);
  for (let p = 0, i = 0; p < gray.length; p += 1, i += 4) {
    gray[p] = (original.data[i]! * 0.299 + original.data[i + 1]! * 0.587 + original.data[i + 2]! * 0.114) / 255;
  }
  const blurred = blurGray(gray, width, height, shadeSigma);
  const highRaw = new Float32Array(blurred.length);
  for (let p = 0; p < blurred.length; p += 1) highRaw[p] = levels(blurred[p]!, 177 / 255, 1.24, 1);
  const high = blurGray(highRaw, width, height, 6);
  const samples: number[] = [];
  for (let p = 0; p < region.length; p += 1) if (region[p]! > 0.5) samples.push(blurred[p]!);
  const ref = Math.max(median(samples), 1e-3);
  const shade = new Float32Array(width * height);
  const highlight = new Float32Array(width * height);
  const ao = new Float32Array(width * height);
  ao.fill(1);
  if (aoFrom) {
    const dist = distanceFromMask(aoFrom, width, height);
    for (let p = 0; p < ao.length; p += 1) ao[p] = 1 - 0.22 * Math.exp(-dist[p]! / 7);
  }
  for (let p = 0; p < shade.length; p += 1) {
    const lum = Math.max(0.55, Math.min(1.35, blurred[p]! / ref));
    shade[p] = Math.max(0.6, Math.min(1.18, 0.35 + 0.65 * lum));
    highlight[p] = Math.max(0, Math.min(1, high[p]! * 0.55));
  }
  return { shade, highlight, ao };
}

function distanceFromMask(mask: Float32Array, width: number, height: number): Float32Array {
  const dist = new Float32Array(width * height);
  dist.fill(1e6);
  for (let p = 0; p < mask.length; p += 1) if (mask[p]! > 0.5) dist[p] = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      if (x > 0) dist[p] = Math.min(dist[p]!, dist[p - 1]! + 1);
      if (y > 0) dist[p] = Math.min(dist[p]!, dist[p - width]! + 1);
    }
  }
  for (let y = height - 1; y >= 0; y -= 1) {
    for (let x = width - 1; x >= 0; x -= 1) {
      const p = y * width + x;
      if (x + 1 < width) dist[p] = Math.min(dist[p]!, dist[p + 1]! + 1);
      if (y + 1 < height) dist[p] = Math.min(dist[p]!, dist[p + width]! + 1);
    }
  }
  return dist;
}

function floorHomography(quad: FloorQuad, texPxPerInch: number): Mat3 {
  const world: Quad = [
    [0, 0],
    [quad.worldInches.width * texPxPerInch, 0],
    [quad.worldInches.width * texPxPerInch, quad.worldInches.depth * texPxPerInch],
    [0, quad.worldInches.depth * texPxPerInch],
  ];
  return getPerspectiveTransform(world, quad.quadImage);
}

function wallHomography(dst: Quad, u0: number, u1: number, texPxPerInch: number): Mat3 {
  const top = GARAGE_WALLS.STEM_IN;
  const src: Quad = [
    [u0 * texPxPerInch, 0],
    [u1 * texPxPerInch, 0],
    [u1 * texPxPerInch, top * texPxPerInch],
    [u0 * texPxPerInch, top * texPxPerInch],
  ];
  return getPerspectiveTransform(src, dst);
}

function garageWallMaps(floorH: Mat3, texPxPerInch: number): { left: Mat3; back: Mat3; right: Mat3 } {
  const inv = invertMat3(floorH);
  const walls = GARAGE_WALLS;
  const lbc: Point = [walls.BACK_L, lineY(walls.LB2[0], walls.LB2[1], walls.BACK_L)];
  const lfr: Point = [0, lineY(walls.LB[0], walls.LB[1], 0)];
  const lbcT: Point = [walls.BACK_L, lineY(walls.LT2[0], walls.LT2[1], walls.BACK_L)];
  const lfrT: Point = [0, lineY(walls.LT[0], walls.LT[1], 0)];
  const leftBack = applyHomography(inv, lbc[0], lbc[1]);
  const leftFront = applyHomography(inv, lfr[0], lfr[1]);
  const left = wallHomography([lbc, lfr, lfrT, lbcT], 0, Math.abs(leftFront[1] - leftBack[1]) / texPxPerInch, texPxPerInch);

  const rbc: Point = [walls.BACK_R, lineY(walls.RB[0], walls.RB[1], walls.BACK_R)];
  const rfr: Point = [1279, lineY(walls.RB[0], walls.RB[1], 1279)];
  const rbcT: Point = [walls.BACK_R, lineY(walls.RT[0], walls.RT[1], walls.BACK_R)];
  const rfrT: Point = [1279, lineY(walls.RT[0], walls.RT[1], 1279)];
  const rightBack = applyHomography(inv, rbc[0], rbc[1]);
  const rightFront = applyHomography(inv, rfr[0], rfr[1]);
  const right = wallHomography([rbc, rfr, rfrT, rbcT], 0, Math.abs(rightFront[1] - rightBack[1]) / texPxPerInch, texPxPerInch);

  const bl: Point = [walls.BACK_L, walls.BACK_BOT];
  const br: Point = [walls.BACK_R, walls.BACK_BOT];
  const blT: Point = [walls.BACK_L, walls.BACK_TOP];
  const brT: Point = [walls.BACK_R, walls.BACK_TOP];
  const uwL = applyHomography(inv, bl[0], bl[1])[0] / texPxPerInch;
  const uwR = applyHomography(inv, br[0], br[1])[0] / texPxPerInch;
  const back = wallHomography([bl, br, brT, blT], uwL, uwR, texPxPerInch);
  return { left, back, right };
}

function pixelLum(data: Uint8ClampedArray, i: number): number {
  return (data[i]! * 0.3 + data[i + 1]! * 0.59 + data[i + 2]! * 0.11) / 255;
}

function srgbToLinear(channel: number): number {
  const x = channel / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

/** OpenCV-style Lab so upload thresholds match the approved detector prototype. */
function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const R = srgbToLinear(r);
  const G = srgbToLinear(g);
  const B = srgbToLinear(b);
  let x = R * 0.4124564 + G * 0.3575761 + B * 0.1804375;
  const y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  let z = R * 0.0193339 + G * 0.119192 + B * 0.9503041;
  x /= 0.95047;
  z /= 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [(116 * fy - 16) * (255 / 100), 500 * (fx - fy) + 128, 200 * (fy - fz) + 128];
}

function labDist(a: [number, number, number], b: [number, number, number]): number {
  const dL = a[0] - b[0];
  const dA = a[1] - b[1];
  const dB = a[2] - b[2];
  return Math.sqrt(dL * dL + dA * dA + dB * dB);
}

function pixelSat(data: Uint8ClampedArray, i: number): number {
  const r = data[i]!;
  const g = data[i + 1]!;
  const b = data[i + 2]!;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max === 0 ? 0 : ((max - min) / max) * 255;
}

function medianValue(values: number[]): number {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function morphClose(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const dilated = new Uint8Array(mask.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let hit = 0;
      for (let oy = -radius; oy <= radius && !hit; oy += 1) {
        const yy = y + oy;
        if (yy < 0 || yy >= height) continue;
        for (let ox = -radius; ox <= radius; ox += 1) {
          if (ox * ox + oy * oy > radius * radius) continue;
          const xx = x + ox;
          if (xx < 0 || xx >= width) continue;
          if (mask[yy * width + xx]) {
            hit = 1;
            break;
          }
        }
      }
      dilated[y * width + x] = hit;
    }
  }
  const closed = new Uint8Array(mask.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let keep = 1;
      for (let oy = -radius; oy <= radius && keep; oy += 1) {
        const yy = y + oy;
        if (yy < 0 || yy >= height) continue;
        for (let ox = -radius; ox <= radius; ox += 1) {
          if (ox * ox + oy * oy > radius * radius) continue;
          const xx = x + ox;
          if (xx < 0 || xx >= width) continue;
          if (!dilated[yy * width + xx]) {
            keep = 0;
            break;
          }
        }
      }
      closed[y * width + x] = keep;
    }
  }
  return closed;
}

function luminanceMask(original: ImageData, width: number, height: number): Float32Array {
  const data = original.data;
  const lab = new Float32Array(width * height * 3);
  const gray = new Float32Array(width * height);
  const sat = new Float32Array(width * height);
  for (let p = 0, i = 0; p < width * height; p += 1, i += 4) {
    const converted = rgbToLab(data[i]!, data[i + 1]!, data[i + 2]!);
    lab[p * 3] = converted[0];
    lab[p * 3 + 1] = converted[1];
    lab[p * 3 + 2] = converted[2];
    gray[p] = pixelLum(data, i);
    sat[p] = pixelSat(data, i);
  }

  const blurred = blurGray(gray, width, height, 1.4);
  const gy = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      gy[y * width + x] = Math.abs(blurred[(y + 1) * width + x]! - blurred[(y - 1) * width + x]!);
    }
  }

  const seedSamples: number[][] = [[], [], []];
  for (let y = Math.floor(height * 0.88); y < height; y += 1) {
    for (let x = Math.floor(width * 0.2); x < width * 0.8; x += 1) {
      const p = y * width + x;
      seedSamples[0]!.push(lab[p * 3]!);
      seedSamples[1]!.push(lab[p * 3 + 1]!);
      seedSamples[2]!.push(lab[p * 3 + 2]!);
    }
  }
  const seed: [number, number, number] = [medianValue(seedSamples[0]!), medianValue(seedSamples[1]!), medianValue(seedSamples[2]!)];

  const tops = new Int32Array(width);
  tops.fill(Math.floor(height * 0.55));
  const yStop = Math.floor(height * 0.18);
  for (let x = 0; x < width; x += 1) {
    const local: [number, number, number] = [seed[0], seed[1], seed[2]];
    let miss = 0;
    let top = height - 1;
    for (let y = height - 1; y >= yStop; y -= 1) {
      const p = y * width + x;
      const color: [number, number, number] = [lab[p * 3]!, lab[p * 3 + 1]!, lab[p * 3 + 2]!];
      const dSeed = labDist(color, seed);
      const dLocal = labDist(color, local);
      const lum = gray[p]!;
      const similar = (dLocal < 22 || dSeed < 30) && lum > 0.08 && lum < 0.98 && sat[p]! < 120;
      const edgeStop = y < height * 0.86 && gy[p]! > 0.22 && dLocal > 10 && dSeed > 12;
      if (similar && !edgeStop) {
        local[0] = 0.85 * local[0] + 0.15 * color[0];
        local[1] = 0.85 * local[1] + 0.15 * color[1];
        local[2] = 0.85 * local[2] + 0.15 * color[2];
        miss = 0;
        top = y;
      } else {
        miss += 1;
        if (miss > 10) break;
      }
    }
    tops[x] = top;
  }

  const horizon = new Int32Array(width);
  const k = 41;
  const half = k >> 1;
  for (let x = 0; x < width; x += 1) {
    const window: number[] = [];
    for (let i = -half; i <= half; i += 1) window.push(tops[Math.max(0, Math.min(width - 1, x + i))]!);
    const smooth = medianValue(window);
    horizon[x] = Math.max(Math.round(smooth - 28), Math.min(tops[x]!, Math.round(smooth + 14)));
  }

  const raw = new Uint8Array(width * height);
  const visited = new Uint8Array(width * height);
  const stack: number[] = [];
  for (let x = 0; x < width; x += 2) {
    const p = (height - 2) * width + x;
    stack.push(p);
    visited[p] = 1;
  }
  while (stack.length) {
    const p = stack.pop()!;
    const x = p % width;
    const y = (p / width) | 0;
    const color: [number, number, number] = [lab[p * 3]!, lab[p * 3 + 1]!, lab[p * 3 + 2]!];
    const dSeed = labDist(color, seed);
    const lum = gray[p]!;
    if (!(dSeed < 38 && lum > 0.07 && lum < 0.99 && sat[p]! < 130) && y < height - 8) continue;
    if (y < horizon[x]! - 6) continue;
    raw[p] = 1;
    const neighbors = [p - 1, p + 1, p - width, p + width];
    for (const n of neighbors) {
      if (n < 0 || n >= raw.length || visited[n]) continue;
      const nx = n % width;
      const ny = (n / width) | 0;
      if (Math.abs(nx - x) + Math.abs(ny - y) !== 1) continue;
      visited[n] = 1;
      const next: [number, number, number] = [lab[n * 3]!, lab[n * 3 + 1]!, lab[n * 3 + 2]!];
      const dHere = labDist(next, color);
      const dS = labDist(next, seed);
      if ((dHere < 16 || dS < 34) && sat[n]! < 130 && gray[n]! > 0.07 && gray[n]! < 0.99) stack.push(n);
    }
  }

  let cover = 0;
  for (let p = 0; p < raw.length; p += 1) cover += raw[p]!;
  if (cover < width * height * 0.16) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const p = y * width + x;
        const color: [number, number, number] = [lab[p * 3]!, lab[p * 3 + 1]!, lab[p * 3 + 2]!];
        if (y >= horizon[x]! - 4 && labDist(color, seed) < 36 && sat[p]! < 120) raw[p] = 1;
      }
    }
  }

  const labels = new Int32Array(width * height);
  const areas: number[] = [0];
  let nextLabel = 0;
  const bottomIds = new Set<number>();
  for (let start = 0; start < raw.length; start += 1) {
    if (!raw[start] || labels[start]) continue;
    nextLabel += 1;
    let area = 0;
    const queue = [start];
    labels[start] = nextLabel;
    while (queue.length) {
      const p = queue.pop()!;
      area += 1;
      const x = p % width;
      const y = (p / width) | 0;
      if (y >= height - 4) bottomIds.add(nextLabel);
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          if (!ox && !oy) continue;
          const nx = x + ox;
          const ny = y + oy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const n = ny * width + nx;
          if (!raw[n] || labels[n]) continue;
          labels[n] = nextLabel;
          queue.push(n);
        }
      }
    }
    areas[nextLabel] = area;
  }

  const keep = new Uint8Array(width * height);
  let kept = 0;
  for (let p = 0; p < raw.length; p += 1) {
    const id = labels[p]!;
    if (id && bottomIds.has(id) && (areas[id] ?? 0) > width * height * 0.015) {
      keep[p] = 1;
      kept += 1;
    }
  }
  const source = kept < width * height * 0.1 ? raw : keep;
  const closed = morphClose(source, width, height, 4);
  const mask = new Float32Array(width * height);
  let covered = 0;
  for (let p = 0; p < closed.length; p += 1) {
    mask[p] = closed[p]!;
    covered += closed[p]!;
  }
  if (covered < width * height * 0.12) {
    let contentBottom = height - 1;
    const rowMean = (y: number) => {
      let sum = 0;
      for (let x = 0; x < width; x += 4) sum += gray[y * width + x]!;
      return sum / Math.ceil(width / 4);
    };
    while (contentBottom > height * 0.4 && rowMean(contentBottom) < 0.22) contentBottom -= 1;
    const start = Math.max(0, Math.floor(contentBottom - (contentBottom + 1) * 0.38));
    for (let y = start; y <= contentBottom; y += 1) {
      const t = (y - start) / Math.max(1, contentBottom - start);
      const inset = width * 0.04 * (1 - t);
      for (let x = Math.floor(inset); x < width - inset; x += 1) mask[y * width + x] = 1;
    }
  }
  return mask;
}

export function estimateFloorQuad(mask: Float32Array, width: number, height: number): FloorQuad {
  let top = height - 1;
  for (let y = 0; y < height; y += 1) {
    let hits = 0;
    for (let x = 0; x < width; x += 2) if (mask[y * width + x]! > 0.45) hits += 1;
    if (hits > width / 18) {
      top = y;
      break;
    }
  }
  const rowSpan = (y: number) => {
    let left = width - 1;
    let right = 0;
    const yy = Math.max(0, Math.min(height - 1, y));
    for (let x = 0; x < width; x += 1) {
      if (mask[yy * width + x]! > 0.45) {
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }
    if (right <= left) return { left: width * 0.18, right: width * 0.82 };
    return { left, right };
  };
  const back = rowSpan(Math.min(height - 2, top + 2));
  let frontY = top;
  for (let y = height - 1; y >= top; y -= 1) {
    let hits = 0;
    for (let x = 0; x < width; x += 2) if (mask[y * width + x]! > 0.45) hits += 1;
    if (hits > width / 18) {
      frontY = y;
      break;
    }
  }
  const front = rowSpan(frontY);
  const backWidth = Math.max(40, back.right - back.left);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (mask[y * width + x]! <= 0.45) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const marginX = Math.max(8, Math.round(width * 0.05));
  const marginY = Math.max(6, Math.round(height * 0.04));
  const left = maxX < 0 ? back.left : minX - marginX;
  const right = maxX < 0 ? back.right : maxX + marginX;
  const backY = maxY < 0 ? top : Math.min(top, Math.max(0, minY - marginY));
  const frontEdge = maxY < 0 ? frontY : Math.max(frontY, Math.min(height - 1, maxY + marginY));
  return {
    quadImage: [
      [Math.min(back.left, left), backY],
      [Math.max(back.right, right), backY],
      [Math.max(front.right, right), frontEdge],
      [Math.min(front.left, left), frontEdge],
    ],
    worldInches: { width: 240, depth: Math.max(120, 240 * ((frontEdge - backY) / Math.max(backWidth, 1)) * 0.55) },
  };
}

export function detectUploadScene(image: HTMLImageElement): UploadScene {
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    const mask = new Float32Array(width * height);
    return { mask, quad: estimateFloorQuad(mask, width, height), width, height };
  }
  ctx.drawImage(image, 0, 0, width, height);
  const original = ctx.getImageData(0, 0, width, height);
  const mask = luminanceMask(original, width, height);
  return { mask, quad: estimateFloorQuad(mask, width, height), width, height };
}

async function resolveFlake(blend: FloorBlend, recipe: CustomBlendRecipe | null | undefined): Promise<FlakeMaps | null> {
  if (recipe?.chips.length) {
    const key = customFlakeRecipeKey(recipe);
    const cached = customFlakeCache.get(key);
    if (cached) return cached;
    const built = buildCustomFlakeTexture(recipe);
    const tex = { width: built.width, height: built.height, data: built.data };
    const resolved = { tex, texPxPerInch: built.texPxPerInch, mips: buildTextureMips(tex) };
    customFlakeCache.set(key, resolved);
    return resolved;
  }
  if (!blend.image) return null;
  const seamless = seamlessFlakePath(blend.image);
  const tex = (seamless ? await loadPixels(seamless) : null) ?? (await loadPixels(blend.image));
  if (!tex) return null;
  const source = await loadPixels(blend.image);
  const texPxPerInch = (source?.width ?? tex.width) / SWATCH_INCHES;
  return { tex, texPxPerInch, mips: buildTextureMips(tex) };
}

function paintSample(
  out: ImageData,
  original: ImageData,
  x: number,
  y: number,
  width: number,
  coverage: number,
  color: [number, number, number],
  lighting: Lighting,
  gloss: number,
  blobs: SampleRoom["glossBlobs"],
) {
  if (coverage <= 0.01) return;
  const p = y * width + x;
  const i = p * 4;
  let r = color[0] / 255;
  let g = color[1] / 255;
  let b = color[2] / 255;
  const shade = lighting.shade[p]! * lighting.ao[p]!;
  r *= shade;
  g *= shade;
  b *= shade;
  const hp = lighting.highlight[p]! * (gloss / 0.16);
  r = 1 - (1 - r) * (1 - hp * 0.35);
  g = 1 - (1 - g) * (1 - hp * 0.35);
  b = 1 - (1 - b) * (1 - hp * 0.35);
  if (blobs) {
    for (const [cx, cy, sx, sy, strength] of blobs) {
      const blob = Math.exp(-(((x - cx) / sx) ** 2)) * Math.exp(-(((y - cy) / sy) ** 2));
      r += strength * blob * (1 - r);
      g += strength * blob * (1 - g);
      b += strength * blob * (1 - b);
    }
  }
  const coatedR = Math.max(0, Math.min(255, r * 255));
  const coatedG = Math.max(0, Math.min(255, g * 255));
  const coatedB = Math.max(0, Math.min(255, b * 255));
  out.data[i] = Math.round(original.data[i]! * (1 - coverage) + coatedR * coverage);
  out.data[i + 1] = Math.round(original.data[i + 1]! * (1 - coverage) + coatedG * coverage);
  out.data[i + 2] = Math.round(original.data[i + 2]! * (1 - coverage) + coatedB * coverage);
  out.data[i + 3] = 255;
}

function sampleMapped(mips: MipChain, inv: Mat3, x: number, y: number): [number, number, number] {
  const uv = applyHomography(inv, x + 0.5, y + 0.5);
  const lod = textureLod(inv, x, y);
  if (lod <= 0.08) return sampleBilinear(mips.levels[0]!, uv[0], uv[1]);
  return sampleTrilinear(mips, uv[0], uv[1], lod);
}

/** Instant client-side floor coat using real swatch photography, perspective, and room lighting. */
export async function renderVisualizerCanvas(canvas: HTMLCanvasElement, target: RenderTarget): Promise<void> {
  const width = target.image.naturalWidth || target.image.width;
  const height = target.image.naturalHeight || target.image.height;
  if (!width || !height) return;
  canvas.width = width;
  canvas.height = height;
  canvas.dataset.ready = "0";
  canvas.dataset.blend = target.blend.id;
  canvas.dataset.room = target.uploadScene ? "upload" : target.room?.id ?? "";
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(target.image, 0, 0, width, height);
  const original = ctx.getImageData(0, 0, width, height);
  const out = ctx.createImageData(width, height);
  out.data.set(original.data);

  const room = target.room ?? null;
  const upload = target.uploadScene ?? null;
  let floorMask: Float32Array;
  let stemMask: Float32Array | null = null;
  let combined: Float32Array;
  if (upload) {
    floorMask = upload.mask;
    combined = upload.mask;
  } else if (room?.floorMaskImage && room.stemMaskImage) {
    floorMask = (await loadPngMask(room.floorMaskImage, width, height)) ?? polygonMask(room, width, height);
    stemMask = (await loadPngMask(room.stemMaskImage, width, height)) ?? new Float32Array(width * height);
    combined = (room.maskImage ? await loadPngMask(room.maskImage, width, height) : null) ?? floorMask;
  } else if (room?.maskImage) {
    floorMask = (await loadPngMask(room.maskImage, width, height)) ?? polygonMask(room, width, height);
    combined = floorMask;
  } else if (room) {
    floorMask = polygonMask(room, width, height);
    combined = floorMask;
  } else {
    floorMask = luminanceMask(original, width, height);
    combined = floorMask;
  }

  const quad = upload?.quad ?? room?.floorQuad ?? estimateFloorQuad(floorMask, width, height);
  const gloss = room?.gloss ?? 0.14;
  const shadeSigma = room?.shadeSigma ?? 12;
  const blobs = room?.glossBlobs;
  const region = room?.id === "garage-2" ? floorMask : combined;
  const lightKey = `${target.image.src}|${room?.id ?? "upload"}|${width}x${height}|${upload ? "u" : "r"}`;
  let lighting = lightingCache.get(lightKey);
  if (!lighting) {
    lighting = buildLighting(original, region, width, height, shadeSigma, stemMask);
    lightingCache.set(lightKey, lighting);
  }

  const flake = target.system === "flake" || target.recipe ? await resolveFlake(target.blend, target.recipe) : null;
  const solid = target.system === "solid" || target.system === "stain" || !flake;
  if (target.recipe?.chips.length) {
    canvas.dataset.custom = target.recipe.chips.map((chip) => `${chip.name}:${chip.hex}:${chip.percent}`).join("|");
    canvas.dataset.chipSize = target.recipe.chipSize;
  } else {
    delete canvas.dataset.custom;
    delete canvas.dataset.chipSize;
  }
  const solidColor = parseHex(target.blend.colors[0] ?? "#888888");
  const floorH = floorHomography(quad, flake?.texPxPerInch ?? 80);
  const floorInv = invertMat3(floorH);
  const walls = stemMask && flake ? garageWallMaps(floorH, flake.texPxPerInch) : null;
  const leftMask = walls ? rasterPolygons(GARAGE_STEM_POLYGONS.left, width, height) : null;
  const backMask = walls ? rasterPolygons(GARAGE_STEM_POLYGONS.back, width, height) : null;
  const rightMask = walls ? rasterPolygons(GARAGE_STEM_POLYGONS.right, width, height) : null;
  const leftInv = walls ? invertMat3(walls.left) : null;
  const backInv = walls ? invertMat3(walls.back) : null;
  const rightInv = walls ? invertMat3(walls.right) : null;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      const coverage = combined[p]!;
      if (coverage <= 0.01) continue;
      let color: [number, number, number] = solidColor;
      if (flake && !solid) {
        const stem = stemMask?.[p] ?? 0;
        if (stem > 0.2 && leftInv && backInv && rightInv && leftMask && backMask && rightMask) {
          if (leftMask[p]! >= backMask[p]! && leftMask[p]! >= rightMask[p]! && leftMask[p]! > 0.2) color = sampleMapped(flake.mips, leftInv, x, y);
          else if (rightMask[p]! >= backMask[p]! && rightMask[p]! > 0.2) color = sampleMapped(flake.mips, rightInv, x, y);
          else color = sampleMapped(flake.mips, backInv, x, y);
        } else {
          color = sampleMapped(flake.mips, floorInv, x, y);
        }
      } else if (target.recipe?.chips.length) {
        color = parseHex(target.recipe.chips[0]!.hex);
      }
      paintSample(out, original, x, y, width, coverage, color, lighting, gloss, blobs);
    }
  }
  ctx.putImageData(out, 0, 0);
  canvas.dataset.ready = "1";
}

export function canvasToPng(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL("image/png");
}

export function clearVisualizerLightingCache(): void {
  lightingCache.clear();
}
