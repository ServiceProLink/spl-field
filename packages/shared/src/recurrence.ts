import { zonedParts, zonedTimeToUtc } from "./time";

/** Recurring jobs (HCP "Recurrence"): daily, weekly (on chosen weekdays), monthly or yearly, every N, ending after a count or a date. */
export type RecurrenceFrequency = "daily" | "weekly" | "monthly" | "yearly";
export type RecurrenceRule = { frequency: RecurrenceFrequency; interval: number; weekdays?: number[]; occurrences?: number | null; until?: string | null };

export const MAX_OCCURRENCES = 60;
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function cleanRecurrence(input: unknown): RecurrenceRule | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const frequency = String(raw.frequency ?? "") as RecurrenceFrequency;
  if (!["daily", "weekly", "monthly", "yearly"].includes(frequency)) return null;
  const interval = Math.min(12, Math.max(1, Math.round(Number(raw.interval ?? 1)) || 1));
  const weekdays = Array.isArray(raw.weekdays) ? [...new Set(raw.weekdays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [];
  const until = typeof raw.until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.until) ? raw.until : null;
  const count = raw.occurrences == null || raw.occurrences === "" ? null : Math.round(Number(raw.occurrences));
  const occurrences = count && Number.isFinite(count) ? Math.min(MAX_OCCURRENCES, Math.max(2, count)) : until ? null : 12;
  return { frequency, interval, weekdays: frequency === "weekly" ? weekdays : [], occurrences, until };
}

export function recurrenceLabel(rule: RecurrenceRule): string {
  const every = rule.interval > 1 ? `Every ${rule.interval} ${({ daily: "days", weekly: "weeks", monthly: "months", yearly: "years" } as const)[rule.frequency]}` : ({ daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Yearly" } as const)[rule.frequency];
  const days = rule.frequency === "weekly" && rule.weekdays?.length ? ` on ${rule.weekdays.map((d) => WEEKDAY[d]).join(", ")}` : "";
  const end = rule.until ? `, until ${rule.until}` : rule.occurrences ? `, ${rule.occurrences} times` : "";
  return `${every}${days}${end}`;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Start times (ISO, UTC) for every visit in the series, the first being the original. Wall-clock time is kept in the
 * company's time zone across daylight-saving changes; month-end days clamp (Jan 31 -> Feb 28).
 */
export function recurrenceDates(firstStartIso: string, rule: RecurrenceRule, timeZone: string): string[] {
  const first = new Date(firstStartIso);
  if (Number.isNaN(first.getTime())) return [];
  const base = zonedParts(first, timeZone);
  const limit = rule.occurrences ?? MAX_OCCURRENCES;
  const untilKey = rule.until ?? null;
  const out: string[] = [];
  const keyOf = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const push = (y: number, m: number, d: number): boolean => {
    if (untilKey && keyOf(y, m, d) > untilKey) return false;
    out.push(zonedTimeToUtc({ year: y, month: m, day: d, hour: base.hour, minute: base.minute, second: 0 }, timeZone).toISOString());
    return out.length < limit;
  };
  if (rule.frequency === "weekly" && rule.weekdays && rule.weekdays.length) {
    const startDay = Date.UTC(base.year, base.month - 1, base.day);
    const startDow = new Date(startDay).getUTCDay();
    const weekStart = startDay - startDow * 86_400_000;
    for (let week = 0; week < 520 && out.length < limit; week += rule.interval) {
      for (const dow of rule.weekdays) {
        const ms = weekStart + (week * 7 + dow) * 86_400_000;
        if (ms < startDay) continue;
        const d = new Date(ms);
        if (!push(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())) return out;
      }
    }
    return out;
  }
  for (let i = 0; i < 1000; i += 1) {
    let y = base.year;
    let m = base.month;
    let d = base.day;
    if (rule.frequency === "daily" || rule.frequency === "weekly") {
      const step = (rule.frequency === "daily" ? 1 : 7) * rule.interval * i;
      const dt = new Date(Date.UTC(base.year, base.month - 1, base.day) + step * 86_400_000);
      y = dt.getUTCFullYear();
      m = dt.getUTCMonth() + 1;
      d = dt.getUTCDate();
    } else {
      const months = rule.frequency === "monthly" ? rule.interval * i : rule.interval * i * 12;
      const total = base.year * 12 + (base.month - 1) + months;
      y = Math.floor(total / 12);
      m = (total % 12) + 1;
      d = Math.min(base.day, daysInMonth(y, m));
    }
    if (!push(y, m, d)) break;
  }
  return out;
}

/** HCP arrival window: "8:00-10:00 AM" style label from two ISO times. */
export function arrivalWindowLabel(startIso: string | null | undefined, endIso: string | null | undefined, timeZone: string): string | null {
  if (!startIso || !endIso) return null;
  const fmt = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  return `${fmt(startIso)} - ${fmt(endIso)}`;
}
