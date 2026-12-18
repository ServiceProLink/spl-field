"use client";

import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";

type Person = { id: string; name: string; roleKey: string; roleLabel: string };
type Busy = { id: string | null; startAt: string; endAt: string; title: string };

const TYPES = ["client_meeting", "showing", "open_house", "inspection", "walkthrough", "closing", "task", "other"];

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function localStamp(date: Date) {
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + "T" + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

function clock(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/**
 * Book time onto a teammate's calendar (GB-205). Brokers and coordinators can book any agent;
 * agents can book time with a broker or coordinator. The server decides who is on the list.
 */
export function BookTime({ onBooked }: { onBooked: () => void }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [personId, setPersonId] = useState("");
  const [day, setDay] = useState(() => localStamp(new Date()).slice(0, 10));
  const [time, setTime] = useState("10:00");
  const [minutes, setMinutes] = useState(30);
  const [eventType, setEventType] = useState("client_meeting");
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState<Busy[]>([]);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState("");
  const [saved, setSaved] = useState("");

  useEffect(() => {
    api<{ people: Person[] }>("/dealsteward/calendar/bookable").then((data) => setPeople(data.people)).catch(() => setPeople([]));
  }, []);

  useEffect(() => {
    if (!personId || !day) {
      setBusy([]);
      return;
    }
    const start = new Date(day + "T00:00");
    const end = new Date(start);
    end.setDate(start.getDate() + 1);
    const query = new URLSearchParams({ userId: personId, from: start.toISOString(), to: end.toISOString() });
    api<{ busy: Busy[] }>("/dealsteward/calendar/availability?" + query).then((data) => setBusy(data.busy)).catch(() => setBusy([]));
  }, [personId, day, saved]);

  if (!people.length) return null;
  const person = people.find((item) => item.id === personId);

  async function book(allowOverlap: boolean) {
    setError("");
    setSaved("");
    const start = new Date(day + "T" + time);
    const end = new Date(start.getTime() + minutes * 60_000);
    try {
      await api("/dealsteward/calendar/events", {
        method: "POST",
        body: JSON.stringify({
          agentId: personId,
          title: title.trim() || "Meeting",
          eventType,
          notes: notes.trim() || undefined,
          startAt: localStamp(start),
          endAt: localStamp(end),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          allowOverlap,
        }),
      });
      setConflict("");
      setTitle("");
      setNotes("");
      setSaved("Booked on " + (person?.name ?? "their") + "'s calendar. They got a note in Team chat.");
      onBooked();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setConflict(err.message);
      else setError(err instanceof Error ? err.message : "Could not book that time.");
    }
  }

  return (
    <details className="mb-4 rounded-xl border border-line bg-white p-3" data-testid="book-time">
      <summary className="cursor-pointer text-sm font-semibold">Book time with a teammate</summary>
      <form
        className="mt-3 grid gap-2 sm:grid-cols-6"
        onSubmit={(event) => {
          event.preventDefault();
          void book(false);
        }}
      >
        <select className="rounded-lg border border-line px-3 py-2 sm:col-span-2" value={personId} onChange={(event) => setPersonId(event.target.value)} required aria-label="Teammate">
          <option value="">Choose a teammate</option>
          {people.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.roleLabel})</option>)}
        </select>
        <input className="rounded-lg border border-line px-3 py-2" type="date" value={day} onChange={(event) => setDay(event.target.value)} required aria-label="Day" />
        <input className="rounded-lg border border-line px-3 py-2" type="time" value={time} onChange={(event) => setTime(event.target.value)} required aria-label="Start time" />
        <select className="rounded-lg border border-line px-3 py-2" value={minutes} onChange={(event) => setMinutes(Number(event.target.value))} aria-label="Length">
          {[15, 30, 45, 60, 90, 120].map((value) => <option key={value} value={value}>{value} min</option>)}
        </select>
        <select className="rounded-lg border border-line px-3 py-2" value={eventType} onChange={(event) => setEventType(event.target.value)} aria-label="Type">
          {TYPES.map((item) => <option key={item} value={item}>{item.replaceAll("_", " ")}</option>)}
        </select>
        <input className="rounded-lg border border-line px-3 py-2 sm:col-span-3" placeholder="What is it for?" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} />
        <input className="rounded-lg border border-line px-3 py-2 sm:col-span-2" placeholder="Notes (optional)" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={500} />
        <button className="rounded-full bg-teal px-4 py-2 text-panel" disabled={!personId}>Book</button>
      </form>
      {person ? (
        <div className="mt-3 text-[12px] text-muted" data-testid="book-time-busy">
          {busy.length === 0 ? <p>{person.name} has nothing booked that day.</p> : (
            <>
              <p className="font-medium text-ink">{person.name} is busy:</p>
              <ul className="mt-1 flex flex-wrap gap-1.5">
                {busy.map((item, index) => <li key={(item.id ?? "busy") + index} className="rounded-full bg-paper px-2 py-0.5">{clock(item.startAt)} to {clock(item.endAt)} · {item.title}</li>)}
              </ul>
            </>
          )}
        </div>
      ) : null}
      {conflict ? (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-coral">
          <span>{conflict}</span>
          <button type="button" className="rounded-full bg-ink px-3 py-1 text-xs font-semibold text-white" onClick={() => void book(true)}>Book anyway</button>
        </p>
      ) : null}
      {error ? <p className="mt-2 text-sm text-coral">{error}</p> : null}
      {saved ? <p className="mt-2 text-sm text-[#0c5c52]">{saved}</p> : null}
    </details>
  );
}
