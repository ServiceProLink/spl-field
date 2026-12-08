"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { MemberSelect } from "@/components/pickers";
import { clockTime, dayLabel, fromZonedInput, toZonedInput } from "@/lib/zoned";
import { useCompanyTimeZone } from "@/lib/company-tz";

/** HCP gap 3 on the web: a job with more than one visit (prep day, coating day, return trip). Visit 1 is the job's own time. */
type Visit = { id: string | null; calendarId: string; primary: boolean; label: string; scheduledStart: string | null; scheduledEnd: string | null; assigneeUserId: string | null; assigneeName: string | null; crewId: string | null; crewName: string | null; note: string | null };

export function JobVisitsPanel({ jobId, onChanged }: { jobId: string; onChanged?: () => void }) {
  const zone = useCompanyTimeZone();
  const [visits, setVisits] = useState<Visit[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [form, setForm] = useState<{ id: string | null; start: string; end: string; assignee: string; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function load() {
    try {
      const data = await api<{ visits: Visit[]; canEdit: boolean }>(`/jobs/${jobId}/visits`);
      setVisits(data.visits);
      setCanEdit(data.canEdit);
    } catch {
      setVisits([]);
    }
  }
  useEffect(() => { void load(); }, [jobId]);

  if (!visits.length) return null;
  const multi = visits.length > 1;
  if (!multi && !canEdit) return null;

  function openAdd() {
    const last = visits[visits.length - 1];
    const base = last?.scheduledStart ? new Date(new Date(last.scheduledStart).getTime() + 86_400_000) : new Date();
    const length = last?.scheduledStart && last.scheduledEnd ? new Date(last.scheduledEnd).getTime() - new Date(last.scheduledStart).getTime() : 4 * 3_600_000;
    setForm({ id: null, start: toZonedInput(base.toISOString(), zone), end: toZonedInput(new Date(base.getTime() + length).toISOString(), zone), assignee: "", note: "" });
    setError("");
  }

  async function save() {
    if (!form) return;
    const start = fromZonedInput(form.start, zone);
    const end = fromZonedInput(form.end, zone);
    if (!start || !end || end <= start) { setError("Pick a start and an end after it."); return; }
    setBusy(true);
    setError("");
    try {
      const body: Record<string, unknown> = { scheduledStart: start, scheduledEnd: end, note: form.note || null };
      if (form.assignee) body.assigneeUserId = form.assignee;
      const data = await api<{ visits: Visit[] }>(form.id ? `/jobs/${jobId}/visits/${form.id}` : `/jobs/${jobId}/visits`, { method: form.id ? "PATCH" : "POST", body: JSON.stringify(body) });
      setVisits(data.visits);
      setForm(null);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The visit didn't save.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(visit: Visit) {
    if (!visit.id || !window.confirm(`Remove ${visit.label}? Nothing is sent to the customer.`)) return;
    try {
      const data = await api<{ visits: Visit[] }>(`/jobs/${jobId}/visits/${visit.id}`, { method: "DELETE" });
      setVisits(data.visits);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't go through.");
    }
  }

  return (
    <section className="rounded-lg border border-line bg-white p-3 text-xs" data-testid="job-visits">
      <h2 className="text-sm font-medium">Visits{multi ? ` (${visits.length})` : ""}</h2>
      {multi ? (
        <ul className="mt-2 space-y-1">
          {visits.map((visit) => (
            <li key={visit.calendarId} className="flex flex-wrap items-start justify-between gap-2" data-testid={`job-visit-${visit.id ?? "primary"}`}>
              <span className="min-w-0 flex-1">
                <span className="font-semibold">{visit.label}</span>{" "}
                {visit.scheduledStart ? `${dayLabel(visit.scheduledStart, zone)} ${clockTime(visit.scheduledStart, zone)}${visit.scheduledEnd ? `–${clockTime(visit.scheduledEnd, zone)}` : ""}` : "Not scheduled"}
                {visit.assigneeName ? ` · ${visit.assigneeName}` : ""}
                {visit.crewName ? ` · ${visit.crewName}` : ""}
                {visit.note ? <span className="block text-muted">{visit.note}</span> : null}
              </span>
              {canEdit && !visit.primary ? (
                <span className="flex shrink-0 gap-1">
                  <button type="button" className="rounded-full px-2 py-0.5 text-accent hover:bg-tint" onClick={() => setForm({ id: visit.id, start: toZonedInput(visit.scheduledStart, zone), end: toZonedInput(visit.scheduledEnd, zone), assignee: visit.assigneeUserId ?? "", note: visit.note ?? "" })}>Edit</button>
                  <button type="button" className="rounded-full px-2 py-0.5 text-attention hover:bg-tint" onClick={() => void remove(visit)} data-testid={`job-visit-remove-${visit.id}`}>Remove</button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : <p className="mt-1 text-muted">One visit. Add another for a second day or a return trip.</p>}
      {canEdit && !form ? (
        <Button type="button" size="sm" variant="outline" className="mt-2" disabled={!visits[0]?.scheduledStart} onClick={openAdd} data-testid="job-visit-add">
          {visits[0]?.scheduledStart ? "Add a visit" : "Schedule the job first to add visits"}
        </Button>
      ) : null}
      {form ? (
        <form className="mt-2 grid gap-2 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void save(); }} data-testid="job-visit-form">
          <label className="grid gap-1">Starts<input type="datetime-local" className="h-8 rounded-full border border-line px-3" value={form.start} onChange={(event) => setForm({ ...form, start: event.target.value })} required /></label>
          <label className="grid gap-1">Ends<input type="datetime-local" className="h-8 rounded-full border border-line px-3" value={form.end} onChange={(event) => setForm({ ...form, end: event.target.value })} required /></label>
          <label className="grid gap-1">Who<MemberSelect value={form.assignee} onChange={(value) => setForm({ ...form, assignee: value })} emptyLabel="Same as job" /></label>
          <label className="grid gap-1">Note<input className="h-8 rounded-full border border-line px-3" value={form.note} maxLength={500} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="Prep day, return trip..." /></label>
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit" size="sm" disabled={busy} data-testid="job-visit-save">{busy ? "Saving…" : "Save visit"}</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setForm(null)}>Cancel</Button>
          </div>
        </form>
      ) : null}
      {error ? <p className="mt-1 text-attention">{error}</p> : null}
    </section>
  );
}
