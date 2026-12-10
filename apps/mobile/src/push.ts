import { api, isDemoSession } from "./api";
import { getDevicePushToken } from "./pushNative";

/** Register this phone for team alerts after sign-in. Silent no-op when push isn't built in or permission is denied. */
export async function registerForPush(): Promise<boolean> {
  // "Try the demo" visitors share sample logins: never register their phone, so they get no team alerts from other visitors.
  if (isDemoSession()) return false;
  try {
    const device = await getDevicePushToken();
    if (!device) return false;
    await api("/push/register", { method: "POST", body: JSON.stringify(device) });
    return true;
  } catch {
    return false;
  }
}

export async function unregisterPush(): Promise<void> {
  if (isDemoSession()) return;
  try {
    const device = await getDevicePushToken();
    if (device) await api("/push/unregister", { method: "POST", body: JSON.stringify({ token: device.token }) });
  } catch {
    // Signing out still works offline.
  }
}
