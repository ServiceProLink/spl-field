import type { CustomBlendRecipe, FloorBlend, SampleRoom } from "@serviceprolink/shared";

export type RenderTarget = {
  image: HTMLImageElement;
  room?: SampleRoom | null;
  blend: FloorBlend;
  recipe?: CustomBlendRecipe | null;
  system: string;
};

const flakeCache = new Map<string, Promise<HTMLImageElement | null>>();
const maskCache = new Map<string, Promise<Float32Array | null>>();

function hash32(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 1274126177) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return (h ^ (h >>> 16)) >>> 0;
}

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  return [parseInt(clean.slice(0, 2), 16) || 0, parseInt(clean.slice(2, 4), 16) || 0, parseInt(clean.slice(4, 6), 16) || 0];
}

function chipWorld(size: string | undefined, system: string): number {
  if (system === "quartz") return 4.2;
  if (size === '1/16"') return 3.4;
  if (size === '1/8"') return 5.2;
  return 7.4;
}

function pickChipColor(recipe: CustomBlendRecipe | null | undefined, blend: FloorBlend, n: number): [number, number, number] {
  if (recipe?.chips.length) {
    let cursor = n % 1000;
    for (const chip of recipe.chips) {
      cursor -= chip.percent * 10;
      if (cursor < 0) return parseHex(chip.hex);
    }
    return parseHex(recipe.chips[recipe.chips.length - 1]!.hex);
  }
  const colors = blend.colors.length ? blend.colors : ["#888888", "#cccccc"];
  return parseHex(colors[n % colors.length]!);
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  const cached = flakeCache.get(src);
  if (cached) return cached;
  const pending = new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
  flakeCache.set(src, pending);
  return pending;
}

function wrap(value: number, size: number): number {
  const mod = value % size;
  return mod < 0 ? mod + size : mod;
}

function luminance(r: number, g: number, b: number): number {
  return (r * 0.3 + g * 0.59 + b * 0.11) / 255;
}

function blurMask(mask: Float32Array, width: number, height: number): Float32Array {
  const tmp = new Float32Array(mask.length);
  const out = new Float32Array(mask.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      let count = 0;
      for (let ox = -1; ox <= 1; ox += 1) {
        const sx = x + ox;
        if (sx < 0 || sx >= width) continue;
        sum += mask[y * width + sx]!;
        count += 1;
      }
      tmp[y * width + x] = sum / count;
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      let count = 0;
      for (let oy = -1; oy <= 1; oy += 1) {
        const sy = y + oy;
        if (sy < 0 || sy >= height) continue;
        sum += tmp[sy * width + x]!;
        count += 1;
      }
      out[y * width + x] = sum / count;
    }
  }
  return out;
}

function polygonMask(room: SampleRoom, width: number, height: number): Float32Array {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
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

function uploadedFloorMask(original: ImageData, width: number, height: number): Float32Array {
  const mask = new Float32Array(width * height);
  const seedY0 = Math.floor(height * 0.9);
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let samples = 0;
  for (let y = seedY0; y < height; y += 2) {
    for (let x = Math.floor(width * 0.2); x < width * 0.8; x += 3) {
      const i = (y * width + x) * 4;
      sr += original.data[i]!;
      sg += original.data[i + 1]!;
      sb += original.data[i + 2]!;
      samples += 1;
    }
  }
  const seed = samples ? [sr / samples, sg / samples, sb / samples] : [140, 140, 140];
  const seen = new Uint8Array(width * height);
  const stack: number[] = [];
  const push = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const p = y * width + x;
    if (seen[p]) return;
    seen[p] = 1;
    stack.push(p);
  };
  for (let x = 0; x < width; x += 2) push(x, height - 1);
  for (let y = Math.floor(height * 0.72); y < height; y += 2) {
    push(0, y);
    push(width - 1, y);
  }

  while (stack.length) {
    const p = stack.pop()!;
    const x = p % width;
    const y = (p / width) | 0;
    const i = p * 4;
    const r = original.data[i]!;
    const g = original.data[i + 1]!;
    const b = original.data[i + 2]!;
    const lum = luminance(r, g, b);
    const dist = Math.abs(r - seed[0]!) + Math.abs(g - seed[1]!) + Math.abs(b - seed[2]!);
    const vertical = y / height;
    const similar = dist < 118 + vertical * 40;
    const floorLike = lum > 0.16 && lum < 0.86 && vertical > 0.42;
    if (!(similar && floorLike) && vertical < 0.97) continue;
    mask[p] = 1;
    push(x + 1, y);
    push(x - 1, y);
    push(x, y + 1);
    push(x, y - 1);
  }

  let covered = 0;
  for (let p = 0; p < mask.length; p += 1) if (mask[p]! > 0.5) covered += 1;
  if (covered < width * height * 0.12) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.moveTo(0, height);
      ctx.lineTo(width, height);
      ctx.lineTo(width * 0.96, height * 0.58);
      ctx.lineTo(width * 0.04, height * 0.58);
      ctx.closePath();
      ctx.fill();
      const data = ctx.getImageData(0, 0, width, height).data;
      for (let i = 0, p = 0; i < data.length; i += 4, p += 1) mask[p] = data[i]! / 255;
    }
  }
  return blurMask(blurMask(mask, width, height), width, height);
}

async function resolveMask(
  room: SampleRoom | null | undefined,
  original: ImageData,
  width: number,
  height: number,
): Promise<Float32Array> {
  if (room?.maskImage) {
    const png = await loadPngMask(room.maskImage, width, height);
    if (png) return png;
  }
  if (room?.mask.length) return polygonMask(room, width, height);
  return uploadedFloorMask(original, width, height);
}

type FlakeLevel = { width: number; height: number; data: Uint8ClampedArray };

const mipCache = new Map<string, FlakeLevel[]>();

function flakePixels(image: HTMLImageElement): FlakeLevel | null {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  const ctx = canvas.getContext("2d");
  if (!ctx || !canvas.width || !canvas.height) return null;
  ctx.drawImage(image, 0, 0);
  return { width: canvas.width, height: canvas.height, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
}

function sampleBilinear(flake: FlakeLevel, u: number, v: number): [number, number, number] {
  const x = wrap(u, flake.width);
  const y = wrap(v, flake.height);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = (x0 + 1) % flake.width;
  const y1 = (y0 + 1) % flake.height;
  const tx = x - x0;
  const ty = y - y0;
  const i00 = (y0 * flake.width + x0) * 4;
  const i10 = (y0 * flake.width + x1) * 4;
  const i01 = (y1 * flake.width + x0) * 4;
  const i11 = (y1 * flake.width + x1) * 4;
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  return [0, 1, 2].map((channel) => {
    const top = mix(flake.data[i00 + channel]!, flake.data[i10 + channel]!, tx);
    const bot = mix(flake.data[i01 + channel]!, flake.data[i11 + channel]!, tx);
    return mix(top, bot, ty);
  }) as [number, number, number];
}

function generateMipmaps(base: FlakeLevel): FlakeLevel[] {
  const levels: FlakeLevel[] = [base];
  let current = base;
  while (current.width > 1 || current.height > 1) {
    const width = Math.max(1, current.width >> 1);
    const height = Math.max(1, current.height >> 1);
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      const y0 = Math.min(current.height - 1, y * 2);
      const y1 = Math.min(current.height - 1, y0 + 1);
      for (let x = 0; x < width; x += 1) {
        const x0 = Math.min(current.width - 1, x * 2);
        const x1 = Math.min(current.width - 1, x0 + 1);
        const i00 = (y0 * current.width + x0) * 4;
        const i10 = (y0 * current.width + x1) * 4;
        const i01 = (y1 * current.width + x0) * 4;
        const i11 = (y1 * current.width + x1) * 4;
        const o = (y * width + x) * 4;
        for (let c = 0; c < 4; c += 1) {
          data[o + c] = (current.data[i00 + c]! + current.data[i10 + c]! + current.data[i01 + c]! + current.data[i11 + c]!) >> 2;
        }
      }
    }
    current = { width, height, data };
    levels.push(current);
  }
  return levels;
}

function sampleNearest(base: FlakeLevel, x: number, y: number): number {
  const sx = wrap(Math.round(x), base.width);
  const sy = wrap(Math.round(y), base.height);
  return (sy * base.width + sx) * 4;
}

/** Quilt native flake chips into a large canvas so chips stay sharp instead of being upscaled. */
function quiltFlake(base: FlakeLevel, size: number): FlakeLevel {
  const data = new Uint8ClampedArray(size * size * 4);
  const overlap = Math.max(24, Math.min(64, Math.floor(Math.min(base.width, base.height) * 0.08)));
  const stepX = Math.max(32, base.width - overlap);
  const stepY = Math.max(32, base.height - overlap);
  for (let ty = 0, row = 0; ty < size; ty += stepY, row += 1) {
    for (let tx = 0, col = 0; tx < size; tx += stepX, col += 1) {
      const ox = hash32(col, row, 91) % base.width;
      const oy = hash32(col, row, 173) % base.height;
      const x1 = Math.min(size, tx + base.width);
      const y1 = Math.min(size, ty + base.height);
      for (let y = ty; y < y1; y += 1) {
        for (let x = tx; x < x1; x += 1) {
          const src = sampleNearest(base, x - tx + ox, y - ty + oy);
          const dst = (y * size + x) * 4;
          const inOverlapX = x < tx + overlap && tx > 0;
          const inOverlapY = y < ty + overlap && ty > 0;
          if ((inOverlapX || inOverlapY) && data[dst + 3] === 255) {
            const edge = inOverlapX ? (x - tx) / overlap : (y - ty) / overlap;
            const keep = edge * edge * (3 - 2 * edge);
            for (let c = 0; c < 3; c += 1) {
              data[dst + c] = Math.round(data[dst + c]! * (1 - keep) + base.data[src + c]! * keep);
            }
          } else {
            data[dst] = base.data[src]!;
            data[dst + 1] = base.data[src + 1]!;
            data[dst + 2] = base.data[src + 2]!;
            data[dst + 3] = 255;
          }
        }
      }
    }
  }
  return { width: size, height: size, data };
}

/** Roll the flake so the old border sits in the center, then heal that cross from both sides of the seam. */
function makeSeamless(base: FlakeLevel): FlakeLevel {
  const { width, height, data } = base;
  const shifted = new Uint8ClampedArray(data.length);
  const ox = width >> 1;
  const oy = height >> 1;
  for (let y = 0; y < height; y += 1) {
    const sy = (y + oy) % height;
    for (let x = 0; x < width; x += 1) {
      const sx = (x + ox) % width;
      const si = (sy * width + sx) * 4;
      const di = (y * width + x) * 4;
      shifted[di] = data[si]!;
      shifted[di + 1] = data[si + 1]!;
      shifted[di + 2] = data[si + 2]!;
      shifted[di + 3] = 255;
    }
  }
  const blend = Math.max(48, Math.floor(Math.min(width, height) * 0.12));
  return crossfadeCenterSeams({ width, height, data: shifted }, blend);
}

function crossfadeCenterSeams(level: FlakeLevel, blend: number): FlakeLevel {
  const { width, height, data } = level;
  const out = new Uint8ClampedArray(data);
  const cx = width >> 1;
  const cy = height >> 1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      if (ax >= blend && ay >= blend) continue;
      const i = (y * width + x) * 4;
      let heal = 0;
      let sx = x;
      let sy = y;
      if (ax < blend) {
        const t = 1 - ax / blend;
        heal = Math.max(heal, t * t * (3 - 2 * t));
        sx = wrap(x + (dx < 0 ? blend : -blend), width);
      }
      if (ay < blend) {
        const t = 1 - ay / blend;
        const hy = t * t * (3 - 2 * t);
        if (hy > heal) {
          heal = hy;
          sx = x;
          sy = wrap(y + (dy < 0 ? blend : -blend), height);
        }
      }
      if (heal <= 0) continue;
      const j = (sy * width + sx) * 4;
      const mix = heal * 0.45;
      for (let c = 0; c < 3; c += 1) {
        out[i + c] = Math.round(data[i + c]! * (1 - mix) + data[j + c]! * mix);
      }
    }
  }
  return { width, height, data: out };
}

function flakeMips(image: HTMLImageElement, src: string): FlakeLevel[] | null {
  const cached = mipCache.get(src);
  if (cached) return cached;
  const pixels = flakePixels(image);
  if (!pixels) return null;
  const seamless = makeSeamless(pixels);
  const large = seamless.width === 2048 && seamless.height === 2048 ? seamless : quiltFlake(seamless, 2048);
  const mips = generateMipmaps(large);
  mipCache.set(src, mips);
  return mips;
}

function sampleLevel(level: FlakeLevel, u: number, v: number, baseWidth: number, baseHeight: number): [number, number, number] {
  return sampleBilinear(level, u * (level.width / baseWidth), v * (level.height / baseHeight));
}

/** Sample the sharp base flake. Far-floor chips stay crisp; 2x2 supersampling handles minification. */
function sampleCrisp(mips: FlakeLevel[], u: number, v: number, _footprint: number): [number, number, number] {
  const base = mips[0]!;
  return sampleBilinear(base, u, v);
}

function nearestChip(x: number, y: number, cell: number, seed: number): { id: number; edge: number } {
  const gx = Math.floor(x / cell);
  const gy = Math.floor(y / cell);
  let best = Infinity;
  let second = Infinity;
  let bestId = 0;
  for (let oy = -1; oy <= 1; oy += 1) {
    for (let ox = -1; ox <= 1; ox += 1) {
      const id = hash32(gx + ox, gy + oy, seed);
      const px = (gx + ox) * cell + ((id % 1000) / 1000) * cell;
      const py = (gy + oy) * cell + (((id >>> 10) % 1000) / 1000) * cell;
      const dx = x - px;
      const dy = y - py;
      const dist = dx * dx + dy * dy;
      if (dist < best) {
        second = best;
        best = dist;
        bestId = id;
      } else if (dist < second) {
        second = dist;
      }
    }
  }
  return { id: bestId, edge: Math.sqrt(second) - Math.sqrt(best) };
}

function floorHorizon(mask: Float32Array, width: number, height: number): number {
  for (let y = 0; y < height; y += 1) {
    let hits = 0;
    for (let x = 0; x < width; x += 4) if (mask[y * width + x]! > 0.35) hits += 1;
    if (hits > width / 16) return y;
  }
  return height * 0.55;
}

function blurScalar(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const span = radius * 2 + 1;
  for (let y = 0; y < height; y += 1) {
    let sum = 0;
    for (let x = -radius; x <= radius; x += 1) sum += src[y * width + Math.max(0, Math.min(width - 1, x))]!;
    for (let x = 0; x < width; x += 1) {
      tmp[y * width + x] = sum / span;
      const leave = Math.max(0, Math.min(width - 1, x - radius));
      const enter = Math.max(0, Math.min(width - 1, x + radius + 1));
      sum += src[y * width + enter]! - src[y * width + leave]!;
    }
  }
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let y = -radius; y <= radius; y += 1) sum += tmp[Math.max(0, Math.min(height - 1, y)) * width + x]!;
    for (let y = 0; y < height; y += 1) {
      out[y * width + x] = sum / span;
      const leave = Math.max(0, Math.min(height - 1, y - radius));
      const enter = Math.max(0, Math.min(height - 1, y + radius + 1));
      sum += tmp[enter * width + x]! - tmp[leave * width + x]!;
    }
  }
  return out;
}

/** Normalized floor lighting that keeps photo shadows while dropping concrete speckle. */
function floorLighting(original: ImageData, mask: Float32Array, width: number, height: number): { shade: Float32Array; gloss: Float32Array } {
  const lum = new Float32Array(width * height);
  const samples: number[] = [];
  for (let p = 0, i = 0; p < lum.length; p += 1, i += 4) {
    lum[p] = luminance(original.data[i]!, original.data[i + 1]!, original.data[i + 2]!);
    if (mask[p]! > 0.7) samples.push(lum[p]!);
  }
  samples.sort((a, b) => a - b);
  const median = samples.length ? samples[Math.floor(samples.length * 0.5)]! : 0.55;
  const filled = new Float32Array(lum);
  for (let x = 0; x < width; x += 1) {
    let carry = -1;
    for (let y = height - 1; y >= 0; y -= 1) {
      const p = y * width + x;
      if (mask[p]! > 0.55) carry = lum[p]!;
      else if (carry >= 0) filled[p] = carry;
    }
  }
  const soft = blurScalar(blurScalar(filled, width, height, 3), width, height, 2);
  const shade = new Float32Array(width * height);
  for (let p = 0; p < shade.length; p += 1) {
    const normalized = soft[p]! / Math.max(0.18, median);
    shade[p] = Math.max(0.42, Math.min(1.22, normalized));
  }
  return { shade, gloss: soft };
}

function projectFloor(x: number, y: number, horizon: number, cx: number, focal: number, uvScale: number): { u: number; v: number; footprint: number } {
  const depth = Math.max(12, y - horizon + 16);
  const worldZ = focal / depth;
  const worldX = ((x - cx) * worldZ) / focal;
  const depthNext = Math.max(12, y + 1 - horizon + 16);
  const worldZNext = focal / depthNext;
  const footprint = Math.max(0.85, Math.abs(worldZ - worldZNext) * uvScale);
  return { u: worldX * uvScale, v: worldZ * uvScale, footprint };
}

/** 2x2 supersampled perspective sample. No UV warp and no multi-step distance blur. */
function sampleFloorPerspective(
  mips: FlakeLevel[],
  x: number,
  y: number,
  horizon: number,
  cx: number,
  focal: number,
  uvScale: number,
): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  const offsets = [0.25, 0.75];
  for (const oy of offsets) {
    for (const ox of offsets) {
      const projected = projectFloor(x + ox, y + oy, horizon, cx, focal, uvScale);
      const sample = sampleCrisp(mips, projected.u, projected.v, projected.footprint);
      r += sample[0];
      g += sample[1];
      b += sample[2];
    }
  }
  return [r / 4, g / 4, b / 4];
}

/** Instant client-side floor coat that keeps the photo's lighting, shadows, and perspective. */
export async function renderVisualizerCanvas(canvas: HTMLCanvasElement, target: RenderTarget): Promise<void> {
  const width = target.image.naturalWidth || target.image.width;
  const height = target.image.naturalHeight || target.image.height;
  if (!width || !height) return;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  ctx.drawImage(target.image, 0, 0, width, height);
  const original = ctx.getImageData(0, 0, width, height);
  const out = ctx.createImageData(width, height);
  out.data.set(original.data);
  const mask = await resolveMask(target.room, original, width, height);
  const seed = [...(target.recipe ? target.recipe.chips.map((chip) => chip.hex).join("") : target.blend.id)].reduce((sum, ch) => (sum * 33 + ch.charCodeAt(0)) >>> 0, 5381);
  const flakeSrc = !target.recipe && target.blend.image ? target.blend.image : null;
  const flakeImage = flakeSrc ? await loadImage(flakeSrc) : null;
  const mips = flakeImage && flakeSrc ? flakeMips(flakeImage, flakeSrc) : null;
  const size = chipWorld(target.recipe?.chipSize, target.system);
  const metallic = target.system === "metallic";
  const solid = target.system === "solid" || target.system === "stain";
  const horizon = floorHorizon(mask, width, height);
  const cx = width * 0.5;
  const focal = Math.max(height * 1.05, 420);
  const uvScale = 560;
  const lighting = floorLighting(original, mask, width, height);

  for (let y = 0; y < height; y += 1) {
    const depth = Math.max(12, y - horizon + 16);
    const worldZ = focal / depth;
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      const coverage = mask[p]!;
      if (coverage <= 0.01) continue;
      const i = p * 4;
      const worldX = ((x - cx) * worldZ) / focal;
      let color: [number, number, number];
      if (mips && !solid) {
        color = sampleFloorPerspective(mips, x, y, horizon, cx, focal, uvScale);
      } else if (solid) {
        color = parseHex(target.blend.colors[0] ?? "#888888");
      } else {
        const chip = nearestChip(worldX * 310, worldZ * 310, size, seed);
        color = pickChipColor(target.recipe, target.blend, chip.id);
        if (chip.edge < 0.55) {
          color = [color[0] * 0.8, color[1] * 0.8, color[2] * 0.8];
        }
      }
      const shade = lighting.shade[p]!;
      const glossSrc = lighting.gloss[p]!;
      const gloss = metallic ? (glossSrc > 0.62 ? 26 : 8) : glossSrc > 0.8 ? 16 : glossSrc > 0.68 ? 7 : 2;
      const coated: [number, number, number] = [
        Math.max(0, Math.min(255, color[0] * shade + gloss)),
        Math.max(0, Math.min(255, color[1] * shade + gloss)),
        Math.max(0, Math.min(255, color[2] * shade + gloss)),
      ];
      out.data[i] = Math.round(original.data[i]! * (1 - coverage) + coated[0] * coverage);
      out.data[i + 1] = Math.round(original.data[i + 1]! * (1 - coverage) + coated[1] * coverage);
      out.data[i + 2] = Math.round(original.data[i + 2]! * (1 - coverage) + coated[2] * coverage);
      out.data[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
}

export function canvasToPng(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL("image/png");
}
