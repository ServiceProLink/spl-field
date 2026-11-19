import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

function cost(): number {
  const parsed = Number(process.env.HASH_N || 16384);
  return Number.isFinite(parsed) && parsed >= 1024 ? parsed : 16384;
}

export function hashPassword(password: string): string {
  const n = cost();
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 32, { N: n }).toString("hex");
  return `scrypt$${n}$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [algo, nRaw, salt, hash] = stored.split("$");
  if (algo !== "scrypt" || !nRaw || !salt || !hash) return false;
  const n = Number(nRaw);
  if (!Number.isFinite(n)) return false;
  const actual = scryptSync(password, salt, 32, { N: n });
  const expected = Buffer.from(hash, "hex");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}
