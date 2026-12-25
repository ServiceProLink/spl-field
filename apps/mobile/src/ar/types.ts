import type { MeasuredArea, LocalPoint } from "@serviceprolink/shared";

/** What the device can do. Checked before the AR button is shown. */
export type ArSupport = {
  supported: boolean;
  /** iPhone/iPad Pro with LiDAR (scene depth). Best accuracy, works on bare concrete with little texture. */
  lidar: boolean;
  /** Android: Google Play Services for AR installed / installable. */
  arcoreInstalled?: boolean;
  platform: "ios" | "android" | "web" | "unknown";
  reason?: string;
};

export type ArMeasureOptions = {
  /** Shown at the top of the AR screen. */
  label: string;
  kind: MeasuredArea["kind"];
  /** Ask for LiDAR depth when available (default true). */
  preferLidar?: boolean;
  /** "tap" is the existing corner-tap flow. "walk" is walk-around perimeter: aim at each corner and drop it. */
  mode?: "tap" | "walk";
};

/** Raw result from the native module: corners on the detected floor plane, in meters. */
export type ArNativeResult = {
  points: LocalPoint[];
  /** Device's own area in square meters (we recompute; kept for QA). */
  areaSqM: number;
  method: "lidar" | "arkit_plane" | "arcore_plane" | "arcore_depth";
  estErrorPct: number;
  device: string;
};

/** Native module contract (modules/spl-ar-measure). Same on iOS (ARKit) and Android (ARCore). */
export interface SplArMeasureNative {
  getSupport(): Promise<ArSupport>;
  /** Opens the full-screen AR measuring view. Resolves null when the user cancels. */
  measureFloor(options: ArMeasureOptions): Promise<ArNativeResult | null>;
}
