import { API_URL, fetchWithTimeout, getToken } from "@/lib/api";
import { estimateFloorQuad, type UploadScene } from "@/lib/public-visualizer-render";
import type { FloorQuad } from "@serviceprolink/shared";

const MAX_EDGE = 1600;

export type SegmentFloorResponse = {
  mode: "segformer" | "heuristic";
  width: number;
  height: number;
  maskPngBase64: string;
  lightingPngBase64: string;
  quad: FloorQuad;
  latencyMs: number;
  aoPngBase64?: string;
  depthMode?: "depth-anything" | "none";
  horizonY?: number;
  depthLatencyMs?: number;
};

function scaleQuad(quad: FloorQuad, sw: number, sh: number, dw: number, dh: number): FloorQuad {
  if (sw === dw && sh === dh) return quad;
  const sx = dw / Math.max(1, sw);
  const sy = dh / Math.max(1, sh);
  return {
    quadImage: quad.quadImage.map(([x, y]) => [x * sx, y * sy]) as FloorQuad["quadImage"],
    worldInches: quad.worldInches,
  };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("That photo couldn't be loaded."));
    image.src = src;
  });
}

/** Resize large phone photos so segmentation and instant color swaps stay sharp and fast. */
export async function prepareVisualizerPhoto(dataUrl: string): Promise<string> {
  const image = await loadImage(dataUrl);
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  const edge = Math.max(width, height);
  if (!width || !height) throw new Error("That photo couldn't be read.");
  if (edge <= MAX_EDGE && dataUrl.startsWith("data:image/jpeg")) return dataUrl;
  const scale = edge > MAX_EDGE ? MAX_EDGE / edge : 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return dataUrl;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.92);
}

async function grayFromPng(dataBase64: string, width: number, height: number): Promise<Float32Array> {
  const image = await loadImage(`data:image/png;base64,${dataBase64}`);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return new Float32Array(width * height);
  ctx.drawImage(image, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const out = new Float32Array(width * height);
  for (let p = 0; p < out.length; p += 1) out[p] = pixels[p * 4]! / 255;
  return out;
}

function resampleMask(mask: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  if (sw === dw && sh === dh) return mask;
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y += 1) {
    const sy = Math.min(sh - 1, Math.floor((y + 0.5) * sh / dh));
    for (let x = 0; x < dw; x += 1) {
      const sx = Math.min(sw - 1, Math.floor((x + 0.5) * sw / dw));
      out[y * dw + x] = mask[sy * sw + sx]!;
    }
  }
  return out;
}

export async function sceneFromSegment(image: HTMLImageElement, result: SegmentFloorResponse): Promise<UploadScene> {
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  const mask = resampleMask(await grayFromPng(result.maskPngBase64, result.width, result.height), result.width, result.height, width, height);
  const lighting = resampleMask(await grayFromPng(result.lightingPngBase64, result.width, result.height), result.width, result.height, width, height);
  const contactAo = result.aoPngBase64
    ? resampleMask(await grayFromPng(result.aoPngBase64, result.width, result.height), result.width, result.height, width, height)
    : undefined;
  const quad = result.quad?.quadImage?.length === 4
    ? scaleQuad(result.quad, result.width, result.height, width, height)
    : estimateFloorQuad(mask, width, height);
  const horizonY = typeof result.horizonY === "number" ? result.horizonY * (height / Math.max(1, result.height)) : undefined;
  return { mask, quad, width, height, lighting, contactAo, horizonY };
}

export async function requestFloorSegment(dataUrl: string, slug?: string): Promise<SegmentFloorResponse> {
  const path = slug ? `/public/visualizer/${encodeURIComponent(slug)}/segment-floor` : "/visualizer/segment-floor";
  const token = slug ? null : getToken();
  const response = await fetchWithTimeout(
    `${API_URL}${path}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ dataBase64: dataUrl }),
    },
    30000,
  );
  const data = (await response.json().catch(() => ({}))) as SegmentFloorResponse & { error?: { message?: string } };
  if (!response.ok) throw new Error(data.error?.message || "Floor detection failed.");
  if (!data.maskPngBase64 || !data.width || !data.height) throw new Error("Floor detection returned an empty mask.");
  return data;
}
