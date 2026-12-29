"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { addDaysKey, dateKeyInZone, formatTimeInZone, timelineDayBounds, zonedParts, zonedTimeToUtc } from "@serviceprolink/shared";
import { blocksOverlappingRange } from "@/lib/scheduleBoard";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { colorForName, initials } from "@/lib/palette";
import { LightningBadge } from "@/components/lightning-badge";
import { statusForJob, useLightningBoard } from "@/lib/lightning";

// HCP-style dispatch timeline: one row per person, hours across, blocks placed by start/end time.
export type TimelineBlock = {
  id: string;
  kind: "job" | "estimate" | "event";
  href: string;
  name: string;
  number?: string;
  assigneeUserId: string | null;
  assigneeUserIds?: string[];
  start: string | null;
  end: string | null;
  city?: string | null;
  area?: string | null;
  status?: string;
  hold?: boolean;
  description?: string | null;
};
export type TimelinePerson = { id: string; name: string; color: string | null; role?: string };
type Hours = Record<string, { open: string; close: string; closed: boolean }>;
export type TimelineColorBy = "employee" | "type" | "status";

const FIRST_HOUR = 6; // 6 AM
const LAST_HOUR = 20; // 8 PM (exclusive end of the last column)
const HOURS = Array.from({ length: LAST_HOUR - FIRST_HOUR }, (_, index) => FIRST_HOUR + index);
const LANE = 46;
const SNAP_MIN = 15;
const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const TYPE_COLORS: Record<string, string> = { job: "#0057FF", estimate: "#7c3aed", event: "#64748b" };
const STATUS_COLORS: Record<string, string> = {
  scheduled: "#0057FF",
  needs_scheduling: "#f59e0b",
  unscheduled: "#f59e0b",
  "Pending confirmation": "#f59e0b",
  on_my_way: "#0891b2",
  in_progress: "#0891b2",
  started: "#0891b2",
  finished: "#16a34a",
  completed: "#16a34a",
  awaiting_approval: "#a855f7",
  customer_approved: "#16a34a",
  pro_approved: "#16a34a",
  declined: "#dc2626",
  lost: "#dc2626",
  canceled: "#94a3b8",
};

function hourLabel(hour: number) {
  const face = hour % 12 || 12;
  return `${face} ${hour >= 12 ? "PM" : "AM"}`;
}

function dayStart(dateKey: string, hour: number, tz: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return zonedTimeToUtc({ year, month, day, hour, minute: 0, second: 0 }, tz).getTime();
}

function weekdayOf(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function toHour(text: string) {
  const [h, m] = text.split(":").map(Number);
  return (h || 0) + (m || 0) / 60;
}

const shortDateFormatters = new Map<string, Intl.DateTimeFormat>();
function shortDate(value: Date, tz: string) {
  let fmt = shortDateFormatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: tz });
    shortDateFormatters.set(tz, fmt);
  }
  return fmt.format(value);
}

type Segment = { block: TimelineBlock; dayIndex: number; from: number; to: number; startsBefore: boolean; endsAfter: boolean; lane: number };

export function DispatchTimeline({
  people,
  blocks,
  days,
  tz,
  hours,
  colorBy,
  canEdit,
  hourWidth,
  onMove,
}: {
  people: TimelinePerson[];
  blocks: TimelineBlock[];
  days: string[];
  tz: string;
  hours: Hours | null;
  colorBy: TimelineColorBy;
  canEdit: boolean;
  hourWidth: number;
  onMove: (block: TimelineBlock, personId: string | null, startIso: string, endIso: string, fromPersonId?: string | null) => Promise<string>;
}) {
  const lightning = useLightningBoard();
  const scroller = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const [dragging, setDragging] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [slot, setSlot] = useState<{ personId: string | null; startIso: string; endIso: string; label: string; x: number; y: number } | null>(null);
  const [returnOpen, setReturnOpen] = useState(false);
  const rows: TimelinePerson[] = useMemo(() => [{ id: "unassigned", name: "Unassigned", color: "#94a3b8" }, ...people], [people]);
  const perDay = HOURS.length * hourWidth;
  const trackWidth = perDay * days.length;
  const today = dateKeyInZone(new Date(now), tz);
  const dayKey = days.join(",");
  const bounds = useMemo(() => timelineDayBounds(days, tz), [dayKey, tz]);
  const visibleBlocks = useMemo(() => {
    if (!bounds.length) return [];
    return blocksOverlappingRange(blocks, bounds[0]!.open, bounds[bounds.length - 1]!.close);
  }, [blocks, bounds]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Scroll so "now" (or the start of the work day) is in view when the range changes.
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const index = days.indexOf(today);
    const parts = zonedParts(new Date(), tz);
    // During the work day, open at "now". Otherwise open at the day's first visit (or 7 AM).
    let dayIndex = Math.max(index, 0);
    let hour = 7;
    if (index >= 0 && parts.hour >= 7 && parts.hour < 17) hour = Math.max(FIRST_HOUR, parts.hour - 1);
    else {
      const firstDay = index >= 0 ? today : days[0];
      const starts = visibleBlocks
        .filter((block) => block.start && dateKeyInZone(new Date(block.start), tz) === firstDay)
        .map((block) => zonedParts(new Date(block.start as string), tz).hour);
      if (starts.length) hour = Math.max(FIRST_HOUR, Math.min(...starts));
      dayIndex = Math.max(days.indexOf(firstDay), 0);
    }
    box.scrollLeft = Math.max(0, (dayIndex * HOURS.length + (hour - FIRST_HOUR)) * hourWidth - 8);
  }, [dayKey, hourWidth, visibleBlocks]);

  const segmentsByRow = useMemo(() => {
    const result = new Map<string, { segments: Segment[]; lanes: number }>();
    for (const row of rows) {
      const mine = visibleBlocks.filter((block) => block.start && (row.id === "unassigned" ? !peopleOn(block).some((id) => people.some((person) => person.id === id)) : peopleOn(block).includes(row.id)));
      const segments: Segment[] = [];
      for (const block of mine) {
        const start = new Date(block.start as string).getTime();
        const rawEnd = block.end ? new Date(block.end).getTime() : start + 3_600_000;
        const end = Math.max(rawEnd, start + 15 * 60_000);
        bounds.forEach((bound, dayIndex) => {
          const from = Math.max(start, bound.open);
          const to = Math.min(end, bound.close);
          if (to <= from) return;
          segments.push({ block, dayIndex, from, to, startsBefore: start < bound.open, endsAfter: end > bound.close, lane: 0 });
        });
      }
      segments.sort((a, b) => a.from - b.from || b.to - a.to);
      const laneEnds: number[] = [];
      for (const segment of segments) {
        let lane = laneEnds.findIndex((value) => value <= segment.from);
        if (lane < 0) { lane = laneEnds.length; laneEnds.push(segment.to); } else laneEnds[lane] = segment.to;
        segment.lane = lane;
      }
      result.set(row.id, { segments, lanes: Math.max(1, laneEnds.length) });
    }
    return result;
  }, [visibleBlocks, rows, people, bounds, tz]);

  function xFor(ms: number, dayIndex: number) {
    const open = bounds[dayIndex]?.open ?? dayStart(days[dayIndex]!, FIRST_HOUR, tz);
    return dayIndex * perDay + ((ms - open) / 3_600_000) * hourWidth;
  }

  function timeAt(x: number) {
    const dayIndex = Math.min(days.length - 1, Math.max(0, Math.floor(x / perDay)));
    const within = Math.min(perDay, Math.max(0, x - dayIndex * perDay));
    const minutes = Math.round(((within / hourWidth) * 60) / SNAP_MIN) * SNAP_MIN;
    return dayStart(days[dayIndex], FIRST_HOUR, tz) + minutes * 60_000;
  }

  function color(block: TimelineBlock, row: TimelinePerson) {
    if (colorBy === "type") return TYPE_COLORS[block.kind] ?? "#0057FF";
    if (colorBy === "status") return STATUS_COLORS[block.status ?? ""] ?? "#64748b";
    if (row.id === "unassigned") return "#94a3b8";
    return row.color || colorForName(row.name);
  }

  async function drop(rowId: string, x: number, data: string) {
    const [kind, itemId, fromRow] = data.split(":");
    const block = blocks.find((item) => item.kind === kind && item.id === itemId);
    if (!block || !block.start) return;
    const start = new Date(block.start).getTime();
    const duration = Math.max(15 * 60_000, (block.end ? new Date(block.end).getTime() : start + 3_600_000) - start);
    const next = timeAt(x);
    const personId = rowId === "unassigned" ? null : rowId;
    if (next === start && (fromRow ? fromRow === rowId : personId === block.assigneeUserId)) return;
    setBusy(true);
    setNotice("");
    try {
      const message = await onMove(block, personId, new Date(next).toISOString(), new Date(next + duration).toISOString(), fromRow && fromRow !== "unassigned" ? fromRow : null);
      setNotice(message);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "That move didn't save.");
    } finally {
      setBusy(false);
    }
  }

  const nowIndex = days.indexOf(today);
  const nowX = nowIndex >= 0 && now >= dayStart(today, FIRST_HOUR, tz) && now <= dayStart(today, LAST_HOUR, tz) ? xFor(now, nowIndex) : null;

  return (
    <div data-testid="dispatch-timeline" className="[--tl-name:118px] md:[--tl-name:176px]">
      {notice ? <p className="mb-2 rounded border border-line bg-white px-3 py-2 text-[12px]" role="status">{notice} <button type="button" className="ml-2 text-accent" onClick={() => setNotice("")}>Dismiss</button></p> : null}
      <div className="mb-2 flex flex-wrap items-center gap-3 text-[11px] text-muted">
        <span className="inline-flex items-center gap-1"><KindIcon kind="estimate" className="text-ink" /> Estimate</span>
        <span className="inline-flex items-center gap-1"><KindIcon kind="job" className="text-ink" /> Job</span>
        <span className="inline-flex items-center gap-1"><KindIcon kind="event" className="text-ink" /> Event</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block h-3 w-4 rounded-sm bg-[#eef1f6]" /> Outside business hours</span>
        {canEdit ? <span className="hidden md:inline">Drag a block to move it or hand it to someone else. Click an empty spot to add an estimate or job.</span> : null}
        {busy ? <span>Saving…</span> : null}
      </div>
      <div ref={scroller} className="relative max-h-[70vh] overflow-auto rounded-lg border border-line bg-white" onScroll={() => setSlot(null)}>
        <div className="relative" style={{ width: `calc(var(--tl-name) + ${trackWidth}px)` }}>
          {/* Header: day badges + hour labels */}
          <div className="sticky top-0 z-30 flex border-b border-line bg-white">
            <div className="sticky left-0 z-40 flex shrink-0 items-end border-r border-line bg-white px-2 pb-1 text-[10px] font-semibold uppercase text-muted" style={{ width: "var(--tl-name)" }}>Team</div>
            {days.map((day) => {
              const [, , dd] = day.split("-").map(Number);
              const isToday = day === today;
              return (
                <div key={day} data-day={day} className="shrink-0 border-r border-line" style={{ width: perDay }}>
                  <div className="flex items-center gap-1 px-2 pt-1 text-[11px]">
                    <span className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-[11px] font-semibold ${isToday ? "bg-accent text-white" : "bg-tint text-ink"}`}>{dd}</span>
                    <span className="font-medium">{DAY_KEYS[weekdayOf(day)].replace(/^./, (c) => c.toUpperCase())}</span>
                  </div>
                  <div className="flex">
                    {HOURS.map((hour) => (
                      <div key={hour} className="shrink-0 border-l border-line/60 px-1 pb-1 text-[10px] text-muted first:border-l-0" style={{ width: hourWidth }}>{hourLabel(hour)}</div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          {/* Rows */}
          {rows.map((row) => {
            const info = segmentsByRow.get(row.id) ?? { segments: [], lanes: 1 };
            const height = info.lanes * LANE + 6;
            return (
              <div key={row.id} className="flex border-b border-line" data-row={row.id}>
                <div className="sticky left-0 z-20 flex shrink-0 items-start gap-2 border-r border-line bg-white px-2 py-2" style={{ width: "var(--tl-name)" }}>
                  <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold text-white" style={{ background: row.id === "unassigned" ? "#94a3b8" : row.color || colorForName(row.name) }}>{row.id === "unassigned" ? "?" : initials(row.name)}</span>
                  <span className="min-w-0">
                    <span className="block truncate text-[12px] font-medium">{row.name}</span>
                    <span className="block text-[10px] text-muted">{info.segments.length ? `${new Set(info.segments.map((segment) => segment.block.id)).size} on the board` : "Open"}</span>
                  </span>
                </div>
                <div
                  className={`relative shrink-0 ${dragging ? "bg-tint/30" : ""}`}
                  style={{ width: trackWidth, height }}
                  onDragOver={(event) => { if (canEdit) event.preventDefault(); }}
                  onDrop={(event) => {
                    if (!canEdit) return;
                    event.preventDefault();
                    const rect = event.currentTarget.getBoundingClientRect();
                    void drop(row.id, event.clientX - rect.left - Number(event.dataTransfer.getData("application/x-offset") || 0), event.dataTransfer.getData("text/plain"));
                    setDragging(null);
                  }}
                  onClick={(event) => {
                    if (!canEdit || event.target !== event.currentTarget) return;
                    const rect = event.currentTarget.getBoundingClientRect();
                    const x = event.clientX - rect.left;
                    const dayIndex = Math.min(days.length - 1, Math.max(0, Math.floor(x / perDay)));
                    const halfHours = Math.floor(((x - dayIndex * perDay) / hourWidth) * 2);
                    const hourMs = dayStart(days[dayIndex], FIRST_HOUR, tz) + halfHours * 1_800_000;
                    const startIso = new Date(hourMs).toISOString();
                    const endIso = new Date(hourMs + 3_600_000).toISOString();
                    setSlot({ personId: row.id === "unassigned" ? null : row.id, startIso, endIso, label: `${formatTimeInZone(new Date(hourMs), tz)} · ${row.name}`, x: event.clientX, y: event.clientY });
                  }}
                >
                  {/* Hour grid + shading for non-working hours */}
                  {days.map((day, dayIndex) => {
                    const rule = hours?.[DAY_KEYS[weekdayOf(day)]];
                    const open = rule && !rule.closed ? toHour(rule.open) : null;
                    const close = rule && !rule.closed ? toHour(rule.close) : null;
                    return HOURS.map((hour) => {
                      const off = open === null || close === null || hour < Math.floor(open) || hour >= Math.ceil(close);
                      return <div key={`${day}-${hour}`} className={`pointer-events-none absolute top-0 h-full border-l ${hour === FIRST_HOUR ? "border-line" : "border-line/50"} ${off ? "bg-[#eef1f6]" : ""}`} style={{ left: dayIndex * perDay + (hour - FIRST_HOUR) * hourWidth, width: hourWidth }} />;
                    });
                  })}
                  {nowX !== null ? <div className="pointer-events-none absolute top-0 z-10 h-full w-0.5 bg-red-500" style={{ left: nowX }} /> : null}
                  {info.segments.map((segment) => {
                    const left = xFor(segment.from, segment.dayIndex);
                    const width = Math.max(28, xFor(segment.to, segment.dayIndex) - left - 3);
                    const bg = color(segment.block, row);
                    const startDate = new Date(segment.block.start as string);
                    const endDate = segment.block.end ? new Date(segment.block.end) : null;
                    const multiDay = endDate !== null && dateKeyInZone(startDate, tz) !== dateKeyInZone(endDate, tz);
                    const startText = `${multiDay ? `${shortDate(startDate, tz)} ` : ""}${formatTimeInZone(startDate, tz)}`;
                    const endText = endDate ? `${multiDay ? `${shortDate(endDate, tz)} ` : ""}${formatTimeInZone(endDate, tz)}` : "";
                    const assignee = people.find((person) => person.id === row.id) ?? people.find((person) => person.id === segment.block.assigneeUserId);
                    const label = `${segment.block.kind === "estimate" ? "Estimate" : segment.block.kind === "job" ? "Job" : "Event"} · ${segment.block.name}${segment.block.number ? ` · ${segment.block.number}` : ""}${segment.block.kind === "job" && segment.block.description ? ` · ${segment.block.description}` : ""} · ${startText}${endText ? ` – ${endText}` : ""}${segment.block.city ? ` · ${segment.block.city}` : ""}${segment.block.hold ? " · Pending confirmation" : ""}`;
                    return (
                      <Link
                        key={`${segment.block.kind}-${segment.block.id}-${segment.dayIndex}`}
                        href={segment.block.href}
                        title={label}
                        aria-label={label}
                        draggable={canEdit}
                        onDragStart={(event) => {
                          const rect = event.currentTarget.getBoundingClientRect();
                          const startX = xFor(new Date(segment.block.start as string).getTime(), segment.dayIndex);
                          event.dataTransfer.setData("text/plain", `${segment.block.kind}:${segment.block.id}:${row.id}`);
                          event.dataTransfer.setData("application/x-offset", String(Math.round(event.clientX - rect.left + (left - startX))));
                          event.dataTransfer.effectAllowed = "move";
                          setDragging(segment.block.id);
                        }}
                        onDragEnd={() => setDragging(null)}
                        className={`absolute z-[15] flex items-start gap-1 overflow-hidden border px-1.5 py-1 text-[11px] leading-tight text-white shadow-sm hover:brightness-110 ${segment.startsBefore ? "rounded-l-none" : "rounded-l-md"} ${segment.endsAfter ? "rounded-r-none" : "rounded-r-md"} ${segment.block.hold ? "border-dashed border-white/80" : "border-transparent"} ${dragging === segment.block.id ? "opacity-60" : ""}`}
                        style={{ left: left + 1, width, top: segment.lane * LANE + 3, height: LANE - 4, background: bg }}
                      >
                        <KindIcon kind={segment.block.kind} className="mt-[1px] shrink-0" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-semibold">{segment.startsBefore ? "← " : ""}{segment.block.name}</span>
                          <span className="block truncate text-[10px] opacity-90">{startText}{endText ? `–${endText}` : ""}{segment.block.city ? ` · ${segment.block.city}` : ""}</span>
                          {segment.block.kind === "job" ? <LightningBadge status={statusForJob(lightning, segment.block.id)} compact /> : null}
                        </span>
                        {assignee && width > 110 ? <span className="shrink-0 rounded-full bg-white/25 px-1 text-[9px] font-semibold">{initials(assignee.name)}</span> : null}
                      </Link>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {slot ? (
        <div className="fixed z-50 w-48 rounded-lg border border-line bg-white p-1 text-[12px] shadow-lg" style={{ left: Math.max(8, Math.min(slot.x, (typeof window !== "undefined" ? window.innerWidth : 1200) - 200)), top: Math.max(8, Math.min(slot.y, (typeof window !== "undefined" ? window.innerHeight : 800) - 140)) }}>
          <p className="px-2 py-1 text-[10px] text-muted">{slot.label}</p>
          <Link className="block rounded px-2 py-1.5 hover:bg-tint" href={`/estimates/new?${new URLSearchParams({ start: slot.startIso, end: slot.endIso, ...(slot.personId ? { assignee: slot.personId } : {}) }).toString()}`}>New estimate here</Link>
          <Link className="block rounded px-2 py-1.5 hover:bg-tint" href={`/jobs/new?${new URLSearchParams({ start: slot.startIso, end: slot.endIso, ...(slot.personId ? { assignee: slot.personId } : {}) }).toString()}`}>New job here</Link>
          <button className="block w-full rounded px-2 py-1.5 text-left font-semibold hover:bg-tint" type="button" onClick={() => setReturnOpen(true)}>Return visit or fix</button>
          <button className="block w-full px-2 py-1 text-left text-[11px] text-muted" type="button" onClick={() => setSlot(null)}>Close</button>
        </div>
      ) : null}
      {returnOpen && slot ? <TimelineReturnVisit slot={slot} onClose={() => setReturnOpen(false)} onBooked={() => { setReturnOpen(false); setSlot(null); }} /> : null}
    </div>
  );
}

function TimelineReturnVisit({ slot, onClose, onBooked }: { slot: { personId: string | null; startIso: string; endIso: string; label: string }; onClose: () => void; onBooked: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [customers, setCustomers] = useState<{ id: string; firstName: string; lastName: string; address1: string | null; city: string | null; state: string | null; postalCode: string | null }[]>([]);
  const [picked, setPicked] = useState("");
  const [kind, setKind] = useState<"job" | "estimate">("job");
  const [purpose, setPurpose] = useState<"return" | "fix">("return");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void api<{ customers: typeof customers }>(`/customers?q=${encodeURIComponent(query)}`).then((data) => setCustomers(data.customers.slice(0, 8))).catch(() => setCustomers([]));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [query]);
  async function book() {
    const customer = customers.find((item) => item.id === picked);
    if (!customer) { setError("Type a name and pick the customer."); return; }
    setBusy(true);
    const title = purpose === "fix" ? "Fix" : "Return visit";
    try {
      if (kind === "job") {
        const result = await api<{ job: { id: string } }>("/jobs", { method: "POST", body: JSON.stringify({ customerId: customer.id, title: `${title} · ${customer.firstName} ${customer.lastName}`, workType: purpose === "fix" ? "repair" : "install", scheduledStart: slot.startIso, scheduledEnd: slot.endIso, assigneeUserId: slot.personId, address1: customer.address1, city: customer.city, state: customer.state, postalCode: customer.postalCode }) });
        onBooked();
        router.push(`/jobs/${result.job.id}`);
      } else {
        const result = await api<{ estimate: { id: string } }>("/estimates", { method: "POST", body: JSON.stringify({ customerId: customer.id, firstName: customer.firstName, lastName: customer.lastName, summary: title, scheduledStart: slot.startIso, scheduledEnd: slot.endIso, assigneeUserId: slot.personId }) });
        onBooked();
        router.push(`/estimates/${result.estimate.id}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "That booking didn't save.");
      setBusy(false);
    }
  }
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/30 p-4" role="dialog" aria-modal="true" aria-labelledby="timeline-return-title">
      <div className="w-full max-w-md rounded-lg bg-white p-4 text-ink shadow-xl">
        <h2 id="timeline-return-title" className="text-lg font-medium">Book a return visit or fix</h2>
        <p className="mt-1 text-[12px] text-muted">{slot.label}. The customer is not texted.</p>
        <label className="mt-3 block text-[12px]">Customer name
          <input className="mt-1 h-8 w-full rounded-full border border-line px-3" value={query} onChange={(event) => { setQuery(event.target.value); setPicked(""); }} placeholder="Search existing customers" />
        </label>
        <ul className="mt-2 max-h-40 overflow-auto rounded border border-line">
          {customers.map((customer) => (
            <li key={customer.id}>
              <button type="button" className={`block w-full px-3 py-1.5 text-left text-[12px] ${picked === customer.id ? "bg-tint font-semibold" : "hover:bg-paper"}`} onClick={() => setPicked(customer.id)}>
                {customer.firstName} {customer.lastName}
                <span className="block text-[10px] text-muted">{[customer.address1, customer.city].filter(Boolean).join(", ") || "No address on file"}</span>
              </button>
            </li>
          ))}
          {customers.length === 0 ? <li className="px-3 py-2 text-[12px] text-muted">No matching customers.</li> : null}
        </ul>
        <div className="mt-3 flex flex-wrap gap-3 text-[12px]">
          <label><input type="radio" name="tl-kind" checked={kind === "job"} onChange={() => setKind("job")} /> Job</label>
          <label><input type="radio" name="tl-kind" checked={kind === "estimate"} onChange={() => setKind("estimate")} /> Estimate</label>
          <label><input type="radio" name="tl-purpose" checked={purpose === "return"} onChange={() => setPurpose("return")} /> Return visit</label>
          <label><input type="radio" name="tl-purpose" checked={purpose === "fix"} onChange={() => setPurpose("fix")} /> Fix</label>
        </div>
        {error ? <p className="mt-2 text-[12px] text-attention" role="alert">{error}</p> : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={busy} onClick={() => void book()}>{busy ? "Booking…" : "Book this time"}</Button>
        </div>
      </div>
    </div>
  );
}

function KindIcon({ kind, className = "" }: { kind: TimelineBlock["kind"]; className?: string }) {
  if (kind === "estimate") {
    // clipboard with lines
    return (
      <svg className={className} width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="2.5" width="10" height="12" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M6 2.5h4v2H6z M5.5 8h5 M5.5 11h3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
    );
  }
  if (kind === "job") {
    // wrench
    return (
      <svg className={className} width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2a3.5 3.5 0 0 0-3.3 4.6L2.5 11.3a1.4 1.4 0 0 0 2 2l4.7-4.7A3.5 3.5 0 0 0 14 5.5l-2 2-2-.5-.5-2 2-2a3.5 3.5 0 0 0-1-.9z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>
    );
  }
  return (
    <svg className={className} width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="3.5" width="11" height="10" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M2.5 6.5h11 M5.5 2v3 M10.5 2v3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
  );
}

export function timelineDays(date: string, span: number) {
  if (span === 7) {
    const start = addDaysKey(date, -weekdayOf(date));
    return Array.from({ length: 7 }, (_, index) => addDaysKey(start, index));
  }
  return Array.from({ length: span }, (_, index) => addDaysKey(date, index));
}

/** Everyone on a block (a job with several people shows once in each person's row). */
function peopleOn(block: { assigneeUserId: string | null; assigneeUserIds?: string[] }): string[] {
  return block.assigneeUserIds?.length ? block.assigneeUserIds : block.assigneeUserId ? [block.assigneeUserId] : [];
}
