"use client";

import { EstimateTemplatesPanel } from "@/components/p2-panels";
import Link from "next/link";
import { AddressMap } from "@/components/address-map";
import { HousePhoto } from "@/components/house-photo";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState, useRef } from "react";
import { Button } from "@/components/ui/button";
import { MemberSelect, SourceSelect } from "@/components/pickers";
import { DecimalInput } from "@/components/decimal-input";
import { api } from "@/lib/api";
import { PaymentBadge } from "@/components/demo-pay-form";
import { money, prettyDate } from "@/lib/palette";
import { RoutePlanner, RouteWhy, type RouteNote } from "@/components/route-planner";
import { DeleteButton } from "@/components/confirm-delete";
import { MarkWonButton, MoveBackDialog } from "@/components/mark-won";
import { SatelliteMeasure } from "@/components/satellite-measure";
import { MeasureHistory } from "@/components/measure-history";
import { WalkAroundMeasure } from "@/components/walk-around-measure";
import { SelfMeasureShare } from "@/components/self-measure-share";
import { ColorTypeahead } from "@/components/color-typeahead";
import { JobTypePicker } from "@/components/job-type-picker";
import { OnMyWayDialog, sentLabel, useOnMyWay } from "@/components/on-my-way";
import { LiveTrackPanel } from "@/components/live-track";
import { companyTz, useCompanyTimeZone } from "@/lib/company-tz";
import { useMyAccess } from "@/lib/my-access";
import { EstimatePackagesPanel } from "@/components/estimate-packages";
import { FloorVisualizer } from "@/components/floor-visualizer";
import { WalkAndTalkButton } from "@/components/walk-and-talk";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";

type Line = { id?: string; kind: string; name: string; qty: number; unitPrice: number; unitCost?: number; unit?: string | null; total?: number; itemId?: string | null; description?: string | null; color?: string | null; notes?: string | null; optional?: boolean; optionalDefault?: boolean };
type BookItem = { id: string; kind: string; name: string; unit: string; unitPrice: number; unitCost?: number; category: string; categoryLabel: string; description: string | null; options: string[] };
type Payment = { id: string; purposeLabel: string; methodLabel: string; amount: number; status: string; createdAt: string; note?: string | null; recordedBy?: string | null; payerName?: string | null };
type Option = { id: string; name: string; description: string | null; lines: Line[]; subtotal: number; recommended?: boolean; highlights?: string[] };
type Estimate = {
  id: string;
  number: string;
  status: string;
  expirationDate: string | null;
  customerCanApprove: string;
  layout: string;
  packageMode?: string;
  offerFlakePicker?: boolean;
  selectedFlakeColor?: string | null;
  financing?: { enabled: boolean; available?: boolean; apr: number; termMonths: number; disclosure: string } | null;
  includeFinancing?: boolean;
  financingAvailable?: boolean;
  summary: string | null;
  jobTypes?: string[];
  jobTypeOther?: string | null;
  jobTypeLabel?: string;
  pin?: { lat: number; lng: number; status: string } | null;
  leadSource: string | null;
  privateNotes: string | null;
  taxRate: number;
  discountName: string | null;
  discountAmount: number;
  discountPercent?: number | null;
  discountCap?: number | null;
  discountKind?: "percent" | "amount" | null;
  discountFlatAmount?: number;
  depositAmount: number;
  depositPercent?: number | null;
  subtotal: number;
  tax: number;
  total: number;
  cost: number;
  profit: number;
  jobId: string | null;
  pipelineStage?: string | null;
  canUndoWon?: boolean;
  publicToken: string;
  firstViewedAt?: string | null;
  viewCount?: number;
  scheduledStart?: string | null;
  bookingHold?: string | null;
  route?: RouteNote;
  routePlanning?: boolean;
  customer: { id?: string; firstName: string; lastName: string; phone: string | null; phoneType?: string; smsOptedOut?: boolean; email: string | null; address1: string | null; city: string | null; state: string | null; postalCode?: string | null } | null;
  termsVersion?: { version: number; newer: boolean } | null;
  approvedTermsVersion?: { version: number; newer: boolean } | null;
  approval?: { signerName: string; ipAddress: string | null; userAgent: string | null; signedAt: string; timezone: string; consentGiven?: boolean; consentText?: string | null } | null;
  decline?: { signerName: string | null; reason: string | null; ipAddress: string | null; userAgent: string | null; declinedAt: string; timezone: string } | null;
  termsSlug?: string;
  assignee: { id: string; name: string } | null;
  options: Option[];
  activity: { id: string; detail: string; createdAt: string; actorName: string | null; type: string }[];
  payments?: { deposit: { amount: number; paid: number; balance: number; status: string }; history: Payment[] };
};
type Book = { services: BookItem[]; materials: BookItem[]; canSeeCosts?: boolean };
type DiscountType = { id: string; name: string; kind: "percent" | "amount"; value: number; cap: number | null; enabled: boolean };
type DiscountDraft = { label: string; kind: "percent" | "amount"; value: string; cap: string };

function formatType(type: Pick<DiscountType, "name" | "kind" | "value" | "cap">): string {
  const cap = type.kind === "percent" && type.cap ? `, max ${money(type.cap)}` : "";
  const value = type.kind === "percent" ? `${type.value}%${cap}` : money(type.value);
  return `${type.name} (${value})`;
}


function unitForLine(line: Line, book: Book): string {
  if (line.unit) return line.unit;
  const match = [...book.services, ...book.materials].find((item) => item.name === line.name);
  return match?.unit || "unit";
}

function priceLabel(lines: Line[], book: Book): string {
  const units = [...new Set(lines.map((line) => unitForLine(line, book)))];
  if (units.length === 1 && units[0] === "sq ft") return "Price per sq ft";
  if (units.length === 1 && units[0] === "each") return "Price each";
  return "Unit price";
}

function lineTotal(line: Line): number {
  return Math.round((Number(line.qty) || 0) * (Number(line.unitPrice) || 0) * 100) / 100;
}

const FIELD_VISIT = ["scheduled", "on_my_way", "finished"];

function sentOrLater(status: string): boolean {
  return status === "awaiting_approval" || status === "customer_approved" || status === "pro_approved" || status === "declined";
}

export default function EstimateDetailPage() {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [optionId, setOptionId] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [book, setBook] = useState<Book>({ services: [], materials: [] });
  const [message, setMessage] = useState("");
  const [omwOpen, setOmwOpen] = useState(false);
  // Only ask for On my way once the estimate itself loaded (crew get 404 for estimates that aren't theirs) (QA R20).
  const omwStatus = useOnMyWay("estimate", estimate?.id);
  const [linesSaving, setLinesSaving] = useState(false);
  // True while line edits are on screen but not saved, so a reload after another change doesn't wipe them.
  const linesDirty = useRef(false);
  const linesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveLinesRef = useRef<(includePending?: boolean) => Promise<boolean>>(async () => true);
  function editLines(next: Line[]) {
    linesDirty.current = true;
    setLinesNote(null);
    setLines(next);
    // Autosave shortly after typing stops, so there's no separate save step between line items.
    if (linesTimer.current) clearTimeout(linesTimer.current);
    linesTimer.current = setTimeout(() => { linesTimer.current = null; void saveLinesRef.current(false); }, 900);
  }
  const [linesNote, setLinesNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [holdMessage, setHoldMessage] = useState("");
  const [planOpen, setPlanOpen] = useState<boolean | null>(null);
  const [planKey, setPlanKey] = useState(0);
  const [showCosts, setShowCosts] = useState(false);
  const [pickId, setPickId] = useState("");
  const [pickOption, setPickOption] = useState("");
  const [pickColor, setPickColor] = useState("");
  const [pickQty, setPickQty] = useState("");
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [visit, setVisit] = useState({ date: "", start: "09:00", end: "10:00" });
  const [copying, setCopying] = useState(false);
  const [deposit, setDeposit] = useState("");
  const [manual, setManual] = useState({ method: "cash", amount: "", checkNumber: "" });
  const [missing, setMissing] = useState(false);
  const [office, setOffice] = useState(false);
  // "Measure from satellite": always in the demo build; on a real server when the API reports SATELLITE_MEASURE=1.
  const [satellite, setSatellite] = useState(process.env.NEXT_PUBLIC_DEMO_MODE === "1");
  // Team-page switches (Dec 10 2026): hide estimate edit controls when "Add and edit jobs" is off, Delete when "Delete and cancel jobs" is off.
  const myAccess = useMyAccess();
  const companyFeatures = useCompanyFeatures();
  const canEditJobs = office && (myAccess?.canEditEstimates ?? true);
  const canDeleteJobs = office && (myAccess?.canDeleteJobs ?? true);
  const [movingBack, setMovingBack] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<{ id: string; name: string } | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [walkAround, setWalkAround] = useState(false);
  const [jobTypes, setJobTypes] = useState<string[]>([]);
  const [jobOther, setJobOther] = useState("");

  // The add row (price book item, color, qty) as a line, or null when nothing is picked.
  function pendingLine(): Line | null {
    const item = [...book.services, ...book.materials].find((entry) => entry.id === pickId);
    if (!item) return null;
    const qty = Number(pickQty);
    const color = pickColor.trim();
    return { kind: item.kind, itemId: item.id, name: item.name, description: item.description, color: color || null, unit: item.unit, qty: Number.isFinite(qty) && qty > 0 ? qty : 1, unitPrice: item.unitPrice, ...(item.unitCost !== undefined ? { unitCost: item.unitCost } : {}) };
  }
  function clearPick() {
    setPickId("");
    setPickOption("");
    setPickColor("");
    setPickQty("");
  }
  function addPicked(): Line[] {
    const line = pendingLine();
    if (!line) return lines;
    const next = [...lines, line];
    editLines(next);
    clearPick();
    return next;
  }

  async function saveLines(includePending = true): Promise<boolean> {
    if (linesTimer.current) { clearTimeout(linesTimer.current); linesTimer.current = null; }
    if (!estimate) return false;
    // A picked item still sitting in the add row is saved too when the user explicitly saves or applies,
    // but a background autosave never adds it while the user is still filling in that row.
    const pending = includePending ? pendingLine() : null;
    const toSave = pending ? addPicked() : lines;
    setLinesSaving(true);
    setLinesNote(null);
    try {
      await api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ optionId, lines: toSave }) });
      linesDirty.current = false;
      setLinesNote({ ok: true, text: pending ? `Added ${pending.name} (${pending.qty} ${pending.unit || "unit"}) and saved the lines. Nothing was sent to the customer.` : "Lines saved. Nothing was sent to the customer." });
      return true;
    } catch (err) {
      setLinesNote({ ok: false, text: err instanceof Error ? `Lines didn't save: ${err.message}` : "Lines didn't save. Try again." });
      return false;
    } finally {
      setLinesSaving(false);
    }
  }
  saveLinesRef.current = saveLines;


  const [discountTypes, setDiscountTypes] = useState<DiscountType[]>([]);
  const [discountDraft, setDiscountDraft] = useState<DiscountDraft>({ label: "", kind: "percent", value: "", cap: "" });
  function load() {
    api<{ estimate: Estimate }>(`/estimates/${params.id}`).then((data) => {
      setEstimate(data.estimate);
      setJobTypes(data.estimate.jobTypes ?? []);
      setJobOther(data.estimate.jobTypeOther ?? "");
      const option = data.estimate.options.find((item) => item.id === optionId) ?? data.estimate.options[0];
      const sameOption = option?.id === optionId;
      setOptionId(option?.id ?? "");
      if (!(sameOption && linesDirty.current)) {
        linesDirty.current = false;
        setLines(option?.lines ?? []);
      }
      setDeposit(String(data.estimate.depositAmount || 0));
    }).catch(() => { setEstimate(null); setMissing(true); });
  }
  useEffect(() => {
    load();
    api<Book>("/price-book").then(setBook).catch(() => undefined);
    api<{ company: { discountTypes?: DiscountType[] } }>("/settings/company").then((data) => setDiscountTypes(data.company.discountTypes ?? [])).catch(() => setDiscountTypes([]));
    api<{ user: { role: string }; features?: { satellite?: boolean } }>("/auth/me").then((me) => { setOffice(me.user.role === "owner" || me.user.role === "dispatcher"); if (me.features?.satellite) setSatellite(true); }).catch(() => setOffice(false));
  }, [params.id]);

  useEffect(() => {
    if (!estimate) return;
    const kind = estimate.discountKind === "amount" || (estimate.discountPercent == null && Number(estimate.discountFlatAmount) > 0) ? "amount" : "percent";
    setDiscountDraft({
      label: estimate.discountName || "",
      kind,
      value: kind === "percent" ? (estimate.discountPercent != null ? String(estimate.discountPercent) : "") : (Number(estimate.discountFlatAmount) ? String(estimate.discountFlatAmount) : ""),
      cap: estimate.discountCap != null ? String(estimate.discountCap) : "",
    });
  }, [estimate?.id, estimate?.discountName, estimate?.discountPercent, estimate?.discountCap, estimate?.discountFlatAmount, estimate?.discountKind]);

  if (!estimate) return <p className="text-xs text-muted">{missing ? <>This estimate isn&apos;t available. It may have been deleted. <Link className="text-accent" href="/estimates">Back to estimates</Link></> : "Loading the estimate…"}</p>;
  const picked = [...book.services, ...book.materials].find((item) => item.id === pickId) ?? null;
  const depositInfo = estimate.payments?.deposit;
  const customer = estimate.customer;
  const liveSubtotal = Math.round(lines.reduce((sum, line) => (line.optional && !line.optionalDefault ? sum : sum + lineTotal(line)), 0) * 100) / 100;
  const optionalCount = lines.filter((line) => line.optional).length;
  // Same rule as the customer estimate: a percent of this option's subtotal up to the cap, or the older flat amount.
  const percentOff = estimate.discountPercent ?? null;
  const rawDiscount = percentOff
    ? Math.min(Math.round(liveSubtotal * percentOff) / 100, estimate.discountCap && estimate.discountCap > 0 ? estimate.discountCap : Number.POSITIVE_INFINITY)
    : Number(estimate.discountFlatAmount ?? estimate.discountAmount) || 0;
  const liveDiscount = Math.round(Math.min(Math.max(rawDiscount, 0), Math.max(liveSubtotal, 0)) * 100) / 100;
  const liveTax = Math.round((liveSubtotal - liveDiscount) * (estimate.taxRate / 100) * 100) / 100;
  const liveTotal = Math.round((liveSubtotal - liveDiscount + liveTax) * 100) / 100;
  const liveDeposit = estimate.depositPercent != null ? Math.round(liveTotal * estimate.depositPercent) / 100 : Number(estimate.depositAmount) || 0;
  const discountApplied = Boolean(percentOff);
  const patchEstimate = (body: Record<string, unknown>, done: string) =>
    void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify(body) }).then(() => { setMessage(done); load(); }).catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't save."));
  const liveCost = Math.round(lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.unitCost) || 0), 0) * 100) / 100;
  const liveProfit = Math.round((liveTotal - liveCost) * 100) / 100;
  const scheduled = Boolean(estimate.status && FIELD_VISIT.includes(estimate.status));
  const omw = estimate.status === "on_my_way" || estimate.status === "finished";
  const sent = sentOrLater(estimate.status);
  const approved = estimate.status === "customer_approved" || estimate.status === "pro_approved";
  const copied = Boolean(estimate.jobId);
  const current = !sent ? "Send" : !approved ? "Approval" : !copied ? "Copy to job" : "Copy to job";
  const nextHint = !sent
    ? "Next step: Review & send this estimate to the customer."
    : !approved
      ? "Next step: The customer reviews and approves online."
      : !copied
        ? "Next step: Convert this approved estimate to a job and schedule it."
        : "This estimate has been copied to a job.";
  const steps = [
    { label: "Schedule", done: scheduled || sent, current: false, hint: sent ? "The office can skip a site visit and send the estimate from here." : "Optional for an in-person visit. Skip this if you are sending from the office." },
    { label: "OMW", done: omw || Boolean(omwStatus.info?.lastSentAt), current: false, hint: "On my way: texts the customer that the estimator is headed there (you confirm first)." },
    { label: "Finish", done: estimate.status === "finished", current: false, hint: "Optional finish step for a scheduled visit. Then send the estimate." },
    { label: "Send", done: sent, current: current === "Send", hint: "Review the customer view, then send by text or email." },
    { label: "Approval", done: approved, current: current === "Approval", hint: approved ? "The customer approved." : "Opens the customer approval page after you send." },
    { label: "Copy to job", done: copied, current: current === "Copy to job", hint: copied ? "Copied to a job." : "Available after the customer approves." },
  ];

  async function saveVisit() {
    if (!estimate) return;
    if (!visit.date) { setMessage("Pick a date for the visit."); return; }
    const start = new Date(`${visit.date}T${visit.start}`);
    const end = new Date(`${visit.date}T${visit.end}`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) { setMessage("The end time has to be after the start."); return; }
    try {
      await api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ status: "scheduled", scheduledStart: start.toISOString(), scheduledEnd: end.toISOString() }) });
      setScheduleOpen(false);
      setMessage(`Visit scheduled ${visit.date} ${visit.start}–${visit.end}. The customer was not texted.`);
      load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That visit didn't save.");
    }
  }

  async function copyToJob() {
    if (!estimate || copying) return;
    if (estimate.jobId) { router.push(`/jobs/${estimate.jobId}`); return; }
    if (!approved && !window.confirm("This estimate is not approved yet. Create the job anyway? The customer is not texted.")) return;
    setCopying(true);
    setMessage("");
    try {
      const result = await api<{ jobId: string }>(`/estimates/${estimate.id}/copy`, { method: "POST" });
      setMessage("Job created from this estimate. The customer was not texted.");
      if (result.jobId) router.push(`/jobs/${result.jobId}`);
      else load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Copy to job didn't work.");
    } finally {
      setCopying(false);
    }
  }

  async function runStep(label: string) {
    if (label === "Schedule") {
      setScheduleOpen(true);
      return;
    }
    if (label === "OMW") {
      if (sent) { setMessage("This estimate was already sent."); return; }
      if (!scheduled && estimate!.status !== "finished") { setMessage("Schedule the visit first, or skip ahead to Review & send."); return; }
      setOmwOpen(true);
      return;
    }
    if (label === "Finish") {
      if (sent) { setMessage("This estimate was already sent."); return; }
      await api(`/estimates/${estimate!.id}`, { method: "PATCH", body: JSON.stringify({ status: "finished" }) });
      load();
      return;
    }
    if (label === "Send") {
      router.push(`/estimates/${estimate!.id}/present`);
      return;
    }
    if (label === "Approval") {
      if (!sent) { setMessage("Send the estimate first, then the customer can approve it."); return; }
      window.open(`/e/${estimate!.publicToken}`, "_blank");
      return;
    }
    if (label === "Copy to job") {
      await copyToJob();
    }
  }

  async function resolveHold(action: "confirm" | "decline") {
    if (!estimate) return;
    if (action === "decline" && !window.confirm("Decline this held time? The slot is freed and the lead goes back to the office.")) return;
    try {
      await api(`/ai/holds/${estimate.id}/${action}`, { method: "POST", body: "{}" });
      setHoldMessage(action === "confirm" ? "Confirmed. The estimate is booked and the lead is marked Won. The confirmation went to the outbox (not sent, outbound is off)." : "Declined. The time is free again and the AI rep handed the lead to the office.");
      load();
    } catch (err) {
      setHoldMessage(err instanceof Error ? err.message : "That didn't work.");
    }
  }

  return (
    <div>
      <p className="text-[11px] text-muted"><Link href="/estimates">Estimates</Link> / {estimate.number}</p>
      {estimate.bookingHold === "pending" ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 border-dashed border-[#c98a00] bg-[#fffbea] px-3 py-2 text-[12px] text-[#5c4300]">
          <span><b>Pending confirmation.</b> The AI rep is holding {estimate.scheduledStart ? new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: companyTz(), timeZoneName: "short" }).format(new Date(estimate.scheduledStart)) : "a time"} for this estimate. It isn&apos;t booked, and the lead isn&apos;t Won, until the office confirms. <Link href="/ai-rep">Reschedule from the AI rep inbox</Link>.</span>
          <span className="flex gap-1.5">
            <Button type="button" size="sm" onClick={() => void resolveHold("confirm")}>Confirm</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => void resolveHold("decline")}>Decline</Button>
          </span>
        </div>
      ) : null}
      {holdMessage ? <p className="mt-2 rounded bg-tint px-3 py-2 text-[12px]">{holdMessage}</p> : null}
      {estimate.routePlanning ? <section id="route" className="mt-2 rounded-lg border border-[#c9dcf0] bg-[#f7fbff] px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[12px] font-semibold">Route planning</p>
            {estimate.route ? <RouteWhy route={estimate.route} /> : <p className="text-[11px] text-muted">Rank open times by which estimator is already nearby that day.</p>}
          </div>
          <Button type="button" size="sm" variant="outline" onClick={() => setPlanOpen(!(planOpen ?? estimate.bookingHold === "pending"))}>{planOpen ?? estimate.bookingHold === "pending" ? "Hide best times & map" : "Best times & map"}</Button>
        </div>
        {planOpen ?? estimate.bookingHold === "pending" ? (
          <div className="mt-2 border-t border-dashed border-line pt-2">
            <RoutePlanner key={planKey} estimateId={estimate.id} held={estimate.bookingHold === "pending"} hideOnError onDone={(text) => { setHoldMessage(text); setPlanKey((value) => value + 1); load(); }} />
          </div>
        ) : null}
      </section> : null}
      <div className="mt-1 flex flex-wrap items-end justify-between gap-2">
        <h1 className="text-2xl font-medium">Estimate</h1>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-muted">Status {estimate.status.replaceAll("_", " ")}</span>
          {companyFeatureOn(companyFeatures, "aiFloorVisualizer") ? <FloorVisualizer estimateId={estimate.id} onAttached={load} /> : null}
          <Link className="rounded-full border border-accent px-3 py-1 text-[11px] text-accent" href={`/estimates/${estimate.id}/present`}>Review & send</Link>
          {office && !estimate.jobId ? <MarkWonButton estimate={{ id: estimate.id, number: estimate.number, customerName: customer ? `${customer.firstName} ${customer.lastName}` : undefined, total: estimate.total }} onChanged={load} /> : null}
          {canDeleteJobs ? <DeleteButton kind="estimate" id={estimate.id} noun="estimate" onDeleted={() => router.push("/estimates")} /> : null}
        </div>
      </div>
      {estimate.jobId ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-[#2e7d32]/40 bg-[#e8f5e9] px-3 py-2 text-[12px] text-[#1b5e20]" data-testid="won-banner">
          <b>Won job.</b> This estimate is in Won Job on the pipeline.
          <Link className="font-semibold underline" href={`/jobs/${estimate.jobId}`}>Open the job</Link>
          {office ? <Link className="rounded-full bg-[#1b5e20] px-3 py-1 text-[11px] font-semibold text-white" href={`/jobs/${estimate.jobId}?schedule=1`} data-testid="won-schedule-job">Schedule job</Link> : null}
          {office && estimate.canUndoWon ? <button type="button" className="ml-auto rounded-full border border-[#2e7d32] bg-white px-2 py-0.5 text-[11px]" onClick={() => setMovingBack(true)}>Move back (undo won)</button> : null}
        </div>
      ) : null}
      {companyFeatureOn(companyFeatures, "satelliteArMeasuring") ? (
      <div className="mt-3 space-y-2">
        <MeasureHistory path={`/estimates/${estimate.id}/measurements`} />
        <SelfMeasureShare estimateId={estimate.id} />
      </div>
      ) : null}
      {measuring && companyFeatureOn(companyFeatures, "satelliteArMeasuring") ? (
        <SatelliteMeasure
          estimateId={estimate.id}
          optionId={optionId}
          address={customer ?? {}}
          lines={lines.map((line) => ({ name: line.name, unit: unitForLine(line, book), qty: line.qty }))}
          items={book.services.filter((item) => item.unit === "sq ft")}
          canApply={office}
          beforeApply={async () => (linesDirty.current || pendingLine() ? saveLines() : true)}
          onApplied={(text) => { setMeasuring(false); linesDirty.current = false; setLinesNote({ ok: true, text }); load(); }}
          onClose={() => setMeasuring(false)}
        />
      ) : null}
      {walkAround && companyFeatureOn(companyFeatures, "satelliteArMeasuring") ? (
        <WalkAroundMeasure estimateId={estimate.id} onSaved={() => { setWalkAround(false); load(); }} onClose={() => setWalkAround(false)} />
      ) : null}
      {movingBack ? <MoveBackDialog estimate={{ id: estimate.id, number: estimate.number }} onClose={(changed) => { setMovingBack(false); if (changed) load(); }} /> : null}
      <div className="mt-3 flex gap-1 overflow-x-auto">
        {estimate.options.map((option) => (
          <button key={option.id} className={`rounded-t px-3 py-1 text-[12px] ${option.id === optionId ? "bg-white font-semibold text-accent" : "text-muted"}`} type="button" onClick={() => { if (option.id === optionId) return; void (linesDirty.current ? saveLines(false) : Promise.resolve(true)).then((ok) => { if (!ok) return; linesDirty.current = false; setOptionId(option.id); setLines(option.lines); }); }}>{option.name}</button>
        ))}
        {canEditJobs ? <button className="px-3 py-1 text-[12px] text-accent" type="button" onClick={() => void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ addOption: true }) }).then(load)}>Add option</button> : null}
        {canEditJobs && optionId ? <button className="px-2 py-1 text-[12px] text-muted hover:text-ink" type="button" onClick={() => { const option = estimate.options.find((item) => item.id === optionId); if (option) setRenaming({ id: option.id, name: option.name }); }}>Rename</button> : null}
        {canEditJobs && optionId && estimate.options.length > 1 ? <button className="px-2 py-1 text-[12px] text-attention" type="button" onClick={() => { const option = estimate.options.find((item) => item.id === optionId); if (option) setConfirmRemove({ id: option.id, name: option.name }); }}>Remove option</button> : null}
      </div>
      {renaming ? (
        <form className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-white p-2 text-[12px]" onSubmit={(event) => { event.preventDefault(); void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ renameOption: renaming }) }).then(() => { setRenaming(null); load(); }).catch((err: Error) => setMessage(err.message)); }}>
          <label className="flex items-center gap-2">Option name <input className="h-8 rounded-full border border-line px-3" value={renaming.name} maxLength={80} onChange={(event) => setRenaming({ ...renaming, name: event.target.value })} autoFocus /></label>
          <Button type="submit" size="sm">Save</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setRenaming(null)}>Cancel</Button>
        </form>
      ) : null}
      {confirmRemove ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" data-testid="confirm-delete">
          <div className="w-full max-w-md rounded-lg bg-white p-4">
            <h2 className="text-lg font-medium">Remove {confirmRemove.name}?</h2>
            <p className="mt-1 text-[12px]">Its line items are removed from this estimate. The other options stay.</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setConfirmRemove(null)}>Cancel</Button>
              <Button type="button" variant="danger" onClick={() => void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ removeOptionId: confirmRemove.id }) }).then(() => { setConfirmRemove(null); setOptionId(""); load(); }).catch((err: Error) => { setConfirmRemove(null); setMessage(err.message); })}>Remove option</Button>
            </div>
          </div>
        </div>
      ) : null}
      <div className="grid gap-3 lg:grid-cols-[280px_1fr]">
        <aside className="space-y-3">
          {office ? <EstimateTemplatesPanel estimateId={estimate.id} locked={estimate.status === "customer_approved" || estimate.status === "pro_approved"} onApplied={() => load()} /> : null}
          <section className="rounded-lg border border-line bg-white p-3">
            <p className="text-sm font-medium">{customer ? `${customer.firstName} ${customer.lastName}` : "Customer"}</p>
            <p className="mt-1 text-[12px]">{customer?.address1}<br />{customer?.city} {customer?.state}</p>
            <p className="mt-1 text-[12px]">{customer?.phone}<br />{customer?.email}</p>
            <p className="mt-2 text-[11px] text-muted">Notifications on · Deposit {estimate.payments && estimate.payments.deposit.amount > 0 ? <PaymentBadge status={estimate.payments.deposit.status} /> : "none"}</p>
          </section>
          <AddressMap address={customer ?? {}} editHref={customer?.id ? `/customers/${customer.id}` : undefined} label="Job location" pin={estimate.pin} />
          {customer?.address1 ? <HousePhoto className="mt-2" estimateId={estimate.id} address={[customer.address1, customer.city, customer.state, customer.postalCode].filter(Boolean).join(", ")} /> : null}
          {["Checklists", "Tasks", "Estimate tags", "Attachments"].map((title) => (
            <section key={title} className="rounded-lg border border-line bg-white p-3 text-[12px]"><div className="flex justify-between"><span>{title}</span><span className="text-accent">+</span></div></section>
          ))}
          <section className="rounded-lg border border-line bg-white p-3 text-[12px]">
            <p className="font-medium">Private notes</p>
            <p className="mt-1 text-muted">{estimate.privateNotes || "None yet."}</p>
          </section>
          <section className="space-y-2 rounded-lg border border-line bg-white p-3 text-[12px]">
            <label className="grid gap-1"><span className="font-medium">Estimator</span>
              <MemberSelect label="Estimator" disabled={!canEditJobs} value={estimate.assignee?.id ?? ""} onChange={(value) => void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ assigneeUserId: value || null }) }).then(() => { setMessage(value ? "Estimator saved. Reporting tracks their win rate." : "Estimator removed."); load(); }).catch((err: Error) => setMessage(err.message))} />
            </label>
            <label className="grid gap-1"><span className="font-medium">Lead source</span>
              <SourceSelect disabled={!canEditJobs} value={estimate.leadSource} onChange={(value) => void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ leadSource: value || null }) }).then(() => { setMessage("Lead source saved."); load(); }).catch((err: Error) => setMessage(err.message))} />
            </label>
          </section>
        </aside>
        <div className="space-y-3">
          <section className="rounded-lg border border-line bg-white p-3">
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              {steps.map((step) => (
                <button
                  key={step.label}
                  className={`text-center text-[10px] ${step.current ? "font-semibold text-accent" : ""}`}
                  type="button"
                  title={step.hint}
                  onClick={() => void runStep(step.label)}
                >
                  <span className={`mx-auto grid h-8 w-8 place-items-center rounded-full border ${step.done ? "border-accent bg-accent text-white" : step.current ? "border-accent bg-tint text-accent ring-2 ring-accent/30" : "border-accent text-accent"}`}>{step.done ? "✓" : steps.indexOf(step) + 1}</span>
                  {step.label}
                </button>
              ))}
            </div>
            <p className="mt-3 rounded bg-tint px-3 py-2 text-[12px] font-medium text-ink">{nextHint}</p>
            {scheduled && !sent ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
                <Button type="button" size="sm" onClick={() => setOmwOpen(true)} data-testid="estimate-omw">On my way</Button>
                <span className="text-muted" data-testid="estimate-omw-status">{sentLabel(omwStatus.info) || "Texts the customer that you're headed there. You confirm first."}</span>
              </div>
            ) : omwStatus.info?.lastSentAt ? <p className="mt-2 text-[11px] text-muted" data-testid="estimate-omw-status">{sentLabel(omwStatus.info)}</p> : null}
            {omwOpen ? <OnMyWayDialog kind="estimate" id={estimate.id} onClose={(didSend) => { setOmwOpen(false); if (didSend) { omwStatus.reload(); load(); } }} /> : null}
            {companyFeatureOn(companyFeatures, "routeDispatchTracker") && scheduled && !sent ? <div className="mt-2"><LiveTrackPanel kind="estimate" id={estimate.id} disabled={estimate.status === "finished"} /></div> : null}
            {estimate.viewCount !== undefined ? <p className="mt-2 text-[11px] text-muted">Customer views: {estimate.viewCount}{estimate.firstViewedAt ? ` · first opened ${prettyDate(estimate.firstViewedAt)}` : " · not opened yet"}</p> : null}
            {scheduleOpen ? (
              <form className="mt-3 grid gap-2 rounded border border-line bg-paper p-3 text-[12px] sm:grid-cols-4" onSubmit={(event) => { event.preventDefault(); void saveVisit(); }}>
                <p className="sm:col-span-4 font-medium">Schedule the visit. Nothing is texted.</p>
                <label className="grid gap-1">Date<input className="h-8 rounded border border-line bg-white px-2" type="date" required value={visit.date} onChange={(event) => setVisit({ ...visit, date: event.target.value })} /></label>
                <label className="grid gap-1">Start<input className="h-8 rounded border border-line bg-white px-2" type="time" required value={visit.start} onChange={(event) => setVisit({ ...visit, start: event.target.value })} /></label>
                <label className="grid gap-1">End<input className="h-8 rounded border border-line bg-white px-2" type="time" required value={visit.end} onChange={(event) => setVisit({ ...visit, end: event.target.value })} /></label>
                <div className="flex items-end gap-2">
                  <Button type="submit" size="sm">Save visit</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => setScheduleOpen(false)}>Cancel</Button>
                </div>
                <p className="sm:col-span-4 text-[11px] text-muted">After it saves, the visit is on the calendar for the estimator.</p>
              </form>
            ) : null}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button type="button" disabled={copying} onClick={() => void copyToJob()}>{copied ? "Open job" : copying ? "Creating the job…" : "Copy to job"}</Button>
              {estimate.scheduledStart ? <span className="text-[11px] text-muted">Visit {prettyDate(estimate.scheduledStart)}</span> : null}
            </div>
            {message ? <p className="mt-2 text-[12px]" role="status">{message}</p> : null}
          </section>
          {estimate.approval || estimate.decline ? (
            <section className="rounded-lg border border-line bg-white p-4 text-[12px]" data-testid="customer-decision">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-medium">Customer decision</h2>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${estimate.status === "declined" ? "bg-[#fdecea] text-[#b3261e]" : "bg-[#e8f5e9] text-[#1b5e20]"}`} data-testid="decision-chip">{estimate.status === "declined" ? "Declined (moved to Lost)" : "Approved by customer (Customer approved)"}</span>
              </div>
              {estimate.status !== "declined" && estimate.approval ? (
                <dl className="mt-2 grid grid-cols-[130px_1fr] gap-x-3 gap-y-1" data-testid="consent-record">
                  <dt className="text-muted">Approved by</dt><dd>{estimate.approval.signerName || "Approved online"}</dd>
                  <dt className="text-muted">When</dt><dd>{new Date(estimate.approval.signedAt).toLocaleString("en-US", { timeZone: estimate.approval.timezone, dateStyle: "medium", timeStyle: "short" })} ({estimate.approval.timezone})</dd>
                  <dt className="text-muted">Terms agreed</dt><dd>{estimate.approval.consentGiven ? "Yes" : "Not recorded (approved before the consent box existed)"}{estimate.approvedTermsVersion ? <> · <Link className="text-accent" href={`/terms/${estimate.termsSlug}/v/${estimate.approvedTermsVersion.version}`}>Terms version {estimate.approvedTermsVersion.version}</Link></> : null}</dd>
                  {estimate.approval.consentText ? (<><dt className="text-muted">Consent wording</dt><dd>“{estimate.approval.consentText}”</dd></>) : null}
                  <dt className="text-muted">IP address</dt><dd>{estimate.approval.ipAddress ?? "unknown"}</dd>
                  <dt className="text-muted">Browser</dt><dd className="break-all">{estimate.approval.userAgent || "unknown"}</dd>
                </dl>
              ) : null}
              {estimate.status === "declined" && estimate.decline ? (
                <dl className="mt-2 grid grid-cols-[130px_1fr] gap-x-3 gap-y-1" data-testid="decline-record">
                  <dt className="text-muted">Declined by</dt><dd>{estimate.decline.signerName || "The customer (no name given)"}</dd>
                  <dt className="text-muted">When</dt><dd>{new Date(estimate.decline.declinedAt).toLocaleString("en-US", { timeZone: estimate.decline.timezone, dateStyle: "medium", timeStyle: "short" })} ({estimate.decline.timezone})</dd>
                  <dt className="text-muted">Reason</dt><dd>{estimate.decline.reason || "No reason given"}</dd>
                  <dt className="text-muted">IP address</dt><dd>{estimate.decline.ipAddress ?? "unknown"}</dd>
                  <dt className="text-muted">Browser</dt><dd className="break-all">{estimate.decline.userAgent || "unknown"}</dd>
                </dl>
              ) : null}
            </section>
          ) : null}
          <section className="rounded-lg border border-line bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-medium">{estimate.number}</h2>
              <p className="text-[11px]">Expires {estimate.expirationDate ? prettyDate(estimate.expirationDate) : "none"} · <label className="inline-flex items-center gap-1">Customer can approve <select aria-label="Customer can approve" disabled={!canEditJobs} data-testid="estimate-can-approve" className="h-6 rounded border border-line bg-white px-1 text-[11px]" value={estimate.customerCanApprove === "multiple" ? "multiple" : "one"} onChange={(event) => patchEstimate({ customerCanApprove: event.target.value }, event.target.value === "multiple" ? "The customer can tick several options." : "The customer picks one option.")}><option value="one">only one option</option><option value="multiple">several options</option></select></label>{estimate.termsVersion ? <> · <Link href={`/terms/${estimate.termsSlug}/v/${estimate.termsVersion.version}`}>Terms version {estimate.termsVersion.version}</Link>{estimate.termsVersion.newer ? " (a newer version exists)" : ""}</> : null}</p>
            </div>
            {canEditJobs ? <div className="mt-3 flex gap-3 text-[11px]">
              {(["simple", "side", "stacked"] as const).map((layout) => (
                <button key={layout} className={estimate.layout === layout ? "font-semibold text-accent" : ""} type="button" onClick={() => void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ layout }) }).then(load)}>{layout}</button>
              ))}
            </div> : null}
            <p className="mt-3 text-[12px]">{estimate.summary}</p>
            {companyFeatureOn(companyFeatures, "goodBetterBest") || companyFeatureOn(companyFeatures, "flakeColorPicker") ? (
            <EstimatePackagesPanel
              estimateId={estimate.id}
              packageMode={estimate.packageMode}
              offerFlakePicker={estimate.offerFlakePicker}
              options={estimate.options}
              canEdit={canEditJobs && !approved}
              onSaved={load}
              showPackages={companyFeatureOn(companyFeatures, "goodBetterBest")}
              showFlakePicker={companyFeatureOn(companyFeatures, "flakeColorPicker")}
            />
            ) : null}
            {companyFeatureOn(companyFeatures, "flakeColorPicker") && estimate.selectedFlakeColor ? <p className="mt-2 text-[12px]" data-testid="locked-flake">Customer flake color: <strong>{estimate.selectedFlakeColor}</strong></p> : null}
            {companyFeatureOn(companyFeatures, "financingCalculator") && estimate.financingAvailable ? (
              <label className="mt-3 flex items-start gap-2 text-[12px]" data-testid="include-financing">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={Boolean(estimate.includeFinancing)}
                  disabled={!canEditJobs || approved}
                  onChange={(event) => patchEstimate({ includeFinancing: event.target.checked }, event.target.checked ? "Financing will show on this estimate." : "Financing is hidden on this estimate.")}
                />
                <span><span className="font-semibold">Include financing on this estimate</span><br /><span className="text-muted">On by default when the total meets the company minimum. Turn it off for commercial bids.</span></span>
              </label>
            ) : null}
            <div className="mt-3" data-testid="job-type-section">
              <JobTypePicker
                types={jobTypes}
                other={jobOther}
                onChange={(types, other) => { setJobTypes(types); setJobOther(other); }}
                onCommit={(types, other) => patchEstimate({ jobTypes: types, jobTypeOther: other }, types.length ? "Job type saved on this estimate." : "Job type cleared.")}
              />
              {estimate.jobTypeLabel ? <p className="mt-1 text-[11px] text-muted" data-testid="job-type-label">Shows on the estimate, PDF and customer page as “Project type: {estimate.jobTypeLabel}”.</p> : null}
            </div>
            <div className="mt-3 flex items-center justify-between">
              <p className="text-sm font-medium">Line items</p>
              <div className="flex items-center gap-2">
                {/* Keyless Esri imagery is demo-only; live hides this until an ArcGIS token is set up (release checklist 10a). */}
                {satellite && companyFeatureOn(companyFeatures, "satelliteArMeasuring") ? <Button type="button" size="sm" variant="outline" onClick={() => setMeasuring(true)} data-testid="open-satellite-measure">Measure from satellite</Button> : null}
                {companyFeatureOn(companyFeatures, "satelliteArMeasuring") ? <Button type="button" size="sm" variant="outline" onClick={() => setWalkAround(true)} data-testid="open-walk-around">Walk-around perimeter</Button> : null}
                {canEditJobs && companyFeatureOn(companyFeatures, "voiceToEstimate") ? <WalkAndTalkButton estimateId={estimate.id} onApplied={() => { linesDirty.current = false; load(); setMessage("Walk & Talk lines and notes are on this estimate. Nothing was sent."); }} /> : null}
                <p className="text-[11px] text-muted">Estimator: {estimate.assignee?.name ?? "Unassigned"}</p>
              </div>
            </div>
            {canEditJobs ? <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
              <select aria-label="Add from price book" className="h-8 max-w-full rounded-full border border-accent bg-white px-2" value={pickId} onChange={(event) => { setPickId(event.target.value); setPickOption(""); }}>
                <option value="">Add from price book…</option>
                {(["services", "materials"] as const).map((group) => (
                  <optgroup key={group} label={group === "services" ? "Services" : "Materials"}>
                    {book[group].map((item) => <option key={item.id} value={item.id}>{item.categoryLabel} · {item.name} ({money(item.unitPrice)} / {item.unit})</option>)}
                  </optgroup>
                ))}
              </select>
              <ColorTypeahead
                ariaLabel="Color or flake option"
                value={pickColor}
                options={picked?.options ?? []}
                onChange={(color) => { setPickColor(color); setPickOption(color); }}
              />
              <label className="flex items-center gap-1">
                <span className="font-semibold">Qty</span>
                <input
                  aria-label="Quantity to add"
                  data-testid="add-line-qty"
                  className="h-8 w-20 rounded-full border border-accent px-3"
                  inputMode="decimal"
                  placeholder="1"
                  value={pickQty}
                  onChange={(event) => { if (/^\d*\.?\d*$/.test(event.target.value)) setPickQty(event.target.value); }}
                  onKeyDown={(event) => { if (event.key === "Enter" && picked) { event.preventDefault(); addPicked(); } }}
                />
                {picked ? <span className="whitespace-nowrap text-muted">{picked.unit === "each" ? "each" : picked.unit}</span> : null}
              </label>
              <Button type="button" size="sm" disabled={!picked} onClick={() => { addPicked(); }}>Add line</Button>
              <Link className="text-accent" href="/price-book">Edit price book</Link>
            </div> : null}
            <fieldset disabled={!canEditJobs} className="contents">
            <div className="spl-table-wrap mt-2 overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-[12px]">
              <thead className="text-[10px] uppercase text-muted">
                <tr>
                  <th>Name</th>
                  <th>Description</th>
                  <th>Color</th>
                  <th>Notes</th>
                  <th>Qty</th>
                  <th>{priceLabel(lines, book)}</th>
                  <th>Total</th>
                  {showCosts ? <th>Unit cost</th> : null}
                  <th />
                </tr>
              </thead>
              <tbody>
                {lines.map((line, index) => {
                  const unit = unitForLine(line, book);
                  return (
                  <tr key={`${line.name}-${index}`} className="border-t border-line">
                    <td className="py-1">
                      <div>{line.name}</div>
                      {companyFeatureOn(companyFeatures, "goodBetterBest") ? (
                      <label className="mt-1 flex items-center gap-1 text-[11px] text-muted">
                        <input
                          type="checkbox"
                          aria-label={`Optional add-on ${line.name}`}
                          data-testid={`line-optional-${index}`}
                          checked={Boolean(line.optional)}
                          onChange={(event) => editLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, optional: event.target.checked, optionalDefault: event.target.checked ? item.optionalDefault : false } : item))}
                        />
                        Optional add-on
                      </label>
                      ) : null}
                    </td>
                    <td><input aria-label={`Description for ${line.name}`} className="h-8 w-40 rounded border border-line px-2" value={line.description ?? ""} onChange={(event) => editLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, description: event.target.value } : item))} /></td>
                    <td><ColorTypeahead ariaLabel={`Color for ${line.name}`} className="min-w-[10rem]" value={line.color ?? ""} options={book.services.concat(book.materials).find((item) => item.id === line.itemId)?.options ?? []} onChange={(color) => editLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, color } : item))} /></td>
                    <td><input aria-label={`Notes for ${line.name}`} className="h-8 w-36 rounded border border-line px-2" placeholder="Notes" value={line.notes ?? ""} onChange={(event) => editLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, notes: event.target.value } : item))} /></td>
                    <td>
                      <DecimalInput
                        className="h-8 w-20 rounded border border-line bg-white px-2"
                        aria-label={`Quantity for ${line.name}`}
                        value={line.qty}
                        onChange={(qty) => editLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, qty } : item))}
                      />
                    </td>
                    <td>
                      <label className="flex items-center gap-1">
                        <span className="text-muted">$</span>
                        <DecimalInput
                          className="h-8 w-24 rounded border border-accent bg-white px-2 font-medium"
                          aria-label={unit === "sq ft" ? `Price per sq ft for ${line.name}` : `Unit price for ${line.name}`}
                          value={line.unitPrice}
                          places={2}
                          onChange={(unitPrice) => editLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, unitPrice } : item))}
                        />
                        <span className="whitespace-nowrap text-[10px] text-muted">{unit === "sq ft" ? "/ sq ft" : unit === "each" ? "each" : unit !== "unit" ? `/ ${unit}` : ""}</span>
                      </label>
                    </td>
                    <td className="font-medium">{money(lineTotal(line))}</td>
                    {showCosts ? <td className="text-muted">{money(line.unitCost ?? 0)}</td> : null}
                    <td><button type="button" className="px-2 text-attention" aria-label={`Remove line ${line.name}`} title="Remove line" onClick={() => editLines(lines.filter((_, itemIndex) => itemIndex !== index))}>×</button></td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
            </fieldset>
            {linesNote ? <p className={`mt-2 text-[12px] ${linesNote.ok ? "text-accent" : "text-attention"}`} role={linesNote.ok ? "status" : "alert"} data-testid="lines-note">{linesNote.text}</p> : null}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {canEditJobs ? <Button type="button" variant="outline" disabled={linesSaving} onClick={() => void saveLines().then((saved) => { if (saved) load(); })}>{linesSaving ? "Saving…" : "Save lines"}</Button> : null}
              {!sent ? (
                <Button type="button" disabled={linesSaving} onClick={() => {
                  void saveLines().then((saved) => { if (saved) router.push(`/estimates/${estimate.id}/present`); });
                }}>Review & send</Button>
              ) : !approved ? (
                <Button type="button" onClick={() => window.open(`/e/${estimate.publicToken}`, "_blank")}>Open customer approval</Button>
              ) : !copied ? (
                <Button type="button" disabled={copying} onClick={() => void copyToJob()}>Convert to job</Button>
              ) : (
                <Button type="button" onClick={() => router.push(`/jobs/${estimate.jobId}`)}>Open job</Button>
              )}
            </div>
            <div className="mt-4 space-y-1 text-right text-[12px]">
              <p>Subtotal {money(liveSubtotal)}{optionalCount ? <span className="text-muted"> · {optionalCount} optional add-on{optionalCount === 1 ? "" : "s"} priced separately</span> : null}</p>
              <p data-testid="estimate-discount-line">{liveDiscount > 0 ? <>{estimate.discountName || "Discount"}{percentOff ? ` (${percentOff}%${estimate.discountCap ? `, max ${money(estimate.discountCap)}` : ""})` : ""} -{money(liveDiscount)}</> : "No discount"}</p>
              {canEditJobs && !approved ? (
                <div className="mt-2 rounded border border-line bg-paper p-2 text-left" data-testid="estimate-discount-editor">
                  <p className="text-[11px] font-medium">Discount</p>
                  <p className="mt-0.5 text-[10px] text-muted">Pick a saved type or type any name, then a percent or a dollar amount. An optional cap applies to percents. The customer sees the name on the estimate.</p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_5.5rem_6.5rem]">
                    <label className="block text-[10px] font-medium">Type
                      <input
                        data-testid="discount-label"
                        list="estimate-discount-types"
                        className="mt-0.5 h-8 w-full rounded border border-line bg-white px-2 text-[12px]"
                        value={discountDraft.label}
                        onChange={(event) => {
                          const label = event.target.value;
                          const match = discountTypes.find((type) => type.enabled && type.name === label);
                          setDiscountDraft(match ? { label: match.name, kind: match.kind, value: String(match.value ?? ""), cap: match.cap != null ? String(match.cap) : "" } : { ...discountDraft, label });
                        }}
                        placeholder="Military / First responder"
                      />
                      <datalist id="estimate-discount-types">
                        {discountTypes.filter((type) => type.enabled).map((type) => <option key={type.id} value={type.name} />)}
                      </datalist>
                    </label>
                    <label className="block text-[10px] font-medium">Kind
                      <select data-testid="discount-kind" className="mt-0.5 block h-8 w-full rounded border border-line bg-white px-2 text-[12px]" value={discountDraft.kind} onChange={(event) => setDiscountDraft({ ...discountDraft, kind: event.target.value as "percent" | "amount", cap: event.target.value === "amount" ? "" : discountDraft.cap })}>
                        <option value="percent">Percent (%)</option>
                        <option value="amount">Dollars ($)</option>
                      </select>
                    </label>
                    <label className="block text-[10px] font-medium">{discountDraft.kind === "percent" ? "Value (%)" : "Amount ($)"}
                      <input data-testid="discount-value" className="mt-0.5 h-8 w-full rounded border border-line bg-white px-2 text-[12px]" inputMode="decimal" value={discountDraft.value} onChange={(event) => setDiscountDraft({ ...discountDraft, value: event.target.value })} />
                    </label>
                    {discountDraft.kind === "percent" ? (
                      <label className="block text-[10px] font-medium">Cap ($)
                        <input data-testid="discount-cap" className="mt-0.5 h-8 w-full rounded border border-line bg-white px-2 text-[12px]" inputMode="decimal" placeholder="No max" value={discountDraft.cap} onChange={(event) => setDiscountDraft({ ...discountDraft, cap: event.target.value })} />
                      </label>
                    ) : <div />}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    <Button type="button" size="sm" data-testid="save-discount" onClick={() => patchEstimate({ discount: { label: discountDraft.label || "Discount", kind: discountDraft.kind, value: discountDraft.value, cap: discountDraft.kind === "percent" && discountDraft.cap !== "" ? discountDraft.cap : null } }, "Discount saved on this estimate.")}>Save discount</Button>
                    {discountApplied || liveDiscount > 0 || estimate.discountName ? (
                      <Button type="button" size="sm" variant="outline" data-testid="remove-discount" onClick={() => patchEstimate({ discount: null }, "Discount removed.")}>Remove</Button>
                    ) : null}
                    {discountTypes.filter((type) => type.enabled).map((type) => (
                      <button key={type.id} type="button" data-testid={type === discountTypes.find((item) => item.enabled) ? "toggle-company-discount" : "apply-discount-type"} className="rounded-full bg-tint px-2 py-0.5 text-[11px] text-accent" onClick={() => patchEstimate({ applyDiscountTypeId: type.id }, `${type.name} applied to this estimate.`)}>
                        Apply {formatType(type)}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              <p>Tax rate {estimate.taxRate}% {money(liveTax)}</p>
              <p className="font-semibold">Total {money(liveTotal)}</p>
            </div>
            <div className="mt-3 rounded border border-line p-3 text-[12px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">Deposit at approval {depositInfo && depositInfo.amount > 0 ? <PaymentBadge status={depositInfo.status} /> : null}</p>
                <div className="flex items-center gap-1">
                  <span className="text-muted">$</span>
                  <input aria-label="Deposit amount" disabled={!canEditJobs} className="h-8 w-24 rounded border border-line px-2" inputMode="decimal" value={deposit} onChange={(event) => setDeposit(event.target.value)} />
                  {[0, 25, 50].map((pct) => (
                    <button key={pct} type="button" disabled={!canEditJobs} className={`rounded-full px-2 py-0.5 text-[10px] disabled:opacity-50 ${estimate.depositPercent === pct ? "bg-accent text-white" : "bg-tint"}`} onClick={() => patchEstimate(pct === 0 ? { depositPercent: null, depositAmount: 0 } : { depositPercent: pct }, pct === 0 ? "No deposit on this estimate." : `Deposit set to ${pct}% of the option total.`)}>{pct === 0 ? "None" : `${pct}%`}</button>
                  ))}
                  {canEditJobs ? <Button type="button" size="sm" variant="outline" onClick={() => void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ depositAmount: Number(deposit) || 0 }) }).then(() => { setMessage("Deposit saved. The customer pays it on the approval page."); load(); })}>Save deposit</Button> : null}
                </div>
              </div>
              <p className="mt-1 text-[11px] text-muted" data-testid="estimate-deposit-mode">{estimate.depositPercent != null ? `${estimate.depositPercent}% of the option total the customer picks (this option: ${money(liveDeposit)}). ` : ""}Optional. The customer is asked to pay it online right after approving. {depositInfo && depositInfo.amount > 0 ? `Paid ${money(depositInfo.paid)} of ${money(depositInfo.amount)}.` : "No deposit set."}</p>
              {depositInfo && depositInfo.amount > 0 && depositInfo.balance > 0 ? (
                <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(event) => {
                  event.preventDefault();
                  void api(`/estimates/${estimate.id}/payments`, { method: "POST", body: JSON.stringify({ method: manual.method, amount: Number(manual.amount || depositInfo.balance), checkNumber: manual.checkNumber }) })
                    .then(() => { setManual({ method: "cash", amount: "", checkNumber: "" }); setMessage("Deposit payment recorded."); load(); })
                    .catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't record that."));
                }}>
                  <span className="text-[11px] text-muted">Record deposit received:</span>
                  <select aria-label="Deposit payment method" className="h-7 rounded-full border border-line bg-white px-2 text-[11px]" value={manual.method} onChange={(event) => setManual({ ...manual, method: event.target.value })}>
                    <option value="cash">Cash</option><option value="check">Check</option><option value="other">Other</option>
                  </select>
                  {manual.method === "check" ? <input aria-label="Check number" className="h-7 w-20 rounded-full border border-line px-2 text-[11px]" placeholder="Check #" value={manual.checkNumber} onChange={(event) => setManual({ ...manual, checkNumber: event.target.value })} /> : null}
                  <input aria-label="Deposit amount received" className="h-7 w-24 rounded-full border border-line px-2 text-[11px]" placeholder={depositInfo.balance.toFixed(2)} value={manual.amount} onChange={(event) => setManual({ ...manual, amount: event.target.value })} />
                  <Button type="submit" size="sm" variant="outline">Record</Button>
                </form>
              ) : null}
              {estimate.payments && estimate.payments.history.length > 0 ? (
                <ul className="mt-2 space-y-1 text-[11px]">
                  {estimate.payments.history.map((payment) => (
                    <li key={payment.id} className="flex justify-between border-t border-line pt-1">
                      <span>{payment.purposeLabel} · {payment.methodLabel}{payment.note ? ` · ${payment.note}` : ""}{payment.recordedBy ? ` · by ${payment.recordedBy}` : ""} · {prettyDate(payment.createdAt)}</span>
                      <span className={payment.status === "succeeded" ? "font-medium" : "text-attention"}>{payment.status === "succeeded" ? money(payment.amount) : `Declined ${money(payment.amount)}`}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            <label className="mt-3 flex items-start gap-2 rounded border border-line bg-paper px-3 py-2 text-[11px]">
              <input className="mt-0.5" type="checkbox" checked={showCosts} onChange={(event) => setShowCosts(event.target.checked)} />
              <span>
                <span className="font-semibold">Show internal costs, never shown to customer</span>
                <span className="mt-0.5 block text-muted">Unit cost, total cost, and profit stay on this owner screen only. They are hidden from the presented estimate, PDFs, texts, emails, and the customer approval page.</span>
              </span>
            </label>
            {showCosts ? (
              <div className="mt-3 grid grid-cols-3 rounded bg-paper p-2 text-[11px]">
                <span>Total cost {money(liveCost)}</span>
                <span>Profit {money(liveProfit)}</span>
                <span>{liveTotal ? `${Math.round((liveProfit / liveTotal) * 100)}%` : "0%"}</span>
              </div>
            ) : null}
            <p className="mt-3 rounded bg-tint px-2 py-1 text-[11px]">The estimate message is edited in Review & send. This screen does not text or email while outbound is off.</p>
          </section>
          <section className="rounded-lg border border-line bg-white p-4">
            <h2 className="text-sm font-medium">Activity</h2>
            {estimate.activity.length === 0 ? <p className="mt-2 text-[12px] text-muted">No activity yet.</p> : null}
            {estimate.activity.map((item) => (
              <p key={item.id} className="mt-2 text-[12px]"><span className="font-medium">{item.actorName || "System"}</span> {item.detail}<span className="block text-[10px] text-muted">{prettyDate(item.createdAt)}</span></p>
            ))}
          </section>
        </div>
      </div>
      {message ? <p className="mt-3 text-xs">{message}</p> : null}
    </div>
  );
}
