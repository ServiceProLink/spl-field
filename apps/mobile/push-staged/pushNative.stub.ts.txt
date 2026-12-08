/**
 * HCP gap 7: device push token. This build ships WITHOUT expo-notifications on purpose: adding it turns on the
 * Push Notifications capability for the App ID and needs an APNs key in Apple's portal, which needs Michael's OK.
 * Until then this returns null and the phone shows alerts in the in-app Alerts list only.
 * To switch on later, see /workspace/spl-mobile-roles/run/push-enable.md (replace this file with the expo-notifications version).
 */
export const PUSH_NATIVE_READY = false;

export async function getDevicePushToken(): Promise<{ token: string; platform: "ios" | "android" } | null> {
  return null;
}
