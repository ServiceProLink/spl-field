import { inflateSync } from "node:zlib";

export function decodePngDataUrl(dataUrl: string): { width: number; height: number; rgb: Buffer } | null {
  const match = dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  try {
    return decodePng(Buffer.from(match[1], "base64"));
  } catch {
    return null;
  }
}

export function decodePng(buf: Buffer): { width: number; height: number; rgb: Buffer } {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error("Not a PNG");
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idats: Buffer[] = [];
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === "IDAT") idats.push(Buffer.from(data));
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  const inflated = inflateSync(Buffer.concat(idats));
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const stride = width * bpp;
  const rgb = Buffer.alloc(width * height * 3);
  let src = 0;
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[src];
    src += 1;
    const row = Buffer.from(inflated.subarray(src, src + stride));
    src += stride;
    for (let i = 0; i < stride; i += 1) {
      const left = i >= bpp ? row[i - bpp] : 0;
      const up = prev[i] ?? 0;
      const ul = i >= bpp ? prev[i - bpp] ?? 0 : 0;
      let value = row[i];
      if (filter === 1) value = (value + left) & 255;
      else if (filter === 2) value = (value + up) & 255;
      else if (filter === 3) value = (value + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) {
        const paeth = left + up - ul;
        const pa = Math.abs(paeth - left);
        const pb = Math.abs(paeth - up);
        const pc = Math.abs(paeth - ul);
        const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : ul;
        value = (value + predictor) & 255;
      }
      row[i] = value;
    }
    for (let x = 0; x < width; x += 1) {
      const i = x * bpp;
      const alpha = bpp === 4 ? row[i + 3] / 255 : 1;
      const base = (y * width + x) * 3;
      rgb[base] = Math.round(row[i] * alpha + 255 * (1 - alpha));
      rgb[base + 1] = Math.round((bpp > 1 ? row[i + 1] : row[i]) * alpha + 255 * (1 - alpha));
      rgb[base + 2] = Math.round((bpp > 2 ? row[i + 2] : row[i]) * alpha + 255 * (1 - alpha));
    }
    prev = row;
  }
  return { width, height, rgb };
}
