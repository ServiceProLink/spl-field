"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { JOB_STATUS_LABEL, displayPhone, formatTimeInZone, zonedTimeToUtc, type JobStatus } from "@serviceprolink/shared";
import { Button } from "@/components/ui/button";
import { API_URL, api, getToken, type Crew, type Job } from "@/lib/api";
import { money } from "@/lib/palette";
import { PaymentBadge } from "@/components/demo-pay-form";
import { JobProfitPanel } from "@/components/job-profit";
import { MemberSelect, ServiceTypeSelect, SourceSelect } from "@/components/pickers";
import { DeleteButton } from "@/components/confirm-delete";

const TZ = "America/Chicago";
const STEPS = ["Schedule", "OMW", "Start", "Finish", "Invoice", "Pay"] as const;

type Detail = Job & {
  checklistItems: { id: string; label: string; completed: boolean; reading: string | null; photoCount: number; requirePhoto: boolean }[];
  photos: { id: string; category: string; takenBy?: string | null }[];
  notes: { id: string; body: string; authorName: string | null; authorId?: string | null }[];
  events: { type: string; detail: string | null; createdAt: string; actorName: string | null }[];
};

function toLocalInput(iso: string | null | undefined) {
  if (!iso) return "";
  const date = new Date(iso);
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

function stepIndex(status: JobStatus, scheduled: boolean): number {
  if (!scheduled) return 0;
  if (status === "en_route") return 1;
  if (status === "in_progress") return 2;
  if (status === "complete") return 3;
  return 0;
}

export default function JobPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [job, setJob] = useState<Detail | null>(null);
  const [me, setMe] = useState("");
  const [editing, setEditing] = useState(false);
  const [noteEdit, setNoteEdit] = useState<{ id: string; body: string } | null>(null);
  const [crews, setCrews] = useState<Crew[]>([]);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [office, setOffice] = useState(false);
  const [saved, setSaved] = useState("");
  const [billing, setBilling] = useState<{ invoice: { id: string; number: string; total: number; paid: number; balance: number; status: string } | null; invoiceStatus: string | null; deposit: { estimateId: string; estimateNumber: string; amount: number; paid: number; status: string } | null } | null>(null);

  async function load() {
    const [jobRes, crewRes] = await Promise.all([api<{ job: Detail }>(`/jobs/${params.id}`), api<{ crews: Crew[] }>("/crews")]);
    setJob(jobRes.job);
    setCrews(crewRes.crews);
    api<NonNullable<typeof billing>>(`/jobs/${params.id}/invoice`).then(setBilling).catch(() => setBilling(null));
  }

  useEffect(() => {
    void load().catch((err) => setError(err instanceof Error ? err.message : "Job didn't load."));
    api<{ user?: { id: string }; features?: { office: boolean } }>("/auth/me").then((session) => { setOffice(Boolean(session.features?.office)); setMe(session.user?.id ?? ""); }).catch(() => setOffice(false));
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

  async function patchJob(body: Record<string, unknown>, done: string) {
    setError("");
    try {
      await api(`/jobs/${params.id}`, { method: "PATCH", body: JSON.stringify(body) });
      setSaved(done);
      await load();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
      return false;
    }
  }

  if (!job) return <p className="text-xs text-muted">{error ? <>{error} <Link className="text-accent" href="/jobs">Back to jobs</Link></> : "Loading job…"}</p>;
  const active = stepIndex(job.status, Boolean(job.scheduledStart));
  const subtotal = job.monetaryValue ?? 0;

  return (
    <div>
      <p className="text-xs text-muted">Jobs &gt; {job.number}</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-medium">Job for {job.customer.firstName} {job.customer.lastName}</h1>
        {office ? (
          <div className="flex gap-2">
            {!editing ? <Button type="button" size="sm" variant="outline" onClick={() => { setEditing(true); setSaved(""); }}>Edit job</Button> : null}
            <DeleteButton kind="job" id={job.id} noun="job" onDeleted={() => router.push("/jobs")} />
          </div>
        ) : null}
      </div>
      {editing ? (
        <form
          className="mt-3 grid gap-2 rounded-lg border border-line bg-white p-3 text-xs sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const local = (key: string) => {
              const value = String(form.get(key) ?? "");
              const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
              return match ? zonedTimeToUtc({ year: +match[1], month: +match[2], day: +match[3], hour: +match[4], minute: +match[5], second: 0 }, TZ).toISOString() : null;
            };
            void patchJob({
              title: String(form.get("title") ?? ""),
              monetaryValue: String(form.get("monetaryValue") ?? "") === "" ? null : Number(form.get("monetaryValue")),
              address1: String(form.get("address1") ?? ""),
              city: String(form.get("city") ?? ""),
              state: String(form.get("state") ?? ""),
              postalCode: String(form.get("postalCode") ?? ""),
              scheduledStart: local("scheduledStart"),
              scheduledEnd: local("scheduledEnd"),
              salesNotes: String(form.get("salesNotes") ?? ""),
              gateCode: String(form.get("gateCode") ?? ""),
            }, "Job saved. The customer was not texted.").then((ok) => { if (ok) setEditing(false); });
          }}
        >
          <h2 className="text-sm font-medium sm:col-span-2">Edit job</h2>
          <label className="grid gap-1">Job title<input name="title" className="h-8 rounded-full border border-line px-3" defaultValue={job.title} required maxLength={200} /></label>
          <label className="grid gap-1">Amount ($)<input name="monetaryValue" type="number" min={0} step="0.01" className="h-8 rounded-full border border-line px-3" defaultValue={job.monetaryValue ?? ""} /></label>
          <label className="grid gap-1 sm:col-span-2">Job site address<input name="address1" className="h-8 rounded-full border border-line px-3" defaultValue={job.address1 ?? ""} maxLength={200} /></label>
          <label className="grid gap-1">City<input name="city" className="h-8 rounded-full border border-line px-3" defaultValue={job.city ?? ""} maxLength={80} /></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="grid gap-1">State<input name="state" className="h-8 rounded-full border border-line px-3" defaultValue={job.state ?? ""} maxLength={40} /></label>
            <label className="grid gap-1">ZIP<input name="postalCode" className="h-8 rounded-full border border-line px-3" defaultValue={job.postalCode ?? ""} maxLength={20} /></label>
          </div>
          <label className="grid gap-1">Starts<input name="scheduledStart" type="datetime-local" className="h-8 rounded-full border border-line px-3" defaultValue={toLocalInput(job.scheduledStart)} /></label>
          <label className="grid gap-1">Ends<input name="scheduledEnd" type="datetime-local" className="h-8 rounded-full border border-line px-3" defaultValue={toLocalInput(job.scheduledEnd)} /></label>
          <label className="grid gap-1">Gate code<input name="gateCode" className="h-8 rounded-full border border-line px-3" defaultValue={(job as { gateCode?: string | null }).gateCode ?? ""} maxLength={60} /></label>
          <label className="grid gap-1 sm:col-span-2">Office notes<textarea name="salesNotes" className="min-h-16 rounded-lg border border-line p-2" defaultValue={(job as { salesNotes?: string | null }).salesNotes ?? ""} maxLength={4000} /></label>
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit">Save job</Button>
            <Button type="button" variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </form>
      ) : null}
      <p className="mt-1 text-xs">
        {job.number} <span className="rounded-full bg-tint px-2 py-0.5">{JOB_STATUS_LABEL[job.status]}</span>
      </p>
      {error ? <p className="mt-2 text-xs text-attention">{error}</p> : null}
      {saved ? <p className="mt-2 text-xs text-accent">{saved}</p> : null}
      <div className="mt-4 grid gap-4 lg:grid-cols-[280px_1fr]">
        <aside className="space-y-3">
          <section className="rounded-lg border border-line bg-white p-3 text-xs">
            <p className="font-semibold">{job.customer.firstName} {job.customer.lastName}</p>
            <p className="mt-1">{[job.address1, job.city, job.state, job.postalCode].filter(Boolean).join(", ") || "No address"}</p>
            <p className="mt-1">{job.customer.phone ? displayPhone(job.customer.phone) : "No phone"}</p>
            <Link className="mt-2 inline-block font-semibold text-accent" href={`/customers/${job.customer.id}`}>Customer profile</Link>
          </section>
          <section className="space-y-2 rounded-lg border border-line bg-white p-3 text-xs">
            <label className="grid gap-1"><span className="font-semibold">Lead source</span>
              <SourceSelect value={job.leadSource} disabled={!office} onChange={(value) => void patchJob({ leadSource: value || null }, "Lead source saved.")} />
            </label>
            <label className="grid gap-1"><span className="font-semibold">Service type</span>
              <ServiceTypeSelect value={job.serviceType} disabled={!office} onChange={(value) => void patchJob({ serviceType: value || null }, "Service type saved.")} />
            </label>
            <label className="grid gap-1"><span className="font-semibold">Job lead (for reporting)</span>
              {office ? <MemberSelect label="Job lead" value={job.assigneeUserId ?? ""} onChange={(value) => void patchJob({ assigneeUserId: value || null }, "Job lead saved.")} /> : <span>{job.assigneeName ?? "Unassigned"}</span>}
            </label>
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
                <div key={photo.id} className="relative">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img alt={photo.category} className="h-16 w-full rounded object-cover" src={`${API_URL}/photos/${photo.id}/content?access_token=${getToken() ?? ""}`} />
                  {office || (me && photo.takenBy === me) ? <DeleteButton kind="photo" id={photo.id} noun="photo" variant="danger" className="absolute right-1 top-1 h-6 px-2 text-[10px]" onDeleted={() => void load()}>Delete</DeleteButton> : null}
                </div>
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
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-medium">Invoice and payments</h2>
              {billing?.invoice ? <PaymentBadge status={billing.invoice.status} /> : null}
            </div>
            {billing?.deposit && billing.deposit.amount > 0 ? (
              <p className="mt-2">Deposit on <Link className="text-accent" href={`/estimates/${billing.deposit.estimateId}`}>{billing.deposit.estimateNumber}</Link>: {money(billing.deposit.paid)} of {money(billing.deposit.amount)} <PaymentBadge status={billing.deposit.status} /></p>
            ) : null}
            {billing?.invoice ? (
              <div className="mt-2 flex items-center justify-between">
                <span>{billing.invoice.number} · paid {money(billing.invoice.paid)} of {money(billing.invoice.total)} · balance {money(billing.invoice.balance)}</span>
                <Link className="rounded-full border border-accent px-3 py-1 text-[11px] text-accent" href={`/invoices/${billing.invoice.id}`}>Open invoice</Link>
              </div>
            ) : (
              <div className="mt-2 flex items-center justify-between">
                <span className="text-muted">No invoice yet.</span>
                <Button type="button" size="sm" variant="outline" onClick={() => void api<{ invoice: { id: string } }>(`/jobs/${job.id}/invoice`, { method: "POST" }).then((data) => { window.location.href = `/invoices/${data.invoice.id}`; }).catch((err) => setError(err instanceof Error ? err.message : "Couldn't create the invoice."))}>Create invoice</Button>
              </div>
            )}
          </section>
          <JobProfitPanel jobId={job.id} />
          <section className="rounded-lg border border-line bg-white p-3 text-xs">
            <h2 className="text-sm font-medium">Notes</h2>
            <ul className="mt-2 space-y-1">
              {job.notes.map((item) => {
                const mine = office || (me && item.authorId === me);
                if (noteEdit?.id === item.id) {
                  return (
                    <li key={item.id}>
                      <form className="flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); setError(""); void api(`/notes/${item.id}`, { method: "PATCH", body: JSON.stringify({ body: noteEdit.body }) }).then(() => { setNoteEdit(null); return load(); }).catch((err) => setError(err instanceof Error ? err.message : "Note didn't save.")); }}>
                        <input className="h-8 min-w-0 flex-1 rounded-full border border-line px-3" value={noteEdit.body} maxLength={5000} onChange={(event) => setNoteEdit({ id: item.id, body: event.target.value })} aria-label="Edit note" autoFocus />
                        <Button type="submit" size="sm">Save</Button>
                        <Button type="button" size="sm" variant="outline" onClick={() => setNoteEdit(null)}>Cancel</Button>
                      </form>
                    </li>
                  );
                }
                return (
                  <li key={item.id} className="flex flex-wrap items-start justify-between gap-2">
                    <span className="min-w-0 flex-1"><span className="font-semibold">{item.authorName || "Office"}:</span> {item.body}</span>
                    {mine ? (
                      <span className="flex shrink-0 gap-1">
                        <button type="button" className="rounded-full px-2 py-0.5 text-accent hover:bg-tint" onClick={() => setNoteEdit({ id: item.id, body: item.body })}>Edit</button>
                        <DeleteButton kind="note" id={item.id} noun="note" variant="ghost" className="h-6 px-2 text-[11px] text-attention" onDeleted={() => void load()} />
                      </span>
                    ) : null}
                  </li>
                );
              })}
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
