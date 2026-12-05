import AsyncStorage from "@react-native-async-storage/async-storage";

export const API_URL = process.env.EXPO_PUBLIC_API_URL || "http://127.0.0.1:4310";
const TOKEN_KEY = "spl.token";
/** Office web app (privacy policy, terms, account deletion page). */
export const WEB_URL = process.env.EXPO_PUBLIC_WEB_URL || "https://serviceprolink-web.fly.dev";

export async function getToken(): Promise<string | null> {
  return AsyncStorage.getItem(TOKEN_KEY);
}

export async function setToken(token: string | null): Promise<void> {
  // New sign-in or sign-out: the next company zone comes from that session.
  forgetCompanyTimeZone();
  if (token) await AsyncStorage.setItem(TOKEN_KEY, token);
  else await AsyncStorage.removeItem(TOKEN_KEY);
}

/**
 * Sign-out / account deletion: remove everything this app saved on the phone
 * (token, company time zone, cached job list and job details, offline queue),
 * so the next person who signs in on a shared phone starts clean.
 */
export async function clearDeviceData(): Promise<void> {
  forgetCompanyTimeZone();
  const keys = await AsyncStorage.getAllKeys();
  const ours = keys.filter((key) => key.startsWith("spl.") || key.startsWith("serviceprolink."));
  if (ours.length) await AsyncStorage.multiRemove(ours);
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await getToken();
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        ...(init?.body ? { "content-type": "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init?.headers || {}),
      },
    });
  } catch {
    throw new ApiError("offline", 0);
  }
  const data = (await response.json().catch(() => ({}))) as {
    error?: { message?: string };
    message?: { error?: string };
  };
  if (!response.ok) {
    throw new ApiError(data.error?.message || data.message?.error || "Request failed.", response.status);
  }
  return data as T;
}

/**
 * The company's own time zone (Settings > Company on the office web app). Job times and "today" use it, not the
 * phone's zone. Kept in memory and on the phone so the job list works offline; Central until first known.
 */
const ZONE_KEY = "spl.companyTz";
let companyZone: string | null = null;

export async function companyTimeZone(): Promise<string> {
  if (companyZone) return companyZone;
  try {
    const me = await api<{ company?: { timezone?: string } }>("/auth/me");
    if (me.company?.timezone) {
      companyZone = me.company.timezone;
      await AsyncStorage.setItem(ZONE_KEY, companyZone);
      return companyZone;
    }
  } catch {
    /* offline: fall back to the last zone seen */
  }
  companyZone = (await AsyncStorage.getItem(ZONE_KEY)) || "America/Chicago";
  return companyZone;
}

export function rememberCompanyTimeZone(zone: string | null | undefined): void {
  if (!zone) return;
  companyZone = zone;
  void AsyncStorage.setItem(ZONE_KEY, zone);
}

/** Call on sign-out so the next sign-in (maybe another company) loads its own zone. */
export function forgetCompanyTimeZone(): void {
  companyZone = null;
  void AsyncStorage.removeItem(ZONE_KEY);
}
