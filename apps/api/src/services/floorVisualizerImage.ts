/**
 * Floor visualizer image helpers.
 *
 * Mock mode (no OPENAI_API_KEY, tests, DEMO_MODE) coats the uploaded photo with a
 * deterministic flake blend so the before/after slider always has a real after image.
 * Live mode sends the same photo to OpenAI image edits.
 */
import { deflateSync } from "node:zlib";
import jpeg from "jpeg-js";
import { decodePng } from "./png";

export type Raster = { width: number; height: number; rgb: Buffer };

const MAX_EDGE = 960;

export function sniffImage(bytes: Buffer): { contentType: string; ext: string } | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { contentType: "image/jpeg", ext: "jpg" };
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return { contentType: "image/png", ext: "png" };
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return { contentType: "image/webp", ext: "webp" };
  return null;
}

export function decodeRaster(bytes: Buffer, contentType: string): Raster | null {
  try {
    if (contentType === "image/png") return decodePng(bytes);
    if (contentType === "image/jpeg") {
      const decoded = jpeg.decode(bytes, { maxMemoryUsageInMB: 64, formatAsRGBA: false });
      if (!decoded?.width || !decoded.height || !decoded.data) return null;
      const rgb = Buffer.alloc(decoded.width * decoded.height * 3);
      const src = decoded.data;
      const channels = src.length / (decoded.width * decoded.height);
      for (let i = 0, p = 0; i < decoded.width * decoded.height; i += 1) {
        rgb[p++] = src[i * channels]!;
        rgb[p++] = src[i * channels + 1]!;
        rgb[p++] = src[i * channels + 2]!;
      }
      return { width: decoded.width, height: decoded.height, rgb };
    }
  } catch {
    return null;
  }
  return null;
}

export function encodePng(width: number, height: number, rgb: Buffer): Buffer {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const chunks = [pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))];
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ...chunks]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function hash32(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 1274126177) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return (h ^ (h >>> 16)) >>> 0;
}

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  const full = clean.length === 3 ? clean.split("").map((ch) => ch + ch).join("") : clean.padEnd(6, "0").slice(0, 6);
  return [parseInt(full.slice(0, 2), 16) || 0, parseInt(full.slice(2, 4), 16) || 0, parseInt(full.slice(4, 6), 16) || 0];
}

function resize(src: Raster, maxEdge: number): Raster {
  const edge = Math.max(src.width, src.height);
  if (edge <= maxEdge) return src;
  const scale = maxEdge / edge;
  const width = Math.max(1, Math.round(src.width * scale));
  const height = Math.max(1, Math.round(src.height * scale));
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    const sy = Math.min(src.height - 1, Math.floor((y + 0.5) / scale));
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(src.width - 1, Math.floor((x + 0.5) / scale));
      const si = (sy * src.width + sx) * 3;
      const di = (y * width + x) * 3;
      rgb[di] = src.rgb[si]!;
      rgb[di + 1] = src.rgb[si + 1]!;
      rgb[di + 2] = src.rgb[si + 2]!;
    }
  }
  return { width, height, rgb };
}

function solidFloor(width: number, height: number, colors: [number, number, number][], seed: number): Raster {
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      const shade = 168 + ((hash32(x >> 3, y >> 3, seed) % 28) - 14);
      rgb[i] = shade;
      rgb[i + 1] = shade;
      rgb[i + 2] = shade + 2;
    }
  }
  return coatRaster({ width, height, rgb }, colors, seed);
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

function floorCoverage(src: Raster, x: number, y: number): number {
  const horizon = src.height * 0.5;
  if (y < horizon - 6) return 0;
  if (y >= horizon + 8) return 1;
  return Math.max(0, Math.min(1, (y - (horizon - 6)) / 14));
}

/** Recolor the photo as a full-broadcast 1/4" flake floor while keeping lighting and camera angle. */
export function coatRaster(src: Raster, hexColors: string[] | [number, number, number][], seed: number): Raster {
  const colors = hexColors.map((item) => (typeof item === "string" ? parseHex(item) : item));
  const palette = colors.length ? colors : ([[140, 140, 140], [90, 90, 90], [200, 200, 200]] as [number, number, number][]);
  const rgb = Buffer.alloc(src.width * src.height * 3);
  const horizon = src.height * 0.5;
  const cx = src.width * 0.5;
  const focal = src.height * 1.05;
  for (let y = 0; y < src.height; y += 1) {
    const depth = Math.max(14, y - horizon + 18);
    const worldZ = focal / depth;
    for (let x = 0; x < src.width; x += 1) {
      const i = (y * src.width + x) * 3;
      const coverage = floorCoverage(src, x, y);
      if (coverage <= 0) {
        rgb[i] = src.rgb[i]!;
        rgb[i + 1] = src.rgb[i + 1]!;
        rgb[i + 2] = src.rgb[i + 2]!;
        continue;
      }
      const lum = (src.rgb[i]! * 0.3 + src.rgb[i + 1]! * 0.59 + src.rgb[i + 2]! * 0.11) / 255;
      const worldX = ((x - cx) * worldZ) / focal;
      const chip = nearestChip(worldX * 310, worldZ * 310, 7.2, seed);
      const flake = palette[chip.id % palette.length]!;
      const edge = chip.edge < 0.55 ? 0.8 : 1;
      const light = Math.max(0.4, Math.min(1.08, 0.58 + lum * 0.62));
      const gloss = lum > 0.8 ? 14 : lum > 0.68 ? 6 : 2;
      const coated = [
        clamp(flake[0] * light * edge + gloss),
        clamp(flake[1] * light * edge + gloss),
        clamp(flake[2] * light * edge + gloss),
      ];
      rgb[i] = clamp(src.rgb[i]! * (1 - coverage) + coated[0]! * coverage);
      rgb[i + 1] = clamp(src.rgb[i + 1]! * (1 - coverage) + coated[1]! * coverage);
      rgb[i + 2] = clamp(src.rgb[i + 2]! * (1 - coverage) + coated[2]! * coverage);
    }
  }
  return { width: src.width, height: src.height, rgb };
}

function clamp(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function mockAfterPng(bytes: Buffer, contentType: string, colors: string[], seedKey: string): Buffer {
  const seed = [...seedKey].reduce((sum, ch) => (sum * 33 + ch.charCodeAt(0)) >>> 0, 5381);
  const decoded = decodeRaster(bytes, contentType);
  const coated = decoded ? coatRaster(resize(decoded, MAX_EDGE), colors, seed) : solidFloor(960, 640, colors.map(parseHex), seed);
  return encodePng(coated.width, coated.height, coated.rgb);
}

export function visualizerLiveEnabled(): boolean {
  if (process.env.NODE_ENV === "test") return false;
  if (process.env.DEMO_MODE === "1") return false;
  if ((process.env.FLOOR_VISUALIZER_MODE || "").trim().toLowerCase() === "mock") return false;
  return Boolean(process.env.OPENAI_API_KEY?.trim());
}

export async function openAiCoatFloor(input: {
  bytes: Buffer;
  contentType: string;
  prompt: string;
  fetchImpl?: typeof fetch;
}): Promise<Buffer> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new Error("OPENAI_API_KEY is not set.");
  const model = process.env.OPENAI_IMAGE_MODEL?.trim() || "gpt-image-1";
  const form = new FormData();
  form.set("model", model);
  form.set("prompt", input.prompt);
  form.set("image", new Blob([new Uint8Array(input.bytes)], { type: input.contentType }), `floor.${input.contentType === "image/png" ? "png" : input.contentType === "image/webp" ? "webp" : "jpg"}`);
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl("https://api.openai.com/v1/images/edits", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    signal: AbortSignal.timeout(90_000),
  });
  const body = (await response.json().catch(() => null)) as { data?: { b64_json?: string; url?: string }[]; error?: { message?: string } } | null;
  if (!response.ok) throw new Error(body?.error?.message || `OpenAI image edit failed (${response.status}).`);
  const b64 = body?.data?.[0]?.b64_json;
  if (b64) return Buffer.from(b64, "base64");
  const url = body?.data?.[0]?.url;
  if (url) {
    const image = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
    if (!image.ok) throw new Error("OpenAI returned an image URL that could not be downloaded.");
    return Buffer.from(await image.arrayBuffer());
  }
  throw new Error("OpenAI did not return an edited image.");
}
