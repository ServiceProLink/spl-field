import { api, getToken } from "@/lib/api";

export type PwaStatus = {
  /** null when the server could not be asked (signed out, offline, error). Never treat that as "off". */
  enabled: boolean | null;
  pushConfigured: boolean;
  vapidPublicKey: string | null;
};

const UNKNOWN: PwaStatus = { enabled: null, pushConfigured: false, vapidPublicKey: null };
let statusCache: { token: string; promise: Promise<PwaStatus> } | null = null;

/** Asks the API once per sign-in whether the installable app is switched on. Failures are not cached. */
export function getPwaStatus(): Promise<PwaStatus> {
  const token = getToken();
  if (!token) return Promise.resolve(UNKNOWN);
  if (!statusCache || statusCache.token !== token) {
    const promise = api<PwaStatus>("/dealsteward/pwa/status").catch(() => {
      if (statusCache?.promise === promise) statusCache = null;
      return UNKNOWN;
    });
    statusCache = { token, promise };
  }
  return statusCache.promise;
}

export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return window.matchMedia("(display-mode: standalone)").matches || nav.standalone === true;
}

export function isIos(): boolean {
  if (typeof window === "undefined") return false;
  const ua = window.navigator.userAgent;
  const iPadOs = window.navigator.platform === "MacIntel" && window.navigator.maxTouchPoints > 1;
  return /iPhone|iPad|iPod/.test(ua) || iPadOs;
}

export function isIosSafari(): boolean {
  if (!isIos()) return false;
  const ua = window.navigator.userAgent;
  return /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
}

export function pushSupported(): boolean {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return null;
  try {
    return await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } catch {
    return null;
  }
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  if (!reg) return null;
  return reg.pushManager.getSubscription();
}

/** Asks permission, subscribes this phone, and saves the subscription for the signed-in agent. */
export async function enablePush(vapidPublicKey: string): Promise<PushSubscription> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error(permission === "denied" ? "Notifications are blocked for DealSteward in this phone's settings." : "Notifications were not allowed.");
  const reg = (await navigator.serviceWorker.getRegistration("/")) ?? (await registerServiceWorker());
  if (!reg) throw new Error("Could not start the app's background service.");
  await navigator.serviceWorker.ready;
  let existing = await reg.pushManager.getSubscription();
  if (existing && !sameKey(existing, vapidPublicKey)) {
    // The server's VAPID key changed; the old subscription can no longer receive pushes.
    await existing.unsubscribe().catch(() => undefined);
    existing = null;
  }
  const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource }));
  await api("/dealsteward/pwa/push/subscribe", { method: "POST", body: JSON.stringify({ subscription: sub.toJSON() }) });
  return sub;
}

function sameKey(sub: PushSubscription, vapidPublicKey: string): boolean {
  const current = sub.options?.applicationServerKey;
  if (!current) return true;
  const a = new Uint8Array(current);
  const b = urlBase64ToUint8Array(vapidPublicKey);
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  // Only this phone is turned off. Without a browser subscription there is nothing to remove here.
  if (sub) {
    await api("/dealsteward/pwa/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => undefined);
    await sub.unsubscribe().catch(() => undefined);
  }
}

/**
 * Before sign-out (or switching demo persona): stop this phone getting the previous agent's lead alerts.
 * Never blocks sign-out for more than a moment.
 */
export async function releasePushOnSignOut(): Promise<void> {
  try {
    await Promise.race([disablePush(), new Promise((resolve) => setTimeout(resolve, 2500))]);
  } catch {
    /* ignore */
  }
}

/**
 * Keeps the server's record of this phone in step with the signed-in agent: if the browser has a
 * subscription, re-save it for the current user (it moves away from whoever used this phone before).
 */
let lastSync: string | null = null;

export async function syncSubscriptionOwner(vapidPublicKey?: string | null, options: { force?: boolean } = {}): Promise<boolean> {
  let sub = await currentSubscription();
  if (!sub) return false;
  if (vapidPublicKey && !sameKey(sub, vapidPublicKey)) {
    // The server's VAPID key changed, so this phone's old subscription can no longer receive pushes.
    // Replace it with one made with the current key (permission was already granted).
    await sub.unsubscribe().catch(() => undefined);
    sub = null;
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      const reg = await navigator.serviceWorker.getRegistration("/");
      if (reg) {
        try {
          sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource });
        } catch {
          sub = null;
        }
      }
    }
    if (!sub) return false;
    options = { force: true };
  }
  // Save once per sign-in and endpoint per page session, not on every page change.
  const syncKey = `${getToken()}|${sub.endpoint}`;
  if (!options.force && lastSync === syncKey) return true;
  try {
    await api("/dealsteward/pwa/push/subscribe", { method: "POST", body: JSON.stringify({ subscription: sub.toJSON() }) });
    lastSync = syncKey;
    return true;
  } catch {
    return false;
  }
}

/**
 * Re-checks the installable-app status for a page: on load, when a Retry button asks, when the phone
 * comes back online, and when the app becomes visible again. The installed iPhone app has no reload button.
 */
export function watchPwaStatus(onStatus: (status: PwaStatus) => void): { retry: () => void; stop: () => void } {
  let alive = true;
  const check = () => {
    void getPwaStatus().then((s) => {
      if (alive) onStatus(s);
    });
  };
  const onVisible = () => {
    if (document.visibilityState === "visible") check();
  };
  check();
  window.addEventListener("online", check);
  document.addEventListener("visibilitychange", onVisible);
  return {
    retry: check,
    stop: () => {
      alive = false;
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", onVisible);
    },
  };
}

// The install prompt event can fire before a page mounts; keep it so any screen can offer "Install app".
type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
let capturedInstall: InstallPromptEvent | null = null;
const installListeners = new Set<() => void>();

export function captureInstallPrompt(): void {
  if (typeof window === "undefined" || (window as unknown as { __dsInstallCapture?: boolean }).__dsInstallCapture) return;
  (window as unknown as { __dsInstallCapture?: boolean }).__dsInstallCapture = true;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    capturedInstall = event as InstallPromptEvent;
    installListeners.forEach((fn) => fn());
  });
  window.addEventListener("appinstalled", () => {
    capturedInstall = null;
    installListeners.forEach((fn) => fn());
  });
}

/** Shows the install dialog once. A prompt event can only be used once, so it is cleared right away. */
export async function promptInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  const event = capturedInstall;
  if (!event) return "unavailable";
  capturedInstall = null;
  installListeners.forEach((fn) => fn());
  try {
    await event.prompt();
    const choice = await event.userChoice;
    return choice.outcome;
  } catch {
    return "dismissed";
  }
}

export function getCapturedInstallPrompt(): InstallPromptEvent | null {
  return capturedInstall;
}

export function onInstallPromptChange(fn: () => void): () => void {
  installListeners.add(fn);
  return () => installListeners.delete(fn);
}

export type { InstallPromptEvent };

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} sec`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} hr ${m % 60} min`;
  return `${Math.floor(h / 24)} days`;
}

export type MobileLead = {
  dealId: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string;
  side: string;
  stage: string;
  source: string | null;
  createdAt: string;
  contacted: boolean;
  contactedAt: string | null;
  contactMethod: string | null;
  speedToLeadSeconds: number | null;
  waitingSeconds: number | null;
  smsOptedOut: boolean;
  smsConsent: string;
  callHref: string | null;
  textHref: string | null;
  partyId: string | null;
};

export function timeAgo(iso: string, now = Date.now()): string {
  const diff = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  return `${formatDuration(diff)} ago`;
}
