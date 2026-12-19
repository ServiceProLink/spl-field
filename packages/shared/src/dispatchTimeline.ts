import { zonedTimeToUtc } from "./time";
import { movedTimes, type DispatchItem } from "./dispatch";

/** Hourly dispatch timeline (HCP structure): one row per person, hours across, overlap lanes. */
export const TIMELINE_FIRST_HOUR = 6;
export const TIMELINE_LAST_HOUR = 20;
export const TIMELINE_HOURS = Array.from({ length: TIMELINE_LAST_HOUR - TIMELINE_FIRST_HOUR }, (_, index) => TIMELINE_FIRST_HOUR + index);
export const TIMELINE_SNAP_MIN = 15;
export const TIMELINE_LANE_HEIGHT = 46;
export const TIMELINE_NAME_WIDTH = 84;
export const TIMELINE_UNASSIGNED_ID = "unassigned";
export const TIMELINE_UNASSIGNED_COLOR = "#94a3b8";

export type TimelineColorBy = "employee" | "type" | "status";
export type TimelineKind = "job" | "estimate" | "event";
export type TimelineBlock = {
  id: string;
  kind: TimelineKind;
  name: string;
  number?: string;
  assigneeUserId: string | null;
  /** Everyone on the item; a multi-person job shows once in each person's row. */
  assigneeUserIds?: string[];
  start: string | null;
  end: string | null;
  status?: string;
};
export type TimelinePerson = { id: string; name: string; color: string | null };
export type TimelineSegment = {
  block: TimelineBlock;
  dayIndex: number;
  from: number;
  to: number;
  startsBefore: boolean;
  endsAfter: boolean;
  lane: number;
  x: number;
  width: number;
};
export type TimelineRow = { person: TimelinePerson; lanes: number; height: number; segments: TimelineSegment[] };
export type TimelineHours = Record<string, { open: string; close: string; closed: boolean }>;

export const TIMELINE_TYPE_COLORS: Record<string, string> = { job: "#0057FF", estimate: "#7c3aed", event: "#64748b" };
export const TIMELINE_STATUS_COLORS: Record<string, string> = {
  scheduled: "#0057FF",
  needs_scheduling: "#f59e0b",
  unscheduled: "#f59e0b",
  "Pending confirmation": "#f59e0b",
  on_my_way: "#0891b2",
  in_progress: "#0891b2",
  started: "#0891b2",
  finished: "#16a34a",
  completed: "#16a34a",
  complete: "#16a34a",
  awaiting_approval: "#a855f7",
  customer_approved: "#16a34a",
  pro_approved: "#16a34a",
  declined: "#dc2626",
  lost: "#dc2626",
  canceled: "#94a3b8",
  cancelled: "#94a3b8",
};

const EMPLOYEE_COLORS = ["#0297A7", "#253239", "#E65100", "#388E3C", "#0D47A1", "#6A1B9A", "#E91E63", "#F9A825", "#00695C", "#5D4037"];
const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const CLOSED = new Set(["canceled", "cancelled", "lost", "declined"]);

export function isTimelineColorBy(value: unknown): value is TimelineColorBy {
  return value === "employee" || value === "type" || value === "status";
}

export function colorForName(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return EMPLOYEE_COLORS[hash % EMPLOYEE_COLORS.length];
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function hourLabel(hour: number): string {
  const face = hour % 12 || 12;
  return `${face} ${hour >= 12 ? "PM" : "AM"}`;
}

export function dayStartMs(dateKey: string, hour: number, timeZone: string): number {
  const [year, month, day] = dateKey.split("-").map(Number) as [number, number, number];
  return zonedTimeToUtc({ year, month, day, hour, minute: 0, second: 0 }, timeZone).getTime();
}

export function timelineTrackWidth(dayCount: number, hourWidth: number): number {
  return dayCount * TIMELINE_HOURS.length * hourWidth;
}

export function xForMs(ms: number, days: string[], hourWidth: number, timeZone: string): number | null {
  const perDay = TIMELINE_HOURS.length * hourWidth;
  for (let dayIndex = 0; dayIndex < days.length; dayIndex++) {
    const open = dayStartMs(days[dayIndex]!, TIMELINE_FIRST_HOUR, timeZone);
    const close = dayStartMs(days[dayIndex]!, TIMELINE_LAST_HOUR, timeZone);
    if (ms >= open && ms <= close) return dayIndex * perDay + ((ms - open) / 3_600_000) * hourWidth;
  }
  return null;
}

/** Snap a pixel offset on the hour track to a start time. */
export function timeAtX(x: number, days: string[], hourWidth: number, timeZone: string): number {
  const perDay = TIMELINE_HOURS.length * hourWidth;
  if (!days.length) return 0;
  const dayIndex = Math.min(days.length - 1, Math.max(0, Math.floor(x / perDay)));
  const within = Math.min(perDay, Math.max(0, x - dayIndex * perDay));
  const minutes = Math.round(((within / hourWidth) * 60) / TIMELINE_SNAP_MIN) * TIMELINE_SNAP_MIN;
  return dayStartMs(days[dayIndex]!, TIMELINE_FIRST_HOUR, timeZone) + minutes * 60_000;
}

export function blockDurationMs(block: Pick<TimelineBlock, "kind" | "start" | "end">): number {
  if (block.start && block.end) return Math.max(15 * 60_000, Date.parse(block.end) - Date.parse(block.start));
  const hours = block.kind === "job" ? 4 : 1;
  return hours * 3_600_000;
}

export function dropTimes(block: Pick<TimelineBlock, "kind" | "start" | "end">, startMs: number): { startsAt: string; endsAt: string } {
  const startsAt = new Date(startMs).toISOString();
  const endsAt = new Date(startMs + blockDurationMs(block)).toISOString();
  return { startsAt, endsAt };
}

/** Keep the existing duration when a scheduled visit is moved (same rule as the form's movedTimes). */
export function dropTimesOnDay(item: Pick<DispatchItem, "kind" | "scheduledStart" | "scheduledEnd">, dateKey: string, hour: number, minute: number, timeZone: string) {
  return movedTimes(item, dateKey, hour, minute, timeZone);
}

export function blockColor(block: TimelineBlock, person: TimelinePerson, colorBy: TimelineColorBy): string {
  if (colorBy === "type") return TIMELINE_TYPE_COLORS[block.kind] ?? "#0057FF";
  if (colorBy === "status") return TIMELINE_STATUS_COLORS[block.status ?? ""] ?? "#64748b";
  if (person.id === TIMELINE_UNASSIGNED_ID) return TIMELINE_UNASSIGNED_COLOR;
  return person.color || colorForName(person.name);
}

export function timelinePeople(people: TimelinePerson[]): TimelinePerson[] {
  return [{ id: TIMELINE_UNASSIGNED_ID, name: "Unassigned", color: TIMELINE_UNASSIGNED_COLOR }, ...people];
}

export function belongsToRow(block: TimelineBlock, rowId: string, people: TimelinePerson[]): boolean {
  const known = new Set(people.map((person) => person.id));
  const everyone = block.assigneeUserIds?.length ? block.assigneeUserIds : block.assigneeUserId ? [block.assigneeUserId] : [];
  if (rowId === TIMELINE_UNASSIGNED_ID) return !everyone.some((id) => known.has(id));
  return everyone.includes(rowId);
}

export function timelineDayBounds(days: string[], timeZone: string): { day: string; open: number; close: number }[] {
  return days.map((day) => ({
    day,
    open: dayStartMs(day, TIMELINE_FIRST_HOUR, timeZone),
    close: dayStartMs(day, TIMELINE_LAST_HOUR, timeZone),
  }));
}

/** True when a visit overlaps any visible day's 6 AM–8 PM track. */
export function blockOverlapsTimelineDays(block: Pick<TimelineBlock, "start" | "end">, bounds: { open: number; close: number }[]): boolean {
  if (!block.start || bounds.length === 0) return false;
  const start = Date.parse(block.start);
  if (!Number.isFinite(start)) return false;
  const parsedEnd = block.end ? Date.parse(block.end) : start + 3_600_000;
  const end = Math.max(Number.isFinite(parsedEnd) ? parsedEnd : start + 3_600_000, start + 15 * 60_000);
  return start < bounds[bounds.length - 1]!.close && end > bounds[0]!.open;
}

export function layoutTimeline(blocks: TimelineBlock[], people: TimelinePerson[], days: string[], timeZone: string, hourWidth: number): { rows: TimelineRow[]; trackWidth: number } {
  const rowsPeople = timelinePeople(people);
  const perDay = TIMELINE_HOURS.length * hourWidth;
  const bounds = timelineDayBounds(days, timeZone);
  const openBlocks = blocks.filter((block) => block.start && !CLOSED.has(block.status ?? "") && blockOverlapsTimelineDays(block, bounds));
  const rows: TimelineRow[] = rowsPeople.map((person) => {
    const mine = openBlocks.filter((block) => belongsToRow(block, person.id, people));
    const segments: TimelineSegment[] = [];
    for (const block of mine) {
      const start = Date.parse(block.start as string);
      const end = Math.max(block.end ? Date.parse(block.end) : start + 3_600_000, start + 15 * 60_000);
      bounds.forEach((bound, dayIndex) => {
        const from = Math.max(start, bound.open);
        const to = Math.min(end, bound.close);
        if (to <= from) return;
        const x = dayIndex * perDay + ((from - bound.open) / 3_600_000) * hourWidth;
        const width = Math.max(8, ((to - from) / 3_600_000) * hourWidth);
        segments.push({ block, dayIndex, from, to, startsBefore: start < bound.open, endsAfter: end > bound.close, lane: 0, x, width });
      });
    }
    segments.sort((a, b) => a.from - b.from || b.to - a.to);
    const laneEnds: number[] = [];
    for (const segment of segments) {
      let lane = laneEnds.findIndex((value) => value <= segment.from);
      if (lane < 0) {
        lane = laneEnds.length;
        laneEnds.push(segment.to);
      } else {
        laneEnds[lane] = segment.to;
      }
      segment.lane = lane;
    }
    const lanes = Math.max(1, laneEnds.length);
    return { person, lanes, height: lanes * TIMELINE_LANE_HEIGHT, segments };
  });
  return { rows, trackWidth: days.length * perDay };
}

export function nowX(now: Date, days: string[], hourWidth: number, timeZone: string): number | null {
  return xForMs(now.getTime(), days, hourWidth, timeZone);
}

export function weekdayKey(dateKey: string): (typeof DAY_KEYS)[number] {
  const [year, month, day] = dateKey.split("-").map(Number) as [number, number, number];
  return DAY_KEYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]!;
}

/** True when this hour column is outside the company's open hours (or the day is closed). */
export function hourIsClosed(dateKey: string, hour: number, hours: TimelineHours | null | undefined): boolean {
  if (!hours) return false;
  const day = hours[weekdayKey(dateKey)];
  if (!day) return false;
  if (day.closed) return true;
  const open = Number(String(day.open ?? "07:00").split(":")[0]);
  const close = Number(String(day.close ?? "17:00").split(":")[0]);
  if (!Number.isFinite(open) || !Number.isFinite(close)) return false;
  return hour < open || hour >= close;
}

export function rowIdAtY(y: number, rows: TimelineRow[]): string | null {
  let top = 0;
  for (const row of rows) {
    if (y >= top && y < top + row.height) return row.person.id;
    top += row.height;
  }
  return rows.at(-1)?.person.id ?? null;
}

/** Build timeline blocks from the calendar payload (jobs, estimates, events). */
export function calendarToBlocks(input: {
  jobs: Array<{ id: string; number?: string; customerName?: string; title?: string; status?: string; scheduledStart: string | null; scheduledEnd: string | null; assigneeUserId: string | null; assigneeUserIds?: string[] }>;
  estimates: Array<{ id: string; number?: string; customerName?: string; status?: string; scheduledStart: string | null; scheduledEnd: string | null; assigneeUserId: string | null }>;
  events?: Array<{ id: string; name: string; assigneeUserId: string | null; startsAt: string; endsAt: string }>;
}): TimelineBlock[] {
  const jobs = input.jobs.map((job) => ({
    id: job.id,
    kind: "job" as const,
    name: job.customerName || job.title || job.number || "Job",
    number: job.number,
    assigneeUserId: job.assigneeUserId,
    assigneeUserIds: job.assigneeUserIds,
    start: job.scheduledStart,
    end: job.scheduledEnd,
    status: job.status,
  }));
  const estimates = input.estimates.map((estimate) => ({
    id: estimate.id,
    kind: "estimate" as const,
    name: estimate.customerName || estimate.number || "Estimate",
    number: estimate.number,
    assigneeUserId: estimate.assigneeUserId,
    start: estimate.scheduledStart,
    end: estimate.scheduledEnd,
    status: estimate.status,
  }));
  const events = (input.events ?? []).map((event) => ({
    id: event.id,
    kind: "event" as const,
    name: event.name,
    assigneeUserId: event.assigneeUserId,
    start: event.startsAt,
    end: event.endsAt,
  }));
  return [...jobs, ...estimates, ...events];
}

