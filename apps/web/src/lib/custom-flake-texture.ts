import { FLAKE_CHIP_INCHES, type CustomBlendRecipe } from "@serviceprolink/shared";

export const CUSTOM_FLAKE_PX_PER_INCH = 96;
const TILE_INCHES = 8;

export type CustomFlakeTexture = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  texPxPerInch: number;
};

function hash32(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  return [parseInt(clean.slice(0, 2), 16) || 0, parseInt(clean.slice(2, 4), 16) || 0, parseInt(clean.slice(4, 6), 16) || 0];
}

function wrap(value: number, size: number): number {
  const mod = value % size;
  return mod < 0 ? mod + size : mod;
}

function wrapDelta(delta: number, size: number): number {
  if (delta > size / 2) return delta - size;
  if (delta < -size / 2) return delta + size;
  return delta;
}

function pickChipColor(hash: number, chips: CustomBlendRecipe["chips"]): [number, number, number] {
  const total = chips.reduce((sum, chip) => sum + chip.percent, 0) || 1;
  let cursor = ((hash % 10000) / 10000) * total;
  for (const chip of chips) {
    cursor -= chip.percent;
    if (cursor <= 0) return parseHex(chip.hex);
  }
  return parseHex(chips[chips.length - 1]!.hex);
}

export function customFlakeRecipeKey(recipe: CustomBlendRecipe): string {
  return `${recipe.chipSize}|${recipe.chips.map((chip) => `${chip.hex}:${chip.percent}`).join(",")}`;
}

/** Seamless full-broadcast flake tile generated from a custom chip recipe. */
export function buildCustomFlakeTexture(recipe: CustomBlendRecipe): CustomFlakeTexture {
  const texPxPerInch = CUSTOM_FLAKE_PX_PER_INCH;
  const size = Math.round(TILE_INCHES * texPxPerInch);
  const cell = Math.max(2.2, FLAKE_CHIP_INCHES[recipe.chipSize] * texPxPerInch);
  const cols = Math.max(1, Math.round(size / cell));
  const cellSize = size / cols;
  const seed = [...customFlakeRecipeKey(recipe)].reduce((sum, ch) => (sum * 33 + ch.charCodeAt(0)) >>> 0, 5381);
  const data = new Uint8ClampedArray(size * size * 4);
  const chips = recipe.chips.length ? recipe.chips : [{ name: "Grey", hex: "#8A9096", percent: 100 }];

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const gx = Math.floor(x / cellSize);
      const gy = Math.floor(y / cellSize);
      let best = Infinity;
      let second = Infinity;
      let bestId = 0;
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          const cx = wrap(gx + ox, cols);
          const cy = wrap(gy + oy, cols);
          const id = hash32(cx, cy, seed);
          const px = cx * cellSize + ((id % 1000) / 1000) * cellSize;
          const py = cy * cellSize + (((id >>> 10) % 1000) / 1000) * cellSize;
          const dx = wrapDelta(x + 0.5 - px, size);
          const dy = wrapDelta(y + 0.5 - py, size);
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
      const flake = pickChipColor(bestId, chips);
      const edge = Math.sqrt(second) - Math.sqrt(best);
      const shade = 0.9 + ((bestId >>> 20) % 18) / 100;
      const grout = edge < Math.max(0.45, cellSize * 0.06) ? 0.78 : 1;
      const i = (y * size + x) * 4;
      data[i] = Math.max(0, Math.min(255, Math.round(flake[0] * shade * grout)));
      data[i + 1] = Math.max(0, Math.min(255, Math.round(flake[1] * shade * grout)));
      data[i + 2] = Math.max(0, Math.min(255, Math.round(flake[2] * shade * grout)));
      data[i + 3] = 255;
    }
  }

  return { width: size, height: size, data, texPxPerInch };
}

export function customFlakeColorCoverage(texture: CustomFlakeTexture, hex: string, tolerance = 38): number {
  const target = parseHex(hex);
  let hits = 0;
  const pixels = texture.width * texture.height;
  for (let i = 0; i < texture.data.length; i += 4) {
    const dr = texture.data[i]! - target[0];
    const dg = texture.data[i + 1]! - target[1];
    const db = texture.data[i + 2]! - target[2];
    if (dr * dr + dg * dg + db * db <= tolerance * tolerance) hits += 1;
  }
  return hits / pixels;
}
