"use client";

import { Fragment, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { DeleteButton } from "@/components/confirm-delete";
import { money } from "@/lib/palette";
import { downloadCsv } from "@/lib/csv";
import { STATUS_CLASS, STATUS_LABEL, mapLink, type EditRequest, type JobChoice, type Shift, type Timesheet } from "@/lib/timeTypes";
import { clockTime, dayLabel, fromZonedInput, hoursLabel, toZonedInput } from "@/lib/zoned";

type EditDraft = { shiftId: string | null; userId: string; clockIn: string; clockOut: string; breakMinutes: string; jobId: string; reason: string };
type History = { action: string; detail: string | null; at: string; by: string | null }[];

export default function TimesheetsPage() {
  const [week, setWeek] = useState("");
  const [sheet, setSheet] = useState<Timesheet | null>(null);
  const [requests, setRequests] = useState<EditRequest[]>([]);
  const [jobs, setJobs] = useState<JobChoice[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const [history, setHistory] = useState<{ shiftId: string; items: History } | null>(null);
  const [rates, setRates] = useState<Record<string, string>>({});
  const [burdens, setBurdens] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  function load(target = week) {
    api<Timesheet>(`/time/timesheet${target ? `?week=${target}` : ""}`)
      .then((data) => {
        setSheet(data);
        setRates(Object.fromEntries(data.summary.map((person) => [person.userId, person.hourlyRate == null ? "" : String(person.hourlyRate)])));
        setBurdens(Object.fromEntries(data.summary.map((person) => [person.userId, person.burdenPercent == null ? "" : String(person.burdenPercent)])));
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Didn't load."));
    api<{ requests: EditRequest[] }>("/time/requests?status=pending").then((data) => setRequests(data.requests)).catch(() => undefined);
  }

  useEffect(() => {
    load();
    api<{ jobs: JobChoice[] }>("/time/clock").then((data) => setJobs(data.jobs)).catch(() => undefined);
  }, []);

  async function call(path: string, method: string, body: unknown, done: string) {
    setError("");
    try {
      const result = await api<{ approved?: number; skipped?: string[] }>(path, { method, body: JSON.stringify(body) });
      const skipped = result.skipped?.length ? ` Skipped ${result.skipped.length}: ${result.skipped.map((item) => item.split(": ")[1]).filter((v, i, a) => a.indexOf(v) === i).join("; ")}.` : "";
      setMessage(`${done}${result.approved !== undefined ? ` (${result.approved} approved)` : ""}.${skipped}`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work.");
    }
  }

  async function saveDraft() {
    if (!draft || !sheet) return;
    const tz = sheet.week.timezone;
    const body = {
      userId: draft.userId,
      clockIn: fromZonedInput(draft.clockIn, tz),
      clockOut: fromZonedInput(draft.clockOut, tz),
      breakMinutes: draft.breakMinutes === "" ? null : Number(draft.breakMinutes),
      jobId: draft.jobId === "__keep" ? undefined : draft.jobId || null,
      reason: draft.reason,
    };
    if (draft.shiftId) await call(`/time/shifts/${draft.shiftId}`, "PATCH", body, "Entry updated");
    else await call("/time/shifts", "POST", body, "Time added and approved");
    setDraft(null);
  }

  async function showHistory(shiftId: string) {
    if (history?.shiftId === shiftId) return setHistory(null);
    const data = await api<{ history: History }>(`/time/shifts/${shiftId}/history`);
    setHistory({ shiftId, items: data.history });
  }

  if (!sheet) {
    return (
      <div>
        <h1 className="text-2xl font-medium">Timesheets</h1>
        <p className="mt-2 text-xs text-muted">{error || "Loading…"}</p>
      </div>
    );
  }
  const tz = sheet.week.timezone;
  const go = (key: string) => {
    setWeek(key);
    setOpen(null);
    load(key);
  };

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-medium">Timesheets</h1>
          <p className="mt-1 text-xs text-muted">Review and approve your team's hours. Approved hours feed labor cost into job profit{sheet.canSeePay ? " and the Profit page" : ""}.</p>
        </div>
        <div className="flex items-center gap-2 text-[12px]">
          <Button type="button" size="sm" variant="outline" onClick={() => go(sheet.week.prev)}>‹ Prev</Button>
          <span className="min-w-[9rem] text-center font-medium">{sheet.week.label}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => go(sheet.week.next)}>Next ›</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => go("")}>This week</Button>
          {sheet.canSeePay ? <Button type="button" size="sm" variant="outline" data-testid="payroll-csv" onClick={() => void downloadCsv(`week=${sheet.week.start}`, "/time/payroll.csv").catch(() => setError("The payroll export didn't download."))}>Payroll CSV</Button> : null}
        </div>
      </div>
      {error ? <p className="mt-2 rounded bg-red-50 px-3 py-2 text-xs text-attention">{error}</p> : null}
      {message ? <p className="mt-2 rounded bg-tint px-3 py-2 text-xs">{message}</p> : null}

      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card label="Total hours" value={sheet.totals.hours.toFixed(2)} />
        <Card label="Approved hours" value={sheet.totals.approvedHours.toFixed(2)} />
        <Card label="Entries waiting for approval" value={String(sheet.totals.pending)} />
        {sheet.canSeePay ? <Card label="Approved labor cost" value={money(sheet.totals.laborCost ?? 0)} tag="Owner only" /> : <Card label="Change requests" value={String(requests.length)} />}
      </div>

      {requests.length ? (
        <section className="mt-4 rounded-lg border border-amber-200 bg-amber-50/40 p-3">
          <h2 className="text-sm font-medium">Change requests ({requests.length})</h2>
          <ul className="mt-2 space-y-2 text-[12px]">
            {requests.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-line bg-white p-2">
                <div>
                  <p className="font-medium">{item.userName} · {item.kind === "add" ? "Add missed time" : item.kind === "delete" ? "Delete entry" : "Change entry"}</p>
                  <p className="text-muted">
                    {item.current ? <>Now: {item.current.clockIn ? `${dayLabel(item.current.clockIn, tz)} ${clockTime(item.current.clockIn, tz)}` : ""} – {item.current.clockOut ? clockTime(item.current.clockOut, tz) : "still open"}{item.current.jobNumber ? ` · ${item.current.jobNumber}` : ""} → </> : null}
                    Asked for: {item.proposed.clockIn ? `${dayLabel(item.proposed.clockIn, tz)} ${clockTime(item.proposed.clockIn, tz)}` : "same start"} – {item.proposed.clockOut ? clockTime(item.proposed.clockOut, tz) : "same end"}{item.proposed.breakMinutes != null ? ` · ${item.proposed.breakMinutes}m break` : ""}{item.proposed.jobNumber ? ` · ${item.proposed.jobNumber}` : ""}
                  </p>
                  <p>“{item.reason}”</p>
                </div>
                <div className="flex gap-2">
                  <Button type="button" size="sm" onClick={() => void call(`/time/requests/${item.id}/review`, "POST", { decision: "approve" }, `Approved ${item.userName}'s request`)}>Approve</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => { const note = window.prompt("Reason for rejecting (shown to the team member)") ?? ""; void call(`/time/requests/${item.id}/review`, "POST", { decision: "reject", note }, `Rejected ${item.userName}'s request`); }}>Reject</Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="spl-table-wrap mt-4 overflow-x-auto rounded-lg border border-line bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
          <h2 className="text-sm font-medium">Team hours</h2>
          <div className="flex gap-2">
            {sheet.canManage ? <>
            <Button type="button" size="sm" variant="outline" onClick={() => setDraft({ shiftId: null, userId: sheet.summary[0]?.userId ?? "", clockIn: "", clockOut: "", breakMinutes: "0", jobId: "", reason: "" })}>Add time</Button>
            <Button type="button" size="sm" disabled={!sheet.totals.pending} onClick={() => void call("/time/approve", "POST", { week: sheet.week.start }, "Week approved")}>Approve all ({sheet.totals.pending})</Button>
            </> : null}
          </div>
        </div>
        {draft ? (
          <div className="border-b border-line bg-paper p-3 text-[12px]">
            <p className="font-medium">{draft.shiftId ? "Edit entry" : "Add time"} <span className="font-normal text-muted">· saved as approved, with your reason in the history</span></p>
            <div className="mt-2 grid gap-2 sm:grid-cols-5">
              <label className="grid gap-1">Team member
                <select aria-label="Team member" className="h-8 rounded border border-line bg-white px-2" disabled={Boolean(draft.shiftId)} value={draft.userId} onChange={(event) => setDraft({ ...draft, userId: event.target.value })}>
                  {sheet.summary.map((person) => <option key={person.userId} value={person.userId}>{person.name}</option>)}
                </select>
              </label>
              <label className="grid gap-1">Clock in<input aria-label="Clock in time" type="datetime-local" className="h-8 rounded border border-line px-2" value={draft.clockIn} onChange={(event) => setDraft({ ...draft, clockIn: event.target.value })} /></label>
              <label className="grid gap-1">Clock out<input aria-label="Clock out time" type="datetime-local" className="h-8 rounded border border-line px-2" value={draft.clockOut} onChange={(event) => setDraft({ ...draft, clockOut: event.target.value })} /></label>
              <label className="grid gap-1">Unpaid break (min)<input aria-label="Break minutes" type="number" min={0} max={240} className="h-8 rounded border border-line px-2" value={draft.breakMinutes} onChange={(event) => setDraft({ ...draft, breakMinutes: event.target.value })} /></label>
              <label className="grid gap-1">Job
                <select aria-label="Entry job" className="h-8 rounded border border-line bg-white px-2" value={draft.jobId} onChange={(event) => setDraft({ ...draft, jobId: event.target.value })}>
                  {draft.shiftId ? <option value="__keep">Keep the same</option> : null}
                  <option value="">No job (shop / office)</option>
                  {jobs.map((job) => <option key={job.id} value={job.id}>{job.label}</option>)}
                </select>
              </label>
            </div>
            <label className="mt-2 grid gap-1">Reason (required, kept in the history)<input aria-label="Reason" className="h-8 rounded border border-line px-2" value={draft.reason} onChange={(event) => setDraft({ ...draft, reason: event.target.value })} /></label>
            <div className="mt-2 flex gap-2">
              <Button type="button" size="sm" disabled={!draft.reason.trim() || !draft.clockIn} onClick={() => void saveDraft()}>Save</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
            </div>
          </div>
        ) : null}
        <table className="w-full min-w-[60rem] text-left text-[12px]">
          <thead className="text-[11px] text-muted">
            <tr>
              <th className="px-3 py-2">Team member</th>
              {sheet.week.days.map((day) => <th key={day.key} className="text-right">{day.label.replace(/,.*/, "")}</th>)}
              <th className="text-right">Total</th>
              <th className="text-right">Approved</th>
              {sheet.canSeePay ? <><th className="pl-4">Rate / hr</th><th className="pl-2" title="Employer costs on top of pay: payroll taxes, workers' comp, benefits">Burden %</th><th className="text-right">Labor</th></> : null}
              <th className="px-3">Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sheet.summary.map((person) => {
              const mine = sheet.entries.filter((entry) => entry.userId === person.userId);
              const expanded = open === person.userId;
              return (
                <Fragment key={person.userId}>
                  <tr className="border-t border-line hover:bg-paper">
                    <td className="px-3 py-2">
                      <button type="button" className="text-left font-medium" onClick={() => setOpen(expanded ? null : person.userId)}>{expanded ? "▾" : "▸"} {person.name}</button>
                      <p className="text-[10px] text-muted">{person.role.replace("_", " ")}{person.payType === "salary" ? " · salary" : ""}</p>
                    </td>
                    {sheet.week.days.map((day) => <td key={day.key} className="text-right tabular-nums">{person.byDay[day.key] ? person.byDay[day.key].toFixed(2) : <span className="text-muted">–</span>}</td>)}
                    <td className="text-right font-semibold tabular-nums">{person.total.toFixed(2)}{person.overtime > 0 ? <span className="ml-1 rounded bg-red-50 px-1 text-[10px] text-attention" title="Over 40 hours this week">OT {person.overtime.toFixed(1)}</span> : null}</td>
                    <td className="text-right tabular-nums">{person.approvedHours.toFixed(2)}</td>
                    {sheet.canSeePay ? (
                      <>
                        <td className="pl-4">
                          <span className="inline-flex items-center gap-1">$<input aria-label={`Hourly rate for ${person.name}`} className="h-7 w-16 rounded border border-line px-1 text-right" inputMode="decimal" value={rates[person.userId] ?? ""} placeholder="—" onChange={(event) => setRates({ ...rates, [person.userId]: event.target.value })} onBlur={() => { const value = rates[person.userId] ?? ""; if (value === (person.hourlyRate == null ? "" : String(person.hourlyRate))) return; void call(`/time/pay/${person.userId}`, "PATCH", { hourlyRate: value === "" ? null : Number(value), payType: value === "" ? person.payType : "hourly" }, `Rate saved for ${person.name}. It applies the next time hours are approved`); }} /></span>
                        </td>
                        <td className="pl-2">
                          <span className="inline-flex items-center gap-1"><input aria-label={`Burden percent for ${person.name}`} className="h-7 w-12 rounded border border-line px-1 text-right" inputMode="decimal" value={burdens[person.userId] ?? ""} placeholder="0" onChange={(event) => setBurdens({ ...burdens, [person.userId]: event.target.value })} onBlur={() => { const value = burdens[person.userId] ?? ""; if (value === (person.burdenPercent == null ? "" : String(person.burdenPercent))) return; void call(`/time/pay/${person.userId}`, "PATCH", { burdenPercent: value === "" ? null : Number(value) }, `Burden saved for ${person.name}. Job costs use the loaded rate`); }} />%</span>
                          {person.loadedRate != null && person.burdenPercent ? <p className="text-[10px] text-muted">{money(person.loadedRate)}/hr loaded</p> : null}
                        </td>
                        <td className="text-right tabular-nums">{money(person.laborCost ?? 0)}</td>
                      </>
                    ) : null}
                    <td className="px-3">
                      {person.openCount ? <Badge className="bg-tint text-accent">Clocked in</Badge> : null}
                      {person.pendingCount ? <Badge className="bg-amber-50 text-amber-800">{person.pendingCount} to approve</Badge> : null}
                      {!person.openCount && !person.pendingCount && person.total > 0 ? <Badge className="bg-emerald-50 text-emerald-700">Approved</Badge> : null}
                    </td>
                    <td className="pr-3 text-right">{person.pendingCount && person.userId === sheet.viewer.id && !sheet.viewer.canApproveOwn ? <span className="text-[10px] text-muted">An owner approves your time</span> : person.pendingCount ? <Button type="button" size="sm" variant="outline" onClick={() => void call("/time/approve", "POST", { week: sheet.week.start, userId: person.userId }, `${person.name}'s week approved`)}>Approve</Button> : null}</td>
                  </tr>
                  {expanded ? (
                    <tr className="bg-paper">
                      <td colSpan={sheet.week.days.length + (sheet.canSeePay ? 7 : 5)} className="px-3 py-2">
                        {mine.length === 0 ? <p className="text-muted">No entries this week.</p> : null}
                        <table className="w-full text-[11px]">
                          <tbody>
                            {mine.map((entry) => (
                              <Fragment key={entry.id}>
                                <EntryLine entry={entry} tz={tz} canManage={sheet.canManage} canSeePay={sheet.canSeePay} canApprove={entry.userId !== sheet.viewer.id || sheet.viewer.canApproveOwn}
                                  onApprove={() => void call("/time/approve", "POST", { shiftIds: [entry.id] }, "Entry approved")}
                                  onUnapprove={() => void call(`/time/shifts/${entry.id}/unapprove`, "POST", {}, "Approval removed")}
                                  onEdit={() => setDraft({ shiftId: entry.id, userId: entry.userId, clockIn: toZonedInput(entry.clockIn, tz), clockOut: toZonedInput(entry.clockOut, tz), breakMinutes: String(entry.breakMinutes), jobId: "__keep", reason: "" })}
                                  onHistory={() => void showHistory(entry.id)}
                                  onDeleted={() => { setMessage("Time entry deleted. Restore it from Settings › Recently deleted if that was a mistake."); load(); }} />
                                {history?.shiftId === entry.id ? (
                                  <tr><td colSpan={9} className="pb-2 pl-6 text-muted">{history.items.map((item, index) => <p key={index}>{new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(item.at))} · {item.by ?? "System"} · {item.action.replace(/_/g, " ")}{item.detail ? ` · ${item.detail}` : ""}</p>)}</td></tr>
                                ) : null}
                              </Fragment>
                            ))}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </section>
      <p className="mt-2 text-[11px] text-muted">Weeks run Monday to Sunday ({tz.replace("_", " ")}). OT flags hours over 40 in the week; it is not payroll. Rates are saved on each entry when it's approved{sheet.canSeePay ? "" : " (owner only)"}.</p>
    </div>
  );
}

function Card({ label, value, tag }: { label: string; value: string; tag?: string }) {
  return (
    <div className="rounded-lg border border-line bg-white p-3">
      <p className="text-[11px] text-muted">{label}{tag ? <span className="ml-1 rounded-full bg-tint px-1.5 text-[9px] font-semibold text-accent">{tag}</span> : null}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}

function Badge({ className, children }: { className: string; children: React.ReactNode }) {
  return <span className={`mr-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ${className}`}>{children}</span>;
}

function EntryLine({ entry, tz, canManage, canSeePay, canApprove, onApprove, onUnapprove, onEdit, onHistory, onDeleted }: { entry: Shift; tz: string; canManage: boolean; canSeePay: boolean; canApprove: boolean; onApprove: () => void; onUnapprove: () => void; onEdit: () => void; onHistory: () => void; onDeleted: () => void }) {
  const inMap = mapLink(entry.location?.in);
  const outMap = mapLink(entry.location?.out);
  return (
    <tr className="border-b border-line last:border-0">
      <td className="py-1.5 pr-2">{dayLabel(entry.clockIn, tz)}</td>
      <td className="pr-2">{clockTime(entry.clockIn, tz)} – {entry.clockOut ? clockTime(entry.clockOut, tz) : "now"}</td>
      <td className="pr-2">{entry.breakMinutes ? `${entry.breakMinutes}m break` : "no break"}</td>
      <td className="pr-2">{entry.job ? `${entry.job.number}${entry.job.title ? ` · ${entry.job.title}` : ""}` : "Shop / office"}</td>
      <td className="pr-2 text-right tabular-nums">{hoursLabel(entry.hours)}{canSeePay && entry.laborCost != null ? ` · ${money(entry.laborCost)}` : ""}</td>
      <td className="pr-2">
        {inMap ? <a className="text-accent" href={inMap} target="_blank" rel="noreferrer">In 📍</a> : null}
        {outMap ? <a className="ml-2 text-accent" href={outMap} target="_blank" rel="noreferrer">Out 📍</a> : null}
        {!inMap && !outMap ? <span className="text-muted">No GPS</span> : null}
      </td>
      <td className="pr-2">{entry.note ? <span className="text-muted">{entry.note}</span> : null}{entry.origin === "manual" ? <span className="ml-1 text-muted">(added by office)</span> : null}</td>
      <td className="pr-2"><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${STATUS_CLASS[entry.status]}`}>{STATUS_LABEL[entry.status]}</span>{entry.approvedBy ? <span className="ml-1 text-muted">by {entry.approvedBy}</span> : null}</td>
      <td className="whitespace-nowrap text-right">
        {entry.status === "closed" && canApprove ? <button type="button" className="mr-2 text-accent" onClick={onApprove}>Approve</button> : null}
        {entry.status === "approved" && canApprove ? <button type="button" className="mr-2 text-muted" onClick={onUnapprove}>Unapprove</button> : null}
        {canManage ? <button type="button" className="mr-2 text-accent" onClick={onEdit}>Edit</button> : null}
        <button type="button" className="text-muted" onClick={onHistory}>History</button>
        {canManage && entry.status !== "open" ? <DeleteButton kind="time_shift" id={entry.id} noun="time entry" variant="ghost" className="ml-1 h-5 px-2 text-[11px] text-attention" onDeleted={onDeleted} /> : null}
      </td>
    </tr>
  );
}
