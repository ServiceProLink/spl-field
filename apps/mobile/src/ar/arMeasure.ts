import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";
import { geometrySqFt, localPerimeterFt, type MeasuredArea } from "@serviceprolink/shared";
import { api } from "../api";
import type { ArMeasureOptions, ArNativeResult, ArSupport, SplArMeasureNative } from "./types";

/**
 * AR floor measuring (ARKit on iPhone, ARCore on Android). OFF unless EXPO_PUBLIC_FEATURE_AR_MEASURE=1
 * AND the native module is in the build. Expo Go, web, and builds without the module fall back to
 * typed sq ft or the office's satellite measure. See /workspace/spl-field-app-deploy/AR-MEASURE-PLAN.md.
 */
export const AR_FEATURE_ON = process.env.EXPO_PUBLIC_FEATURE_AR_MEASURE !== "0";

const native = requireOptionalNativeModule<SplArMeasureNative>("SplArMeasure");

export const FALLBACK_HINT = "AR measuring isn't available on this phone. Type length and width, or use Measure from satellite.";

export async function arSupport(): Promise<ArSupport> {
  const platform = Platform.OS === "ios" || Platform.OS === "android" || Platform.OS === "web" ? Platform.OS : "unknown";
  if (!AR_FEATURE_ON) return { supported: false, lidar: false, platform, reason: "feature_off" };
  if (!native) return { supported: false, lidar: false, platform, reason: "module_missing" };
  try {
    return await native.getSupport();
  } catch {
    return { supported: false, lidar: false, platform, reason: "check_failed" };
  }
}

/** Turns the native result into the shared MeasuredArea model (same one the satellite tool saves). */
export function toMeasuredArea(result: ArNativeResult, options: ArMeasureOptions, id: string): MeasuredArea {
  const geometry = { type: "local" as const, units: "m" as const, points: result.points };
  return {
    id,
    label: options.label,
    kind: options.kind,
    source: "ar",
    geometry,
    sqFt: geometrySqFt(geometry),
    linearFt: localPerimeterFt(result.points),
    accuracy: { method: options.mode === "walk" ? "walk_around" : result.method, estErrorPct: result.estErrorPct },
    capturedWith: options.mode === "walk" ? `${result.device} · walk-around` : result.device,
  };
}

/** Runs one AR measurement. Null when unsupported or cancelled; the caller shows FALLBACK_HINT. */
export async function measureWithAr(options: ArMeasureOptions): Promise<MeasuredArea | null> {
  const support = await arSupport();
  if (!support.supported || !native) return null;
  const result = await native.measureFloor({ preferLidar: true, ...options });
  if (!result || result.points.length < 3) return null;
  return toMeasuredArea(result, options, `area_ar_${Date.now().toString(36)}`);
}

/** Adds an AR area to an estimate's saved areas (GET + PUT keeps satellite areas already there). */
export async function saveArAreaToEstimate(estimateId: string, area: MeasuredArea): Promise<{ areas: MeasuredArea[]; totalSqFt: number }> {
  const current = await api<{ areas: MeasuredArea[] }>(`/estimates/${estimateId}/measurements`);
  return api(`/estimates/${estimateId}/measurements`, { method: "PUT", body: JSON.stringify({ areas: [...current.areas, area] }) });
}
