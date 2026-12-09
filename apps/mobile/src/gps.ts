import * as Location from "expo-location";
import { api } from "./api";
import { featureOn } from "./features";

/**
 * Settings > Features > "GPS stamp on clock in/out". One foreground location reading at the moment someone clocks in or
 * out, taps On my way, Start or Finish. Never background tracking. Silently skipped if the feature is off, the person
 * says no to location, or the phone can't get a fix within a few seconds. It never blocks the action itself.
 */
export type StampKind = "clock_in" | "clock_out" | "on_my_way" | "job_start" | "job_finish";

export async function stampLocation(kind: StampKind, refId?: string): Promise<void> {
  if (!featureOn("gps_stamps")) return;
  try {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (permission.status !== "granted") return;
    const position = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
    ]);
    if (!position) return;
    await api("/location/stamp", { method: "POST", body: JSON.stringify({ kind, refId, lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy ?? undefined }) });
  } catch {
    // Location is a nice-to-have; never surface an error for it.
  }
}
