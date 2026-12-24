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
  if (system === "quartz") return 5;
  if (size === '1/16"') return 6;
  if (size === '1/4"') return 13;
  return 9;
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

function floorMask(room: SampleRoom | null | undefined, width: number, height: number): Uint8Array {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const mask = new Uint8Array(width * height);
  if (!ctx) return mask;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  if (room?.mask.length) {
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
  } else {
    // Uploaded photos have no room polygon. Keep the instant coat on the lower
    // foreground floor trapezoid so walls and garage doors stay unpainted.
    ctx.moveTo(0, height);
    ctx.lineTo(width, height);
    ctx.lineTo(width * 0.94, height * 0.64);
    ctx.lineTo(width * 0.06, height * 0.64);
    ctx.closePath();
    ctx.fill();
  }
  const data = ctx.getImageData(0, 0, width, height).data;
  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) mask[p] = data[i]! > 128 ? 1 : 0;
  return mask;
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

function wrap(value: number, size: number): number {
  const mod = value % size;
  return mod < 0 ? mod + size : mod;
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
    return Math.round(mix(top, bot, ty));
  }) as [number, number, number];
}

function nearestChip(x: number, y: number, cell: number, seed: number): number {
  const gx = Math.floor(x / cell);
  const gy = Math.floor(y / cell);
  let best = Infinity;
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
        best = dist;
        bestId = id;
      }
    }
  }
  return bestId;
}

function floorHorizon(room: SampleRoom | null | undefined, height: number): number {
  if (!room?.mask.length) return height * 0.64;
  return Math.min(...room.mask.map((point) => point[1])) * height;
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
  const mask = floorMask(target.room, width, height);
  const seed = [...(target.recipe ? target.recipe.chips.map((chip) => chip.hex).join("") : target.blend.id)].reduce((sum, ch) => (sum * 33 + ch.charCodeAt(0)) >>> 0, 5381);
  const flake = !target.recipe && target.blend.image ? flakePixels((await loadFlake(target.blend.image)) ?? target.image) : null;
  const size = chipWorld(target.recipe?.chipSize, target.system);
  const metallic = target.system === "metallic";
  const solid = target.system === "solid" || target.system === "stain";
  const horizon = floorHorizon(target.room, height);
  const cx = width * 0.5;
  const focal = height * 0.92;
  const texScale = flake ? 1.18 : 1;

  for (let y = 0; y < height; y += 1) {
    const depth = Math.max(10, y - horizon + 8);
    const worldZ = focal / depth;
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      if (!mask[p]) continue;
      const i = p * 4;
      const lum = (original.data[i]! * 0.3 + original.data[i + 1]! * 0.59 + original.data[i + 2]! * 0.11) / 255;
      const worldX = ((x - cx) * worldZ) / focal;
      let color: [number, number, number];
      if (flake && !solid) {
        color = sampleBilinear(flake, worldX * flake.width * texScale, worldZ * flake.height * texScale * 0.72);
      } else if (solid) {
        color = parseHex(target.blend.colors[0] ?? "#888888");
      } else {
        const chipHash = nearestChip(worldX * 220, worldZ * 160, size, seed);
        color = pickChipColor(target.recipe, target.blend, chipHash);
        const edge = nearestChip(worldX * 220 + 0.7, worldZ * 160, size, seed);
        if (edge !== chipHash) {
          color = [Math.round(color[0] * 0.78), Math.round(color[1] * 0.78), Math.round(color[2] * 0.78)];
        }
      }
      const shade = Math.max(0.42, Math.min(1.05, 0.7 + (lum - 0.52) * 0.78));
      const gloss = metallic ? (lum > 0.62 ? 22 : 6) : lum > 0.88 ? 10 : 0;
      out.data[i] = Math.max(0, Math.min(255, Math.round(color[0] * shade + gloss)));
      out.data[i + 1] = Math.max(0, Math.min(255, Math.round(color[1] * shade + gloss)));
      out.data[i + 2] = Math.max(0, Math.min(255, Math.round(color[2] * shade + gloss)));
      out.data[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
}

export function canvasToPng(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL("image/png");
}
