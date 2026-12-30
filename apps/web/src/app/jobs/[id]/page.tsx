"use client";

import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { JOB_STATUS_LABEL, checklistStatus, displayPhone, formatTimeInZone, photoCompleteness, zonedTimeToUtc, type JobStatus } from "@serviceprolink/shared";
import { Button } from "@/components/ui/button";
import { api, type Crew, type Job } from "@/lib/api";
import { money } from "@/lib/palette";
import { PaymentBadge } from "@/components/demo-pay-form";
import { JobProfitPanel } from "@/components/job-profit";
import { JobVisitsPanel } from "@/components/job-visits";
import { JobExtrasPanel } from "@/components/p2-panels";
import { MemberMultiSelect, ServiceTypeSelect, SourceSelect } from "@/components/pickers";
import { OptionPicker } from "@/components/option-picker";
import { DeleteButton } from "@/components/confirm-delete";
import { AddressFields } from "@/components/address-fields";
import { AddressMap } from "@/components/address-map";
import { HousePhoto } from "@/components/house-photo";
import { MeasureHistory } from "@/components/measure-history";
import { ChangeOrdersPanel } from "@/components/change-orders-panel";
import { OnMyWayDialog, sentLabel, useOnMyWay } from "@/components/on-my-way";
import { LiveTrackPanel } from "@/components/live-track";
import { companyTz, useCompanyTimeZone } from "@/lib/company-tz";
import { useMyAccess } from "@/lib/my-access";
import { FloorVisualizer } from "@/components/floor-visualizer";
import { WalkAndTalkButton } from "@/components/walk-and-talk";
import { JobMarketingPanel, JobPhotoBoard } from "@/components/job-marketing";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";
import { LightningJobPanel } from "@/components/lightning-map";
import { LightningBadge } from "@/components/lightning-badge";
import { statusForJob, useLightningBoard } from "@/lib/lightning";

const STEPS = ["Schedule", "OMW", "Start", "Finish", "Invoice", "Pay"] as const;

type JobLine = { id?: string; kind: string; name: string; description?: string | null; color?: string | null; notes?: string | null; unit?: string | null; qty: number; unitPrice: number; itemId?: string | null; total?: number };
type BookItem = { id: string; kind: string; name: string; unit: string; unitPrice: number; description: string | null; options: string[] };
type Detail = Job & {
  checklistRequired?: boolean;
  checklistItems: { id: string; label: string; completed: boolean; reading: string | null; photoCount: number; requirePhoto: boolean }[];
  photos: { id: string; category: string; takenBy?: string | null }[];
  photoChecklist?: { warning: string | null; complete: boolean };
  notes: { id: string; body: string; authorName: string | null; authorId?: string | null }[];
  events: { type: string; detail: string | null; createdAt: string; actorName: string | null }[];
  lines?: JobLine[];
};

function toLocalInput(iso: string | null | undefined) {
  if (!iso) return "";
  const date = new Date(iso);
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: companyTz(), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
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
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [job, setJob] = useState<Detail | null>(null);
  const [me, setMe] = useState("");
  const [editing, setEditing] = useState(false);
  const [noteEdit, setNoteEdit] = useState<{ id: string; body: string } | null>(null);
  const [crews, setCrews] = useState<Crew[]>([]);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [office, setOffice] = useState(false);
  // Team-page switches: a dispatcher whose "Add and edit jobs" / "Delete and cancel jobs" is off doesn't see those controls (Dec 10 2026).
  const myAccess = useMyAccess();
  const companyFeatures = useCompanyFeatures();
  const lightning = useLightningBoard();
  const canEditJobs = office && (myAccess?.canEditEstimates ?? true);
  const canDeleteJobs = office && (myAccess?.canDeleteJobs ?? true);
  const [saved, setSaved] = useState("");
  const [notifyFinish, setNotifyFinish] = useState(true);
  const [notifyPrompt, setNotifyPrompt] = useState<{ body: string; to: string | null; blocked: string | null; note: string | null } | null>(null);
  const [notifyResult, setNotifyResult] = useState("");
  const [omwOpen, setOmwOpen] = useState(false);
  const omwStatus = useOnMyWay("job", params.id);
  const [address, setAddress] = useState({ address1: "", city: "", state: "", postalCode: "" });
  const [lines, setLines] = useState<JobLine[]>([]);
  const [book, setBook] = useState<BookItem[]>([]);
  const [pickId, setPickId] = useState("");
  const [lineName, setLineName] = useState("");
  // Line edits save by themselves a moment after typing stops, so there is no separate save step between lines.
  const linesDirty = useRef(false);
  const linesVersion = useRef(0);
  const linesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const linesRef = useRef<JobLine[]>([]);
  linesRef.current = lines;
  const [linesStatus, setLinesStatus] = useState<"" | "saving" | "saved" | "error">("");
  function editJobLines(next: JobLine[]) {
    linesDirty.current = true;
    linesVersion.current += 1;
    setLines(next);
    if (linesTimer.current) clearTimeout(linesTimer.current);
    linesTimer.current = setTimeout(() => { linesTimer.current = null; void saveJobLines(); }, 900);
  }
  async function saveJobLines() {
    if (!linesDirty.current) return;
    const version = linesVersion.current;
    setLinesStatus("saving");
    try {
      await api(`/jobs/${params.id}/lines`, { method: "PUT", body: JSON.stringify({ lines: linesRef.current }) });
      if (version === linesVersion.current) { linesDirty.current = false; setLinesStatus("saved"); }
    } catch (err) {
      setLinesStatus("error");
      setError(err instanceof Error ? err.message : "Line items didn't save.");
    }
  }
  type BalancePreview = { invoice: { exists: boolean; number: string; total: number; depositPaid: number; balance: number }; email: { to: string | null; subject: string; body: string; blocked: string | null }; text: { to: string | null; body: string; blocked: string | null }; previewNote: string | null; onlineReady: boolean; warnings: string[]; outbound: "open" | "blocked" };
  const [balance, setBalance] = useState<BalancePreview | null>(null);
  const [balanceBusy, setBalanceBusy] = useState(false);
  const [balanceDone, setBalanceDone] = useState("");
  const [billing, setBilling] = useState<{ invoice: { id: string; number: string; total: number; paid: number; balance: number; status: string } | null; invoiceStatus: string | null; deposit: { estimateId: string; estimateNumber: string; amount: number; paid: number; status: string } | null } | null>(null);

  async function load() {
    const [jobRes, crewRes] = await Promise.all([api<{ job: Detail }>(`/jobs/${params.id}`), api<{ crews: Crew[] }>("/crews")]);
    setJob(jobRes.job);
    if (!linesDirty.current) setLines(jobRes.job.lines ?? []);
    setAddress({ address1: jobRes.job.address1 ?? "", city: jobRes.job.city ?? "", state: jobRes.job.state ?? "", postalCode: jobRes.job.postalCode ?? "" });
    setCrews(crewRes.crews);
    api<NonNullable<typeof billing>>(`/jobs/${params.id}/invoice`).then(setBilling).catch(() => setBilling(null));
  }

  useEffect(() => {
    void load().catch((err) => setError(err instanceof Error ? err.message : "Job didn't load."));
    api<{ user?: { id: string }; features?: { office: boolean } }>("/auth/me").then((session) => { setOffice(Boolean(session.features?.office)); setMe(session.user?.id ?? ""); }).catch(() => setOffice(false));
    api<{ services: BookItem[]; materials: BookItem[] }>("/price-book").then((data) => setBook([...(data.services ?? []), ...(data.materials ?? [])])).catch(() => setBook([]));
  }, [params.id]);

  async function act(path: string, payload: Record<string, unknown> = {}) {
    setError("");
    try {
      await api(path, { method: "POST", body: JSON.stringify(payload) });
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

  // "Schedule job" right after winning opens this page with ?schedule=1, so the Starts / Ends fields are ready.
  const searchParams = useSearchParams();
  const wantsSchedule = searchParams?.get("schedule") === "1";
  useEffect(() => {
    if (wantsSchedule && canEditJobs) setEditing(true);
  }, [wantsSchedule, canEditJobs]);

  if (!job) return <p className="text-xs text-muted">{error ? <>{error} <Link className="text-accent" href="/jobs">Back to jobs</Link></> : "Loading job…"}</p>;
  const active = stepIndex(job.status, Boolean(job.scheduledStart));
  const subtotal = job.monetaryValue ?? 0;

  return (
    <div>
      <p className="text-xs text-muted">Jobs &gt; {job.number}</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-medium">Job for {job.customer.firstName} {job.customer.lastName}</h1>
          {companyFeatureOn(companyFeatures, "aiFloorVisualizer") ? <FloorVisualizer jobId={job.id} /> : null}
        </div>
        {canEditJobs || canDeleteJobs ? (
          <div className="flex gap-2">
            {canEditJobs && !editing ? <Button type="button" size="sm" variant={job.scheduledStart ? "outline" : "default"} onClick={() => { setEditing(true); setSaved(""); }} data-testid="job-schedule-button">{job.scheduledStart ? "Reschedule" : "Schedule job"}</Button> : null}
            {canEditJobs && !editing ? <Button type="button" size="sm" variant="outline" onClick={() => { setEditing(true); setSaved(""); }}>Edit job</Button> : null}
            {canDeleteJobs ? <DeleteButton kind="job" id={job.id} noun="job" onDeleted={() => router.push("/jobs")} /> : null}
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
              return match ? zonedTimeToUtc({ year: +match[1], month: +match[2], day: +match[3], hour: +match[4], minute: +match[5], second: 0 }, companyTz()).toISOString() : null;
            };
            void patchJob({
              title: String(form.get("title") ?? ""),
              monetaryValue: String(form.get("monetaryValue") ?? "") === "" ? null : Number(form.get("monetaryValue")),
              address1: address.address1,
              city: address.city,
              state: address.state,
              postalCode: address.postalCode,
              scheduledStart: local("scheduledStart"),
              scheduledEnd: local("scheduledEnd"),
              salesNotes: String(form.get("salesNotes") ?? ""),
              gateCode: String(form.get("gateCode") ?? ""),
            }, "Job saved.").then(async (ok) => {
              if (!ok) return;
              setEditing(false);
              const start = local("scheduledStart");
              const end = local("scheduledEnd");
              if (start && (start !== job.scheduledStart || end !== (job.scheduledEnd ?? null))) {
                try {
                  setNotifyPrompt(await api<{ body: string; to: string | null; blocked: string | null; note: string | null }>(`/jobs/${job.id}/scheduled-message`));
                } catch { /* the prompt is optional */ }
              }
            });
          }}
        >
          <h2 className="text-sm font-medium sm:col-span-2">Edit job</h2>
          <label className="grid gap-1">Job title<input name="title" className="h-8 rounded-full border border-line px-3" defaultValue={job.title} required maxLength={200} /></label>
          <label className="grid gap-1">Amount ($)<input name="monetaryValue" type="number" min={0} step="0.01" className="h-8 rounded-full border border-line px-3" defaultValue={job.monetaryValue ?? ""} /></label>
          <div className="sm:col-span-2"><AddressFields value={address} onChange={setAddress} streetLabel="Job site address" /></div>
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
        {job.number} · {job.title} <span className="rounded-full bg-tint px-2 py-0.5">{JOB_STATUS_LABEL[job.status]}</span>{" "}
        <LightningBadge status={statusForJob(lightning, job.id)} />
      </p>
      {error ? <p className="mt-2 text-xs text-attention">{error}</p> : null}
      {saved ? <p className="mt-2 text-xs text-accent">{saved}</p> : null}
      {notifyPrompt ? (
        <div className="mt-3 rounded-lg border border-line bg-white p-3 text-xs" data-testid="job-notify-prompt">
          <p className="font-medium">Notify the customer?</p>
          <p className="mt-1 text-muted">{notifyPrompt.to ? `Text to ${notifyPrompt.to}` : "Text"}</p>
          <p className="mt-1 whitespace-pre-wrap rounded bg-paper p-2">{notifyPrompt.body}</p>
          {notifyPrompt.note ? <p className="mt-1 text-muted">{notifyPrompt.note}</p> : null}
          {notifyPrompt.blocked ? <p className="mt-1 text-attention">{notifyPrompt.blocked}</p> : null}
          {notifyResult ? <p className="mt-1 text-accent" role="status">{notifyResult}</p> : null}
          <div className="mt-2 flex gap-2">
            {!notifyResult ? (
              <Button type="button" size="sm" disabled={Boolean(notifyPrompt.blocked)} data-testid="job-notify-yes" onClick={() => void api<{ result: { status: string; error?: string }; demo: boolean }>(`/jobs/${job.id}/scheduled-message`, { method: "POST", body: JSON.stringify({}) }).then((sent) => setNotifyResult(sent.demo ? "Logged on the demo. No text was delivered." : sent.result.status === "sent" ? "Scheduled text sent." : `Not sent: ${sent.result.error ?? sent.result.status}.`)).catch((err: Error) => setNotifyResult(err.message))}>Notify customer</Button>
            ) : null}
            <Button type="button" size="sm" variant="outline" data-testid="job-notify-no" onClick={() => { setNotifyPrompt(null); setNotifyResult(""); }}>{notifyResult ? "Done" : "Don't notify"}</Button>
          </div>
        </div>
      ) : null}
      <div className="mt-4 grid gap-4 lg:grid-cols-[280px_1fr]">
        <aside className="space-y-3">
          <section className="rounded-lg border border-line bg-white p-3 text-xs">
            <p className="font-semibold">{job.customer.firstName} {job.customer.lastName}</p>
            <p className="mt-1">{[job.address1, job.city, job.state].filter(Boolean).join(", ") || "No street address"}</p>
            <p className="mt-1">ZIP {job.postalCode || "not set"}</p>
            <p className="mt-1">{job.customer.phone ? displayPhone(job.customer.phone) : "No phone"}</p>
            <Link className="mt-2 inline-block font-semibold text-accent" href={`/customers/${job.customer.id}`}>Customer profile</Link>
          </section>
          <AddressMap address={job} label="Job site" />
          <LightningJobPanel jobId={job.id} />
          {job.address1 ? <HousePhoto className="mt-2" address={[job.address1, job.city, job.state, job.postalCode].filter(Boolean).join(", ")} /> : null}
          {companyFeatureOn(companyFeatures, "satelliteArMeasuring") ? <MeasureHistory path={`/jobs/${job.id}/measurements`} title="Job measurements" /> : null}
          {companyFeatureOn(companyFeatures, "changeOrders") ? <ChangeOrdersPanel jobId={job.id} onChanged={() => void load()} /> : null}
          <section className="space-y-2 rounded-lg border border-line bg-white p-3 text-xs">
            <label className="grid gap-1"><span className="font-semibold">Lead source</span>
              <SourceSelect value={job.leadSource} disabled={!canEditJobs} onChange={(value) => void patchJob({ leadSource: value || null }, "Lead source saved.")} />
            </label>
            <label className="grid gap-1"><span className="font-semibold">Service type</span>
              <ServiceTypeSelect value={job.serviceType} disabled={!canEditJobs} onChange={(value) => void patchJob({ serviceType: value || null }, "Service type saved.")} />
            </label>
            <div className="grid gap-1"><span className="font-semibold">Assigned to</span>
              {canEditJobs ? <MemberMultiSelect value={job.assigneeUserIds ?? (job.assigneeUserId ? [job.assigneeUserId] : [])} onChange={(ids) => void patchJob({ assigneeUserIds: ids }, "Assigned people saved.")} /> : <span data-testid="job-assignees-readonly">{(job.assignees ?? []).map((person) => person.name).join(", ") || job.assigneeName || "Unassigned"}</span>}
              <span className="text-[11px] text-muted">The first person picked is the job lead for reporting. Everyone picked sees the job and gets the alert.</span>
            </div>
          </section>
          <section className="rounded-lg border border-line bg-white p-3 text-xs">
            {(() => {
              const status = checklistStatus({ required: job.checklistRequired !== false, complete: job.checklist.complete, total: job.checklist.total });
              return (
                <>
                  <p className="font-semibold">Checklist{status.buttonSuffix} {status.progress}</p>
                  {status.softNote ? <p className="mt-1 text-muted" data-testid="checklist-soft-note">{status.softNote}</p> : null}
                </>
              );
            })()}
            <ul className="mt-2 space-y-1">
              {job.checklistItems.map((item) => (
                <li key={item.id}>{item.completed ? "Done" : "Open"} · {item.label}{item.photoCount ? ` · ${item.photoCount} photo` : ""}</li>
              ))}
            </ul>
          </section>
          {companyFeatureOn(companyFeatures, "beforeAfterMarketing") ? <JobPhotoBoard jobId={job.id} photos={job.photos} office={office} me={me} onChanged={() => void load()} /> : null}
        </aside>
        <div className="space-y-3">
          <section className="grid grid-cols-3 gap-2 rounded-lg border border-line bg-white p-3 sm:grid-cols-6">
            {STEPS.map((label, index) => (
              <button
                key={label}
                className={`min-h-16 rounded-full text-[11px] font-semibold ${index <= active ? "bg-accent text-white" : "border border-accent text-accent"}`}
                type="button"
                onClick={() => {
                  if (label === "OMW") setOmwOpen(true);
                  if (label === "Start") void act(`/jobs/${job.id}/start`);
                  if (label === "Finish") void act(`/jobs/${job.id}/complete`, notifyFinish ? {} : { notifyCustomer: false });
                }}
              >
                {label}
                {label === "Schedule" && job.scheduledStart ? <span className="mt-1 block font-normal">{formatTimeInZone(new Date(job.scheduledStart), companyTz())}</span> : null}
                {label === "Invoice" || label === "Pay" ? <span className="mt-1 block font-normal">Not sent</span> : null}
              </button>
            ))}
          <label className="col-span-3 flex items-center gap-2 text-[11px] text-muted sm:col-span-6" data-testid="notify-finish"><input type="checkbox" checked={notifyFinish} onChange={(event) => setNotifyFinish(event.target.checked)} /> Text the customer when I press Finish</label>
          {companyFeatureOn(companyFeatures, "beforeAfterMarketing") ? (() => {
            const photos = photoCompleteness(job.photos.map((photo) => photo.category));
            return photos.warning && job.status !== "complete" ? <p className="col-span-3 rounded border border-dashed border-[#e0b000] bg-[#fffbea] px-2 py-1 text-[11px] text-[#5c4300] sm:col-span-6" data-testid="photo-complete-warning">{photos.warning}</p> : null;
          })() : null}
          </section>
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-white p-3 text-[12px]">
            <Button type="button" size="sm" disabled={job.status === "complete"} onClick={() => setOmwOpen(true)} data-testid="job-omw">On my way</Button>
            <span className="text-muted" data-testid="job-omw-status">{sentLabel(omwStatus.info) || "Texts the customer that the crew is headed there. You confirm first."}</span>
          </div>
          {omwOpen ? (
            <OnMyWayDialog
              kind="job"
              id={job.id}
              onMarkOnly={async () => { await act(`/jobs/${job.id}/en-route`); }}
              onClose={(changed) => { setOmwOpen(false); if (changed) { omwStatus.reload(); void load(); } }}
            />
          ) : null}
          {companyFeatureOn(companyFeatures, "routeDispatchTracker") ? <LiveTrackPanel kind="job" id={job.id} disabled={job.status === "complete"} /> : null}
          <p className="text-[11px] text-muted">Invoice and Pay stay in the office system. Only the On my way button texts the customer, after you confirm.</p>
          <section className="rounded-lg border border-line bg-white p-3 text-xs">
            <h2 className="text-sm font-medium">Schedule and crew</h2>
            {!canEditJobs ? <p className="mt-2" data-testid="job-crew-readonly">{job.crew?.name ?? "No crew set"}</p> : null}
            <div className={canEditJobs ? "mt-2" : "hidden"}>
              {canEditJobs ? (
                <OptionPicker
                  label="Crew"
                  options={crews.map((crew) => ({ id: crew.id, label: crew.name }))}
                  value={job.crew?.id ?? null}
                  onChange={(id) => void api(`/jobs/${job.id}`, { method: "PATCH", body: JSON.stringify({ crewId: id || null }) }).then(load)}
                  emptyLabel="No crew"
                  searchable={crews.length > 6}
                  testId="job-crew"
                />
              ) : null}
            </div>
          </section>
          <section className="rounded-lg border border-line bg-white p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-medium">Line items</h2>
              {canEditJobs && companyFeatureOn(companyFeatures, "voiceToEstimate") ? <WalkAndTalkButton jobId={job.id} onApplied={(estimateId) => { window.location.href = `/estimates/${estimateId}`; }} /> : null}
            </div>
            <p className="mt-1 text-[11px] text-muted">Pick a price-book item or type a name. Changes save automatically.</p>
            {lines.length === 0 ? <p className="mt-2 rounded bg-paper px-2 py-2 text-muted">No line items yet. Add one below.</p> : null}
            <fieldset disabled={!canEditJobs} className="contents">
            <ul className="mt-2 space-y-2">
              {lines.map((line, index) => (
                <li key={`${line.name}-${index}`} className="grid gap-1 rounded border border-line p-2 sm:grid-cols-6">
                  <span className="font-medium sm:col-span-2">{line.name}</span>
                  <input aria-label={`Description for ${line.name}`} className="h-8 rounded border border-line px-2 sm:col-span-2" placeholder="Description" value={line.description ?? ""} onChange={(event) => editJobLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, description: event.target.value } : item))} />
                  <input aria-label={`Color for ${line.name}`} className="h-8 rounded border border-line px-2" placeholder="Color" value={line.color ?? ""} onChange={(event) => editJobLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, color: event.target.value } : item))} />
                  <input aria-label={`Notes for ${line.name}`} className="h-8 rounded border border-line px-2" placeholder="Notes" value={line.notes ?? ""} onChange={(event) => editJobLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, notes: event.target.value } : item))} />
                  <span className="text-right">{money((Number(line.qty) || 0) * (Number(line.unitPrice) || 0))}<button type="button" className="ml-2 text-attention" aria-label={`Remove ${line.name}`} onClick={() => editJobLines(lines.filter((_, itemIndex) => itemIndex !== index))}>×</button></span>
                </li>
              ))}
            </ul>
            </fieldset>
            {canEditJobs ? (
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <label className="grid gap-1">From the price book
                  <select aria-label="Add a job line from the price book" className="h-8 min-w-52 rounded-full border border-line bg-white px-2" value={pickId} onChange={(event) => setPickId(event.target.value)}>
                    <option value="">Choose an item…</option>
                    {book.map((item) => <option key={item.id} value={item.id}>{item.name} ({money(item.unitPrice)} / {item.unit})</option>)}
                  </select>
                </label>
                <label className="grid gap-1">Or type a name
                  <input aria-label="Custom line item name" className="h-8 rounded-full border border-line px-3" value={lineName} onChange={(event) => setLineName(event.target.value)} placeholder="Custom line" />
                </label>
                <Button type="button" size="sm" variant="outline" onClick={() => {
                  const picked = book.find((item) => item.id === pickId);
                  if (!picked && !lineName.trim()) return;
                  editJobLines([...lines, picked
                    ? { kind: picked.kind, itemId: picked.id, name: picked.name, description: picked.description, color: picked.options[0] ?? null, unit: picked.unit, qty: 1, unitPrice: picked.unitPrice }
                    : { kind: "service", name: lineName.trim(), description: "", color: null, unit: "each", qty: 1, unitPrice: 0 }]);
                  setPickId("");
                  setLineName("");
                }}>Add line item</Button>
                <span className="text-[11px] text-muted" data-testid="job-lines-status" role="status">{linesStatus === "saving" ? "Saving…" : linesStatus === "error" ? "Changes aren't saved yet." : linesStatus === "saved" ? "All changes saved." : "Changes save automatically."}</span>
              </div>
            ) : null}
            <p className="mt-2 text-right text-sm font-semibold">Line items total {money(Math.round(lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.unitPrice) || 0), 0) * 100) / 100)}</p>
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
            {office ? (
              <div className="mt-3 border-t border-line pt-3" data-testid="balance-link-panel">
                {!balance ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-muted">Work finished? Send the customer a link to pay what&apos;s left.</span>
                    <Button type="button" size="sm" data-testid="job-complete-send-balance" disabled={balanceBusy || billing?.invoiceStatus === "paid"} onClick={() => {
                      setError("");
                      setBalanceDone("");
                      setBalanceBusy(true);
                      void api<BalancePreview>(`/jobs/${job.id}/balance-link`).then(setBalance).catch((err) => setError(err instanceof Error ? err.message : "Couldn't build the preview.")).finally(() => setBalanceBusy(false));
                    }}>Job complete: send balance link</Button>
                  </div>
                ) : (
                  <div className="space-y-2" data-testid="balance-preview">
                    <p className="font-semibold">Preview: nothing has been sent yet</p>
                    <p>Amount due {money(balance.invoice.balance)} (job total {money(balance.invoice.total)}, deposit already paid {money(balance.invoice.depositPaid)}). {balance.invoice.exists ? `Uses invoice ${balance.invoice.number}.` : "The invoice is created when you press Send."}</p>
                    <div className="rounded border border-line bg-[#f7f9fc] p-2">
                      <p className="text-[11px] font-semibold uppercase text-muted">Text {balance.text.to ? `to ${balance.text.to}` : ""}</p>
                      <pre className="mt-1 whitespace-pre-wrap font-sans" data-testid="balance-text">{balance.text.body}</pre>
                      {balance.text.blocked ? <p className="mt-1 text-[11px] text-attention">{balance.text.blocked}</p> : null}
                    </div>
                    <div className="rounded border border-line bg-[#f7f9fc] p-2">
                      <p className="text-[11px] font-semibold uppercase text-muted">Email {balance.email.to ? `to ${balance.email.to}` : ""}</p>
                      <p className="mt-1 font-semibold">{balance.email.subject}</p>
                      <pre className="mt-1 whitespace-pre-wrap font-sans" data-testid="balance-email">{balance.email.body}</pre>
                      {balance.email.blocked ? <p className="mt-1 text-[11px] text-attention">{balance.email.blocked}</p> : null}
                    </div>
                    {balance.warnings.map((warning) => <p key={warning} className="text-[11px] text-attention">{warning}</p>)}
                    {balance.outbound === "blocked" ? <p className="rounded border border-dashed border-[#e0b000] bg-[#fffbea] px-2 py-1 text-[11px] text-[#5c4300]">Demo / outbound off: pressing Send saves both messages to the outbox only. Nothing reaches the customer.</p> : null}
                    <div className="flex gap-2">
                      <Button type="button" size="sm" data-testid="balance-send-confirm" disabled={balanceBusy || balance.invoice.balance <= 0} onClick={() => {
                        setBalanceBusy(true);
                        void api<{ messages: { channel?: string; status: string }[] }>(`/jobs/${job.id}/balance-link/send`, { method: "POST", body: JSON.stringify({ confirm: true }) })
                          .then((sent) => { setBalanceDone(sent.messages.every((message) => message.status === "blocked") ? "Saved to the outbox. Outbound is off, so nothing was delivered." : "Sent."); setBalance(null); return load(); })
                          .catch((err) => setError(err instanceof Error ? err.message : "Couldn't send."))
                          .finally(() => setBalanceBusy(false));
                      }}>Confirm and send</Button>
                      <Button type="button" size="sm" variant="outline" onClick={() => setBalance(null)}>Cancel</Button>
                    </div>
                  </div>
                )}
                {balanceDone ? <p className="mt-2 text-[11px] text-[#1b5e20]" data-testid="balance-done">{balanceDone}</p> : null}
              </div>
            ) : null}
          </section>
          <JobVisitsPanel jobId={job.id} onChanged={() => void load()} />
          {office ? <JobExtrasPanel jobId={job.id} customerId={job.customer.id} tags={(job as { tags?: string[] }).tags ?? []} onChanged={() => void load()} /> : null}
          {companyFeatureOn(companyFeatures, "beforeAfterMarketing") ? <JobMarketingPanel jobId={job.id} status={job.status} photos={job.photos} /> : null}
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
            <form className="mt-2 flex flex-wrap gap-2" noValidate onSubmit={(event) => {
              event.preventDefault();
              const body = note.trim();
              if (!body) { setNoteError("Please enter a note before adding."); return; }
              setNoteError("");
              setNoteBusy(true);
              void api(`/jobs/${job.id}/notes`, { method: "POST", body: JSON.stringify({ body }) })
                .then(() => { setNote(""); return load(); })
                .catch((err) => setNoteError(err instanceof Error && err.message ? err.message : "The note didn't save. Please try again."))
                .finally(() => setNoteBusy(false));
            }}>
              <input className="h-8 min-w-0 flex-1 rounded-full border border-line px-3" value={note} onChange={(event) => { setNote(event.target.value); if (noteError) setNoteError(""); }} placeholder="Private note" aria-invalid={noteError ? true : undefined} aria-describedby={noteError ? "job-note-error" : undefined} />
              <Button type="submit" size="sm" disabled={noteBusy}>{noteBusy ? "Adding…" : "Add note"}</Button>
              {noteError ? <p id="job-note-error" role="alert" className="w-full text-xs text-attention">{noteError}</p> : null}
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
