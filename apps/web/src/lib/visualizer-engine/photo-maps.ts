export type PhotoMaps = {
  width: number;
  height: number;
  shadow: Float32Array;
  highlight: Float32Array;
  reflection: Float32Array;
  mask: Float32Array;
};

function luminance(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

export function extractPhotoMaps(pixels: Uint8ClampedArray, width: number, height: number, mask: Float32Array): PhotoMaps {
  const shadow = new Float32Array(width * height);
  const highlight = new Float32Array(width * height);
  const reflection = new Float32Array(width * height);
  let sum = 0;
  let count = 0;
  for (let p = 0; p < width * height; p += 1) {
    if (mask[p]! < 0.2) continue;
    const i = p * 4;
    sum += luminance(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!);
    count += 1;
  }
  const mean = count ? sum / count : 0.55;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      const i = p * 4;
      const lum = luminance(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!);
      shadow[p] = Math.max(0.35, Math.min(1.15, lum / Math.max(0.18, mean)));
      highlight[p] = Math.max(0, lum - 0.62);
      reflection[p] = Math.max(0, lum - 0.5) * (0.35 + 0.65 * (1 - y / height));
    }
  }
  boxBlur(highlight, width, height, 2);
  boxBlur(reflection, width, height, 6);
  return { width, height, shadow, highlight, reflection, mask };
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

export function rasterMaskFromRgba(data: Uint8ClampedArray, width: number, height: number): Float32Array {
  const mask = new Float32Array(width * height);
  for (let p = 0, i = 0; p < mask.length; p += 1, i += 4) mask[p] = data[i]! / 255;
  return mask;
}

export function floatToRgba(values: Float32Array): Uint8Array {
  const out = new Uint8Array(values.length * 4);
  for (let p = 0; p < values.length; p += 1) {
    const v = Math.max(0, Math.min(255, Math.round(values[p]! * 255)));
    out[p * 4] = v;
    out[p * 4 + 1] = v;
    out[p * 4 + 2] = v;
    out[p * 4 + 3] = 255;
  }
  return out;
}
