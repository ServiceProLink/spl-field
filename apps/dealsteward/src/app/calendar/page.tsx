"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { DealDrawer } from "@/components/DealDrawer";
import { PageHeader } from "@/components/ui";
import { API_URL, api, getToken } from "@/lib/api";
import { CalendarSubscribe } from "@/components/CalendarSubscribe";
import { BookTime } from "@/components/BookTime";
import { calendarDropAction } from "@/lib/calendarChip";
import { displayAddress, formatDay, formatWhen, titleCase } from "@/lib/format";

type Item = {
  kind: "event" | "deadline";
  id: string;
  title: string;
  startAt: string;
  endAt?: string;
  eventType: string;
  dealId?: string | null;
  status?: string;
  allDay?: boolean;
  vendor?: { company: string; contactName: string; phone: string | null; email: string | null; categoryLabel: string } | null;
  agentName?: string | null;
  bookedByName?: string | null;
};

/** "Maya Chen's calendar" or "Booked by Taylor Brooks" for brokerage-side bookings. */
function whose(item: Item): string {
  if (item.agentName) return `On ${item.agentName}'s calendar`;
  if (item.bookedByName) return `Booked by ${item.bookedByName}`;
  return "";
}

type DealOption = { id: string; propertyAddress: string };
type AddDraft = { day: string; hour: number | null; kind: "showing" | "task" | "event" | "deadline"; title: string; time: string; dealId: string; deadlineType: string };
type PendingMove = { item: Item; day: string; hour: number | null };
type UndoMove = { item: Item; startAt: string; endAt?: string; label: string };

const COLORS: Record<string, string> = {
  showing: "bg-[#e6f4f1] text-[#0c5c52]",
  open_house: "bg-[#f8f1e3] text-[#7a5410]",
  inspection: "bg-[#fdecec] text-coral",
  appraisal: "bg-[#eef1f4] text-ink",
  walkthrough: "bg-[#e7eef8] text-[#1c4b86]",
  closing: "bg-[#e6f6ee] text-[#0d6b3c]",
  client_meeting: "bg-[#f3eef8] text-[#5a3d84]",
  task: "bg-[#eef1f4] text-[#3c4654]",
  escrow: "bg-[#f8f1e3] text-[#7a5410]",
  financing: "bg-[#e7eef8] text-[#1c4b86]",
  title: "bg-[#eef1f4] text-[#3c4654]",
  other: "bg-[#f1f2f4] text-muted",
};

const HOURS = Array.from({ length: 11 }, (_, index) => index + 8);
const DEADLINE_TYPES = ["escrow", "inspection", "financing", "appraisal", "title", "closing"];

function dayKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function localDay(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso.slice(0, 10) : dayKey(date);
}

function clock(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function atDay(day: string, hour: number, minute: number) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date, hour, minute, 0, 0);
}

export default function CalendarPage() {
  const router = useRouter();
  const [cursor, setCursor] = useState(() => new Date());
  const [view, setView] = useState<"month" | "week" | "agenda">("month");
  const [items, setItems] = useState<Item[]>([]);
  const [type, setType] = useState("");
  const [error, setError] = useState("");
  const [title, setTitle] = useState("");
  const [eventType, setEventType] = useState("showing");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [selected, setSelected] = useState<{ dealId: string | null; title: string } | null>(null);
  const [over, setOver] = useState("");
  const [draggingId, setDraggingId] = useState("");
  const [pending, setPending] = useState<PendingMove | null>(null);
  const [undo, setUndo] = useState<UndoMove | null>(null);
  const [add, setAdd] = useState<AddDraft | null>(null);
  const [deals, setDeals] = useState<DealOption[]>([]);
  const dragItem = useRef<Item | null>(null);
  const suppressClick = useRef(false);

  const range = useMemo(() => {
    const startDate = view === "month" ? new Date(cursor.getFullYear(), cursor.getMonth(), 1) : new Date(cursor);
    if (view !== "month") startDate.setDate(cursor.getDate() - cursor.getDay());
    if (view === "month") startDate.setDate(1 - startDate.getDay());
    const endDate = new Date(startDate);
    endDate.setDate(startDate.getDate() + (view === "month" ? 42 : 7));
    return { from: dayKey(startDate), to: dayKey(endDate), startDate };
  }, [cursor, view]);

  function load() {
    const query = new URLSearchParams({ from: `${range.from}T00:00:00.000Z`, to: `${range.to}T23:59:59.000Z` });
    if (type) query.set("eventType", type);
    return api<{ items: Item[] }>(`/dealsteward/calendar?${query}`).then((data) => setItems(data.items));
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load().catch((err: Error) => setError(err.message));
  }, [range.from, range.to, router, type]);

  const days = Array.from({ length: view === "week" ? 7 : 42 }, (_, index) => {
    const date = new Date(range.startDate);
    date.setDate(range.startDate.getDate() + index);
    return date;
  });

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    try {
      await api("/dealsteward/calendar/events", { method: "POST", body: JSON.stringify({ title, eventType, startAt: start, endAt: end, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }) });
      setTitle("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the appointment.");
    }
  }

  async function downloadIcs() {
    const query = new URLSearchParams({ from: `${range.from}T00:00:00.000Z`, to: `${range.to}T00:00:00.000Z` });
    const response = await fetch(`${API_URL}/dealsteward/calendar/export.ics?${query}`, { headers: { authorization: `Bearer ${getToken()}` } });
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "dealsteward.ics";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  function openItem(item: Item) {
    setSelected({ dealId: item.dealId ?? null, title: item.title });
  }

  function dropAction(item: Item, day: string, hour: number | null) {
    return calendarDropAction(item.kind, item.startAt.slice(0, 10), localDay(item.startAt), new Date(item.startAt).getHours(), day, hour);
  }

  function openAdd(day: string, hour: number | null) {
    if (suppressClick.current) return;
    setAdd({
      day,
      hour,
      kind: "showing",
      title: "",
      time: hour == null ? "" : `${pad(hour)}:00`,
      dealId: "",
      deadlineType: "inspection",
    });
    if (deals.length === 0) {
      api<{ deals: DealOption[] }>("/dealsteward/deals").then((data) => setDeals(data.deals)).catch(() => setDeals([]));
    }
  }

  function replaceItem(next: Item) {
    setItems((rows) => rows.some((row) => row.kind === next.kind && row.id === next.id) ? rows.map((row) => row.kind === next.kind && row.id === next.id ? next : row) : [...rows, next].sort((a, b) => a.startAt.localeCompare(b.startAt)));
  }

  async function saveMove(item: Item, day: string, hour: number | null) {
    const previous = { startAt: item.startAt, endAt: item.endAt, label: formatDay(localDay(item.startAt)) };
    if (item.kind === "deadline") {
      const saved = await api<{ deadline: Item }>(`/dealsteward/calendar/deadlines/${item.id}`, { method: "PATCH", body: JSON.stringify({ dueDate: day }) });
      replaceItem(saved.deadline);
    } else {
      const startDate = new Date(item.startAt);
      const endDate = new Date(item.endAt || item.startAt);
      const duration = Math.max(endDate.getTime() - startDate.getTime(), 60 * 60 * 1000);
      const nextStart = atDay(day, hour ?? startDate.getHours(), hour == null ? startDate.getMinutes() : 0);
      const nextEnd = new Date(nextStart.getTime() + duration);
      const saved = await api<{ event: Item }>(`/dealsteward/calendar/events/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({ startAt: nextStart.toISOString(), endAt: nextEnd.toISOString() }),
      });
      replaceItem({ ...saved.event, kind: "event", allDay: false });
    }
    setUndo({ item, startAt: previous.startAt, endAt: previous.endAt, label: previous.label });
  }

  function askMove(item: Item, day: string, hour: number | null) {
    if (dropAction(item, day, hour) === "open") return;
    if (item.kind === "deadline") {
      setPending({ item, day, hour: null });
      return;
    }
    const startDate = new Date(item.startAt);
    const endDate = new Date(item.endAt || item.startAt);
    const duration = Math.max(endDate.getTime() - startDate.getTime(), 60 * 60 * 1000);
    const nextStart = atDay(day, hour ?? startDate.getHours(), hour == null ? startDate.getMinutes() : 0);
    const nextEnd = new Date(nextStart.getTime() + duration);
    replaceItem({ ...item, startAt: nextStart.toISOString(), endAt: nextEnd.toISOString() });
    saveMove(item, day, hour).catch((err: Error) => {
      setError(err.message);
      replaceItem(item);
      setUndo(null);
    });
  }

  async function confirmMove() {
    if (!pending) return;
    const move = pending;
    setPending(null);
    try {
      await saveMove(move.item, move.day, null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not move that deadline.");
    }
  }

  async function undoMove() {
    if (!undo) return;
    const current = undo;
    setUndo(null);
    try {
      if (current.item.kind === "deadline") {
        const saved = await api<{ deadline: Item }>(`/dealsteward/calendar/deadlines/${current.item.id}`, { method: "PATCH", body: JSON.stringify({ dueDate: current.startAt.slice(0, 10) }) });
        replaceItem(saved.deadline);
      } else {
        const saved = await api<{ event: Item }>(`/dealsteward/calendar/events/${current.item.id}`, {
          method: "PATCH",
          body: JSON.stringify({ startAt: current.startAt, endAt: current.endAt }),
        });
        replaceItem({ ...saved.event, kind: "event", allDay: false });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not undo that move.");
    }
  }

  async function saveAdd(event: React.FormEvent) {
    event.preventDefault();
    if (!add) return;
    setError("");
    try {
      if (add.kind === "deadline") {
        const saved = await api<{ deadline: Item }>("/dealsteward/calendar/deadlines", {
          method: "POST",
          body: JSON.stringify({ dealId: add.dealId, type: add.deadlineType, dueDate: add.day }),
        });
        replaceItem(saved.deadline);
      } else {
        const when = atDay(add.day, add.time ? Number(add.time.slice(0, 2)) : 9, add.time ? Number(add.time.slice(3, 5)) : 0);
        const saved = await api<{ event: { id: string; title: string; startAt: string; endAt: string; eventType: string; dealId?: string | null; status?: string } }>("/dealsteward/calendar/events", {
          method: "POST",
          body: JSON.stringify({
            title: add.title.trim(),
            eventType: add.kind === "event" ? "other" : add.kind,
            startAt: when.toISOString(),
            endAt: new Date(when.getTime() + 60 * 60 * 1000).toISOString(),
            dealId: add.dealId || undefined,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }),
        });
        replaceItem({ ...saved.event, kind: "event", allDay: false });
      }
      setAdd(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add that.");
    }
  }

  function onDrop(day: string, hour: number | null) {
    const item = dragItem.current;
    setOver("");
    setDraggingId("");
    suppressClick.current = true;
    window.setTimeout(() => { suppressClick.current = false; }, 0);
    if (!item) return;
    if (dropAction(item, day, item.kind === "deadline" ? null : hour) === "open") {
      openItem(item);
      return;
    }
    askMove(item, day, item.kind === "deadline" ? null : hour);
  }

  function chip(item: Item) {
    const timed = item.kind === "event";
    const when = timed ? clock(item.startAt) : "";
    const label = when ? `${when} ${item.title}` : item.title;
    const vendor = item.vendor;
    return (
      <div key={`${item.kind}-${item.id}`} className="mt-1">
        <button
          type="button"
          draggable
          data-cal-item
          data-testid={`cal-item-${item.kind}-${item.id}`}
          title={label}
          className={`block w-full cursor-grab truncate rounded px-1 text-left text-xs ${COLORS[item.eventType] ?? "bg-line"} ${draggingId === `${item.kind}-${item.id}` ? "opacity-40" : ""}`}
          onClick={(event) => { event.stopPropagation(); if (!suppressClick.current) openItem(item); }}
          onDragStart={(event) => {
            dragItem.current = item;
            setDraggingId(`${item.kind}-${item.id}`);
            event.dataTransfer.setData("text/plain", `${item.kind}:${item.id}`);
            event.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => { setOver(""); setDraggingId(""); dragItem.current = null; }}
        >
          {label}
        </button>
        {vendor ? (
          <p data-testid={`cal-vendor-${item.id}`} className="mt-0.5 px-1 text-[10px] leading-snug text-ink" onClick={(event) => event.stopPropagation()}>
            {vendor.categoryLabel}: {vendor.company}
            {vendor.phone ? <> · <a className="text-teal" href={`tel:${vendor.phone}`}>Call</a> · <a className="text-teal" href={`sms:${vendor.phone}`}>Text</a></> : null}
            {vendor.email ? <> · <a className="text-teal" href={`mailto:${vendor.email}`}>Email</a></> : null}
          </p>
        ) : null}
      </div>
    );
  }

  function cellProps(day: string, hour: number | null) {
    const dropId = hour == null ? day : `${day}-${hour}`;
    return {
      "data-testid": hour == null ? `cal-day-${day}` : `cal-slot-${day}-${hour}`,
      onDragOver: (event: React.DragEvent) => {
        event.preventDefault();
        const item = dragItem.current;
        if (item && dropAction(item, day, hour) === "open") return;
        setOver(dropId);
      },
      onDrop: (event: React.DragEvent) => { event.preventDefault(); onDrop(day, hour); },
      onClick: () => openAdd(day, hour),
      className: over === dropId ? "bg-sand ring-2 ring-inset ring-teal" : "",
    };
  }

  const monthCells = days.map((date) => {
    const key = dayKey(date);
    const dayItems = items.filter((item) => (item.kind === "deadline" ? item.startAt.slice(0, 10) : localDay(item.startAt)) === key);
    const inMonth = date.getMonth() === cursor.getMonth();
    const props = cellProps(key, null);
    return (
      <section key={key} {...props} className={`min-h-16 rounded-lg border border-line bg-panel p-1 sm:min-h-28 sm:p-2 ${inMonth ? "" : "opacity-40"} ${props.className}`}>
        <p className="text-[11px] font-medium text-muted">{date.getDate()}</p>
        {dayItems.map(chip)}
      </section>
    );
  });

  return (
    <div data-testid="calendar-screen">
      <div className="sticky top-0 z-[15] mb-4 flex flex-wrap items-end justify-between gap-3 border-b border-line bg-paper pb-2 pt-5 md:pt-6">
        <PageHeader title="Calendar" detail={`${cursor.toLocaleString(undefined, { month: "long", year: "numeric" })}. Showings, tasks, and contingency dates.`} />
        <div className="mb-5 flex flex-wrap gap-1.5 text-[13px]">
          {(["month", "week", "agenda"] as const).map((item) => (
            <button key={item} className={`rounded-lg px-2.5 py-1 font-medium capitalize ${view === item ? "bg-ink text-white" : "bg-panel text-muted"}`} onClick={() => setView(item)}>{item}</button>
          ))}
          <button className="rounded-lg bg-panel px-2.5 py-1 font-medium text-muted" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + (view === "month" ? -1 : 0), cursor.getDate() - (view === "month" ? 0 : 7)))}>Back</button>
          <button className="rounded-lg bg-panel px-2.5 py-1 font-medium text-muted" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + (view === "month" ? 1 : 0), cursor.getDate() + (view === "month" ? 0 : 7)))}>Next</button>
          <button className="rounded-lg bg-teal px-2.5 py-1 font-semibold text-white" onClick={downloadIcs}>Download .ics</button>
        </div>
      </div>
      <CalendarSubscribe />
      <BookTime onBooked={() => void load().catch(() => undefined)} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      {undo ? (
        <p className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-line bg-panel px-3 py-2 text-sm" data-testid="cal-undo">
          <span>Moved {undo.item.title} from {undo.label}.</span>
          <button type="button" className="rounded-full bg-ink px-3 py-1 text-xs font-semibold text-white" onClick={() => void undoMove()}>Undo</button>
        </p>
      ) : null}
      <details className="mb-4 rounded-xl border border-line bg-white p-3">
        <summary className="cursor-pointer text-sm font-semibold">Add to the calendar</summary>
        <form onSubmit={create} className="mt-3 grid gap-2 sm:grid-cols-5">
        <input className="rounded-lg border border-line px-3 py-2" placeholder="Title" value={title} onChange={(event) => setTitle(event.target.value)} required />
        <select className="rounded-lg border border-line px-3 py-2" value={eventType} onChange={(event) => setEventType(event.target.value)}>
          {["showing", "open_house", "inspection", "appraisal", "walkthrough", "closing", "client_meeting", "task", "other"].map((item) => <option key={item} value={item}>{item.replaceAll("_", " ")}</option>)}
        </select>
        <input className="rounded-lg border border-line px-3 py-2" type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} required />
        <input className="rounded-lg border border-line px-3 py-2" type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} required />
        <button className="rounded-full bg-teal px-4 py-2 text-panel">Add</button>
        </form>
      </details>
      <label className="mb-3 block text-sm">Filter
        <select className="ml-2 rounded-lg border border-line bg-panel px-2 py-1" value={type} onChange={(event) => setType(event.target.value)}>
          <option value="">All</option>
          {["showing", "open_house", "inspection", "appraisal", "walkthrough", "closing", "escrow", "financing", "title", "task"].map((item) => <option key={item} value={item}>{item.replaceAll("_", " ")}</option>)}
        </select>
      </label>
      {view === "agenda" ? (
        <ul className="space-y-2">
          {items.map((item) => (
            <li key={`${item.kind}-${item.id}`}>
              <button type="button" title={item.title} className="flex w-full items-center justify-between rounded-xl border border-line bg-panel px-3 py-2 text-left text-sm" onClick={() => openItem(item)}>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${COLORS[item.eventType] ?? "bg-line"}`}>{titleCase(item.eventType)}</span>
                <span className="flex-1 truncate px-3">{item.title}{whose(item) ? <span className="ml-2 text-[11px] text-muted">{whose(item)}</span> : null}</span>
                <span className="text-muted">{item.kind === "deadline" ? formatDay(item.startAt.slice(0, 10)) : formatWhen(item.startAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : view === "week" ? (
        <div className="ds-table-wrap overflow-x-auto" data-testid="cal-week">
          <div className="grid min-w-[760px] gap-px" style={{ gridTemplateColumns: "64px repeat(7, minmax(0, 1fr))" }}>
            <div />
            {days.map((date) => <p key={dayKey(date)} className="px-1 py-1 text-center text-[11px] font-medium text-muted">{date.toLocaleDateString(undefined, { weekday: "short" })} {date.getDate()}</p>)}
            <p className="py-2 text-[10px] uppercase tracking-wide text-faint">All day</p>
            {days.map((date) => {
              const key = dayKey(date);
              const props = cellProps(key, null);
              const dayItems = items.filter((item) => {
                const day = item.kind === "deadline" ? item.startAt.slice(0, 10) : localDay(item.startAt);
                if (day !== key) return false;
                if (item.kind === "deadline") return true;
                const hour = new Date(item.startAt).getHours();
                return hour < HOURS[0] || hour > HOURS[HOURS.length - 1];
              });
              return <section key={`all-${key}`} {...props} className={`min-h-12 rounded border border-line bg-panel p-1 ${props.className}`}>{dayItems.map(chip)}</section>;
            })}
            {HOURS.map((hour) => (
              <div key={hour} className="contents">
                <p className="pr-2 pt-1 text-right text-[10px] text-faint">{new Date(2026, 0, 1, hour).toLocaleTimeString(undefined, { hour: "numeric" })}</p>
                {days.map((date) => {
                  const key = dayKey(date);
                  const props = cellProps(key, hour);
                  const dayItems = items.filter((item) => item.kind === "event" && localDay(item.startAt) === key && new Date(item.startAt).getHours() === hour);
                  return <section key={`${key}-${hour}`} {...props} className={`min-h-10 border border-line bg-panel p-0.5 ${props.className}`}>{dayItems.map(chip)}</section>;
                })}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
        <div className="mb-1 grid grid-cols-7 gap-1 text-center text-[10px] font-medium uppercase tracking-wide text-faint">
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((label) => <span key={label}>{label}</span>)}
        </div>
        <div className="grid grid-cols-7 gap-1">{monthCells}</div>
        </>
      )}
      {pending ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" data-testid="cal-confirm">
          <div className="w-full max-w-sm rounded-2xl bg-panel p-4 shadow-[var(--shadow-pop)]">
            <p className="text-sm font-medium">Move {pending.item.title} to {formatDay(pending.day)}?</p>
            <p className="mt-1 text-xs text-muted">This is a contract date.</p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="rounded-full px-3 py-1.5 text-sm" onClick={() => setPending(null)}>Cancel</button>
              <button type="button" className="rounded-full bg-teal px-3 py-1.5 text-sm font-semibold text-white" data-testid="cal-confirm-move" onClick={() => void confirmMove()}>Move</button>
            </div>
          </div>
        </div>
      ) : null}
      {add ? (
        <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/30 p-4" role="dialog" aria-modal="true" data-testid="cal-add">
          <form onSubmit={saveAdd} className="mt-16 w-full max-w-md rounded-2xl bg-panel p-4 shadow-[var(--shadow-pop)]">
            <p className="text-sm font-semibold">Add on {formatDay(add.day)}{add.time ? ` at ${add.time}` : ""}</p>
            <label className="mt-3 block text-xs text-muted">Type
              <select className="mt-1 h-10 w-full rounded-lg border border-line px-2 text-sm text-ink" value={add.kind} onChange={(event) => setAdd({ ...add, kind: event.target.value as AddDraft["kind"] })}>
                <option value="showing">Showing</option>
                <option value="task">Task</option>
                <option value="event">Reminder</option>
                <option value="deadline">Deadline on a deal</option>
              </select>
            </label>
            {add.kind === "deadline" ? (
              <label className="mt-2 block text-xs text-muted">Which deadline
                <select className="mt-1 h-10 w-full rounded-lg border border-line px-2 text-sm text-ink" value={add.deadlineType} onChange={(event) => setAdd({ ...add, deadlineType: event.target.value })}>
                  {DEADLINE_TYPES.map((item) => <option key={item} value={item}>{titleCase(item)}</option>)}
                </select>
              </label>
            ) : (
              <label className="mt-2 block text-xs text-muted">Title
                <input className="mt-1 h-10 w-full rounded-lg border border-line px-2 text-sm text-ink" value={add.title} onChange={(event) => setAdd({ ...add, title: event.target.value })} required />
              </label>
            )}
            {add.kind !== "deadline" ? (
              <label className="mt-2 block text-xs text-muted">Time, if you want one
                <input className="mt-1 h-10 w-full rounded-lg border border-line px-2 text-sm text-ink" type="time" value={add.time} onChange={(event) => setAdd({ ...add, time: event.target.value })} />
              </label>
            ) : null}
            <label className="mt-2 block text-xs text-muted">{add.kind === "deadline" ? "Deal" : "Deal, if this belongs on a file"}
              <select className="mt-1 h-10 w-full rounded-lg border border-line px-2 text-sm text-ink" value={add.dealId} required={add.kind === "deadline"} onChange={(event) => setAdd({ ...add, dealId: event.target.value })}>
                <option value="">{add.kind === "deadline" ? "Choose a deal" : "No deal"}</option>
                {deals.map((deal) => <option key={deal.id} value={deal.id}>{displayAddress(deal.propertyAddress)}</option>)}
              </select>
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="rounded-full px-3 py-1.5 text-sm" onClick={() => setAdd(null)}>Cancel</button>
              <button className="rounded-full bg-teal px-3 py-1.5 text-sm font-semibold text-white" data-testid="cal-add-save">Save</button>
            </div>
          </form>
        </div>
      ) : null}
      {selected ? <DealDrawer dealId={selected.dealId} title={selected.title} onClose={() => setSelected(null)} /> : null}
    </div>
  );
}
