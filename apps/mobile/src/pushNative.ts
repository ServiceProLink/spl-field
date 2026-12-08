/**
 * HCP gap 7: real device push (expo-notifications). Copied over src/pushNative.ts by `node scripts/push-switch.cjs on`.
 * Only switch on after Michael OKs the Apple steps (Push capability on the App ID + a new APNs key).
 */
import * as Notifications from "expo-notifications";
import * as Device from "expo-device";
import Constants from "expo-constants";
import { Platform } from "react-native";

export const PUSH_NATIVE_READY = true;

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: true }),
});

export async function getDevicePushToken(): Promise<{ token: string; platform: "ios" | "android" } | null> {
  if (!Device.isDevice) return null;
  const current = await Notifications.getPermissionsAsync();
  const status = current.status === "granted" ? current.status : (await Notifications.requestPermissionsAsync()).status;
  if (status !== "granted") return null;
  const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
  const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  return { token, platform: Platform.OS === "ios" ? "ios" : "android" };
}
