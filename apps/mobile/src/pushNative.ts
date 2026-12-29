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

if (Platform.OS === "android") {
  void Notifications.setNotificationChannelAsync("spl-field", {
    name: "SPL Field alerts",
    importance: Notifications.AndroidImportance.HIGH,
    sound: "default",
    vibrationPattern: [0, 250, 250, 250],
  }).catch(() => undefined);
  void Notifications.setNotificationChannelAsync("spl-lightning", {
    name: "Lightning Stop Work",
    importance: Notifications.AndroidImportance.MAX,
    sound: "default",
    vibrationPattern: [0, 400, 200, 400],
  }).catch(() => undefined);
}

export async function getDevicePushToken(): Promise<{ token: string; platform: "ios" | "android" } | null> {
  if (!Device.isDevice) return null;
  const current = await Notifications.getPermissionsAsync();
  const status = current.status === "granted" ? current.status : (await Notifications.requestPermissionsAsync()).status;
  if (status !== "granted") return null;
  const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
  const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  return { token, platform: Platform.OS === "ios" ? "ios" : "android" };
}

export type PushData = { kind?: string; refId?: string; customerId?: string; [key: string]: unknown };

/**
 * Tapping a push opens the right screen (customer texts open the thread). Also handles the tap that launched the app
 * from closed. Returns an unsubscribe function.
 */
export function onPushTap(handler: (data: PushData) => void): () => void {
  let seen: string | null = null;
  const handle = (response: Notifications.NotificationResponse | null) => {
    if (!response) return;
    const key = response.notification.request.identifier;
    if (key && key === seen) return;
    seen = key;
    handler((response.notification.request.content.data ?? {}) as PushData);
  };
  void Notifications.getLastNotificationResponseAsync().then(handle).catch(() => undefined);
  const sub = Notifications.addNotificationResponseReceivedListener(handle);
  return () => sub.remove();
}

/** A push that arrives while the app is open (used to refresh the Inbox badge right away). */
export function onPushReceived(handler: (data: PushData) => void): () => void {
  const sub = Notifications.addNotificationReceivedListener((notification) => handler((notification.request.content.data ?? {}) as PushData));
  return () => sub.remove();
}

/** Unread customer texts on the app icon (launchers that support badges). */
export function setAppBadge(count: number): void {
  void Notifications.setBadgeCountAsync(Math.max(0, count)).catch(() => undefined);
}

export type PushPermission = "granted" | "denied" | "undetermined" | "unavailable";

/** Notification permission on this phone, without asking for it. */
export async function getPushPermission(): Promise<PushPermission> {
  try {
    const current = await Notifications.getPermissionsAsync();
    return current.status === "granted" ? "granted" : current.status === "denied" ? "denied" : "undetermined";
  } catch {
    return "unavailable";
  }
}

/** Asks for notification permission (shows the system prompt if it hasn't been answered). */
export async function askPushPermission(): Promise<PushPermission> {
  try {
    const result = await Notifications.requestPermissionsAsync();
    return result.status === "granted" ? "granted" : result.status === "denied" ? "denied" : "undetermined";
  } catch {
    return "unavailable";
  }
}
