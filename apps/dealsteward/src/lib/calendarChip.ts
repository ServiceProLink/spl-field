export type CalendarChipKind = "event" | "deadline";

/** A drop on the chip's own day (or its own hour, in week view) is a click, not a move. */
export function calendarDropAction(
  kind: CalendarChipKind,
  deadlineDay: string,
  eventDay: string,
  eventHour: number,
  day: string,
  hour: number | null,
): "open" | "move" {
  const samePlace = kind === "deadline"
    ? day === deadlineDay
    : eventDay === day && (hour == null || eventHour === hour);
  return samePlace ? "open" : "move";
}
