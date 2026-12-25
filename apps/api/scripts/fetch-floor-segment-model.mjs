#!/usr/bin/env node
/**
 * Download the ADE20K SegFormer B2 floor-segmentation weights if they are missing.
 * Production images copy the committed ONNX file; this script is a local/dev fallback.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SHA256 = "79209c2663c66b35af907b9bfeab79570d396ab7c4d0c22a54814288538a8d1b";
const URL = "https://huggingface.co/Xenova/segformer-b2-finetuned-ade-512-512/resolve/main/onnx/model_fp16.onnx";
const dest = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "models", "segformer-b2-ade20k-fp16.onnx");

if (existsSync(dest)) {
  const hash = createHash("sha256").update(await (await import("node:fs/promises")).readFile(dest)).digest("hex");
  if (hash === SHA256) {
    console.log(`Floor segmentation model already present: ${dest}`);
    process.exit(0);
  }
  console.warn("Existing floor segmentation model hash mismatch; downloading a fresh copy.");
}

mkdirSync(path.dirname(dest), { recursive: true });
const response = await fetch(URL);
if (!response.ok) {
  console.error(`Could not download floor segmentation model (${response.status}).`);
  process.exit(1);
}
const bytes = Buffer.from(await response.arrayBuffer());
const hash = createHash("sha256").update(bytes).digest("hex");
if (hash !== SHA256) {
  console.error(`Floor segmentation model hash mismatch: ${hash}`);
  process.exit(1);
}
writeFileSync(dest, bytes);
console.log(`Saved floor segmentation model to ${dest}`);
