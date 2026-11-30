import AsyncStorage from "@react-native-async-storage/async-storage";

export const API_URL = process.env.EXPO_PUBLIC_API_URL || "http://127.0.0.1:4310";
const TOKEN_KEY = "spl.token";
/** Office web app (privacy policy, terms, account deletion page). */
export const WEB_URL = process.env.EXPO_PUBLIC_WEB_URL || "https://serviceprolink-web.fly.dev";

export async function getToken(): Promise<string | null> {
  return AsyncStorage.getItem(TOKEN_KEY);
}

export async function setToken(token: string | null): Promise<void> {
  if (token) await AsyncStorage.setItem(TOKEN_KEY, token);
  else await AsyncStorage.removeItem(TOKEN_KEY);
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
