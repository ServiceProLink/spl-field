import { useEffect, useSyncExternalStore } from "react";
import { US_TIME_ZONES, zoneShortLabel } from "@serviceprolink/shared";
import { api, getToken } from "./api";

/**
 * The signed-in company's own time zone (Settings > Company). Every schedule time, reminder label and job time on
 * the web app is shown in this zone, independent of the browser's zone. Until /auth/me answers we fall back to
 * Central, the zone of the only live company today.
 */
export const FALLBACK_TIME_ZONE = "America/Chicago";

let cache: { token: string | null; zone: string | null; pending: Promise<string> | null } = { token: null, zone: null, pending: null };
const listeners = new Set<(zone: string) => void>();

function loadZone(): Promise<string> {
  const token = getToken();
  if (cache.token !== token) cache = { token, zone: null, pending: null };
  if (cache.zone) return Promise.resolve(cache.zone);
  if (!cache.pending) {
    cache.pending = api<{ company?: { timezone?: string } }>("/auth/me")
      .then((me) => {
        const zone = me.company?.timezone || FALLBACK_TIME_ZONE;
        if (cache.token === token) {
          cache.zone = zone;
          remember(token, zone);
          for (const listener of listeners) listener(zone);
        }
        return zone;
      })
      .catch(() => {
        cache.pending = null;
        return FALLBACK_TIME_ZONE;
      });
  }
  return cache.pending;
}

const STORE_KEY = "spl.companyTz";

function remember(token: string | null, zone: string) {
  try {
    if (token) localStorage.setItem(STORE_KEY, JSON.stringify({ t: token.slice(-16), zone }));
  } catch {
    /* private mode */
  }
}

function remembered(token: string | null): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null") as { t?: string; zone?: string } | null;
    return token && saved?.t === token.slice(-16) && saved.zone ? saved.zone : null;
  } catch {
    return null;
  }
}

/** Call after Settings > Company saves a new zone (or the shell loads the session) so open screens re-render in it. */
export function setCompanyTimeZone(zone: string) {
  const token = getToken();
  cache = { token, zone, pending: null };
  remember(token, zone);
  for (const listener of listeners) listener(zone);
}

/** The company zone right now (synchronous): cached session value, else the last one seen for this sign-in, else Central. */
export function companyTz(): string {
  if (typeof window === "undefined") return FALLBACK_TIME_ZONE;
  const token = getToken();
  if (cache.token === token && cache.zone) return cache.zone;
  return remembered(token) ?? FALLBACK_TIME_ZONE;
}
export const currentCompanyTimeZone = companyTz;

function subscribe(listener: () => void): () => void {
  const wrapped = () => listener();
  listeners.add(wrapped);
  return () => listeners.delete(wrapped);
}

/** The company zone as React state: Central on the server render, the real zone as soon as it is known. */
export function useCompanyTimeZone(): string {
  const zone = useSyncExternalStore(subscribe, companyTz, () => FALLBACK_TIME_ZONE);
  useEffect(() => {
    void loadZone();
  }, []);
  return zone;
}

/** "CT", "ET", "MT", "PT"... for labels next to times. */
export function zoneLabel(zone: string): string {
  return zoneShortLabel(zone);
}

/** "Central (CT)", "Eastern (ET)"... or the IANA name for zones outside the US list. */
export function zoneName(zone: string): string {
  return US_TIME_ZONES.find((item) => item.id === zone)?.label ?? zone;
}
