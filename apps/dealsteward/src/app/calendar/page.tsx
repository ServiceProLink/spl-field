"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { DealDrawer } from "@/components/DealDrawer";
import { API_URL, api, getToken } from "@/lib/api";

type Item = { kind: "event" | "deadline"; id: string; title: string; startAt: string; eventType: string; dealId?: string | null; status?: string };

const COLORS: Record<string, string> = {
  showing: "bg-teal text-panel",
  open_house: "bg-brass text-panel",
  inspection: "bg-coral text-panel",
  appraisal: "bg-ink text-panel",
  walkthrough: "bg-sand",
  closing: "bg-teal-deep text-panel",
  client_meeting: "bg-line",
  task: "bg-sand",
  escrow: "bg-sand",
  financing: "bg-sand",
  title: "bg-sand",
  other: "bg-line",
};

function dayKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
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

  const range = useMemo(() => {
    const startDate = view === "month" ? new Date(cursor.getFullYear(), cursor.getMonth(), 1) : new Date(cursor);
    if (view !== "month") startDate.setDate(cursor.getDate() - cursor.getDay());
    const endDate = new Date(startDate);
    endDate.setDate(startDate.getDate() + (view === "month" ? 42 : 7));
    return { from: dayKey(startDate), to: dayKey(endDate), startDate };
  }, [cursor, view]);

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    const query = new URLSearchParams({ from: `${range.from}T00:00:00.000Z`, to: `${range.to}T00:00:00.000Z` });
    if (type) query.set("eventType", type);
    api<{ items: Item[] }>(`/dealsteward/calendar?${query}`).then((data) => setItems(data.items)).catch((err: Error) => setError(err.message));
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
      const query = new URLSearchParams({ from: `${range.from}T00:00:00.000Z`, to: `${range.to}T00:00:00.000Z` });
      setItems((await api<{ items: Item[] }>(`/dealsteward/calendar?${query}`)).items);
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

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl">Calendar</h1>
          <p className="text-sm text-muted">Showings, tasks, and contingency dates. Tap a deal to open the file.</p>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          {(["month", "week", "agenda"] as const).map((item) => (
            <button key={item} className={`rounded-full px-3 py-1 ${view === item ? "bg-teal text-panel" : "border border-line bg-panel"}`} onClick={() => setView(item)}>{item}</button>
          ))}
          <button className="rounded-full border border-line bg-panel px-3 py-1" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + (view === "month" ? -1 : 0), cursor.getDate() - (view === "month" ? 0 : 7)))}>Back</button>
          <button className="rounded-full border border-line bg-panel px-3 py-1" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + (view === "month" ? 1 : 0), cursor.getDate() + (view === "month" ? 0 : 7)))}>Next</button>
          <button className="rounded-full bg-ink px-3 py-1 text-panel" onClick={downloadIcs}>Download .ics</button>
        </div>
      </div>
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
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
          {["showing", "open_house", "inspection", "appraisal", "walkthrough", "closing", "escrow", "financing", "title"].map((item) => <option key={item} value={item}>{item.replaceAll("_", " ")}</option>)}
        </select>
      </label>
      {view === "agenda" ? (
        <ul className="space-y-2">
          {items.map((item) => (
            <li key={`${item.kind}-${item.id}`}>
              <button type="button" className="flex w-full items-center justify-between rounded-xl border border-line bg-panel px-3 py-2 text-left text-sm" onClick={() => setSelected({ dealId: item.dealId ?? null, title: item.title })}>
                <span className={`rounded-full px-2 py-1 text-xs ${COLORS[item.eventType] ?? "bg-line"}`}>{item.eventType.replaceAll("_", " ")}</span>
                <span className="flex-1 px-3">{item.title}</span>
                <span className="text-muted">{item.startAt.slice(0, 16).replace("T", " ")}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className={`grid gap-2 ${view === "week" ? "grid-cols-2 sm:grid-cols-7" : "grid-cols-2 sm:grid-cols-7"}`}>
          {days.map((date) => {
            const key = dayKey(date);
            const dayItems = items.filter((item) => item.startAt.slice(0, 10) === key);
            return (
              <section key={key} className="min-h-28 rounded-xl border border-line bg-panel p-2">
                <p className="text-xs text-muted">{date.getDate()}</p>
                {dayItems.map((item) => (
                  <button key={`${item.kind}-${item.id}`} type="button" className={`mt-1 block w-full truncate rounded px-1 text-left text-xs ${COLORS[item.eventType] ?? "bg-line"}`} onClick={() => setSelected({ dealId: item.dealId ?? null, title: item.title })}>
                    {item.title}
                  </button>
                ))}
              </section>
            );
          })}
        </div>
      )}
      {selected ? <DealDrawer dealId={selected.dealId} title={selected.title} onClose={() => setSelected(null)} /> : null}
    </div>
  );
}
