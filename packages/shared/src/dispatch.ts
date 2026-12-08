import { coversDate, zonedParts, zonedTimeToUtc } from "./time";

/** Phone dispatch (office): one day, grouped by person, in time order, with a route link per person. Uses GET /calendar. */
export type DispatchItem = {
  kind: "job" | "estimate";
  id: string;
  number: string;
  customerName: string;
  status: string;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  assigneeUserId: string | null;
  /** Everyone on the job; it shows under each of them. */
  assigneeUserIds?: string[];
  crewId?: string | null;
  address1?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
};
export type DispatchPerson = { id: string; name: string };
export type DispatchGroup = { personId: string | null; name: string; items: DispatchItem[] };

function peopleOn(item: Pick<DispatchItem, "assigneeUserId" | "assigneeUserIds">): string[] {
  return item.assigneeUserIds?.length ? item.assigneeUserIds : item.assigneeUserId ? [item.assigneeUserId] : [];
}

const CLOSED = new Set(["canceled", "cancelled", "lost", "declined"]);

export function dispatchDay(items: DispatchItem[], people: DispatchPerson[], dateKey: string, timeZone: string): { groups: DispatchGroup[]; unscheduled: DispatchItem[] } {
  const open = items.filter((item) => !CLOSED.has(item.status));
  const today = open
    .filter((item) => item.scheduledStart && coversDate(item.scheduledStart, item.scheduledEnd, dateKey, timeZone))
    .sort((a, b) => String(a.scheduledStart).localeCompare(String(b.scheduledStart)));
  const known = new Set(people.map((person) => person.id));
  const groups: DispatchGroup[] = people
    .map((person) => ({ personId: person.id, name: person.name, items: today.filter((item) => peopleOn(item).includes(person.id)) }))
    .filter((group) => group.items.length > 0);
  const nobody = today.filter((item) => !peopleOn(item).some((id) => known.has(id)));
  if (nobody.length) groups.push({ personId: null, name: "Unassigned", items: nobody });
  const unscheduled = open.filter((item) => !item.scheduledStart && item.status !== "complete");
  return { groups, unscheduled };
}

export function stopAddress(item: Pick<DispatchItem, "address1" | "city" | "state" | "postalCode">): string {
  return [item.address1, item.city, item.state, item.postalCode].filter(Boolean).join(", ");
}

/** Google Maps directions through the day's stops in order (from the phone's current location). Null when no addresses. */
export function routeUrl(items: Pick<DispatchItem, "address1" | "city" | "state" | "postalCode">[]): string | null {
  const stops = items.map(stopAddress).filter(Boolean);
  if (!stops.length) return null;
  const destination = stops[stops.length - 1]!;
  const waypoints = stops.slice(0, -1);
  const params = [`api=1`, `destination=${encodeURIComponent(destination)}`, `travelmode=driving`];
  if (waypoints.length) params.push(`waypoints=${encodeURIComponent(waypoints.join("|"))}`);
  return `https://www.google.com/maps/dir/?${params.join("&")}`;
}

/** New start/end for "move to this day at this time", keeping the visit's length (default 4h job, 1h estimate). */
export function movedTimes(item: Pick<DispatchItem, "kind" | "scheduledStart" | "scheduledEnd">, dateKey: string, hour: number, minute: number, timeZone: string): { startsAt: string; endsAt: string } {
  const [year, month, day] = dateKey.split("-").map(Number) as [number, number, number];
  const start = zonedTimeToUtc({ year, month, day, hour, minute, second: 0 }, timeZone);
  const fallback = (item.kind === "job" ? 4 : 1) * 3_600_000;
  const length = item.scheduledStart && item.scheduledEnd ? Math.max(15 * 60_000, Date.parse(item.scheduledEnd) - Date.parse(item.scheduledStart)) : fallback;
  return { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + length).toISOString() };
}

/** Hour and minute of a visit in the company time zone (for the time picker), or 8:00 when unscheduled. */
export function visitClock(startIso: string | null, timeZone: string): { hour: number; minute: number } {
  if (!startIso) return { hour: 8, minute: 0 };
  const parts = zonedParts(new Date(startIso), timeZone);
  return { hour: parts.hour, minute: parts.minute };
}

/** 7:00 AM to 6:00 PM in 30-minute steps. */
export const DISPATCH_TIMES: readonly { hour: number; minute: number; label: string }[] = Array.from({ length: 23 }, (_, index) => {
  const hour = 7 + Math.floor(index / 2);
  const minute = index % 2 ? 30 : 0;
  const label = `${hour % 12 || 12}:${minute ? "30" : "00"} ${hour < 12 ? "AM" : "PM"}`;
  return { hour, minute, label };
});

export type DispatchView = "day" | "threeday" | "week" | "month";
export const DISPATCH_VIEWS: readonly { key: DispatchView; label: string }[] = [
  { key: "day", label: "Day" },
  { key: "threeday", label: "3-day" },
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
];
export function isDispatchView(value: unknown): value is DispatchView {
  return value === "day" || value === "threeday" || value === "week" || value === "month";
}

/** Days shown on the hourly timeline: one day, or this day plus the next two. */
export function timelineDateKeys(view: DispatchView, dateKey: string): string[] {
  if (view === "threeday") return [dateKey, addDays(dateKey, 1), addDays(dateKey, 2)];
  return [dateKey];
}

function weekday(key: string): number {
  const [year, month, day] = key.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** The Sunday-to-Saturday week holding this day. */
export function weekKeys(dateKey: string): string[] {
  const start = addDays(dateKey, -weekday(dateKey));
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

/** Month grid: whole weeks (Sunday first) covering the month, each cell flagged in/out of the month. */
export function monthGrid(dateKey: string): { key: string; inMonth: boolean }[] {
  const first = `${dateKey.slice(0, 7)}-01`;
  const [year, month] = first.split("-").map(Number) as [number, number];
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const last = `${dateKey.slice(0, 7)}-${String(days).padStart(2, "0")}`;
  const start = addDays(first, -weekday(first));
  const end = addDays(last, 6 - weekday(last));
  const cells: { key: string; inMonth: boolean }[] = [];
  for (let key = start; key <= end; key = addDays(key, 1)) cells.push({ key, inMonth: key.slice(0, 7) === first.slice(0, 7) });
  return cells;
}

/** Same day-of-month in the next/previous month (clamped), for Prev / Next month. */
export function shiftMonth(dateKey: string, months: number): string {
  const [year, month, day] = dateKey.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const max = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(day, max)).padStart(2, "0")}`;
}

/** Scheduled, open visits per day (jobs and estimates separately) for the week strip and month grid. */
export function visitCounts(items: DispatchItem[], keys: string[], timeZone: string): Record<string, { jobs: number; estimates: number; total: number }> {
  const open = items.filter((item) => !CLOSED.has(item.status) && item.scheduledStart);
  return Object.fromEntries(
    keys.map((key) => {
      const today = open.filter((item) => coversDate(item.scheduledStart, item.scheduledEnd, key, timeZone));
      const jobs = today.filter((item) => item.kind === "job").length;
      return [key, { jobs, estimates: today.length - jobs, total: today.length }];
    }),
  );
}

export function monthLabel(dateKey: string): string {
  const [year, month] = dateKey.split("-").map(Number) as [number, number];
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));
}

function addDays(key: string, days: number): string {
  const [year, month, day] = key.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}
