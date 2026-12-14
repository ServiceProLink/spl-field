/**
 * Period windows and pace for the DealSteward agent dashboard.
 * Dates are civil keys (YYYY-MM-DD) in the brokerage time zone. No clock, no I/O.
 */

export const DASHBOARD_PERIODS = ["month", "quarter", "year", "trailing12"] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];

export function isDashboardPeriod(value: string): value is DashboardPeriod {
  return (DASHBOARD_PERIODS as readonly string[]).includes(value);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function parts(key: string): [number, number, number] {
  const [year, month, day] = key.slice(0, 10).split("-").map(Number);
  return [year, month, day];
}

/** Inclusive civil-date window ending on today. */
export function periodWindow(today: string, period: DashboardPeriod): { start: string; end: string } {
  const [year, month] = parts(today);
  if (period === "month") return { start: `${year}-${pad(month)}-01`, end: today.slice(0, 10) };
  if (period === "quarter") {
    const startMonth = Math.floor((month - 1) / 3) * 3 + 1;
    return { start: `${year}-${pad(startMonth)}-01`, end: today.slice(0, 10) };
  }
  if (period === "year") return { start: `${year}-01-01`, end: today.slice(0, 10) };
  return { start: addMonthsKey(today, -12), end: today.slice(0, 10) };
}

export function addMonthsKey(key: string, delta: number): string {
  const [year, month, day] = parts(key);
  const cursor = new Date(Date.UTC(year, month - 1 + delta, 1));
  const dim = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0)).getUTCDate();
  return `${cursor.getUTCFullYear()}-${pad(cursor.getUTCMonth() + 1)}-${pad(Math.min(day, dim))}`;
}

export function addDaysToKey(key: string, days: number): string {
  const [year, month, day] = parts(key);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  const start = Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
  const end = Date.parse(`${to.slice(0, 10)}T00:00:00Z`);
  return Math.round((end - start) / 86_400_000);
}

export function dateInWindow(value: string | null | undefined, start: string, end: string): boolean {
  if (!value) return false;
  const key = value.slice(0, 10);
  return key >= start && key <= end;
}

/** Month keys from start through end, inclusive. */
export function monthKeys(start: string, end: string): string[] {
  const keys: string[] = [];
  let cursor = start.slice(0, 7);
  const last = end.slice(0, 7);
  while (cursor <= last && keys.length < 24) {
    keys.push(cursor);
    const [year, month] = cursor.split("-").map(Number);
    const next = new Date(Date.UTC(year, month, 1));
    cursor = `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}`;
  }
  return keys;
}

/** Fraction of the calendar year elapsed, using the civil today key. Jan 1 is just above 0. */
export function yearPace(today: string): number {
  const [year, month, day] = parts(today);
  const start = Date.UTC(year, 0, 1);
  const next = Date.UTC(year + 1, 0, 1);
  const now = Date.UTC(year, month - 1, day);
  return Math.min(1, Math.max(0, (now - start) / (next - start)));
}

/** True when actual is at least the straight-line share of the yearly goal. Null when there is no goal. */
export function onPace(actual: number, goal: number | null | undefined, today: string): boolean | null {
  if (goal == null || !(goal > 0)) return null;
  return actual + 1e-6 >= goal * yearPace(today);
}

/**
 * Cumulative windows. A closing 20 days out counts in 30, 60, and 90.
 * A closing in the past, or more than 90 days out, is not in the forecast.
 */
export function forecastWindow(today: string, closing: string | null | undefined): 30 | 60 | 90 | null {
  if (!closing) return null;
  const days = daysBetween(today, closing);
  if (days < 0 || days > 90) return null;
  if (days <= 30) return 30;
  if (days <= 60) return 60;
  return 90;
}
