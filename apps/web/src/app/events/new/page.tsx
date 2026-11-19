"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { api } from "@/lib/api";

function Form() {
  const router = useRouter();
  const params = useSearchParams();
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ people: { id: string; name: string }[] }>("/calendar").then((data) => setPeople(data.people)).catch(() => setPeople([]));
  }, []);
  return (
    <form
      className="mx-auto max-w-xl rounded-lg border border-line bg-white p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void api("/events", {
          method: "POST",
          body: JSON.stringify({
            name: form.get("name"),
            note: form.get("note"),
            location: form.get("location"),
            assigneeUserId: form.get("assignee") || null,
            startsAt: form.get("from"),
            endsAt: form.get("to"),
          }),
        })
          .then(() => router.push("/schedule"))
          .catch((err) => setError(err instanceof Error ? err.message : "Couldn't save the event."));
      }}
    >
      <h1 className="text-2xl font-medium">New event</h1>
      <p className="mt-1 text-xs text-muted">Blocked time on the calendar. This does not message a customer.</p>
      <div className="mt-4 grid gap-3">
        <div><Label htmlFor="name">Name</Label><Input id="name" name="name" required defaultValue="Blocked time" /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label htmlFor="from">From</Label><Input id="from" name="from" defaultValue={params.get("start") ?? ""} required /></div>
          <div><Label htmlFor="to">To</Label><Input id="to" name="to" defaultValue={params.get("end") ?? ""} required /></div>
        </div>
        <div>
          <Label htmlFor="assignee">Team</Label>
          <select id="assignee" name="assignee" defaultValue={params.get("assignee") ?? ""} className="h-8 w-full rounded-full border border-line px-3 text-xs">
            <option value="">Unassigned</option>
            {people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select>
        </div>
        <div><Label htmlFor="location">Location</Label><Input id="location" name="location" /></div>
        <div><Label htmlFor="note">Note</Label><Input id="note" name="note" /></div>
      </div>
      {error ? <p className="mt-2 text-xs text-attention">{error}</p> : null}
      <Button className="mt-4" type="submit">Save event</Button>
    </form>
  );
}

export default function NewEventPage() {
  return <Suspense fallback={<p className="text-xs text-muted">Loading…</p>}><Form /></Suspense>;
}
