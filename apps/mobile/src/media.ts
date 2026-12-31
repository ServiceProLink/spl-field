import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { createMediaUrlClient, type SignedMediaResponse } from "@serviceprolink/shared";
import { api, ApiError, apiUrl, getToken, onMediaSessionCleared } from "./api";

export type MediaSource = { uri: string; headers?: Record<string, string> };

export const mediaUrls = createMediaUrlClient({
  async session() {
    const token = await getToken();
    return token ? { base: apiUrl(), token } : null;
  },
  async request(paths, session) {
    if ((await getToken()) !== session.token || apiUrl() !== session.base) throw new Error("The signed-in session changed.");
    return api<SignedMediaResponse>("/media/signed-urls", { method: "POST", body: JSON.stringify({ paths }) });
  },
});

function hash(value: string): string {
  let a = 2166136261;
  let b = 5381;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b, 33) ^ c;
  }
  return (a >>> 0).toString(16) + "-" + (b >>> 0).toString(16);
}

/** Local cache identity only; the server still verifies every token. */
export function mediaOwner(token: string): string {
  try {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const body = token.split(".")[0] ?? "";
    let bits = 0;
    let value = 0;
    let encoded = "";
    for (const ch of body) {
      const n = alphabet.indexOf(ch);
      if (n < 0) break;
      value = (value << 6) | n;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        encoded += "%" + ((value >> bits) & 255).toString(16).padStart(2, "0");
      }
    }
    const payload = JSON.parse(decodeURIComponent(encoded)) as { sub?: unknown };
    return typeof payload.sub === "string" ? payload.sub : token;
  } catch {
    return token;
  }
}

const CACHE_DIR = "spl-media-cache/";
let generation = 0;
const downloads = new Map<string, Promise<string | null>>();

async function fileSystem() {
  return import("expo-file-system/legacy");
}

async function cachePath(path: string): Promise<string | null> {
  if (Platform.OS === "web") return null;
  try {
    const token = await getToken();
    if (!token) return null;
    const fs = await fileSystem();
    if (!fs.cacheDirectory) return null;
    return fs.cacheDirectory + CACHE_DIR + hash(apiUrl() + "|" + mediaOwner(token)) + "-" + hash(path) + "-" + path.length + ".img";
  } catch {
    return null;
  }
}

export async function cachedMedia(path: string): Promise<string | null> {
  const file = await cachePath(path);
  if (!file) return null;
  try {
    const fs = await fileSystem();
    const info = await fs.getInfoAsync(file);
    return info.exists ? file : null;
  } catch {
    return null;
  }
}

async function saveMedia(path: string, url: string, file: string, refresh: boolean): Promise<string | null> {
  const pending = downloads.get(file);
  if (pending) return pending;
  const started = generation;
  const work = (async () => {
    const fs = await fileSystem();
    const dir = fs.cacheDirectory + CACHE_DIR;
    const temp = file + "." + Date.now() + ".part";
    try {
      const info = await fs.getInfoAsync(file);
      if (info.exists && !refresh) return file;
      await fs.makeDirectoryAsync(dir, { intermediates: true });
      const result = await fs.downloadAsync(url, temp);
      if (started !== generation) return null;
      if (result.status === 401) throw new ApiError("The media link expired.", 401);
      if (result.status < 200 || result.status >= 300) {
        if (info.exists) await fs.deleteAsync(file, { idempotent: true }).catch(() => undefined);
        throw new ApiError("Couldn't load this photo.", result.status);
      }
      if (info.exists) await fs.deleteAsync(file, { idempotent: true });
      await fs.moveAsync({ from: temp, to: file });
      return file;
    } finally {
      await fs.deleteAsync(temp, { idempotent: true }).catch(() => undefined);
    }
  })();
  downloads.set(file, work);
  try {
    return await work;
  } finally {
    downloads.delete(file);
  }
}

/** Load private media with a short-lived signed URL, keeping native copies under a stable cache key. */
export async function loadMedia(path: string, force = false): Promise<MediaSource | null> {
  const token = await getToken();
  if (!token) return null;
  const base = apiUrl();
  const file = await cachePath(path);
  let url: string;
  try {
    url = await mediaUrls.get(path, force);
  } catch (error) {
    if ((await getToken()) !== token) return null;
    if (error instanceof ApiError && error.status === 404) {
      // Rolling deployment: an older API may not issue signed URLs. Headers never put the session in a URL.
      return { uri: base + path, headers: { authorization: "Bearer " + token } };
    }
    if (error instanceof ApiError && error.status === 0) {
      const cached = await cachedMedia(path);
      if (cached) return { uri: cached };
    }
    if (error instanceof ApiError && error.status === 401 && file) {
      const fs = await fileSystem();
      await fs.deleteAsync(file, { idempotent: true }).catch(() => undefined);
    }
    throw error;
  }
  if ((await getToken()) !== token) return null;
  if (!file) return { uri: url };
  try {
    // Files are immutable by id, except the job's current After photo and marketing graphics.
    const refresh = force || path.endsWith("/after-photo/content");
    let saved: string | null;
    try {
      saved = await saveMedia(path, url, file, refresh);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        url = await mediaUrls.get(path, true);
        saved = await saveMedia(path, url, file, true);
      } else throw error;
    }
    if ((await getToken()) !== token) return null;
    return saved ? { uri: saved } : { uri: url };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if ((await getToken()) !== token) return null;
    return { uri: url };
  }
}

export async function clearMediaCache(): Promise<void> {
  generation += 1;
  mediaUrls.clear();
  if (Platform.OS === "web") return;
  try {
    const fs = await fileSystem();
    if (fs.cacheDirectory) await fs.deleteAsync(fs.cacheDirectory + CACHE_DIR, { idempotent: true });
  } catch {
    // Cache cleanup should never prevent signing out.
  }
}

onMediaSessionCleared(clearMediaCache);

/** Remember the last photo list so previously viewed photos remain available offline. */
export async function savePhotoList<T>(kind: string, id: string, photos: T[]): Promise<void> {
  try {
    const token = await getToken();
    if (!token) return;
    await AsyncStorage.setItem("spl.cache.photos." + hash(apiUrl() + "|" + mediaOwner(token)) + "." + kind + "." + id, JSON.stringify(photos));
  } catch {
    // Caching is optional.
  }
}

export async function readPhotoList<T>(kind: string, id: string): Promise<T[] | null> {
  try {
    const token = await getToken();
    if (!token) return null;
    const value = await AsyncStorage.getItem("spl.cache.photos." + hash(apiUrl() + "|" + mediaOwner(token)) + "." + kind + "." + id);
    return value ? JSON.parse(value) as T[] : null;
  } catch {
    return null;
  }
}
