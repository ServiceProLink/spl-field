import AsyncStorage from "@react-native-async-storage/async-storage";

export const API_URL = process.env.EXPO_PUBLIC_API_URL || "http://127.0.0.1:4310";
/**
 * "Try the demo" on the store app's sign-in screen (Dec 10 2026, GB-118): a demo session talks ONLY to the separate demo
 * server (sample companies, DEMO_MODE=1: texts/emails mocked, Stripe test mode, nothing reaches a real customer). It never
 * touches the live API or a real company. The choice is saved so a restart stays in the demo until Exit demo / Sign out.
 */
export const DEMO_API_URL = process.env.EXPO_PUBLIC_DEMO_API_URL || "https://spl-field-demo-api.fly.dev";
const TOKEN_KEY = "spl.token";
const SESSION_KEY = "spl.session.mode";
const DATA_OWNER_KEY = "spl.localDataOwner";
const QUARANTINE_PREFIX = "serviceprolink.quarantined.";
const OFFLINE_QUEUE_KEY = "serviceprolink.offlineQueue.v1";
let demoSession = false;
/** "Sample company (no signup)" (GB-118, Dec 12 2026): the public demo company on the build's own API. Shows the demo bar. */
let publicDemoSession = false;

/** The API this session talks to: the demo server during a "Try the demo" session, otherwise the build's API. */
export function apiUrl(): string {
  return demoSession ? DEMO_API_URL : API_URL;
}

/** True while someone is in "Try the demo" from the sign-in screen (sample data on the demo server). */
export function isDemoSession(): boolean {
  return demoSession;
}

export async function loadSessionMode(): Promise<void> {
  const mode = await AsyncStorage.getItem(SESSION_KEY);
  demoSession = mode === "demo";
  publicDemoSession = mode === "public-demo";
}

export async function setDemoSession(on: boolean): Promise<void> {
  demoSession = on;
  publicDemoSession = false;
  if (on) await AsyncStorage.setItem(SESSION_KEY, "demo");
  else await AsyncStorage.removeItem(SESSION_KEY);
}

/** True while someone is in the public sample company (no signup; texts, emails and payments off; resets nightly). */
export function isPublicDemoSession(): boolean {
  return publicDemoSession;
}

export async function setPublicDemoSession(on: boolean): Promise<void> {
  demoSession = false;
  publicDemoSession = on;
  if (on) await AsyncStorage.setItem(SESSION_KEY, "public-demo");
  else await AsyncStorage.removeItem(SESSION_KEY);
}

/** Where "Get this for your company" goes from the public demo. */
export const PUBLIC_DEMO_SIGNUP_URL = "https://joinserviceprolink.com";
/** Office web app (privacy policy, terms, account deletion page). */
export const WEB_URL = process.env.EXPO_PUBLIC_WEB_URL || "https://serviceprolink-web.fly.dev";

const mediaClearListeners = new Set<() => Promise<void>>();
export function onMediaSessionCleared(listener: () => Promise<void>): void {
  mediaClearListeners.add(listener);
}
async function clearMediaSessions(): Promise<void> {
  for (const listener of mediaClearListeners) await listener();
}

export async function getToken(): Promise<string | null> {
  return AsyncStorage.getItem(TOKEN_KEY);
}

/** Local ownership marker for data saved on the phone. The server still verifies every session. */
function dataOwner(token: string): string {
  let sub = token;
  try {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let bits = 0;
    let value = 0;
    let encoded = "";
    for (const ch of token.split(".")[0] ?? "") {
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
    if (typeof payload.sub === "string") sub = "user:" + payload.sub;
  } catch {
    // Unrecognized tokens still get a separate ownership marker.
  }
  return apiUrl() + "|" + sub;
}

/** Keep unsynced work for its original user, but hide it from anyone else who signs in on this phone. */
let localDataLock: Promise<void> = Promise.resolve();
let deviceClears = 0;
let localDataVersion = 0;

function withLocalData<T>(work: () => Promise<T>): Promise<T> {
  const next = localDataLock.then(work, work);
  localDataLock = next.then(() => undefined, () => undefined);
  return next;
}

async function currentDataOwner(): Promise<string | null> {
  const saved = await AsyncStorage.getItem(DATA_OWNER_KEY);
  if (saved) return saved;
  const current = await getToken();
  return current ? dataOwner(current) : null;
}

async function saveQuarantined(owner: string, key: string, value: string): Promise<void> {
  const raw = await AsyncStorage.getItem(QUARANTINE_PREFIX + owner);
  const saved = raw ? JSON.parse(raw) as Record<string, string> : {};
  saved[key] = value;
  await AsyncStorage.setItem(QUARANTINE_PREFIX + owner, JSON.stringify(saved));
}

/** Bind a queue operation to the user who started it, even if another user signs in before it finishes. */
export async function bindOfflineQueue() {
  return withLocalData(async () => {
    const owner = await currentDataOwner();
    const cleared = deviceClears;
    async function active(): Promise<boolean> {
      return !owner || (await currentDataOwner()) === owner;
    }
    return {
      getItem: (_key: string) => withLocalData(async () => {
        if (!owner) return AsyncStorage.getItem(OFFLINE_QUEUE_KEY);
        if (cleared !== deviceClears) return null;
        if (await active()) return AsyncStorage.getItem(OFFLINE_QUEUE_KEY);
        const raw = await AsyncStorage.getItem(QUARANTINE_PREFIX + owner);
        return raw ? (JSON.parse(raw) as Record<string, string>)[OFFLINE_QUEUE_KEY] ?? null : null;
      }),
      setItem: (_key: string, value: string) => withLocalData(async () => {
        if (cleared !== deviceClears) return;
        if (await active()) await AsyncStorage.setItem(OFFLINE_QUEUE_KEY, value);
        else if (owner) await saveQuarantined(owner, OFFLINE_QUEUE_KEY, value);
      }),
    };
  });
}

/** Capture the current owner before loading a screen, so a late response cannot cache data for the next user. */
export async function localCacheWriter(): Promise<(key: string, value: string) => Promise<void>> {
  const version = localDataVersion;
  return async (key, value) => withLocalData(async () => {
    if (version === localDataVersion) await AsyncStorage.setItem(key, value);
  });
}

export async function rememberLocalDataOwner(): Promise<void> {
  await withLocalData(async () => {
    const current = await getToken();
    if (current && !(await AsyncStorage.getItem(DATA_OWNER_KEY))) await AsyncStorage.setItem(DATA_OWNER_KEY, dataOwner(current));
  });
}

/** Keep unsynced work for its original user, but hide it from anyone else who signs in on this phone. */
async function switchLocalData(nextOwner: string): Promise<void> {
  const previous = await currentDataOwner();
  if (previous && previous !== nextOwner) {
    localDataVersion++;
    const keys = await AsyncStorage.getAllKeys();
    const owned = keys.filter((key) => key.startsWith("spl.cache.") || key === OFFLINE_QUEUE_KEY || key === "spl.lastSyncAt");
    const existing = await AsyncStorage.getItem(QUARANTINE_PREFIX + previous);
    const saved: Record<string, string> = existing ? JSON.parse(existing) as Record<string, string> : {};
    for (const key of owned) {
      const value = await AsyncStorage.getItem(key);
      if (value !== null) saved[key] = value;
    }
    if (Object.keys(saved).length) await AsyncStorage.setItem(QUARANTINE_PREFIX + previous, JSON.stringify(saved));
    if (owned.length) await AsyncStorage.multiRemove(owned);
    await clearMediaSessions();
    const restored = await AsyncStorage.getItem(QUARANTINE_PREFIX + nextOwner);
    // Record the new owner before restoring, so an interrupted restore is still attributed to this user.
    await AsyncStorage.setItem(DATA_OWNER_KEY, nextOwner);
    if (restored) {
      const entries = JSON.parse(restored) as Record<string, string>;
      for (const [key, value] of Object.entries(entries)) await AsyncStorage.setItem(key, value);
      await AsyncStorage.removeItem(QUARANTINE_PREFIX + nextOwner);
    }
  } else if (!previous) {
    localDataVersion++;
  }
  await AsyncStorage.setItem(DATA_OWNER_KEY, nextOwner);
}

export async function setToken(token: string | null): Promise<void> {
  // New sign-in or sign-out: the next company zone comes from that session.
  forgetCompanyTimeZone();
  clearApiCache();
  if (token) {
    const nextOwner = dataOwner(token);
    await withLocalData(async () => {
      await switchLocalData(nextOwner);
      await AsyncStorage.setItem(TOKEN_KEY, token);
    });
  } else {
    await withLocalData(async () => {
      const current = await getToken();
      if (current && !(await AsyncStorage.getItem(DATA_OWNER_KEY))) await AsyncStorage.setItem(DATA_OWNER_KEY, dataOwner(current));
      localDataVersion++;
      await AsyncStorage.removeItem(TOKEN_KEY);
    });
    await clearMediaSessions();
    // Signed out (or the saved session expired): the next sign-in starts on the real server, never back in the demo.
    await setDemoSession(false);
  }
}

/**
 * Sign-out / account deletion: remove everything this app saved on the phone
 * (token, company time zone, cached job list and job details, offline queue),
 * so the next person who signs in on a shared phone starts clean.
 */
export async function clearDeviceData(): Promise<void> {
  forgetCompanyTimeZone();
  clearApiCache();
  demoSession = false;
  publicDemoSession = false;
  await withLocalData(async () => {
    deviceClears++;
    localDataVersion++;
    await clearMediaSessions();
    const keys = await AsyncStorage.getAllKeys();
    const ours = keys.filter((key) => key.startsWith("spl.") || key.startsWith("serviceprolink."));
    if (ours.length) await AsyncStorage.multiRemove(ours);
  });
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const sessionEndedListeners = new Set<() => void>();

/** Lets the app show the sign-in screen when the API says the saved session is no longer valid. */
export function onSessionEnded(listener: () => void): () => void {
  sessionEndedListeners.add(listener);
  return () => { sessionEndedListeners.delete(listener); };
}

// Apply token replacement and 401 sign-out one at a time, so parallel 401s end a session only once.
let sessionUpdates: Promise<void> = Promise.resolve();
function updateSession(work: () => Promise<void>): Promise<void> {
  const next = sessionUpdates.then(work, work);
  sessionUpdates = next.catch(() => undefined);
  return next;
}

/** Password change: keep this session (same company, same demo mode) with the new token. */
function replaceSessionToken(previous: string | null, fresh: string): Promise<void> {
  return updateSession(async () => {
    if (!previous || (await getToken()) !== previous) return;
    clearApiCache();
    await rememberLocalDataOwner();
    await AsyncStorage.setItem(TOKEN_KEY, fresh);
  });
}

const inflight = new Map<string, Promise<unknown>>();
const pendingPasswordChanges = new Map<string, Promise<void>>();

export function clearApiCache(): void {
  inflight.clear();
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const token = await getToken();
  const cacheKey = `${apiUrl()}|${token ?? ""}|${path}`;
  if (method === "GET") {
    const pending = inflight.get(cacheKey);
    if (pending) return pending as Promise<T>;
  } else {
    clearApiCache();
  }
  const passwordChange = method === "POST" && path === "/auth/password" && token;
  let finishPasswordChange: () => void = () => {};
  if (passwordChange) {
    pendingPasswordChanges.set(token, new Promise<void>((resolve) => { finishPasswordChange = resolve; }));
  }
  const request = (async () => {
    let response: Response;
    try {
      response = await fetch(`${apiUrl()}${path}`, {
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
      error?: { message?: string; code?: string };
      message?: { error?: string };
      token?: string;
    };
    if (response.ok && path === "/auth/password" && method === "POST" && typeof data?.token === "string" && data.token) {
      await replaceSessionToken(token, data.token);
    }
    const code = data?.error?.code;
    // A wrong current password (or a wrong password when switching companies) is not an ended session.
    if (response.status === 401 && token && !path.startsWith("/auth/login") && code !== "BAD_LOGIN" && code !== "BAD_PASSWORD") {
      // If the password was already changed on the server, wait for this session's replacement token.
      const pending = path === "/auth/password" ? undefined : pendingPasswordChanges.get(token);
      if (pending) await pending;
      // Ignore a late answer for a token that was already replaced, for example by a password change.
      await updateSession(async () => {
        if ((await getToken()) === token) {
          await setToken(null);
          for (const listener of sessionEndedListeners) listener();
        }
      });
    }
    if (!response.ok) {
      throw new ApiError(data.error?.message || data.message?.error || "Request failed.", response.status);
    }
    return data as T;
  })();
  if (method === "GET") inflight.set(cacheKey, request);
  try {
    return await request;
  } finally {
    if (method === "GET") inflight.delete(cacheKey);
    if (passwordChange) {
      pendingPasswordChanges.delete(token);
      finishPasswordChange();
    }
  }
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
