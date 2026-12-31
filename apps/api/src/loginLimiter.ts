export const LOGIN_WINDOW_MS = 15 * 60_000;
export const LOGIN_LIMITER_CAP = 5000;

/** Bounded login-failure history. Active lockouts are evicted only if no other entries remain. */
export class LoginLimiter {
  private entries = new Map<string, { misses: number[]; lockedLimit: number }>();

  constructor(private cap = LOGIN_LIMITER_CAP) {}

  recent(key: string, now: number): number[] {
    return (this.entries.get(key)?.misses ?? []).filter((at) => now - at < LOGIN_WINDOW_MS);
  }

  record(key: string, misses: number[], now: number, limit: number): void {
    this.entries.delete(key);
    this.entries.set(key, { misses, lockedLimit: limit });
    this.trim(now);
  }

  private trim(now: number): void {
    if (this.entries.size <= this.cap) return;
    for (const [key, entry] of this.entries) {
      const last = entry.misses[entry.misses.length - 1];
      if (last === undefined || now - last >= LOGIN_WINDOW_MS) this.entries.delete(key);
    }
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= this.cap) return;
      const active = entry.misses.filter((at) => now - at < LOGIN_WINDOW_MS).length;
      if (active < entry.lockedLimit) this.entries.delete(key);
    }
    for (const key of this.entries.keys()) {
      if (this.entries.size <= this.cap) return;
      this.entries.delete(key);
    }
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  get size(): number {
    return this.entries.size;
  }
}
