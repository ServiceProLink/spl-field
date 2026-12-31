import { createHmac, timingSafeEqual } from "node:crypto";

export const MEDIA_URL_TTL_SECONDS = 10 * 60;
export const MAP_MEDIA_PATH = "/maps/esri";

const id = "[A-Za-z0-9_-]+";
const MEDIA_PATHS = [
  new RegExp("^/photos/" + id + "/content$"),
  new RegExp("^/estimate-photos/" + id + "/content$"),
  new RegExp("^/lead-attachments/" + id + "/content$"),
  new RegExp("^/visualizer/" + id + "/(before|after)/content$"),
  new RegExp("^/jobs/" + id + "/marketing/after-photo/content$"),
  new RegExp("^/jobs/" + id + "/marketing/collage/" + id + "/content$"),
  new RegExp("^/photo-issue-images/" + id + "/content$"),
  new RegExp("^/expenses/" + id + "/receipt$"),
  /^\/maps\/esri$/,
];

export function isMediaPath(path: unknown): path is string {
  return typeof path === "string" && path.length <= 300 && MEDIA_PATHS.some((pattern) => pattern.test(path));
}

export type MediaPayload = {
  companyId: string;
  path: string;
  sub: string;
  tokenVersion: number;
  exp: number;
};

function signature(body: string, secret: string): string {
  return createHmac("sha256", secret).update("spl-media-url-v1:" + body).digest("base64url");
}

export function signMediaUrl(secret: string, payload: Omit<MediaPayload, "exp">, now: Date): { url: string; expiresAt: number } {
  const exp = Math.floor(now.getTime() / 1000) + MEDIA_URL_TTL_SECONDS;
  const body = Buffer.from(JSON.stringify({ ...payload, exp })).toString("base64url");
  return { url: payload.path + "?media_sig=" + body + "." + signature(body, secret), expiresAt: exp * 1000 };
}

export function readMediaUrl(secret: string, token: string, requestPath: string, now: Date): MediaPayload | null {
  if (token.length > 2000) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [body, sig] = parts;
  const actual = Buffer.from(sig);
  const expected = Buffer.from(signature(body, secret));
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as MediaPayload;
    if (!isMediaPath(payload.path) || typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp * 1000 <= now.getTime()) return null;
    if (!payload.companyId || !payload.sub || !Number.isSafeInteger(payload.tokenVersion)) return null;
    if (payload.path === MAP_MEDIA_PATH) {
      return /^\/maps\/esri\/[^/]+\/[^/]+\/[^/]+\/[^/]+$/.test(requestPath) ? payload : null;
    }
    return payload.path === requestPath ? payload : null;
  } catch {
    return null;
  }
}

const legacyLogged = new Map<string, number>();

/**
 * Temporary compatibility for mobile builds already in the app stores.
 * Removal plan: release web and mobile builds that request signed URLs, wait until these logs stop
 * (target: 30 days after the mobile release), then set MEDIA_LEGACY_QUERY_TOKENS=off,
 * and finally delete the legacy branch. Never log the token itself.
 */
export function legacyMediaQueryAllowed(route: string, userAgent: string): boolean {
  const setting = (process.env.MEDIA_LEGACY_QUERY_TOKENS ?? "").trim().toLowerCase();
  const allowed = setting !== "off" && setting !== "0" && setting !== "false";
  const now = Date.now();
  const key = route + "|" + allowed;
  if (now - (legacyLogged.get(key) ?? 0) >= 60_000) {
    legacyLogged.set(key, now);
    console.warn(JSON.stringify({
      event: allowed ? "legacy_media_access_token" : "legacy_media_access_token_rejected",
      route,
      userAgent: userAgent.slice(0, 160),
      message: "Deprecated ?access_token= media link. Clients must use short-lived signed media URLs.",
    }));
  }
  return allowed;
}
