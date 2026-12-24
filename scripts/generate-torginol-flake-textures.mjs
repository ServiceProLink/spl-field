/**
 * Generate original 1/4" vinyl-flake swatch textures for Torginol blends that
 * are not already in apps/web/public/flake. These are illustrative catalog
 * images, not manufacturer photography.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import jpeg from "jpeg-js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "apps/web/public/flake");
const SIZE = 1600;

const BLENDS = {
  gravel: [
    ["#d8d6d1", 25],
    ["#9aa0a6", 25],
    ["#5c6166", 25],
    ["#f2f0ea", 25],
  ],
  stonehenge: [
    ["#eceae4", 34],
    ["#b8bcc0", 33],
    ["#5a5e62", 33],
  ],
  shoreline: [
    ["#e6d3b0", 42],
    ["#f4efe4", 28],
    ["#8a6a48", 18],
    ["#2a2a2a", 12],
  ],
  orbit: [
    ["#2f5f9c", 28],
    ["#1a1a1a", 24],
    ["#f2f2f2", 24],
    ["#8a9096", 24],
  ],
  outback: [
    ["#c4a070", 36],
    ["#8a5a38", 28],
    ["#6a4330", 21],
    ["#c47868", 15],
  ],
  wombat: [
    ["#3a3e42", 42],
    ["#1a1a1a", 22],
    ["#8a9096", 20],
    ["#f0f0f0", 16],
  ],
  creekbed: [
    ["#8a8478", 25],
    ["#c8c2b8", 25],
    ["#5a564c", 25],
    ["#d8cfc0", 8],
    ["#3a3834", 7],
    ["#a89880", 5],
    ["#6a5a48", 5],
  ],
  "silver-bells": [
    ["#d8dce0", 30],
    ["#f4f6f8", 25],
    ["#9aa0a6", 25],
    ["#5c6166", 20],
  ],
  coyote: [
    ["#b08958", 32],
    ["#8a6840", 26],
    ["#d8c4a0", 22],
    ["#4a3426", 20],
  ],
  graphite: [
    ["#2a2e32", 28],
    ["#6a7074", 26],
    ["#c8ccd0", 22],
    ["#1a1c1e", 14],
    ["#8a9096", 10],
  ],
};

function hash32(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 1274126177) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return (h ^ (h >>> 16)) >>> 0;
}

function parseHex(hex) {
  const clean = hex.replace("#", "");
  return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
}

function pickColor(recipe, n) {
  let cursor = n % 1000;
  for (const [hex, percent] of recipe) {
    cursor -= percent * 10;
    if (cursor < 0) return parseHex(hex);
  }
  return parseHex(recipe[recipe.length - 1][0]);
}

function pointInPoly(x, y, verts) {
  let inside = false;
  for (let i = 0, j = verts.length - 1; i < verts.length; j = i, i += 1) {
    const xi = verts[i][0];
    const yi = verts[i][1];
    const xj = verts[j][0];
    const yj = verts[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 0.0001) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function makeChip(cx, cy, radius, seed) {
  const sides = 5 + (seed % 3);
  const verts = [];
  for (let i = 0; i < sides; i += 1) {
    const wobble = 0.62 + ((hash32(i, seed, 91) % 1000) / 1000) * 0.55;
    const angle = (Math.PI * 2 * i) / sides + ((hash32(seed, i, 17) % 1000) / 1000) * 0.5;
    verts.push([cx + Math.cos(angle) * radius * wobble, cy + Math.sin(angle) * radius * wobble * (0.78 + ((seed >>> 5) % 40) / 100)]);
  }
  return verts;
}

function renderBlend(name, recipe) {
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  const seed = [...name].reduce((sum, ch) => (sum * 33 + ch.charCodeAt(0)) >>> 0, 5381);
  for (let i = 0; i < SIZE * SIZE; i += 1) {
    const p = i * 4;
    rgba[p] = 92;
    rgba[p + 1] = 90;
    rgba[p + 2] = 86;
    rgba[p + 3] = 255;
  }

  const chips = [];
  const cell = 18;
  for (let gy = -2; gy < SIZE / cell + 2; gy += 1) {
    for (let gx = -2; gx < SIZE / cell + 2; gx += 1) {
      const id = hash32(gx, gy, seed);
      const cx = gx * cell + ((id % 1000) / 1000) * cell;
      const cy = gy * cell + (((id >>> 10) % 1000) / 1000) * cell;
      const radius = 11 + ((id >>> 20) % 9);
      chips.push({
        verts: makeChip(cx, cy, radius, id),
        color: pickColor(recipe, id),
        shade: 0.9 + ((id >>> 7) % 18) / 100,
      });
    }
  }

  for (const chip of chips) {
    let minX = SIZE;
    let minY = SIZE;
    let maxX = 0;
    let maxY = 0;
    for (const [x, y] of chip.verts) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    const x0 = Math.max(0, Math.floor(minX) - 1);
    const y0 = Math.max(0, Math.floor(minY) - 1);
    const x1 = Math.min(SIZE - 1, Math.ceil(maxX) + 1);
    const y1 = Math.min(SIZE - 1, Math.ceil(maxY) + 1);
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        if (!pointInPoly(x + 0.5, y + 0.5, chip.verts)) continue;
        const edge = !pointInPoly(x + 1.4, y + 0.5, chip.verts) || !pointInPoly(x - 0.4, y + 0.5, chip.verts) || !pointInPoly(x + 0.5, y + 1.4, chip.verts) || !pointInPoly(x + 0.5, y - 0.4, chip.verts);
        const light = edge ? chip.shade * 0.78 : chip.shade;
        const p = (y * SIZE + x) * 4;
        rgba[p] = Math.max(0, Math.min(255, Math.round(chip.color[0] * light)));
        rgba[p + 1] = Math.max(0, Math.min(255, Math.round(chip.color[1] * light)));
        rgba[p + 2] = Math.max(0, Math.min(255, Math.round(chip.color[2] * light)));
      }
    }
  }

  const encoded = jpeg.encode({ data: rgba, width: SIZE, height: SIZE }, 90);
  const file = path.join(OUT, `${name}.jpg`);
  writeFileSync(file, encoded.data);
  console.log(`wrote ${file} (${encoded.data.length} bytes)`);
}

for (const [name, recipe] of Object.entries(BLENDS)) renderBlend(name, recipe);
