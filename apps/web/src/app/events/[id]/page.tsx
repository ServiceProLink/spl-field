"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { prettyDate } from "@/lib/palette";
import { formatTimeInZone } from "@serviceprolink/shared";

type EventRow = { id: string; name: string; note: string | null; location: string | null; startsAt: string; endsAt: string; assigneeUserId: string | null };

export default function EventPage() {
  const params = useParams<{ id: string }>();
  const [event, setEvent] = useState<EventRow | null>(null);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    api<{ events: EventRow[]; people: { id: string; name: string }[] }>("/calendar").then((data) => {
      setPeople(data.people);
      setEvent(data.events.find((item) => item.id === params.id) ?? null);
    }).catch(() => setEvent(null));
  }, [params.id]);
  if (!event) return <p className="text-xs text-muted">Loading the event…</p>;
  const person = people.find((item) => item.id === event.assigneeUserId);
  return (
    <div className="mx-auto max-w-xl">
      <p className="text-[11px] text-muted"><Link href="/schedule">Schedule</Link> / Event</p>
      <h1 className="text-2xl font-medium">{event.name}</h1>
      <section className="mt-4 rounded-lg border border-line bg-white p-4">
        <h2 className="text-sm font-medium">Schedule</h2>
        <p className="mt-2 text-[12px]">From {prettyDate(event.startsAt)} {formatTimeInZone(new Date(event.startsAt), "America/Chicago")}</p>
        <p className="text-[12px]">To {prettyDate(event.endsAt)} {formatTimeInZone(new Date(event.endsAt), "America/Chicago")}</p>
        <p className="text-[12px] text-muted">Timezone America/Chicago</p>
        <p className="mt-2 text-[12px]">Team {person?.name ?? "Unassigned"}</p>
      </section>
      <section className="mt-3 rounded-lg border border-line bg-white p-4">
        <h2 className="text-sm font-medium">Event details</h2>
        <p className="mt-2 text-[12px]">Note {event.note || "None"}</p>
        <p className="text-[12px]">Location {event.location || "None"}</p>
      </section>
    </div>
  );
}
