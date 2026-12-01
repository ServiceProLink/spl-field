"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DeleteButton } from "@/components/confirm-delete";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { prettyDate } from "@/lib/palette";
import { formatTimeInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { companyTz, useCompanyTimeZone, zoneLabel } from "@/lib/company-tz";

type EventRow = { id: string; name: string; note: string | null; location: string | null; startsAt: string; endsAt: string; assigneeUserId: string | null };


function toLocalInput(iso: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: companyTz(), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

function fromLocalInput(value: string) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return match ? zonedTimeToUtc({ year: +match[1], month: +match[2], day: +match[3], hour: +match[4], minute: +match[5], second: 0 }, companyTz()).toISOString() : "";
}

export default function EventPage() {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [event, setEvent] = useState<EventRow | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [office, setOffice] = useState(false);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState("");

  function load() {
    api<{ events: EventRow[]; people: { id: string; name: string }[] }>("/calendar").then((data) => {
      setPeople(data.people);
      setEvent(data.events.find((item) => item.id === params.id) ?? null);
    }).catch(() => setEvent(null)).finally(() => setLoaded(true));
  }
  useEffect(() => {
    load();
    api<{ features?: { office: boolean } }>("/auth/me").then((me) => setOffice(Boolean(me.features?.office))).catch(() => setOffice(false));
  }, [params.id]);

  if (!event) return <p className="text-xs text-muted">{loaded ? <>This event isn&apos;t available. It may have been deleted. <Link className="text-accent" href="/schedule">Back to schedule</Link></> : "Loading the event…"}</p>;
  const person = people.find((item) => item.id === event.assigneeUserId);
  return (
    <div className="mx-auto max-w-xl">
      <p className="text-[11px] text-muted"><Link href="/schedule">Schedule</Link> / Event</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-medium">{event.name}</h1>
        {office ? (
          <div className="flex gap-2">
            {!editing ? <Button type="button" size="sm" variant="outline" onClick={() => { setEditing(true); setMessage(""); }}>Edit event</Button> : null}
            <DeleteButton kind="event" id={event.id} noun="event" onDeleted={() => router.push("/schedule")} />
          </div>
        ) : null}
      </div>
      {message ? <p className="mt-2 rounded bg-tint px-3 py-2 text-xs" role="status">{message}</p> : null}
      {editing ? (
        <form
          className="mt-4 grid gap-2 rounded-lg border border-line bg-white p-4 text-xs"
          onSubmit={(formEvent) => {
            formEvent.preventDefault();
            const form = new FormData(formEvent.currentTarget);
            void api(`/events/${event.id}`, {
              method: "PATCH",
              body: JSON.stringify({
                name: String(form.get("name") ?? ""),
                startsAt: fromLocalInput(String(form.get("startsAt") ?? "")),
                endsAt: fromLocalInput(String(form.get("endsAt") ?? "")),
                assigneeUserId: String(form.get("assigneeUserId") ?? "") || null,
                location: String(form.get("location") ?? ""),
                note: String(form.get("note") ?? ""),
              }),
            }).then(() => { setEditing(false); setMessage("Event saved."); load(); }).catch((err) => setMessage(err instanceof Error ? err.message : "That didn't save."));
          }}
        >
          <label className="grid gap-1">Name<input name="name" required maxLength={200} className="h-8 rounded-full border border-line px-3" defaultValue={event.name} /></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="grid gap-1">From<input name="startsAt" type="datetime-local" required className="h-8 rounded-full border border-line px-3" defaultValue={toLocalInput(event.startsAt)} /></label>
            <label className="grid gap-1">To<input name="endsAt" type="datetime-local" required className="h-8 rounded-full border border-line px-3" defaultValue={toLocalInput(event.endsAt)} /></label>
          </div>
          <label className="grid gap-1">Team member
            <select name="assigneeUserId" className="h-8 rounded-full border border-line bg-white px-3" defaultValue={event.assigneeUserId ?? ""}>
              <option value="">Unassigned</option>
              {people.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className="grid gap-1">Location<input name="location" maxLength={300} className="h-8 rounded-full border border-line px-3" defaultValue={event.location ?? ""} /></label>
          <label className="grid gap-1">Note<textarea name="note" maxLength={4000} className="min-h-14 rounded-lg border border-line p-2" defaultValue={event.note ?? ""} /></label>
          <div className="flex gap-2"><Button type="submit">Save event</Button><Button type="button" variant="outline" onClick={() => setEditing(false)}>Cancel</Button></div>
        </form>
      ) : (
        <>
          <section className="mt-4 rounded-lg border border-line bg-white p-4">
            <h2 className="text-sm font-medium">Schedule</h2>
            <p className="mt-2 text-[12px]">From {prettyDate(event.startsAt)} {formatTimeInZone(new Date(event.startsAt), companyTz())}</p>
            <p className="text-[12px]">To {prettyDate(event.endsAt)} {formatTimeInZone(new Date(event.endsAt), companyTz())}</p>
            <p className="text-[12px] text-muted">Time zone: {companyTz()} ({zoneLabel(companyTz())})</p>
            <p className="mt-2 text-[12px]">Team {person?.name ?? "Unassigned"}</p>
          </section>
          <section className="mt-3 rounded-lg border border-line bg-white p-4">
            <h2 className="text-sm font-medium">Event details</h2>
            <p className="mt-2 text-[12px]">Note {event.note || "None"}</p>
            <p className="text-[12px]">Location {event.location || "None"}</p>
          </section>
        </>
      )}
    </div>
  );
}
