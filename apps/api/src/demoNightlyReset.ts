import { existsSync, renameSync, rmSync } from "node:fs";
import { dateKeyInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import type { DB } from "./db";

/**
 * Public demo (GB-118, Dec 10 2026): anyone who taps "Try the demo" in the store app lands on this demo server, so the
 * sample data is put back every night. DEMO_MODE=1 and DEMO_NIGHTLY_RESET=1 only; never on live.
 *
 * At 3:00 AM Central the server moves the sample database aside (one copy kept as <file>.prev) and exits; Fly starts the
 * machine again and index.ts seeds a fresh sample database because the file is gone.
 */
export const DEMO_RESET_ZONE = "America/Chicago";
export const DEMO_RESET_HOUR = 3;

/** Milliseconds from `now` to the next 3:00 AM Central (always in the future, at most ~25 h away across DST). */
export function msUntilNextDemoReset(now: Date, hour = DEMO_RESET_HOUR, timeZone = DEMO_RESET_ZONE): number {
  const [year, month, day] = dateKeyInZone(now, timeZone).split("-").map(Number) as [number, number, number];
  let next = zonedTimeToUtc({ year, month, day, hour, minute: 0, second: 0 }, timeZone);
  if (next.getTime() <= now.getTime()) {
    const tomorrow = new Date(Date.UTC(year, month - 1, day + 1, 12));
    const [y2, m2, d2] = [tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate()];
    next = zonedTimeToUtc({ year: y2, month: m2, day: d2, hour, minute: 0, second: 0 }, timeZone);
  }
  return next.getTime() - now.getTime();
}

export function nightlyResetEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DEMO_MODE === "1" && env.DEMO_NIGHTLY_RESET === "1";
}

/** Move the sample database aside so the next start seeds a fresh one. */
export function retireDemoDatabase(db: DB, databasePath: string): void {
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch {
    /* best effort */
  }
  try {
    db.close();
  } catch {
    /* already closed */
  }
  const prev = `${databasePath}.prev`;
  rmSync(prev, { force: true });
  if (existsSync(databasePath)) renameSync(databasePath, prev);
  for (const suffix of ["-wal", "-shm"]) rmSync(`${databasePath}${suffix}`, { force: true });
}

export function scheduleNightlyDemoReset(db: DB, databasePath: string, exit: (code: number) => void = (code) => process.exit(code)): void {
  if (!nightlyResetEnabled()) return;
  const wait = msUntilNextDemoReset(new Date());
  console.log(`Demo nightly reset: on (next at 3:00 AM Central, in ${Math.round(wait / 60_000)} min)`);
  const timer = setTimeout(() => {
    console.log("Demo nightly reset: putting the sample data back (restarting with a fresh sample database)");
    retireDemoDatabase(db, databasePath);
    // Non-zero so Fly's on-failure restart policy starts the machine again right away.
    exit(1);
  }, wait);
  timer.unref?.();
}
