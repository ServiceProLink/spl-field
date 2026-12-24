import { deflateSync, crc32 } from "node:zlib";
import jpeg from "jpeg-js";
import { decodePng, decodePngDataUrl } from "./png";

export type RgbImage = { width: number; height: number; rgb: Buffer };

const WIDTH = 1200;
const HEIGHT = 630;
const FOOTER = 72;
const GAP = 6;

export function decodeImage(bytes: Buffer, contentType: string): RgbImage | null {
  const type = contentType.toLowerCase();
  try {
    if (type.includes("png") || bytes[0] === 0x89) return decodePng(bytes);
    if (type.includes("jpeg") || type.includes("jpg") || (bytes[0] === 0xff && bytes[1] === 0xd8)) {
      const decoded = jpeg.decode(bytes, { maxMemoryUsageInMB: 64, formatAsRGBA: false });
      const rgb = Buffer.alloc(decoded.width * decoded.height * 3);
      const src = decoded.data;
      const channels = src.length / (decoded.width * decoded.height);
      for (let i = 0, j = 0; i < decoded.width * decoded.height; i += 1, j += channels) {
        rgb[i * 3] = src[j] ?? 0;
        rgb[i * 3 + 1] = src[j + 1] ?? src[j] ?? 0;
        rgb[i * 3 + 2] = src[j + 2] ?? src[j] ?? 0;
      }
      return { width: decoded.width, height: decoded.height, rgb };
    }
  } catch {
    return null;
  }
  return null;
}

export function encodePngRgb(width: number, height: number, rgb: Buffer): Buffer {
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
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body) >>> 0, 8 + data.length);
  return out;
}

function fill(rgb: Buffer, width: number, x0: number, y0: number, w: number, h: number, color: [number, number, number]) {
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      const i = (y * width + x) * 3;
      rgb[i] = color[0];
      rgb[i + 1] = color[1];
      rgb[i + 2] = color[2];
    }
  }
}

function coverBlit(dest: Buffer, destW: number, destH: number, src: RgbImage, dx: number, dy: number, dw: number, dh: number) {
  const scale = Math.max(dw / src.width, dh / src.height);
  const sw = dw / scale;
  const sh = dh / scale;
  const sx0 = (src.width - sw) / 2;
  const sy0 = (src.height - sh) / 2;
  for (let y = 0; y < dh; y += 1) {
    const sy = Math.min(src.height - 1, Math.max(0, Math.floor(sy0 + (y + 0.5) / scale)));
    for (let x = 0; x < dw; x += 1) {
      const sx = Math.min(src.width - 1, Math.max(0, Math.floor(sx0 + (x + 0.5) / scale)));
      const si = (sy * src.width + sx) * 3;
      const di = ((dy + y) * destW + (dx + x)) * 3;
      if (dy + y < 0 || dy + y >= destH || dx + x < 0 || dx + x >= destW) continue;
      dest[di] = src.rgb[si] ?? 0;
      dest[di + 1] = src.rgb[si + 1] ?? 0;
      dest[di + 2] = src.rgb[si + 2] ?? 0;
    }
  }
}

const FONT: Record<string, number[]> = {
  " ": [0, 0, 0, 0, 0, 0, 0],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0e],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x01, 0x01, 0x01, 0x01, 0x11, 0x11, 0x0e],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0e, 0x11, 0x10, 0x0e, 0x01, 0x11, 0x0e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  0: [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  1: [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  2: [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  3: [0x0e, 0x11, 0x01, 0x06, 0x01, 0x11, 0x0e],
  4: [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  5: [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  6: [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  7: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  8: [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  9: [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  "-": [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  ".": [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  "&": [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
  "/": [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
};

function drawText(rgb: Buffer, width: number, text: string, x: number, y: number, scale: number, color: [number, number, number]) {
  let cursor = x;
  for (const raw of text.toUpperCase()) {
    const glyph = FONT[raw] ?? FONT[" "]!;
    for (let row = 0; row < 7; row += 1) {
      for (let col = 0; col < 5; col += 1) {
        if (((glyph[row] ?? 0) >> (4 - col)) & 1) {
          fill(rgb, width, cursor + col * scale, y + row * scale, scale, scale, color);
        }
      }
    }
    cursor += 6 * scale;
  }
}

function blitLogo(dest: Buffer, destW: number, logo: RgbImage, x: number, y: number, size: number) {
  coverBlit(dest, destW, HEIGHT, logo, x, y, size, size);
}

export function buildBeforeAfterPng(input: {
  before: RgbImage;
  after: RgbImage;
  companyName: string;
  logoDataUrl?: string | null;
}): Buffer {
  const rgb = Buffer.alloc(WIDTH * HEIGHT * 3, 18);
  const photoH = HEIGHT - FOOTER;
  const half = Math.floor((WIDTH - GAP) / 2);
  coverBlit(rgb, WIDTH, HEIGHT, input.before, 0, 0, half, photoH);
  coverBlit(rgb, WIDTH, HEIGHT, input.after, half + GAP, 0, WIDTH - half - GAP, photoH);
  fill(rgb, WIDTH, half, 0, GAP, photoH, [245, 247, 250]);
  fill(rgb, WIDTH, 0, photoH, WIDTH, FOOTER, [16, 32, 56]);
  drawText(rgb, WIDTH, "BEFORE", 24, 22, 3, [255, 255, 255]);
  drawText(rgb, WIDTH, "AFTER", half + GAP + 24, 22, 3, [255, 255, 255]);
  const logo = input.logoDataUrl ? decodePngDataUrl(input.logoDataUrl) ?? decodeLogo(input.logoDataUrl) : null;
  let textX = 24;
  if (logo) {
    blitLogo(rgb, WIDTH, logo, 20, photoH + 12, 48);
    textX = 80;
  }
  drawText(rgb, WIDTH, input.companyName.slice(0, 42), textX, photoH + 28, 3, [255, 255, 255]);
  return encodePngRgb(WIDTH, HEIGHT, rgb);
}

function decodeLogo(dataUrl: string): RgbImage | null {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  return decodeImage(Buffer.from(match[2]!, "base64"), match[1]!);
}

export function buildBeforeAfterSvg(input: {
  beforeDataUrl: string;
  afterDataUrl: string;
  companyName: string;
  logoDataUrl?: string | null;
}): string {
  const name = escapeXml(input.companyName);
  const logo = input.logoDataUrl && /^data:image\//.test(input.logoDataUrl)
    ? `<image href="${escapeXml(input.logoDataUrl)}" x="24" y="546" width="48" height="48" preserveAspectRatio="xMidYMid meet"/>`
    : "";
  const textX = logo ? 84 : 28;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#102038"/>
  <image href="${escapeXml(input.beforeDataUrl)}" x="0" y="0" width="597" height="558" preserveAspectRatio="xMidYMid slice"/>
  <image href="${escapeXml(input.afterDataUrl)}" x="603" y="0" width="597" height="558" preserveAspectRatio="xMidYMid slice"/>
  <rect x="597" y="0" width="6" height="558" fill="#f5f7fa"/>
  <text x="24" y="48" fill="#ffffff" font-family="Arial, sans-serif" font-size="28" font-weight="700">Before</text>
  <text x="627" y="48" fill="#ffffff" font-family="Arial, sans-serif" font-size="28" font-weight="700">After</text>
  ${logo}
  <text x="${textX}" y="580" fill="#ffffff" font-family="Arial, sans-serif" font-size="28" font-weight="700">${name}</text>
</svg>`;
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
