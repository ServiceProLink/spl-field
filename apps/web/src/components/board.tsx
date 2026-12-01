"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  JOB_STATUS_LABEL,
  addDaysKey,
  coversDate,
  dateKeyInZone,
  formatDayKey,
  formatTimeInZone,
  zonedTimeToUtc,
  type JobStatus,
} from "@serviceprolink/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { ApiError, api, type Crew, type Job } from "@/lib/api";
import { companyTz, useCompanyTimeZone } from "@/lib/company-tz";


function chicagoStamp(dateKey: string, hour: number, minute = 0) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const start = zonedTimeToUtc({ year, month, day, hour, minute, second: 0 }, companyTz());
  const end = zonedTimeToUtc({ year, month, day, hour: hour + 4, minute, second: 0 }, companyTz());
  return { scheduledStart: start.toISOString(), scheduledEnd: end.toISOString() };
}

export function Board() {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const [date, setDate] = useState("");
  const [mode, setMode] = useState<"day" | "week">("day");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [allJobs, setAllJobs] = useState<Job[]>([]);
  const [unscheduled, setUnscheduled] = useState<Job[]>([]);
  const [crews, setCrews] = useState<Crew[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const [crewRes, jobRes] = await Promise.all([api<{ crews: Crew[] }>("/crews"), api<{ jobs: Job[] }>("/jobs")]);
      setCrews(crewRes.crews);
      setAllJobs(jobRes.jobs);
      setJobs(jobRes.jobs.filter((job) => coversDate(job.scheduledStart, job.scheduledEnd, date, companyTz())));
      setUnscheduled(jobRes.jobs.filter((job) => !job.scheduledStart));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The board didn't load.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setDate(dateKeyInZone(new Date(), companyTz()));
  }, []);

  useEffect(() => {
    if (!date) return;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);

  const days = useMemo(() => (date ? Array.from({ length: 7 }, (_, index) => addDaysKey(date, index)) : []), [date]);
  const columns = [{ id: "", name: "Unassigned", leadName: "Needs a crew" }, ...crews.map((crew) => ({ id: crew.id, name: crew.name, leadName: crew.leadName }))];

  async function patch(jobId: string, body: Record<string, unknown>) {
    await api(`/jobs/${jobId}`, { method: "PATCH", body: JSON.stringify(body) });
    await load();
  }

  async function dropOnCrew(jobId: string, crewId: string) {
    const job = allJobs.find((item) => item.id === jobId);
    if (!job) return;
    const body: Record<string, unknown> = { crewId: crewId || null };
    if (!job.scheduledStart) Object.assign(body, chicagoStamp(date, 8));
    await patch(jobId, body);
  }

  async function dropOnDay(jobId: string, day: string) {
    const job = allJobs.find((item) => item.id === jobId);
    if (!job) return;
    const previous = job.scheduledStart ? formatTimeInZone(new Date(job.scheduledStart), companyTz()) : "8:00 AM";
    const match = /^(\d+):(\d+)\s*(AM|PM)$/i.exec(previous);
    let hour = 8;
    if (match) {
      hour = Number(match[1]) % 12;
      if (match[3].toUpperCase() === "PM") hour += 12;
    }
    await patch(jobId, { ...chicagoStamp(day, hour), crewId: job.crew?.id ?? null });
  }

  if (!date) return <p className="text-sm text-muted">Loading the board…</p>;

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="display text-4xl">Dispatch board</h1>
          <p className="text-sm text-muted">Drag a job onto a crew or a day, or use the menu on the card.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" type="button" onClick={() => setDate(addDaysKey(date, mode === "week" ? -7 : -1))}>
            Previous
          </Button>
          <Button variant="outline" size="sm" type="button" onClick={() => setDate(dateKeyInZone(new Date(), companyTz()))}>
            Today
          </Button>
          <Button variant="outline" size="sm" type="button" onClick={() => setDate(addDaysKey(date, mode === "week" ? 7 : 1))}>
            Next
          </Button>
          <Input className="w-40" type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          <Button variant={mode === "day" ? "default" : "outline"} size="sm" type="button" onClick={() => setMode("day")}>
            Day
          </Button>
          <Button variant={mode === "week" ? "default" : "outline"} size="sm" type="button" onClick={() => setMode("week")}>
            Week
          </Button>
          <Button size="sm" type="button" onClick={() => setCreating((value) => !value)}>
            New job
          </Button>
        </div>
      </div>

      {creating ? <NewJob crews={crews} date={date} onClose={() => setCreating(false)} onCreated={load} /> : null}
      {error ? (
        <div className="mt-4 rounded-lg border border-attention/30 bg-white p-4 text-sm">
          <p>{error}</p>
          <Button className="mt-3" size="sm" type="button" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      ) : null}
      {loading ? <p className="mt-6 text-sm text-muted">Loading the board…</p> : null}

      {!loading && unscheduled.length ? (
        <section className="mt-5">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Unscheduled</h2>
          <div className="mt-2 flex gap-2 overflow-x-auto pb-2">
            {unscheduled.map((job) => (
              <JobCard key={job.id} job={job} crews={crews} onAssign={(crewId) => void dropOnCrew(job.id, crewId)} />
            ))}
          </div>
        </section>
      ) : null}

      {mode === "day" ? (
        <div className="mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {columns.map((column) => {
            const columnJobs = jobs.filter((job) => (job.crew?.id ?? "") === column.id);
            return (
              <section
                key={column.id || "none"}
                className="min-h-48 rounded-xl border border-dashed border-line bg-panel/60 p-3"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  const jobId = event.dataTransfer.getData("text/job-id");
                  if (jobId) void dropOnCrew(jobId, column.id);
                }}
              >
                <header className="mb-3">
                  <h2 className="display text-2xl">{column.name}</h2>
                  <p className="text-xs text-muted">{column.leadName || "No lead"} · {formatDayKey(date)}</p>
                </header>
                {columnJobs.length === 0 ? <p className="text-sm text-muted">Nothing on this crew.</p> : null}
                <div className="space-y-2">
                  {columnJobs.map((job) => (
                    <JobCard key={job.id} job={job} crews={crews} onAssign={(crewId) => void dropOnCrew(job.id, crewId)} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="mt-5 flex gap-3 overflow-x-auto pb-4">
          {days.map((day) => (
            <section
              key={day}
              className="w-64 shrink-0 rounded-xl border border-dashed border-line bg-panel/60 p-3"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                const jobId = event.dataTransfer.getData("text/job-id");
                if (jobId) void dropOnDay(jobId, day);
              }}
            >
              <h2 className="display text-2xl">{formatDayKey(day)}</h2>
              <div className="mt-3 space-y-2">
                {allJobs
                  .filter((job) => coversDate(job.scheduledStart, job.scheduledEnd, day, companyTz()))
                  .map((job) => (
                    <JobCard key={job.id} job={job} crews={crews} onAssign={(crewId) => void dropOnCrew(job.id, crewId)} />
                  ))}
              </div>
            </section>
          ))}
        </div>
      )}
      {!loading && jobs.length === 0 && unscheduled.length === 0 ? (
        <p className="mt-8 max-w-xl text-sm text-muted">No jobs yet. They show up when a Field Management opportunity moves to Job Scheduled, or when the office adds one here.</p>
      ) : null}
    </div>
  );
}

function JobCard({ job, crews, onAssign }: { job: Job; crews: Crew[]; onAssign: (crewId: string) => void }) {
  const when = job.scheduledStart ? formatTimeInZone(new Date(job.scheduledStart), companyTz()) : "Unscheduled";
  return (
    <article
      draggable
      onDragStart={(event) => event.dataTransfer.setData("text/job-id", job.id)}
      className="cursor-grab rounded-lg border border-line bg-panel p-3 shadow-sm"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-muted">{when} · {job.number}</p>
          <Link href={`/jobs/${job.id}`} className="font-semibold text-ink hover:text-accent">
            {job.customer.firstName} {job.customer.lastName}
          </Link>
          <p className="text-sm text-muted">{job.city || "No city"} · {job.areaType?.replace("_", " ") || "Floor"}</p>
        </div>
        <Badge status={job.status as JobStatus}>{JOB_STATUS_LABEL[job.status]}</Badge>
      </div>
      {job.needsAttentionReason ? <p className="mt-2 text-xs text-attention">{job.needsAttentionReason}</p> : null}
      <label className="mt-3 block text-xs text-muted">
        Crew
        <select
          className="mt-1 h-9 w-full rounded-md border border-line bg-white px-2 text-sm text-ink"
          value={job.crew?.id ?? ""}
          onChange={(event) => onAssign(event.target.value)}
        >
          <option value="">Unassigned</option>
          {crews.map((crew) => (
            <option key={crew.id} value={crew.id}>
              {crew.name}
            </option>
          ))}
        </select>
      </label>
    </article>
  );
}

function NewJob({ crews, date, onClose, onCreated }: { crews: Crew[]; date: string; onClose: () => void; onCreated: () => Promise<void> }) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(form: FormData) {
    setPending(true);
    setError("");
    try {
      const stamp = chicagoStamp(date, 8);
      await api("/jobs", {
        method: "POST",
        body: JSON.stringify({
          firstName: form.get("firstName"),
          lastName: form.get("lastName"),
          phone: form.get("phone"),
          address1: form.get("address1"),
          city: form.get("city") || null,
          state: null,
          areaType: form.get("areaType"),
          squareFootage: form.get("squareFootage"),
          color: form.get("color"),
          crewId: form.get("crewId") || null,
          ...stamp,
        }),
      });
      await onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't create the job.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="mt-4 grid gap-3 rounded-xl border border-line bg-panel p-4 md:grid-cols-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      <div>
        <Label htmlFor="firstName">First name</Label>
        <Input id="firstName" name="firstName" required />
      </div>
      <div>
        <Label htmlFor="lastName">Last name</Label>
        <Input id="lastName" name="lastName" />
      </div>
      <div>
        <Label htmlFor="phone">Phone</Label>
        <Input id="phone" name="phone" />
      </div>
      <div>
        <Label htmlFor="address1">Address</Label>
        <Input id="address1" name="address1" required />
      </div>
      <div>
        <Label htmlFor="city">City</Label>
        <Input id="city" name="city" placeholder="Company city if blank" />
      </div>
      <div>
        <Label htmlFor="areaType">Area</Label>
        <select id="areaType" name="areaType" className="h-10 w-full rounded-md border border-line bg-panel px-3 text-sm">
          <option value="garage">Garage</option>
          <option value="patio">Patio</option>
          <option value="pool_deck">Pool deck</option>
          <option value="other">Other</option>
        </select>
      </div>
      <div>
        <Label htmlFor="squareFootage">Sq ft</Label>
        <Input id="squareFootage" name="squareFootage" type="number" />
      </div>
      <div>
        <Label htmlFor="crewId">Crew</Label>
        <select id="crewId" name="crewId" className="h-10 w-full rounded-md border border-line bg-panel px-3 text-sm">
          <option value="">Unassigned</option>
          {crews.map((crew) => (
            <option key={crew.id} value={crew.id}>
              {crew.name}
            </option>
          ))}
        </select>
      </div>
      <div className="md:col-span-4 flex items-center gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : `Add on ${formatDayKey(date)}`}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        {error ? <p className="text-sm text-attention">{error}</p> : null}
      </div>
    </form>
  );
}
