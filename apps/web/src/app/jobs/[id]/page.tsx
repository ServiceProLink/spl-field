"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { JOB_STATUS_LABEL, displayPhone, formatTimeInZone, type JobStatus } from "@serviceprolink/shared";
import { Button } from "@/components/ui/button";
import { API_URL, api, getToken, type Crew, type Job } from "@/lib/api";
import { money } from "@/lib/palette";

const TZ = "America/Chicago";
const STEPS = ["Schedule", "OMW", "Start", "Finish", "Invoice", "Pay"] as const;

type Detail = Job & {
  checklistItems: { id: string; label: string; completed: boolean; reading: string | null; photoCount: number; requirePhoto: boolean }[];
  photos: { id: string; category: string }[];
  notes: { id: string; body: string; authorName: string | null }[];
  events: { type: string; detail: string | null; createdAt: string; actorName: string | null }[];
};

function stepIndex(status: JobStatus, scheduled: boolean): number {
  if (!scheduled) return 0;
  if (status === "en_route") return 1;
  if (status === "in_progress") return 2;
  if (status === "complete") return 3;
  return 0;
}

export default function JobPage() {
  const params = useParams<{ id: string }>();
  const [job, setJob] = useState<Detail | null>(null);
  const [crews, setCrews] = useState<Crew[]>([]);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  async function load() {
    const [jobRes, crewRes] = await Promise.all([api<{ job: Detail }>(`/jobs/${params.id}`), api<{ crews: Crew[] }>("/crews")]);
    setJob(jobRes.job);
    setCrews(crewRes.crews);
  }

  useEffect(() => {
    void load().catch((err) => setError(err instanceof Error ? err.message : "Job didn't load."));
  }, [params.id]);

  async function act(path: string) {
    setError("");
    try {
      await api(path, { method: "POST", body: "{}" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That step didn't save.");
    }
  }

  if (!job) return <p className="text-xs text-muted">{error || "Loading job…"}</p>;
  const active = stepIndex(job.status, Boolean(job.scheduledStart));
  const subtotal = job.monetaryValue ?? 0;

  return (
    <div>
      <p className="text-xs text-muted">Jobs &gt; {job.number}</p>
      <h1 className="text-2xl font-medium">Job for {job.customer.firstName} {job.customer.lastName}</h1>
      <p className="mt-1 text-xs">
        {job.number} <span className="rounded-full bg-tint px-2 py-0.5">{JOB_STATUS_LABEL[job.status]}</span>
      </p>
      {error ? <p className="mt-2 text-xs text-attention">{error}</p> : null}
      <div className="mt-4 grid gap-4 lg:grid-cols-[280px_1fr]">
        <aside className="space-y-3">
          <section className="rounded-lg border border-line bg-white p-3 text-xs">
            <p className="font-semibold">{job.customer.firstName} {job.customer.lastName}</p>
            <p className="mt-1">{[job.address1, job.city, job.state, job.postalCode].filter(Boolean).join(", ") || "No address"}</p>
            <p className="mt-1">{job.customer.phone ? displayPhone(job.customer.phone) : "No phone"}</p>
            <Link className="mt-2 inline-block font-semibold text-accent" href={`/customers/${job.customer.id}`}>Customer profile</Link>
          </section>
          <section className="rounded-lg border border-line bg-white p-3 text-xs">
            <p className="font-semibold">Checklist {job.checklist.complete}/{job.checklist.total}</p>
            <ul className="mt-2 space-y-1">
              {job.checklistItems.map((item) => (
                <li key={item.id}>{item.completed ? "Done" : "Open"} · {item.label}{item.photoCount ? ` · ${item.photoCount} photo` : ""}</li>
              ))}
            </ul>
          </section>
          <section className="rounded-lg border border-line bg-white p-3 text-xs">
            <p className="font-semibold">Photos</p>
            <div className="mt-2 grid grid-cols-2 gap-1">
              {job.photos.map((photo) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={photo.id} alt={photo.category} className="h-16 w-full rounded object-cover" src={`${API_URL}/photos/${photo.id}/content?access_token=${getToken() ?? ""}`} />
              ))}
            </div>
            {job.photos.length === 0 ? <p className="mt-1 text-muted">No photos yet.</p> : null}
          </section>
        </aside>
        <div className="space-y-3">
          <section className="grid grid-cols-3 gap-2 rounded-lg border border-line bg-white p-3 sm:grid-cols-6">
            {STEPS.map((label, index) => (
              <button
                key={label}
                className={`min-h-16 rounded-full text-[11px] font-semibold ${index <= active ? "bg-accent text-white" : "border border-accent text-accent"}`}
                type="button"
                onClick={() => {
                  if (label === "OMW") void act(`/jobs/${job.id}/en-route`);
                  if (label === "Start") void act(`/jobs/${job.id}/start`);
                  if (label === "Finish") void act(`/jobs/${job.id}/complete`);
                }}
              >
                {label}
                {label === "Schedule" && job.scheduledStart ? <span className="mt-1 block font-normal">{formatTimeInZone(new Date(job.scheduledStart), TZ)}</span> : null}
                {label === "Invoice" || label === "Pay" ? <span className="mt-1 block font-normal">Not sent</span> : null}
              </button>
            ))}
          </section>
          <p className="text-[11px] text-muted">Invoice and Pay stay in the office system. This screen does not text or email the customer.</p>
          <section className="rounded-lg border border-line bg-white p-3 text-xs">
            <h2 className="text-sm font-medium">Schedule and crew</h2>
            <div className="mt-2 flex flex-wrap gap-2">
              {crews.map((crew) => (
                <Button key={crew.id} size="sm" variant={job.crew?.id === crew.id ? "default" : "outline"} type="button" onClick={() => void api(`/jobs/${job.id}`, { method: "PATCH", body: JSON.stringify({ crewId: crew.id }) }).then(load)}>
                  {crew.name}
                </Button>
              ))}
            </div>
          </section>
          <section className="rounded-lg border border-line bg-white p-3 text-xs">
            <h2 className="text-sm font-medium">Line items</h2>
            <div className="mt-2 flex justify-between border-b border-line py-2">
              <span>{job.title}</span>
              <span>{money(subtotal)}</span>
            </div>
            <p className="mt-2 text-right text-sm font-semibold">Total {money(subtotal)}</p>
          </section>
          <section className="rounded-lg border border-line bg-white p-3 text-xs">
            <h2 className="text-sm font-medium">Notes</h2>
            <ul className="mt-2 space-y-1">
              {job.notes.map((item) => (
                <li key={item.id}><span className="font-semibold">{item.authorName || "Office"}:</span> {item.body}</li>
              ))}
            </ul>
            <form className="mt-2 flex gap-2" onSubmit={(event) => { event.preventDefault(); void api(`/jobs/${job.id}/notes`, { method: "POST", body: JSON.stringify({ body: note }) }).then(() => { setNote(""); return load(); }); }}>
              <input className="h-8 flex-1 rounded-full border border-line px-3" value={note} onChange={(event) => setNote(event.target.value)} placeholder="Private note" />
              <Button type="submit" size="sm">Add note</Button>
            </form>
          </section>
          <section className="rounded-lg border border-line bg-white p-3 text-xs">
            <h2 className="text-sm font-medium">Activity</h2>
            <ul className="mt-2 space-y-1">
              {(job.events || []).map((event, index) => (
                <li key={`${event.createdAt}-${index}`}>{event.actorName || "Office"} · {event.type} {event.detail || ""}</li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
