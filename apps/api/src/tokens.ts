import { createHmac, timingSafeEqual } from "node:crypto";

export type TokenPayload = { sub: string; exp: number; tokenVersion?: number };
export const DEFAULT_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30;

function sign(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("base64url");
}

export function signToken(userId: string, secret: string, now: Date, ttlSeconds = DEFAULT_TOKEN_TTL_SECONDS, tokenVersion = 0): string {
  const payload: TokenPayload = { sub: userId, exp: Math.floor(now.getTime() / 1000) + ttlSeconds, tokenVersion };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return body + "." + sign(body, secret);
}

export function readToken(token: string, secret: string, now: Date): TokenPayload | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = sign(body, secret);
  const actualBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString()) as TokenPayload;
    if (!payload.sub || payload.exp * 1000 <= now.getTime()) return null;
    if (payload.tokenVersion !== undefined && (!Number.isSafeInteger(payload.tokenVersion) || payload.tokenVersion < 0)) return null;
    return payload;
  } catch {
    return null;
  }
}

/** Tokens issued before token versions were added carry no version and count as version 0. */
export function tokenVersionMatches(payload: TokenPayload, current: number): boolean {
  return (payload.tokenVersion ?? 0) === current;
}
