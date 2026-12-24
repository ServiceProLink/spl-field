import type { CustomBlendRecipe, FloorBlend, SampleRoom } from "@serviceprolink/shared";

export type RenderTarget = {
  image: HTMLImageElement;
  room?: SampleRoom | null;
  blend: FloorBlend;
  recipe?: CustomBlendRecipe | null;
  system: string;
};

const flakeCache = new Map<string, Promise<HTMLImageElement | null>>();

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

function loadFlake(src: string): Promise<HTMLImageElement | null> {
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
  // Canvas fill is already anti-aliased. Extra blur was climbing walls and garage-door bottoms.
  return mask;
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

function flakePixels(image: HTMLImageElement): { width: number; height: number; data: Uint8ClampedArray } | null {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  const ctx = canvas.getContext("2d");
  if (!ctx || !canvas.width || !canvas.height) return null;
  ctx.drawImage(image, 0, 0);
  return { width: canvas.width, height: canvas.height, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
}

function sampleBilinear(flake: { width: number; height: number; data: Uint8ClampedArray }, u: number, v: number): [number, number, number] {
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

type FlakeLevel = { width: number; height: number; data: Uint8ClampedArray };

const mipCache = new Map<string, FlakeLevel[]>();

/** Half-resolution box mips so perspective minification stays smooth instead of beating against the flake. */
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
  const blend = Math.max(48, Math.floor(Math.min(width, height) * 0.18));
  const healed = crossfadeCenterSeams({ width, height, data: shifted }, blend);
  return wrapEdgeBlend(healed, Math.max(16, Math.floor(Math.min(width, height) * 0.04)));
}

/** Cross-fade the wrapped borders so a repeated sample cannot print a hard tile edge. */
function wrapEdgeBlend(level: FlakeLevel, blend: number): FlakeLevel {
  const { width, height, data } = level;
  const out = new Uint8ClampedArray(data);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const wx = x < blend ? 1 - x / blend : x >= width - blend ? 1 - (width - 1 - x) / blend : 0;
      const wy = y < blend ? 1 - y / blend : y >= height - blend ? 1 - (height - 1 - y) / blend : 0;
      const w = Math.max(wx, wy);
      if (w <= 0) continue;
      const i = (y * width + x) * 4;
      const ox = (x + (width >> 1)) % width;
      const oy = (y + (height >> 1)) % height;
      const j = (oy * width + ox) * 4;
      const heal = w * w * 0.55;
      for (let c = 0; c < 3; c += 1) {
        out[i + c] = Math.round(data[i + c]! * (1 - heal) + data[j + c]! * heal);
      }
    }
  }
  return { width, height, data: out };
}

/** Cross-fade the rolled center seam from both sides so the tile wraps without a mirror ridge. */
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
      const mix = heal * 0.5;
      for (let c = 0; c < 3; c += 1) {
        out[i + c] = Math.round(data[i + c]! * (1 - mix) + data[j + c]! * mix);
      }
    }
  }
  return { width, height, data: out };
}

function upscale2x(base: FlakeLevel): FlakeLevel {
  const width = base.width * 2;
  const height = base.height * 2;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const sy = (y + 0.5) / 2 - 0.5;
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(base.height - 1, y0 + 1);
    const ty = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < width; x += 1) {
      const sx = (x + 0.5) / 2 - 0.5;
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(base.width - 1, x0 + 1);
      const tx = Math.max(0, Math.min(1, sx - x0));
      const i00 = (y0 * base.width + x0) * 4;
      const i10 = (y0 * base.width + x1) * 4;
      const i01 = (y1 * base.width + x0) * 4;
      const i11 = (y1 * base.width + x1) * 4;
      const o = (y * width + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        const top = base.data[i00 + c]! + (base.data[i10 + c]! - base.data[i00 + c]!) * tx;
        const bot = base.data[i01 + c]! + (base.data[i11 + c]! - base.data[i01 + c]!) * tx;
        data[o + c] = Math.round(top + (bot - top) * ty);
      }
      data[o + 3] = 255;
    }
  }
  return { width, height, data };
}

function flakeMips(image: HTMLImageElement, src: string): FlakeLevel[] | null {
  const cached = mipCache.get(src);
  if (cached) return cached;
  const pixels = flakePixels(image);
  if (!pixels) return null;
  const seamless = makeSeamless(pixels);
  let large = seamless;
  while (large.width < 2048 && large.height < 2048) large = upscale2x(large);
  const mips = generateMipmaps(large);
  mipCache.set(src, mips);
  return mips;
}

function sampleLevel(level: FlakeLevel, u: number, v: number, baseWidth: number, baseHeight: number): [number, number, number] {
  return sampleBilinear(level, u * (level.width / baseWidth), v * (level.height / baseHeight));
}

/** Trilinear mip sampling. A 3x3 box with a sliding radius was interfering with the flake grid and drawing waves. */
function sampleMipmappedTrilinear(mips: FlakeLevel[], u: number, v: number, footprint: number): [number, number, number] {
  const base = mips[0]!;
  const maxLevel = mips.length - 1;
  const lod = Math.max(0, Math.min(maxLevel, Math.log2(Math.max(1, footprint)) + 1.12));
  const level0 = Math.floor(lod);
  const level1 = Math.min(maxLevel, level0 + 1);
  const blend = lod - level0;
  const a = sampleLevel(mips[level0]!, u, v, base.width, base.height);
  if (level1 === level0 || blend <= 0) return a;
  const b = sampleLevel(mips[level1]!, u, v, base.width, base.height);
  return [a[0] + (b[0] - a[0]) * blend, a[1] + (b[1] - a[1]) * blend, a[2] + (b[2] - a[2]) * blend];
}

function rotateUv(u: number, v: number, turns: number, size: number): [number, number] {
  const wu = wrap(u, size);
  const wv = wrap(v, size);
  const t = turns & 3;
  if (t === 1) return [size - wv, wu];
  if (t === 2) return [size - wu, size - wv];
  if (t === 3) return [wv, size - wu];
  return [wu, wv];
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function valueNoise(u: number, v: number, seed: number): number {
  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const tx = fade(u - x0);
  const ty = fade(v - y0);
  const n00 = (hash32(x0, y0, seed) & 1023) / 1023;
  const n10 = (hash32(x0 + 1, y0, seed) & 1023) / 1023;
  const n01 = (hash32(x0, y0 + 1, seed) & 1023) / 1023;
  const n11 = (hash32(x0 + 1, y0 + 1, seed) & 1023) / 1023;
  const nx0 = n00 + (n10 - n00) * tx;
  const nx1 = n01 + (n11 - n01) * tx;
  return nx0 + (nx1 - nx0) * ty;
}

/**
 * Triangle-grid stochastic sampling. Each lattice vertex gets a hashed offset
 * and quarter-turn, so the flake never lines up into a repeating tile grid.
 */
function sampleStochastic(mips: FlakeLevel[], u: number, v: number, footprint: number, seed: number): [number, number, number] {
  const size = mips[0]!.width;
  const cell = Math.max(168, size * 0.27);
  const sx = u / cell;
  const sy = v / cell;
  const tx = sx - sy * 0.5;
  const ty = sy;
  const ix = Math.floor(tx);
  const iy = Math.floor(ty);
  const fx = tx - ix;
  const fy = ty - iy;
  const verts: [number, number, number][] =
    fx + fy < 1
      ? [
          [ix, iy, 1 - fx - fy],
          [ix + 1, iy, fx],
          [ix, iy + 1, fy],
        ]
      : [
          [ix + 1, iy, 1 - fy],
          [ix, iy + 1, 1 - fx],
          [ix + 1, iy + 1, fx + fy - 1],
        ];
  let w0 = fade(verts[0]![2]);
  let w1 = fade(verts[1]![2]);
  let w2 = fade(verts[2]![2]);
  w0 *= w0;
  w1 *= w1;
  w2 *= w2;
  const wsum = w0 + w1 + w2 || 1;
  w0 /= wsum;
  w1 /= wsum;
  w2 /= wsum;
  const weights = [w0, w1, w2];
  let r = 0;
  let g = 0;
  let b = 0;
  let bestW = -1;
  let pr = 0;
  let pg = 0;
  let pb = 0;
  for (let i = 0; i < 3; i += 1) {
    const h = hash32(verts[i]![0], verts[i]![1], seed);
    const ou = ((h & 1023) / 1023) * size;
    const ov = (((h >>> 10) & 1023) / 1023) * size;
    const turns = (h >>> 20) & 3;
    const rotated = rotateUv(u + ou, v + ov, turns, size);
    const sample = sampleMipmappedTrilinear(mips, rotated[0], rotated[1], footprint);
    const w = weights[i]!;
    r += sample[0] * w;
    g += sample[1] * w;
    b += sample[2] * w;
    if (w > bestW) {
      bestW = w;
      pr = sample[0];
      pg = sample[1];
      pb = sample[2];
    }
  }
  const restore = 0.22;
  return [r + (pr - r) * restore, g + (pg - g) * restore, b + (pb - b) * restore];
}

/** Slow domain warp so lattice cells cannot line up into perspective stripes. */
function warpUv(u: number, v: number, seed: number): [number, number] {
  const wu = u + (valueNoise(u / 126, v / 126, seed ^ 0x27d4eb2d) - 0.5) * 46;
  const wv = v + (valueNoise(u / 126 + 17.3, v / 126 - 9.1, seed ^ 0x165667b1) - 0.5) * 46;
  return [wu, wv];
}

/** Two stochastic scales at a non-harmonic ratio, mixed by slow noise so no tile beat survives perspective. */
function sampleStochasticDual(mips: FlakeLevel[], u: number, v: number, footprint: number, seed: number): [number, number, number] {
  const warped = warpUv(u, v, seed);
  const a = sampleStochastic(mips, warped[0], warped[1], footprint, seed);
  const scale = 1.6180339887;
  const b = sampleStochastic(mips, warped[0] * scale + 41.7, warped[1] * scale - 19.3, footprint * scale, seed ^ 0x9e3779b9);
  const mix = 0.28 + 0.16 * valueNoise(warped[0] / 210, warped[1] / 210, seed ^ 0x85ebca6b);
  const mr = a[0] + (b[0] - a[0]) * mix;
  const mg = a[1] + (b[1] - a[1]) * mix;
  const mb = a[2] + (b[2] - a[2]) * mix;
  const primary = mix < 0.36 ? a : b;
  const restore = 0.16;
  return [mr + (primary[0] - mr) * restore, mg + (primary[1] - mg) * restore, mb + (primary[2] - mb) * restore];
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

/** Carry floor luminance into walls so the edge blur cannot pull dark siding onto the coat. */
function floorLighting(original: ImageData, mask: Float32Array, width: number, height: number): Float32Array {
  const lum = new Float32Array(width * height);
  for (let p = 0, i = 0; p < lum.length; p += 1, i += 4) {
    lum[p] = luminance(original.data[i]!, original.data[i + 1]!, original.data[i + 2]!);
  }
  const filled = new Float32Array(lum);
  for (let x = 0; x < width; x += 1) {
    let carry = -1;
    for (let y = height - 1; y >= 0; y -= 1) {
      const p = y * width + x;
      if (mask[p]! > 0.55) carry = lum[p]!;
      else if (carry >= 0) filled[p] = carry;
    }
  }
  for (let y = 0; y < height; y += 1) {
    let carry = -1;
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      if (mask[p]! > 0.55) carry = filled[p]!;
      else if (carry >= 0) filled[p] = carry;
    }
    carry = -1;
    for (let x = width - 1; x >= 0; x -= 1) {
      const p = y * width + x;
      if (mask[p]! > 0.55) carry = filled[p]!;
      else if (carry >= 0) filled[p] = carry;
    }
  }
  const soft = blurScalar(blurScalar(blurScalar(blurScalar(filled, width, height, 64), width, height, 42), width, height, 28), width, height, 16);
  return suppressSlabSeams(soft, width, height);
}

/** Lift thin dark concrete joints so they cannot print through the flake as repeating seams. */
function suppressSlabSeams(lighting: Float32Array, width: number, height: number): Float32Array {
  const local = blurScalar(blurScalar(lighting, width, height, 16), width, height, 9);
  const lifted = new Float32Array(lighting.length);
  for (let p = 0; p < lighting.length; p += 1) {
    const delta = local[p]! - lighting[p]!;
    lifted[p] = delta > 0.008 ? lighting[p]! + delta * 0.98 : lighting[p]!;
  }
  return blurScalar(blurScalar(blurScalar(lifted, width, height, 14), width, height, 8), width, height, 5);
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

function projectFloor(x: number, y: number, horizon: number, cx: number, focal: number, uvScale: number): { u: number; v: number } {
  const depth = Math.max(14, y - horizon + 18);
  const worldZ = focal / depth;
  const worldX = ((x - cx) * worldZ) / focal;
  return { u: worldX * uvScale, v: worldZ * uvScale };
}

/**
 * Anisotropic samples along the compressed depth axis.
 * Isotropic mips either smear chips into streaks or leave a moire beat that reads as waves.
 */
function sampleFloorAniso(
  mips: FlakeLevel[],
  x: number,
  y: number,
  horizon: number,
  cx: number,
  focal: number,
  uvScale: number,
  seed: number,
): [number, number, number] {
  const c = projectFloor(x, y, horizon, cx, focal, uvScale);
  const px = projectFloor(x + 1, y, horizon, cx, focal, uvScale);
  const py = projectFloor(x, y + 1, horizon, cx, focal, uvScale);
  const dux = px.u - c.u;
  const dvx = px.v - c.v;
  const duy = py.u - c.u;
  const dvy = py.v - c.v;
  const lenX = Math.hypot(dux, dvx);
  const lenY = Math.hypot(duy, dvy);
  const majorX = lenY >= lenX;
  const major = Math.max(lenX, lenY);
  const minor = Math.max(0.75, Math.min(lenX, lenY));
  const steps = Math.max(1, Math.min(10, Math.ceil(major / minor)));
  const ax = majorX ? duy : dux;
  const ay = majorX ? dvy : dvx;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < steps; i += 1) {
    const t = (i + 0.5) / steps - 0.5;
    const sample = sampleStochasticDual(mips, c.u + ax * t, c.v + ay * t, minor, seed);
    r += sample[0];
    g += sample[1];
    b += sample[2];
  }
  return [r / steps, g / steps, b / steps];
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
  const mask = target.room?.mask.length ? polygonMask(target.room, width, height) : uploadedFloorMask(original, width, height);
  const seed = [...(target.recipe ? target.recipe.chips.map((chip) => chip.hex).join("") : target.blend.id)].reduce((sum, ch) => (sum * 33 + ch.charCodeAt(0)) >>> 0, 5381);
  const flakeSrc = !target.recipe && target.blend.image ? target.blend.image : null;
  const flakeImage = flakeSrc ? await loadFlake(flakeSrc) : null;
  const mips = flakeImage && flakeSrc ? flakeMips(flakeImage, flakeSrc) : null;
  const size = chipWorld(target.recipe?.chipSize, target.system);
  const metallic = target.system === "metallic";
  const solid = target.system === "solid" || target.system === "stain";
  const horizon = floorHorizon(mask, width, height);
  const cx = width * 0.5;
  const focal = Math.max(height * 1.05, 420);
  const tile = mips ? Math.max(mips[0]!.width, mips[0]!.height) * 0.085 : 1;
  const uvScale = tile * 11.5;
  const lighting = floorLighting(original, mask, width, height);

  for (let y = 0; y < height; y += 1) {
    const depth = Math.max(14, y - horizon + 18);
    const worldZ = focal / depth;
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      const coverage = mask[p]!;
      if (coverage <= 0.01) continue;
      const i = p * 4;
      const worldX = ((x - cx) * worldZ) / focal;
      let color: [number, number, number];
      if (mips && !solid) {
        color = sampleFloorAniso(mips, x, y, horizon, cx, focal, uvScale, seed);
      } else if (solid) {
        color = parseHex(target.blend.colors[0] ?? "#888888");
      } else {
        const chip = nearestChip(worldX * 310, worldZ * 310, size, seed);
        color = pickChipColor(target.recipe, target.blend, chip.id);
        if (chip.edge < 0.55) {
          color = [color[0] * 0.8, color[1] * 0.8, color[2] * 0.8];
        }
      }
      const light = lighting[p]!;
      const shade = Math.max(0.5, Math.min(1.06, 0.62 + (light - 0.46) * 0.7));
      const glossSrc = light;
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
