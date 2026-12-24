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

function sampleFiltered(
  flake: { width: number; height: number; data: Uint8ClampedArray },
  u: number,
  v: number,
  footprint: number,
): [number, number, number] {
  if (footprint <= 1.45) return sampleBilinear(flake, u, v);
  const radius = Math.min(2.2, footprint * 0.28);
  let r = 0;
  let g = 0;
  let b = 0;
  let w = 0;
  for (let oy = -1; oy <= 1; oy += 1) {
    for (let ox = -1; ox <= 1; ox += 1) {
      const sample = sampleBilinear(flake, u + ox * radius, v + oy * radius);
      const weight = ox === 0 && oy === 0 ? 2 : 1;
      r += sample[0] * weight;
      g += sample[1] * weight;
      b += sample[2] * weight;
      w += weight;
    }
  }
  return [r / w, g / w, b / w];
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

function jointDarkness(original: ImageData, width: number, height: number, x: number, y: number, lum: number): number {
  if (x < 2 || y < 2 || x >= width - 2 || y >= height - 2) return 0;
  const at = (sx: number, sy: number) => {
    const i = (sy * width + sx) * 4;
    return luminance(original.data[i]!, original.data[i + 1]!, original.data[i + 2]!);
  };
  const neighborhood = (at(x - 2, y) + at(x + 2, y) + at(x, y - 2) + at(x, y + 2)) / 4;
  const drop = neighborhood - lum;
  return drop > 0.08 && lum < 0.55 ? Math.min(0.42, drop * 1.6) : 0;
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
  const flakeImage = !target.recipe && target.blend.image ? await loadFlake(target.blend.image) : null;
  const flake = flakeImage ? flakePixels(flakeImage) : null;
  const size = chipWorld(target.recipe?.chipSize, target.system);
  const metallic = target.system === "metallic";
  const solid = target.system === "solid" || target.system === "stain";
  const horizon = floorHorizon(mask, width, height);
  const cx = width * 0.5;
  const focal = Math.max(height * 1.05, 420);
  const tile = flake ? Math.max(flake.width, flake.height) * 0.085 : 1;

  for (let y = 0; y < height; y += 1) {
    const depth = Math.max(14, y - horizon + 18);
    const worldZ = focal / depth;
    const footprint = flake ? Math.max(0.7, (tile * worldZ) / 38) : 1;
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      const coverage = mask[p]!;
      if (coverage <= 0.01) continue;
      const i = p * 4;
      const lum = luminance(original.data[i]!, original.data[i + 1]!, original.data[i + 2]!);
      const worldX = ((x - cx) * worldZ) / focal;
      let color: [number, number, number];
      if (flake && !solid) {
        color = sampleFiltered(flake, worldX * tile * 11.5, worldZ * tile * 11.5, footprint);
      } else if (solid) {
        color = parseHex(target.blend.colors[0] ?? "#888888");
      } else {
        const chip = nearestChip(worldX * 310, worldZ * 310, size, seed);
        color = pickChipColor(target.recipe, target.blend, chip.id);
        if (chip.edge < 0.55) {
          color = [color[0] * 0.8, color[1] * 0.8, color[2] * 0.8];
        }
      }
      const shade = Math.max(0.38, Math.min(1.08, 0.62 + (lum - 0.48) * 0.92));
      const joint = jointDarkness(original, width, height, x, y, lum);
      const gloss = metallic ? (lum > 0.62 ? 26 : 8) : lum > 0.8 ? 16 : lum > 0.68 ? 7 : 2;
      const coated: [number, number, number] = [
        Math.max(0, Math.min(255, color[0] * shade * (1 - joint) + gloss)),
        Math.max(0, Math.min(255, color[1] * shade * (1 - joint) + gloss)),
        Math.max(0, Math.min(255, color[2] * shade * (1 - joint) + gloss)),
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
