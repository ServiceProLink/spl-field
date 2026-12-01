"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { SettingsNav } from "@/components/settings-nav";
import { api } from "@/lib/api";
import { colorForName, initials } from "@/lib/palette";

type Member = { id: string; name: string; role: string; active: boolean; lead: boolean };
type CrewRow = { id: string; name: string; leadUserId: string | null; leadName: string | null; openJobs: number; members: Member[] };
type Person = { id: string; name: string; role: string; active: boolean };

const ROLE: Record<string, string> = { owner: "Owner", dispatcher: "Office staff", crew_lead: "Crew lead", crew_member: "Field tech" };

export default function CrewsPage() {
  const [crews, setCrews] = useState<CrewRow[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [office, setOffice] = useState<boolean | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [newName, setNewName] = useState("");
  const [newLead, setNewLead] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [crewData, userData] = await Promise.all([api<{ crews: CrewRow[] }>("/crews"), api<{ users: Person[] }>("/users")]);
    setCrews(crewData.crews);
    setPeople(userData.users.filter((user) => user.active));
  }, []);

  useEffect(() => {
    api<{ features?: { office?: boolean } }>("/auth/me")
      .then((me) => {
        const canManage = Boolean(me.features?.office);
        setOffice(canManage);
        if (canManage) void load().catch(() => setMessage({ text: "Crews didn't load. Refresh the page.", error: true }));
      })
      .catch(() => setOffice(false));
  }, [load]);

  async function act(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      await work();
      await load();
      setMessage({ text: done });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Couldn't save.", error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-2xl font-medium">Crews</h1>
            <p className="text-xs text-muted">Group your field team into crews. A crew sees every job assigned to the crew in the crew app, plus any job assigned to them personally. Only this company&apos;s people can be added.</p>
          </div>
          <Link href="/settings/roles" className="text-[11px] text-accent">Team and permissions</Link>
        </div>
        {office === false ? <p className="mt-4 rounded-lg border border-line bg-white p-4 text-sm">Only the office (owner or office staff) can change crews.</p> : null}
        {message ? <p className={`mt-3 rounded px-3 py-2 text-xs ${message.error ? "bg-[#fdecec] text-attention" : "bg-tint"}`} role={message.error ? "alert" : "status"} data-testid="crew-message">{message.text}</p> : null}
        {office ? (
          <>
            <form
              className="mt-4 flex flex-wrap items-end gap-2 rounded-lg border border-line bg-white p-4"
              data-testid="crew-create"
              onSubmit={(event) => {
                event.preventDefault();
                const name = newName.trim();
                if (!name) return setMessage({ text: "Give the crew a name.", error: true });
                void act(() => api("/crews", { method: "POST", body: JSON.stringify({ name, leadUserId: newLead || null }) }), `Crew "${name}" created.`).then(() => { setNewName(""); setNewLead(""); });
              }}
            >
              <label className="text-[11px] font-medium">New crew name
                <input className="mt-1 block h-9 w-56 rounded-md border border-line px-2 text-xs" value={newName} maxLength={60} placeholder="Example: Pensacola Crew" onChange={(event) => setNewName(event.target.value)} data-testid="crew-new-name" />
              </label>
              <label className="text-[11px] font-medium">Lead (optional)
                <select className="mt-1 block h-9 w-56 rounded-md border border-line bg-white px-2 text-xs" value={newLead} onChange={(event) => setNewLead(event.target.value)} data-testid="crew-new-lead">
                  <option value="">No lead yet</option>
                  {people.map((person) => <option key={person.id} value={person.id}>{person.name} · {ROLE[person.role] ?? person.role}</option>)}
                </select>
              </label>
              <Button type="submit" disabled={busy}>Create crew</Button>
            </form>
            {crews.length === 0 ? <p className="mt-4 rounded-lg border border-dashed border-line bg-white p-6 text-center text-sm text-muted" data-testid="crew-empty">No crews yet. Create one above, then add your field techs.</p> : null}
            <div className="mt-4 grid gap-3 xl:grid-cols-2">
              {crews.map((crew) => <CrewCard key={crew.id} crew={crew} people={people} busy={busy} act={act} />)}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

function CrewCard({ crew, people, busy, act }: { crew: CrewRow; people: Person[]; busy: boolean; act: (work: () => Promise<unknown>, done: string) => Promise<void> }) {
  const [name, setName] = useState(crew.name);
  const [adding, setAdding] = useState("");
  const [confirming, setConfirming] = useState(false);
  const outside = people.filter((person) => !crew.members.some((member) => member.id === person.id));
  const renamed = name.trim() && name.trim() !== crew.name;

  return (
    <section className="rounded-lg border border-line bg-white p-4" data-testid="crew-card" data-crew={crew.name}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[11px] text-white" style={{ background: colorForName(crew.name) }}>{initials(crew.name)}</span>
        <input aria-label="Crew name" className="h-9 flex-1 rounded-md border border-line px-2 text-sm font-medium" value={name} maxLength={60} onChange={(event) => setName(event.target.value)} data-testid="crew-name" />
        {renamed ? <Button size="sm" type="button" disabled={busy} onClick={() => void act(() => api(`/crews/${crew.id}`, { method: "PATCH", body: JSON.stringify({ name: name.trim() }) }), `Renamed to "${name.trim()}".`)}>Save name</Button> : null}
      </div>
      <p className="mt-1 text-[11px] text-muted">{crew.members.length} {crew.members.length === 1 ? "person" : "people"} · {crew.openJobs} open {crew.openJobs === 1 ? "job" : "jobs"} · Lead: {crew.leadName ?? "none"}</p>

      <ul className="mt-3 divide-y divide-line rounded-md border border-line" data-testid="crew-members">
        {crew.members.length === 0 ? <li className="px-3 py-2 text-[12px] text-muted">Nobody on this crew yet.</li> : null}
        {crew.members.map((member) => (
          <li key={member.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[12px]">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[10px] text-white" style={{ background: colorForName(member.name) }}>{initials(member.name)}</span>
            <span className="flex-1">{member.name} <span className="text-[10px] text-muted">{ROLE[member.role] ?? member.role}</span></span>
            {member.lead ? <span className="rounded-full bg-[#e8f3ec] px-2 py-0.5 text-[10px] font-semibold text-[#2f6f4e]">Lead</span> : (
              <button type="button" className="text-[11px] text-accent disabled:opacity-50" disabled={busy} onClick={() => void act(() => api(`/crews/${crew.id}`, { method: "PATCH", body: JSON.stringify({ leadUserId: member.id }) }), `${member.name} now leads ${crew.name}.`)}>Make lead</button>
            )}
            <button type="button" className="text-[11px] text-attention disabled:opacity-50" disabled={busy} onClick={() => void act(() => api(`/crews/${crew.id}/members/${member.id}`, { method: "DELETE" }), `${member.name} removed from ${crew.name}.`)}>Remove</button>
          </li>
        ))}
      </ul>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select aria-label="Add someone to this crew" className="h-8 flex-1 rounded-md border border-line bg-white px-2 text-xs" value={adding} onChange={(event) => setAdding(event.target.value)} data-testid="crew-add-select">
          <option value="">Add someone…</option>
          {outside.map((person) => <option key={person.id} value={person.id}>{person.name} · {ROLE[person.role] ?? person.role}</option>)}
        </select>
        <Button size="sm" variant="outline" type="button" disabled={busy || !adding} onClick={() => { const who = people.find((person) => person.id === adding)?.name ?? "They"; void act(() => api(`/crews/${crew.id}/members`, { method: "POST", body: JSON.stringify({ userId: adding }) }), `${who} added to ${crew.name}.`).then(() => setAdding("")); }}>Add</Button>
        {crew.leadUserId ? <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={() => void act(() => api(`/crews/${crew.id}`, { method: "PATCH", body: JSON.stringify({ leadUserId: null }) }), `${crew.name} has no lead now.`)}>Clear lead</Button> : null}
        <span className="flex-1" />
        {confirming ? (
          <span className="flex items-center gap-2 text-[11px]">
            Delete {crew.name}?
            <Button size="sm" variant="danger" type="button" disabled={busy} onClick={() => void act(() => api(`/crews/${crew.id}`, { method: "DELETE" }), `${crew.name} deleted.`).finally(() => setConfirming(false))}>Delete</Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setConfirming(false)}>Cancel</Button>
          </span>
        ) : (
          <Button size="sm" variant="ghost" type="button" className="text-attention" disabled={busy} onClick={() => setConfirming(true)} data-testid="crew-delete">Delete crew</Button>
        )}
      </div>
      {crew.openJobs > 0 ? <p className="mt-2 text-[10px] text-muted">A crew with open jobs can&apos;t be deleted. Move its jobs to another crew or person first.</p> : null}
    </section>
  );
}
