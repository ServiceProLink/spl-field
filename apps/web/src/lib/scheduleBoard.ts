import { addDaysKey, dateKeyInZone, hourInZone } from "@serviceprolink/shared";

export type ScheduleView = "timeline" | "schedule" | "dispatch" | "day" | "workweek" | "week" | "month" | "list" | "threeday" | "scheduleweek";

export type ScheduleBlockLike = {
  id: string;
  kind?: string;
  start: string | null;
  end?: string | null;
  assigneeUserId: string | null;
  assigneeUserIds?: string[];
};

export type ScheduleIndex<T extends ScheduleBlockLike> = {
  byDay: Map<string, T[]>;
  unscheduled: T[];
  scheduled: T[];
};

/** Days the Previous/Next arrows move for each Schedule view. */
export function scheduleStepDays(view: ScheduleView, span: 1 | 3 | 7): number {
  if (view === "timeline") return span;
  if (view === "month") return 28;
  if (view === "week" || view === "workweek" || view === "scheduleweek") return 7;
  if (view === "threeday") return 3;
  return 1;
}

export function shiftScheduleDate(date: string, view: ScheduleView, span: 1 | 3 | 7, direction: -1 | 1): string {
  return addDaysKey(date, scheduleStepDays(view, span) * direction);
}

export function peopleOn(block: { assigneeUserId: string | null; assigneeUserIds?: string[] }): string[] {
  return block.assigneeUserIds?.length ? block.assigneeUserIds : block.assigneeUserId ? [block.assigneeUserId] : [];
}

export function hourOfIso(iso: string | null | undefined, timeZone: string): number | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return hourInZone(date, timeZone);
}

/** One pass over the calendar payload: unscheduled tray + visits keyed by company-local start day. */
export function indexScheduleBlocks<T extends ScheduleBlockLike>(blocks: T[], timeZone: string): ScheduleIndex<T> {
  const byDay = new Map<string, T[]>();
  const unscheduled: T[] = [];
  const scheduled: T[] = [];
  for (const block of blocks) {
    if (!block.start) {
      if (block.kind !== "event") unscheduled.push(block);
      continue;
    }
    const start = new Date(block.start);
    if (Number.isNaN(start.getTime())) continue;
    scheduled.push(block);
    const day = dateKeyInZone(start, timeZone);
    const list = byDay.get(day);
    if (list) list.push(block);
    else byDay.set(day, [block]);
  }
  return { byDay, unscheduled, scheduled };
}

export function blocksOnDay<T extends ScheduleBlockLike>(index: ScheduleIndex<T>, day: string): T[] {
  return index.byDay.get(day) ?? [];
}

export function blockOnColumn(block: ScheduleBlockLike, personId: string): boolean {
  if (personId === "unassigned") return peopleOn(block).length === 0;
  return peopleOn(block).includes(personId);
}

export function dayBlocksSorted<T extends ScheduleBlockLike>(index: ScheduleIndex<T>, day: string): T[] {
  return [...blocksOnDay(index, day)].sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
}

/** Jobs whose start/end overlap the visible timeline window, using epoch ms (no per-job Intl). */
export function blocksOverlappingRange<T extends ScheduleBlockLike>(blocks: T[], rangeOpen: number, rangeClose: number): T[] {
  const out: T[] = [];
  for (const block of blocks) {
    if (!block.start) continue;
    const start = Date.parse(block.start);
    if (!Number.isFinite(start)) continue;
    const parsedEnd = block.end ? Date.parse(block.end) : start + 3_600_000;
    const end = Math.max(Number.isFinite(parsedEnd) ? parsedEnd : start + 3_600_000, start + 15 * 60_000);
    if (start < rangeClose && end > rangeOpen) out.push(block);
  }
  return out;
}
