"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError, api, type Session } from "@/lib/api";
import { STATUS_CLASS, STATUS_LABEL, mapLink, type ClockStatus, type EditRequest, type Shift, type Timesheet } from "@/lib/timeTypes";
import { clockTime, dayLabel, fromZonedInput, hoursLabel, toZonedInput } from "@/lib/zoned";
import { companyTz, useCompanyTimeZone } from "@/lib/company-tz";

type Coords = { lat: number; lng: number; accuracy: number } | null;

function getLocation(): Promise<Coords> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)), accuracy: Math.round(pos.coords.accuracy) }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 },
    );
  });
}

type Draft = { shiftId: string | null; kind: "change" | "add"; clockIn: string; clockOut: string; breakMinutes: string; jobId: string; reason: string };

export default function TimeClockPage() {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const [status, setStatus] = useState<ClockStatus | null>(null);
  const [sheet, setSheet] = useState<Timesheet | null>(null);
  const [requests, setRequests] = useState<EditRequest[]>([]);
  const [me, setMe] = useState<Session["user"] | null>(null);
  const [jobId, setJobId] = useState("");
  const [useGps, setUseGps] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tick, setTick] = useState(0);

  function load() {
    api<ClockStatus>("/time/clock").then(setStatus).catch((err) => setError(err instanceof Error ? err.message : "Didn't load."));
    api<Session>("/auth/me")
      .then((session) => {
        setMe(session.user);
        return api<Timesheet>(`/time/timesheet?userId=${session.user.id}`);
      })
      .then(setSheet)
      .catch(() => undefined);
    api<{ requests: EditRequest[] }>("/time/requests").then((data) => setRequests(data.requests)).catch(() => undefined);
  }

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 30000);
    return () => clearInterval(timer);
  }, []);

  async function act(path: string, body: Record<string, unknown> = {}, done = "") {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const coords = useGps && (path.includes("clock-") ) ? await getLocation() : null;
      const next = await api<ClockStatus>(path, { method: "POST", body: JSON.stringify({ ...body, ...(coords ?? {}) }) });
      setStatus(next);
      setMessage(done + (useGps && path.includes("clock-") ? (coords ? " Location stamped." : " Location wasn't available, so none was saved.") : ""));
      load();
    } catch (err) {
      // The clock may have changed somewhere else (another tab, a manager edit, or the demo resetting),
      // so pull the real status instead of leaving stale buttons on screen.
      const stale = err instanceof ApiError && err.status === 409;
      setError(stale ? `${err.message} Your time clock changed since this page loaded, so it has been refreshed. Check the status below and try again.` : err instanceof Error ? err.message : "That didn't work.");
      load();
    } finally {
      setBusy(false);
    }
  }

  async function sendRequest() {
    if (!draft || !status) return;
    setError("");
    try {
      await api("/time/requests", {
        method: "POST",
        body: JSON.stringify({
          kind: draft.kind,
          shiftId: draft.shiftId,
          clockIn: fromZonedInput(draft.clockIn, status.timezone),
          clockOut: fromZonedInput(draft.clockOut, status.timezone),
          breakMinutes: draft.breakMinutes === "" ? null : Number(draft.breakMinutes),
          ...(draft.jobId !== "__keep" ? { jobId: draft.jobId || null } : {}),
          reason: draft.reason,
        }),
      });
      setDraft(null);
      setMessage("Sent to your manager for approval.");
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't send.");
    }
  }

  const tz = status?.timezone ?? companyTz();
  const current = status?.current ?? null;
  // Live timer: recompute open hours from the clock-in time.
  void tick;
  const liveHours = current ? Math.max(0, (Date.now() - new Date(current.clockIn).getTime()) / 3_600_000 - current.breakMinutes / 60) : 0;
  const entries = (sheet?.entries ?? []).slice().reverse();
  const pendingIds = new Set(requests.filter((item) => item.status === "pending").map((item) => item.shiftId));

  return (
    <div className="max-w-4xl">
      <h1 className="text-2xl font-medium">Time clock</h1>
      <p className="mt-1 text-xs text-muted">Clock in and out, take breaks, and see your hours. Your manager approves your time each week.{me ? ` Signed in as ${me.name}.` : ""}</p>
      {error ? <p className="mt-2 rounded bg-red-50 px-3 py-2 text-xs text-attention">{error}</p> : null}
      {message ? <p className="mt-2 rounded bg-tint px-3 py-2 text-xs">{message}</p> : null}

      <section className="mt-4 rounded-lg border border-line bg-white p-4">
        {current ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${current.onBreak ? "bg-amber-50 text-amber-800" : "bg-tint text-accent"}`}>{current.onBreak ? "On break" : "Clocked in"}</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums">{hoursLabel(liveHours)}</p>
              <p className="mt-1 text-xs text-muted">
                Since {clockTime(current.clockIn, tz)}
                {current.job ? ` · ${current.job.number} ${current.job.title ? `· ${current.job.title}` : ""}` : " · No job (shop, travel or office)"}
                {current.location?.in ? " · Location stamped" : ""}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {current.onBreak ? (
                <Button type="button" variant="outline" disabled={busy} onClick={() => void act("/time/break/end", {}, "Break ended.")}>End break</Button>
              ) : (
                <Button type="button" variant="outline" disabled={busy} onClick={() => void act("/time/break/start", {}, "Break started. Breaks are unpaid.")}>Start break</Button>
              )}
              <Button type="button" variant="danger" disabled={busy} onClick={() => void act("/time/clock-out", {}, "Clocked out.")}>Clock out</Button>
            </div>
          </div>
        ) : (
          <div>
            <p className="text-sm font-medium">You're clocked out.</p>
            <p className="mt-1 text-xs text-muted">Pick a job if you're working on one. Leave it empty for shop time, travel or office work.</p>
          </div>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-[12px]">
          <select aria-label="Job" className="h-9 min-w-[16rem] rounded border border-line bg-white px-2" value={jobId} onChange={(event) => setJobId(event.target.value)}>
            <option value="">No job (shop, travel, office)</option>
            {(status?.jobs ?? []).map((job) => <option key={job.id} value={job.id}>{job.today ? "Today · " : ""}{job.label}</option>)}
          </select>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={useGps} onChange={(event) => setUseGps(event.target.checked)} /> Stamp my location
          </label>
          {current ? (
            <Button type="button" variant="outline" disabled={busy || (current.job?.id ?? "") === jobId} onClick={() => void act("/time/clock-in", { jobId: jobId || null }, "Switched. Your last entry closed and a new one started.")}>Switch to this job</Button>
          ) : (
            <Button type="button" size="lg" disabled={busy || !status} onClick={() => void act("/time/clock-in", { jobId: jobId || null }, "Clocked in.")}>Clock in</Button>
          )}
        </div>
        <p className="mt-2 text-[11px] text-muted">Location is optional. Your browser asks first, and only managers and you can see it.</p>
      </section>

      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Today" value={hoursLabel((status?.todayHours ?? 0))} />
        <Stat label={`This week (${status?.week.label ?? ""})`} value={hoursLabel(status?.weekHours ?? 0)} />
        <Stat label="Approved this week" value={hoursLabel(sheet?.totals.approvedHours ?? 0)} />
        <Stat label="Waiting for approval" value={String(sheet?.totals.pending ?? 0)} />
      </div>

      <section className="spl-table-wrap mt-4 rounded-lg border border-line bg-white">
        <div className="flex items-center justify-between border-b border-line px-3 py-2">
          <h2 className="text-sm font-medium">My entries this week</h2>
          <Button type="button" size="sm" variant="outline" onClick={() => setDraft({ shiftId: null, kind: "add", clockIn: "", clockOut: "", breakMinutes: "0", jobId: "", reason: "" })}>Add missed time</Button>
        </div>
        {draft ? (
          <div className="border-b border-line bg-paper p-3 text-[12px]">
            <p className="font-medium">{draft.kind === "add" ? "Add missed time" : "Request a change"} <span className="font-normal text-muted">· your manager approves it</span></p>
            <div className="mt-2 grid gap-2 sm:grid-cols-4">
              <label className="grid gap-1">Clock in<input aria-label="Clock in time" type="datetime-local" className="h-8 rounded border border-line px-2" value={draft.clockIn} onChange={(event) => setDraft({ ...draft, clockIn: event.target.value })} /></label>
              <label className="grid gap-1">Clock out<input aria-label="Clock out time" type="datetime-local" className="h-8 rounded border border-line px-2" value={draft.clockOut} onChange={(event) => setDraft({ ...draft, clockOut: event.target.value })} /></label>
              <label className="grid gap-1">Unpaid break (min)<input aria-label="Break minutes" type="number" min={0} max={240} className="h-8 rounded border border-line px-2" value={draft.breakMinutes} onChange={(event) => setDraft({ ...draft, breakMinutes: event.target.value })} /></label>
              <label className="grid gap-1">Job
                <select aria-label="Request job" className="h-8 rounded border border-line bg-white px-2" value={draft.jobId} onChange={(event) => setDraft({ ...draft, jobId: event.target.value })}>
                  {draft.kind === "change" ? <option value="__keep">Keep the same</option> : null}
                  <option value="">No job</option>
                  {(status?.jobs ?? []).map((job) => <option key={job.id} value={job.id}>{job.label}</option>)}
                </select>
              </label>
            </div>
            <label className="mt-2 grid gap-1">Reason (required)<input aria-label="Reason" className="h-8 rounded border border-line px-2" placeholder="Forgot to clock out, phone died…" value={draft.reason} onChange={(event) => setDraft({ ...draft, reason: event.target.value })} /></label>
            <div className="mt-2 flex gap-2">
              <Button type="button" size="sm" disabled={!draft.reason.trim()} onClick={() => void sendRequest()}>Send for approval</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
            </div>
          </div>
        ) : null}
        <table className="w-full text-left text-[12px]">
          <thead className="text-[11px] text-muted">
            <tr><th className="px-3 py-2">Day</th><th>In</th><th>Out</th><th className="hidden sm:table-cell">Break</th><th>Job</th><th className="text-right">Hours</th><th className="px-3">Status</th><th /></tr>
          </thead>
          <tbody>
            {entries.length === 0 ? <tr><td className="px-3 py-3 text-muted" colSpan={8}>No time yet this week.</td></tr> : null}
            {entries.map((entry) => (
              <EntryRow key={entry.id} entry={entry} tz={tz} pending={pendingIds.has(entry.id)} onChange={() => setDraft({ shiftId: entry.id, kind: "change", clockIn: toZonedInput(entry.clockIn, tz), clockOut: toZonedInput(entry.clockOut, tz), breakMinutes: String(entry.breakMinutes), jobId: "__keep", reason: "" })} />
            ))}
          </tbody>
        </table>
      </section>

      {requests.length ? (
        <section className="mt-4 rounded-lg border border-line bg-white p-3">
          <h2 className="text-sm font-medium">My change requests</h2>
          <ul className="mt-2 space-y-1 text-[12px]">
            {requests.slice(0, 10).map((item) => (
              <li key={item.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-1 last:border-0">
                <span>{item.kind === "add" ? "Add" : item.kind === "delete" ? "Delete" : "Change"} · {item.proposed.clockIn ? `${dayLabel(item.proposed.clockIn, tz)} ${clockTime(item.proposed.clockIn, tz)}` : item.current?.clockIn ? dayLabel(item.current.clockIn, tz) : ""}{item.proposed.clockOut ? ` – ${clockTime(item.proposed.clockOut, tz)}` : ""} · {item.reason}</span>
                <span className={item.status === "pending" ? "text-amber-800" : item.status === "approved" ? "text-emerald-700" : "text-attention"}>{item.status === "pending" ? "Waiting" : item.status === "approved" ? `Approved${item.reviewedBy ? ` by ${item.reviewedBy}` : ""}` : `Rejected${item.reviewNote ? `: ${item.reviewNote}` : ""}`}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-line bg-white p-3">
      <p className="text-[11px] text-muted">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}

function EntryRow({ entry, tz, pending, onChange }: { entry: Shift; tz: string; pending: boolean; onChange: () => void }) {
  const inMap = mapLink(entry.location?.in);
  return (
    <tr className="border-t border-line">
      <td className="px-3 py-2">{dayLabel(entry.clockIn, tz).replace(/^(\w+), /, "$1 ")}</td>
      <td>{clockTime(entry.clockIn, tz)}{inMap ? <a className="ml-1 text-accent" href={inMap} target="_blank" rel="noreferrer" title="Clock-in location">📍</a> : null}</td>
      <td>{entry.clockOut ? clockTime(entry.clockOut, tz) : "–"}</td>
      <td className="hidden sm:table-cell">{entry.breakMinutes ? `${entry.breakMinutes}m` : "–"}</td>
      <td>{entry.job?.number ?? <span className="text-muted">Shop / office</span>}</td>
      <td className="text-right tabular-nums">{entry.hours.toFixed(2)}</td>
      <td className="px-3"><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${STATUS_CLASS[entry.status]}`}>{STATUS_LABEL[entry.status]}</span></td>
      <td className="pr-3 text-right">
        {pending ? <span className="text-[11px] text-amber-800">Change requested</span> : entry.status !== "open" ? <button type="button" className="text-[11px] text-accent" onClick={onChange}>Request a change</button> : null}
      </td>
    </tr>
  );
}
