import type { MeasuredArea, MeasureKind } from "@serviceprolink/shared";

/**
 * Web side of AR measuring. OFF unless NEXT_PUBLIC_FEATURE_AR_MEASURE=1 at build time.
 * Browsers can't do floor AR (iPhone Safari has no WebXR AR; Android Chrome support is spotty), so in a plain
 * browser this always reports unavailable and the screen falls back to satellite measure or typed sq ft.
 * When the SPL phone app hosts this page later, it injects window.SplNative.arMeasure (same MeasuredArea model).
 * Plan: /workspace/spl-field-app-deploy/AR-MEASURE-PLAN.md
 */
export const AR_MEASURE_FLAG = process.env.NEXT_PUBLIC_FEATURE_AR_MEASURE === "1";

export type ArBridge = {
  measureFloor: (options: { label: string; kind: MeasureKind; preferLidar?: boolean }) => Promise<MeasuredArea | null>;
};

export type ArAvailability = { available: boolean; reason: "feature_off" | "browser" | "ok" };

function bridge(): ArBridge | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as unknown as { SplNative?: { arMeasure?: ArBridge } }).SplNative?.arMeasure;
  return candidate && typeof candidate.measureFloor === "function" ? candidate : null;
}

export function arMeasureAvailability(): ArAvailability {
  if (!AR_MEASURE_FLAG) return { available: false, reason: "feature_off" };
  return bridge() ? { available: true, reason: "ok" } : { available: false, reason: "browser" };
}

/** Null when unavailable or cancelled; the caller keeps satellite / manual entry. */
export async function measureWithAr(label: string, kind: MeasureKind): Promise<MeasuredArea | null> {
  const native = bridge();
  if (!AR_MEASURE_FLAG || !native) return null;
  const area = await native.measureFloor({ label, kind, preferLidar: true });
  return area && area.source === "ar" && area.geometry.type === "local" ? area : null;
}
