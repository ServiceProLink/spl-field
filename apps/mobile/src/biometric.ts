import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

/**
 * Fingerprint / face unlock (HCP gaps round 2, Dec 9 2026). Per phone: turned on by the person in Account, only when the owner
 * has "Fingerprint or face unlock" on in Features. The app locks when it comes back after being in the background.
 * The native module is loaded lazily so older builds and the web demo never crash.
 */
const KEY = "spl.biometric";

type LocalAuth = {
  hasHardwareAsync: () => Promise<boolean>;
  isEnrolledAsync: () => Promise<boolean>;
  authenticateAsync: (o: { promptMessage: string; cancelLabel?: string; disableDeviceFallback?: boolean }) => Promise<{ success: boolean; error?: string }>;
};
function mod(): LocalAuth | null {
  if (Platform.OS === "web") return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("expo-local-authentication") as LocalAuth;
  } catch {
    return null;
  }
}

export async function biometricAvailable(): Promise<{ ok: boolean; reason?: string }> {
  const m = mod();
  if (!m) return { ok: false, reason: "This version of the app can't use fingerprint or face. Update the app." };
  try {
    if (!(await m.hasHardwareAsync())) return { ok: false, reason: "This phone has no fingerprint or face reader." };
    if (!(await m.isEnrolledAsync())) return { ok: false, reason: "Set up a fingerprint or face in your phone's settings first." };
    return { ok: true };
  } catch {
    return { ok: false, reason: "This version of the app can't use fingerprint or face. Update the app." };
  }
}

export async function biometricEnabled(): Promise<boolean> {
  return (await AsyncStorage.getItem(KEY).catch(() => null)) === "1";
}

export async function setBiometricEnabled(on: boolean): Promise<void> {
  if (on) await AsyncStorage.setItem(KEY, "1");
  else await AsyncStorage.removeItem(KEY);
}

export async function unlockWithBiometric(prompt = "Unlock SPL Field"): Promise<boolean> {
  const m = mod();
  if (!m) return true;
  try {
    const result = await m.authenticateAsync({ promptMessage: prompt, cancelLabel: "Cancel" });
    return result.success;
  } catch {
    return false;
  }
}
