"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { refreshLeadSources, type LeadSource } from "@/components/pickers";
import { SettingsNav } from "@/components/settings-nav";
import { api } from "@/lib/api";
import { DeleteButton } from "@/components/confirm-delete";

export default function LeadSourcesPage() {
  const [sources, setSources] = useState<LeadSource[]>([]);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  function load() {
    api<{ sources: LeadSource[] }>("/lead-sources?all=1").then((data) => setSources(data.sources)).catch(() => setSources([]));
  }
  useEffect(() => {
    load();
  }, []);

  async function run(work: Promise<unknown>, done: string) {
    setError("");
    try {
      await work;
      refreshLeadSources();
      setMessage(done);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
    }
  }

  const active = sources.filter((source) => !source.archived);
  const archived = sources.filter((source) => source.archived);

  function move(index: number, by: number) {
    const a = active[index];
    const b = active[index + by];
    if (!a || !b) return;
    void run(
      Promise.all([
        api(`/lead-sources/${a.id}`, { method: "PATCH", body: JSON.stringify({ position: b.position }) }),
        api(`/lead-sources/${b.id}`, { method: "PATCH", body: JSON.stringify({ position: a.position }) }),
      ]),
      "Order saved.",
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="max-w-2xl">
        <h1 className="text-2xl font-medium">Lead sources</h1>
        <p className="mt-1 text-xs text-muted">The list you pick from on leads, estimates and jobs. Reporting groups conversions by these names. Renaming a source updates every record that used it. Archiving hides it from the pickers but keeps history.</p>
        {error ? <p className="mt-2 rounded bg-red-50 px-3 py-2 text-xs text-attention">{error}</p> : null}
        {message ? <p className="mt-2 rounded bg-tint px-3 py-2 text-xs">{message}</p> : null}
        <form
          className="mt-3 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim()) return;
            void run(api("/lead-sources", { method: "POST", body: JSON.stringify({ name }) }), `Added “${name.trim()}”.`).then(() => setName(""));
          }}
        >
          <input aria-label="New lead source" className="h-9 flex-1 rounded border border-line bg-white px-3 text-[13px]" placeholder="Add a source, like Nextdoor or Truck wrap" value={name} onChange={(event) => setName(event.target.value)} />
          <Button type="submit" disabled={!name.trim()}>Add source</Button>
        </form>
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line bg-white">
          {active.map((source, index) => (
            <li key={source.id} className="flex items-center gap-2 px-3 py-2 text-[12px]">
              <span className="flex flex-col text-[10px] leading-none text-muted">
                <button type="button" aria-label={`Move ${source.name} up`} disabled={index === 0} onClick={() => move(index, -1)}>▲</button>
                <button type="button" aria-label={`Move ${source.name} down`} disabled={index === active.length - 1} onClick={() => move(index, 1)}>▼</button>
              </span>
              {editing?.id === source.id ? (
                <form
                  className="flex flex-1 gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void run(api(`/lead-sources/${source.id}`, { method: "PATCH", body: JSON.stringify({ name: editing.name }) }), `Renamed to “${editing.name.trim()}”. Past leads, estimates and jobs moved with it.`).then(() => setEditing(null));
                  }}
                >
                  <input aria-label="Source name" autoFocus className="h-8 flex-1 rounded border border-line px-2" value={editing.name} onChange={(event) => setEditing({ ...editing, name: event.target.value })} />
                  <Button type="submit" size="sm">Save</Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                </form>
              ) : (
                <>
                  <span className="flex-1">{source.name}</span>
                  <button type="button" className="text-accent" onClick={() => setEditing({ id: source.id, name: source.name })}>Rename</button>
                  <button type="button" className="ml-3 text-muted" onClick={() => void run(api(`/lead-sources/${source.id}`, { method: "PATCH", body: JSON.stringify({ archived: true }) }), `Archived “${source.name}”.`)}>Archive</button>
                  <DeleteButton kind="lead_source" id={source.id} noun="lead source" variant="ghost" className="ml-1 h-6 px-2 text-[11px] text-attention" onDeleted={load} />
                </>
              )}
            </li>
          ))}
        </ul>
        {archived.length ? (
          <>
            <h2 className="mt-5 text-sm font-medium">Archived</h2>
            <ul className="mt-2 divide-y divide-line rounded-lg border border-line bg-white">
              {archived.map((source) => (
                <li key={source.id} className="flex items-center justify-between px-3 py-2 text-[12px] text-muted">
                  <span>{source.name}</span>
                  <span className="flex items-center gap-1">
                    <button type="button" className="text-accent" onClick={() => void run(api(`/lead-sources/${source.id}`, { method: "PATCH", body: JSON.stringify({ archived: false }) }), `Restored “${source.name}”.`)}>Restore</button>
                    <DeleteButton kind="lead_source" id={source.id} noun="lead source" variant="ghost" className="h-6 px-2 text-[11px] text-attention" onDeleted={load} />
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </div>
  );
}
