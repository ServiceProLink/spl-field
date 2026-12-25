export type PhotoMaps = {
  width: number;
  height: number;
  shadow: Float32Array;
  highlight: Float32Array;
  reflection: Uint8ClampedArray;
  mask: Float32Array;
  contact: Float32Array;
  horizon: number;
};

export type PhotoMapOptions = {
  contactAo?: Float32Array | null;
  horizon?: number;
};

export const PHOTO_ROUGHNESS = 0.18;
export const PHOTO_FRESNEL_SCALE = 0.55;

function luminance(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function sampleRgb(pixels: Uint8ClampedArray, width: number, height: number, x: number, y: number): [number, number, number] {
  const xx = Math.max(0, Math.min(width - 1, x));
  const yy = Math.max(0, Math.min(height - 1, y));
  const x0 = Math.floor(xx);
  const y0 = Math.floor(yy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = xx - x0;
  const ty = yy - y0;
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  return [0, 1, 2].map((channel) => {
    const top = mix(pixels[i00 + channel]!, pixels[i10 + channel]!, tx);
    const bot = mix(pixels[i01 + channel]!, pixels[i11 + channel]!, tx);
    return mix(top, bot, ty);
  }) as [number, number, number];
}

export function floorHorizon(mask: Float32Array, width: number, height: number): number {
  for (let y = 0; y < height; y += 1) {
    let hits = 0;
    for (let x = 0; x < width; x += 2) if (mask[y * width + x]! > 0.4) hits += 1;
    if (hits > width / 20) return y;
  }
  return Math.floor(height * 0.55);
}

/** Neutral lighting stays at 1.0 so the selected blend keeps its swatch brightness. */
export function shadeFromRatio(ratio: number): number {
  const t = Math.max(0, Math.min(1, (ratio - 0.42) / 0.58));
  return 0.88 + 0.12 * t;
}

function edgeContactAo(mask: Float32Array, width: number, height: number): Float32Array {
  const dist = new Float32Array(width * height);
  dist.fill(1e6);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const p = y * width + x;
      if (mask[p]! < 0.45) continue;
      if (mask[p - 1]! < 0.45 || mask[p + 1]! < 0.45 || mask[p - width]! < 0.45 || mask[p + width]! < 0.45) dist[p] = 0;
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      if (x > 0) dist[p] = Math.min(dist[p]!, dist[p - 1]! + 1);
      if (y > 0) dist[p] = Math.min(dist[p]!, dist[p - width]! + 1);
    }
  }
  for (let y = height - 1; y >= 0; y -= 1) {
    for (let x = width - 1; x >= 0; x -= 1) {
      const p = y * width + x;
      if (x + 1 < width) dist[p] = Math.min(dist[p]!, dist[p + 1]! + 1);
      if (y + 1 < height) dist[p] = Math.min(dist[p]!, dist[p + width]! + 1);
    }
  }
  const ao = new Float32Array(width * height);
  const sigma = Math.max(5, Math.round(Math.min(width, height) * 0.012));
  for (let p = 0; p < ao.length; p += 1) {
    if (mask[p]! < 0.08) continue;
    ao[p] = Math.exp(-dist[p]! / sigma) * 0.7;
  }
  return ao;
}

export function extractPhotoMaps(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  mask: Float32Array,
  options: PhotoMapOptions = {},
): PhotoMaps {
  const shadow = new Float32Array(width * height);
  const highlight = new Float32Array(width * height);
  let sum = 0;
  let count = 0;
  for (let p = 0; p < width * height; p += 1) {
    if (mask[p]! < 0.2) continue;
    const i = p * 4;
    sum += luminance(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!);
    count += 1;
  }
  const mean = count ? sum / count : 0.55;
  const horizon = typeof options.horizon === "number" && Number.isFinite(options.horizon)
    ? options.horizon
    : floorHorizon(mask, width, height);
  const contact = options.contactAo && options.contactAo.length === width * height
    ? options.contactAo
    : edgeContactAo(mask, width, height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      const i = p * 4;
      const lum = luminance(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!);
      shadow[p] = shadeFromRatio(lum / Math.max(0.16, mean));
      highlight[p] = Math.max(0, lum - 0.72) * 0.55;
    }
  }
  boxBlur(highlight, width, height, 2);
  const reflection = buildFloorReflection(pixels, mask, width, height, horizon);
  return { width, height, shadow, highlight, reflection, mask, contact, horizon };
}

/** Vertically mirrored, softly blurred copy of the room above the floor horizon. */
export function buildFloorReflection(
  pixels: Uint8ClampedArray,
  mask: Float32Array,
  width: number,
  height: number,
  horizon = floorHorizon(mask, width, height),
): Uint8ClampedArray {
  const reflection = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      const i = p * 4;
      const cover = mask[p]!;
      if (cover < 0.08 || y < horizon - 1) {
        reflection[i + 3] = 255;
        continue;
      }
      const depth = Math.max(0, y - horizon);
      const srcY = horizon - depth * 0.94;
      const [r, g, b] = sampleRgb(pixels, width, height, x, srcY);
      reflection[i] = Math.round(r * cover);
      reflection[i + 1] = Math.round(g * cover);
      reflection[i + 2] = Math.round(b * cover);
      reflection[i + 3] = 255;
    }
  }
  boxBlurRgba(reflection, width, height, 5);
  for (let p = 0; p < width * height; p += 1) {
    const cover = mask[p]!;
    const i = p * 4;
    reflection[i] = Math.round(reflection[i]! * cover);
    reflection[i + 1] = Math.round(reflection[i + 1]! * cover);
    reflection[i + 2] = Math.round(reflection[i + 2]! * cover);
  }
  return reflection;
}

function boxBlur(src: Float32Array, width: number, height: number, radius: number): void {
  if (radius <= 0) return;
  const tmp = new Float32Array(src.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      let n = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const xx = Math.max(0, Math.min(width - 1, x + k));
        sum += src[y * width + xx]!;
        n += 1;
      }
      tmp[y * width + x] = sum / n;
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      let n = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const yy = Math.max(0, Math.min(height - 1, y + k));
        sum += tmp[yy * width + x]!;
        n += 1;
      }
      src[y * width + x] = sum / n;
    }
  }
}

function boxBlurRgba(src: Uint8ClampedArray, width: number, height: number, radius: number): void {
  if (radius <= 0) return;
  const tmp = new Uint8ClampedArray(src.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const xx = Math.max(0, Math.min(width - 1, x + k));
        const i = (y * width + xx) * 4;
        r += src[i]!;
        g += src[i + 1]!;
        b += src[i + 2]!;
        n += 1;
      }
      const o = (y * width + x) * 4;
      tmp[o] = r / n;
      tmp[o + 1] = g / n;
      tmp[o + 2] = b / n;
      tmp[o + 3] = 255;
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const yy = Math.max(0, Math.min(height - 1, y + k));
        const i = (yy * width + x) * 4;
        r += tmp[i]!;
        g += tmp[i + 1]!;
        b += tmp[i + 2]!;
        n += 1;
      }
      const o = (y * width + x) * 4;
      src[o] = r / n;
      src[o + 1] = g / n;
      src[o + 2] = b / n;
      src[o + 3] = 255;
    }
  }
}

export function rasterMaskFromRgba(data: Uint8ClampedArray, width: number, height: number): Float32Array {
  const mask = new Float32Array(width * height);
  for (let p = 0, i = 0; p < mask.length; p += 1, i += 4) mask[p] = data[i]! / 255;
  return mask;
}

export function floatToRgba(values: Float32Array, scale = 1): Uint8Array {
  const out = new Uint8Array(values.length * 4);
  for (let p = 0; p < values.length; p += 1) {
    const v = Math.max(0, Math.min(255, Math.round((values[p]! / scale) * 255)));
    out[p * 4] = v;
    out[p * 4 + 1] = v;
    out[p * 4 + 2] = v;
    out[p * 4 + 3] = 255;
  }
  return out;
}
