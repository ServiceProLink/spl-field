/**
 * Monocular depth for uploaded visualizer photos.
 *
 * Depth Anything V2 Small (ONNX, quantized) is baked into the API image.
 * Inference stays compact so serviceprolink-api can run on Fly shared-cpu-1x / 1 GB:
 * longest edge 322 px (multiple of 14), one intra-op thread, CPU arena off.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as ort from "onnxruntime-node";
import type { Raster } from "./floorVisualizerImage";
import { upsampleDepth } from "./floorPlane";

const MODEL_EDGE = 322;
const TIMEOUT_MS = 8_000;
const MODEL_SHA256 = "fcf51f1b230362b28690bb9d1809bf0431f29cad20534e3f589bd7285547f20d";
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

type SessionState = { session: ort.InferenceSession; input: string; output: string };

let sessionPromise: Promise<SessionState | null> | null = null;

function modelCandidates(): string[] {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return [
    process.env.FLOOR_DEPTH_MODEL?.trim() || "",
    path.join(process.cwd(), "models", "depth-anything-v2-small-quantized.onnx"),
    path.join(here, "..", "..", "models", "depth-anything-v2-small-quantized.onnx"),
    path.join(here, "..", "models", "depth-anything-v2-small-quantized.onnx"),
  ].filter(Boolean);
}

export function floorDepthModelPath(): string | null {
  for (const candidate of modelCandidates()) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function roundMultipleOf14(value: number): number {
  return Math.max(14, Math.round(value / 14) * 14);
}

async function loadSession(): Promise<SessionState | null> {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const modelPath = floorDepthModelPath();
      if (!modelPath) return null;
      const hash = createHash("sha256").update(readFileSync(modelPath)).digest("hex");
      if (hash !== MODEL_SHA256) {
        console.error("Floor depth model hash mismatch; skipping depth fit.");
        return null;
      }
      const session = await ort.InferenceSession.create(modelPath, {
        executionProviders: ["cpu"],
        intraOpNumThreads: 1,
        interOpNumThreads: 1,
        enableCpuMemArena: false,
      });
      return {
        session,
        input: session.inputNames[0] ?? "pixel_values",
        output: session.outputNames[0] ?? "predicted_depth",
      };
    })().catch((error) => {
      console.error("Floor depth model failed to load", error instanceof Error ? error.message : error);
      sessionPromise = null;
      return null;
    });
  }
  return sessionPromise;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Floor depth timed out.")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function toTensor(raster: Raster, width: number, height: number): ort.Tensor {
  const data = new Float32Array(3 * width * height);
  for (let y = 0; y < height; y += 1) {
    const sy = Math.min(raster.height - 1, Math.floor(((y + 0.5) * raster.height) / height));
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(raster.width - 1, Math.floor(((x + 0.5) * raster.width) / width));
      const i = (sy * raster.width + sx) * 3;
      for (let c = 0; c < 3; c += 1) {
        data[c * width * height + y * width + x] = (raster.rgb[i + c]! / 255 - MEAN[c]!) / STD[c]!;
      }
    }
  }
  return new ort.Tensor("float32", data, [1, 3, height, width]);
}

async function runDepth(raster: Raster): Promise<Float32Array | null> {
  const loaded = await loadSession();
  if (!loaded) return null;
  const scale = MODEL_EDGE / Math.max(raster.width, raster.height);
  const width = roundMultipleOf14(raster.width * scale);
  const height = roundMultipleOf14(raster.height * scale);
  const tensor = toTensor(raster, width, height);
  const result = await loaded.session.run({ [loaded.input]: tensor });
  const output = result[loaded.output];
  tensor.dispose?.();
  if (!output) return null;
  const oh = Number(output.dims[1] ?? height);
  const ow = Number(output.dims[2] ?? width);
  const low = output.data as Float32Array;
  output.dispose?.();
  return upsampleDepth(low, ow, oh, raster.width, raster.height);
}

export async function estimateFloorDepth(raster: Raster): Promise<Float32Array | null> {
  try {
    return await withTimeout(runDepth(raster), TIMEOUT_MS);
  } catch (error) {
    console.error("Floor depth failed; using heuristic floor plane.", error instanceof Error ? error.message : error);
    return null;
  }
}
