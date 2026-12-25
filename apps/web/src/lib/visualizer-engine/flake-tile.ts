import { FLAKE_CHIP_INCHES, type CustomBlendChip, type CustomBlendRecipe, type FlakeChipSize, type FloorBlend } from "@serviceprolink/shared";
import { buildFlakeSilhouettes, rotateScalePoint, type FlakePoint } from "./flake-shapes";

export const FLAKE_TILE_SIZE = 1024;
export const FLAKE_TILE_INCHES = 10.6667;

export type FlakeTile = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  chipSize: FlakeChipSize;
  chipCount: number;
};

export type FlakeSwatch = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
};

export type FlakeRecipeInput = {
  chipSize: FlakeChipSize;
  chips: CustomBlendChip[];
  swatch?: FlakeSwatch | null;
};

const CHIP_PIXELS: Record<FlakeChipSize, number> = {
  '1/4"': 48,
  '1/8"': 26,
  '1/16"': 14,
  '1/32"': 8,
};

function hash32(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 16), 2246822519);
  return (h ^ (h >>> 13)) >>> 0;
}

function unitHash(n: number, salt: number, seed: number): number {
  return (hash32(n, salt, seed) % 10000) / 10000;
}

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  return [parseInt(clean.slice(0, 2), 16) || 0, parseInt(clean.slice(2, 4), 16) || 0, parseInt(clean.slice(4, 6), 16) || 0];
}

export function flakeRecipeKey(recipe: FlakeRecipeInput): string {
  const swatch = recipe.swatch ? `|swatch:${recipe.swatch.width}x${recipe.swatch.height}` : "";
  return `${recipe.chipSize}|${recipe.chips.map((chip) => `${chip.hex}:${chip.percent}`).join(",")}${swatch}`;
}

export function recipeFromBlend(blend: FloorBlend, chipSize: FlakeChipSize, custom?: CustomBlendRecipe | null, swatch?: FlakeSwatch | null): FlakeRecipeInput {
  if (custom?.chips.length) return { chipSize: custom.chipSize, chips: custom.chips };
  const colors = blend.colors.length ? blend.colors : ["#8A9096"];
  const share = Math.round((100 / colors.length) * 10) / 10;
  const chips = colors.map((hex, index) => ({
    name: `${blend.name} ${index + 1}`,
    hex: hex.startsWith("#") ? hex.toUpperCase() : `#${hex.toUpperCase()}`,
    percent: index === colors.length - 1 ? Math.round((100 - share * (colors.length - 1)) * 10) / 10 : share,
  }));
  return { chipSize, chips, swatch: swatch ?? null };
}

export function chipPixelSize(chipSize: FlakeChipSize): number {
  return CHIP_PIXELS[chipSize] ?? Math.max(4, FLAKE_CHIP_INCHES[chipSize] * (FLAKE_TILE_SIZE / FLAKE_TILE_INCHES));
}

export function chipStampCount(chipSize: FlakeChipSize): number {
  const px = chipPixelSize(chipSize);
  const area = FLAKE_TILE_SIZE * FLAKE_TILE_SIZE;
  const chipArea = px * px * 0.38;
  const needed = Math.round(area / chipArea);
  if (chipSize === '1/4"') return Math.min(2100, Math.max(1900, needed));
  if (chipSize === '1/8"') return Math.min(4200, Math.max(2400, needed));
  if (chipSize === '1/16"') return Math.min(7800, Math.max(3600, needed));
  return Math.min(12000, Math.max(5200, needed));
}

function pickChipColor(hash: number, chips: CustomBlendChip[], swatch?: FlakeSwatch | null): [number, number, number] {
  if (swatch && swatch.width > 0 && swatch.height > 0) {
    const x = hash % swatch.width;
    const y = Math.floor(hash / swatch.width) % swatch.height;
    const i = (y * swatch.width + x) * 4;
    return [swatch.data[i]!, swatch.data[i + 1]!, swatch.data[i + 2]!];
  }
  const total = chips.reduce((sum, chip) => sum + chip.percent, 0) || 1;
  let cursor = ((hash % 10000) / 10000) * total;
  for (const chip of chips) {
    cursor -= chip.percent;
    if (cursor <= 0) return parseHex(chip.hex);
  }
  return parseHex(chips[chips.length - 1]!.hex);
}

export function averageSwatchColor(swatch: FlakeSwatch): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  const n = swatch.width * swatch.height;
  for (let p = 0; p < n; p += 1) {
    const i = p * 4;
    r += swatch.data[i]!;
    g += swatch.data[i + 1]!;
    b += swatch.data[i + 2]!;
  }
  return [r / Math.max(1, n), g / Math.max(1, n), b / Math.max(1, n)];
}

function pointInPoly(x: number, y: number, poly: FlakePoint[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const xi = poly[i]![0];
    const yi = poly[i]![1];
    const xj = poly[j]![0];
    const yj = poly[j]![1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function stampChip(
  data: Uint8ClampedArray,
  size: number,
  cx: number,
  cy: number,
  poly: FlakePoint[],
  color: [number, number, number],
  height: number,
): void {
  const alpha = Math.max(40, Math.min(255, Math.round(height * 255)));
  const offsets: [number, number][] = [
    [0, 0],
    [-size, 0],
    [size, 0],
    [0, -size],
    [0, size],
    [-size, -size],
    [size, -size],
    [-size, size],
    [size, size],
  ];

  for (const [ox, oy] of offsets) {
    const local = poly.map(([x, y]) => [cx + ox + x, cy + oy + y] as FlakePoint);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of local) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    if (maxX < 0 || maxY < 0 || minX >= size || minY >= size) continue;
    const x0 = Math.max(0, Math.floor(minX) - 1);
    const y0 = Math.max(0, Math.floor(minY) - 1);
    const x1 = Math.min(size - 1, Math.ceil(maxX) + 1);
    const y1 = Math.min(size - 1, Math.ceil(maxY) + 1);
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        if (!pointInPoly(x + 0.5, y + 0.5, local)) continue;
        const edge =
          !pointInPoly(x + 1.5, y + 0.5, local) ||
          !pointInPoly(x - 0.5, y + 0.5, local) ||
          !pointInPoly(x + 0.5, y + 1.5, local) ||
          !pointInPoly(x + 0.5, y - 0.5, local);
        const i = (y * size + x) * 4;
        const ao = edge ? 0.86 : 0.99;
        data[i] = Math.max(0, Math.min(255, Math.round(color[0] * ao)));
        data[i + 1] = Math.max(0, Math.min(255, Math.round(color[1] * ao)));
        data[i + 2] = Math.max(0, Math.min(255, Math.round(color[2] * ao)));
        data[i + 3] = alpha;
      }
    }
  }
}

/** Seamless 1024² flake tile. RGB is color×AO, alpha stores chip height. */
export function buildFlakeTile(recipe: FlakeRecipeInput): FlakeTile {
  const size = FLAKE_TILE_SIZE;
  const chips = recipe.chips.length ? recipe.chips : [{ name: "Grey", hex: "#8A9096", percent: 100 }];
  const data = new Uint8ClampedArray(size * size * 4);
  const base = chips.reduce(
    (acc, chip) => {
      const [r, g, b] = parseHex(chip.hex);
      acc[0] += r * chip.percent;
      acc[1] += g * chip.percent;
      acc[2] += b * chip.percent;
      return acc;
    },
    [0, 0, 0],
  );
  const total = chips.reduce((sum, chip) => sum + chip.percent, 0) || 1;
  const baseRgb: [number, number, number] = recipe.swatch
    ? averageSwatchColor(recipe.swatch)
    : [base[0] / total, base[1] / total, base[2] / total];
  for (let i = 0; i < data.length; i += 4) {
    data[i] = Math.round(baseRgb[0] * 0.97);
    data[i + 1] = Math.round(baseRgb[1] * 0.97);
    data[i + 2] = Math.round(baseRgb[2] * 0.97);
    data[i + 3] = 36;
  }

  const shapes = buildFlakeSilhouettes(18);
  const seed = [...flakeRecipeKey(recipe)].reduce((sum, ch) => (sum * 33 + ch.charCodeAt(0)) >>> 0, 5381);
  const chipPx = chipPixelSize(recipe.chipSize);
  const count = chipStampCount(recipe.chipSize);

  for (let n = 0; n < count; n += 1) {
    const cx = unitHash(n, 11, seed) * size;
    const cy = unitHash(n, 29, seed) * size;
    const shape = shapes[hash32(n, 47, seed) % shapes.length]!;
    const angle = unitHash(n, 61, seed) * Math.PI * 2;
    const scale = chipPx * (0.42 + unitHash(n, 73, seed) * 0.36);
    const stretch = 0.78 + unitHash(n, 89, seed) * 0.4;
    const poly = shape.map((point) => rotateScalePoint(point, angle, scale, scale * stretch));
    const color = pickChipColor(hash32(n, 101, seed), chips, recipe.swatch);
    const height = 0.42 + unitHash(n, 113, seed) * 0.5;
    stampChip(data, size, cx, cy, poly, color, height);
  }

  return { width: size, height: size, data, chipSize: recipe.chipSize, chipCount: count };
}

export function flakeTileSeamDelta(tile: FlakeTile): number {
  const { width, height, data } = tile;
  let sum = 0;
  let samples = 0;
  for (let y = 0; y < height; y += 1) {
    const left = (y * width) * 4;
    const right = (y * width + (width - 1)) * 4;
    sum += Math.abs(data[left]! - data[right]!) + Math.abs(data[left + 1]! - data[right + 1]!) + Math.abs(data[left + 2]! - data[right + 2]!);
    samples += 3;
  }
  for (let x = 0; x < width; x += 1) {
    const top = x * 4;
    const bot = ((height - 1) * width + x) * 4;
    sum += Math.abs(data[top]! - data[bot]!) + Math.abs(data[top + 1]! - data[bot + 1]!) + Math.abs(data[top + 2]! - data[bot + 2]!);
    samples += 3;
  }
  return sum / samples;
}

export function flakeColorCoverage(tile: FlakeTile, hex: string, tolerance = 42): number {
  const target = parseHex(hex);
  let hits = 0;
  const pixels = tile.width * tile.height;
  for (let i = 0; i < tile.data.length; i += 4) {
    if (tile.data[i + 3]! < 40) continue;
    const dr = tile.data[i]! - target[0];
    const dg = tile.data[i + 1]! - target[1];
    const db = tile.data[i + 2]! - target[2];
    if (dr * dr + dg * dg + db * db <= tolerance * tolerance) hits += 1;
  }
  return hits / pixels;
}
