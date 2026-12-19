export type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

/** Intl formatters are expensive to construct; reuse one per zone + option set. */
const formatterCache = new Map<string, Intl.DateTimeFormat>();

function cachedFormatter(key: string, locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const cached = formatterCache.get(key);
  if (cached) return cached;
  const fmt = new Intl.DateTimeFormat(locale, options);
  formatterCache.set(key, fmt);
  return fmt;
}

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const fmt = cachedFormatter(`parts:${timeZone}`, "en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const bag: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) bag[part.type] = part.value;
  let hour = Number(bag.hour);
  if (hour === 24) hour = 0;
  return {
    year: Number(bag.year),
    month: Number(bag.month),
    day: Number(bag.day),
    hour,
    minute: Number(bag.minute),
    second: Number(bag.second),
  };
}

function offsetMs(date: Date, timeZone: string): number {
  const parts = zonedParts(date, timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - date.getTime();
}

export function zonedTimeToUtc(parts: ZonedParts, timeZone: string): Date {
  const guess = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  const first = guess - offsetMs(new Date(guess), timeZone);
  const second = guess - offsetMs(new Date(first), timeZone);
  return new Date(second);
}

export function dateKeyInZone(date: Date, timeZone: string): string {
  const parts = zonedParts(date, timeZone);
  const month = String(parts.month).padStart(2, "0");
  const day = String(parts.day).padStart(2, "0");
  return `${parts.year}-${month}-${day}`;
}

export function addDaysKey(key: string, days: number): string {
  const [year, month, day] = key.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return shifted.toISOString().slice(0, 10);
}

export function isWithinSendWindow(
  date: Date,
  timeZone: string,
  startHour: number,
  endHour: number,
): boolean {
  const hour = zonedParts(date, timeZone).hour;
  return hour >= startHour && hour < endHour;
}

/** Next instant automated texts are allowed to leave. Returns `date` when already inside the window. */
export function nextSendWindow(
  date: Date,
  timeZone: string,
  startHour: number,
  endHour: number,
): Date {
  if (isWithinSendWindow(date, timeZone, startHour, endHour)) return date;
  const parts = zonedParts(date, timeZone);
  const dayKey = dateKeyInZone(date, timeZone);
  const targetKey = parts.hour < startHour ? dayKey : addDaysKey(dayKey, 1);
  const [year, month, day] = targetKey.split("-").map(Number);
  return zonedTimeToUtc(
    { year, month, day, hour: startHour, minute: 0, second: 0 },
    timeZone,
  );
}

export type ReminderDecision = "due" | "waiting" | "missed" | "not_day_before";

export function reminderDecision(input: {
  now: Date;
  appointment: Date;
  timeZone: string;
  sendHour: number;
  sendMinute: number;
  quietStartHour: number;
  quietEndHour: number;
}): ReminderDecision {
  const jobDay = dateKeyInZone(input.appointment, input.timeZone);
  const today = dateKeyInZone(input.now, input.timeZone);
  const dayBefore = addDaysKey(jobDay, -1);
  if (today < dayBefore) return "not_day_before";
  if (today > dayBefore) return "missed";
  const parts = zonedParts(input.now, input.timeZone);
  const afterSendAt =
    parts.hour > input.sendHour || (parts.hour === input.sendHour && parts.minute >= input.sendMinute);
  if (!afterSendAt) return "waiting";
  if (!isWithinSendWindow(input.now, input.timeZone, input.quietStartHour, input.quietEndHour)) {
    return "missed";
  }
  return "due";
}

function plainSpaces(value: string): string {
  return value.replace(/[\u202f\u00a0]/g, " ");
}

export function formatTimeInZone(date: Date, timeZone: string): string {
  return plainSpaces(
    cachedFormatter(`time:${timeZone}`, "en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
    }).format(date),
  );
}

export function formatDateInZone(date: Date, timeZone: string): string {
  return plainSpaces(
    cachedFormatter(`date:${timeZone}`, "en-US", {
      timeZone,
      weekday: "long",
      month: "short",
      day: "numeric",
    }).format(date),
  );
}

export function formatDayKey(key: string): string {
  const [year, month, day] = key.split("-").map(Number);
  return cachedFormatter("dayKey:UTC", "en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

/** Hour of day 0–23 in `timeZone`. */
export function hourInZone(date: Date, timeZone: string): number {
  return zonedParts(date, timeZone).hour;
}

export function coversDate(startIso: string | null, endIso: string | null, dateKey: string, timeZone: string): boolean {
  if (!startIso) return false;
  const startKey = dateKeyInZone(new Date(startIso), timeZone);
  const endKey = endIso ? dateKeyInZone(new Date(endIso), timeZone) : startKey;
  return dateKey >= startKey && dateKey <= endKey;
}

/** US time zones a company can pick (signup, Settings > Company, the company:create CLI). */
export const US_TIME_ZONES: { id: string; label: string; short: string }[] = [
  { id: "America/New_York", label: "Eastern (ET)", short: "ET" },
  { id: "America/Chicago", label: "Central (CT)", short: "CT" },
  { id: "America/Denver", label: "Mountain (MT)", short: "MT" },
  { id: "America/Phoenix", label: "Arizona (MST, no daylight saving)", short: "MST" },
  { id: "America/Los_Angeles", label: "Pacific (PT)", short: "PT" },
  { id: "America/Anchorage", label: "Alaska (AKT)", short: "AKT" },
  { id: "Pacific/Honolulu", label: "Hawaii (HT)", short: "HT" },
];

/** True when `timeZone` is a zone this runtime understands (IANA name). */
export function isValidTimeZone(timeZone: string | null | undefined): boolean {
  if (!timeZone || typeof timeZone !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Short label for a zone: "CT", "ET", ... for the US list, else the runtime's short name (e.g. "GMT+1"). */
export function zoneShortLabel(timeZone: string, at: Date = new Date()): string {
  const known = US_TIME_ZONES.find((zone) => zone.id === timeZone);
  if (known) return known.short;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(at).find((part) => part.type === "timeZoneName")?.value ?? timeZone;
  } catch {
    return timeZone;
  }
}
