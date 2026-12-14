"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DEAL_STAGES } from "@serviceprolink/shared";
import { CommsPanel } from "@/components/CommsPanel";
import { DealNav } from "@/components/Shell";
import { PropertyHero } from "@/components/PropertyMedia";
import { Avatar, SkeletonRows, StageChip } from "@/components/ui";
import { pushToast } from "@/components/brand";
import { api, getToken, type CheckItem, type Deadline, type Deal, type Party, type Warning } from "@/lib/api";
import { duePhrase, displayAddress, formatDay, titleCase } from "@/lib/format";

type StageFile = {
  summary: string[];
  complianceLabel: string;
  documents: { label: string; stateLabel: string }[];
  deadlines: { label: string; detail: string; stateLabel: string }[];
};
type Reminder = { id: string; audience: string; recipientName: string; body: string };
type Detail = { deal: Deal; parties: Party[]; deadlines: Deadline[]; deadlineWarnings: Warning[]; checklist: CheckItem[]; stageFile?: StageFile };
type VendorRow = { id: string; company: string; contactName: string; phone: string | null; email: string | null; categoryLabel: string };

export default function DealPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [error, setError] = useState("");
  const [stage, setStage] = useState("lead");
  const [assigned, setAssigned] = useState<VendorRow[]>([]);
  const [catalog, setCatalog] = useState<VendorRow[]>([]);
  const [pick, setPick] = useState("");

  async function load() {
    const data = await api<Detail>(`/dealsteward/deals/${params.id}`);
    setDetail(data);
    setStage(data.deal.stage);
    const queued = await api<{ drafts: Reminder[] }>(`/dealsteward/deals/${params.id}/reminder-drafts`).catch(() => ({ drafts: [] as Reminder[] }));
    setReminders(queued.drafts);
    const onFile = await api<{ vendors: VendorRow[] }>(`/dealsteward/deals/${params.id}/vendors`).catch(() => ({ vendors: [] as VendorRow[] }));
    setAssigned(onFile.vendors);
    const list = await api<{ vendors: VendorRow[] }>("/dealsteward/vendors").catch(() => ({ vendors: [] as VendorRow[] }));
    setCatalog(list.vendors);
    if (list.vendors[0]) setPick(list.vendors[0].id);
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load().catch((err: Error) => setError(err.message));
  }, [params.id, router]);

  if (!detail) return <div className="mx-auto max-w-3xl">{error ? <p className="text-sm text-coral">{error}</p> : <SkeletonRows />}</div>;
  const { deal } = detail;

  return (
    <div className="mx-auto max-w-4xl" data-testid="deal-screen">
      <div className="flex flex-wrap items-center gap-2">
        <StageChip stage={deal.stage} />
        <span className="text-[12px] font-medium uppercase tracking-[0.12em] text-faint">{titleCase(deal.side)} deal</span>
        {deal.leadSource ? <span className="rounded-full bg-sand px-2 py-0.5 text-[12px] font-medium" data-testid="deal-lead-source">{deal.leadSource}</span> : null}
      </div>
      <h1 className="mt-2 text-[28px] font-semibold tracking-[-0.03em]" data-testid="deal-address">{displayAddress(deal.propertyAddress)}</h1>
      <div className="mt-3 flex flex-wrap items-end gap-x-6 gap-y-1">
        <p className="text-[32px] font-semibold tracking-[-0.03em]">{deal.purchasePrice ? `$${deal.purchasePrice.toLocaleString()}` : "Price not set"}</p>
        {deal.beds || deal.baths ? <p className="pb-1.5 text-[15px] text-muted">{deal.beds ?? "–"} bd · {deal.baths ?? "–"} ba</p> : null}
        <p className="pb-1.5 text-[15px]">{deal.closingDate ? (duePhrase(deal.closingDate).overdue ? duePhrase(deal.closingDate).text : `Closes ${formatDay(deal.closingDate)}`) : "No closing date"}</p>
      </div>
      <div className="mt-4"><PropertyHero address={deal.propertyAddress} /></div>
      <Milestone stage={deal.stage} closing={deal.closingDate} />
      <DealNav id={deal.id} />
      <StatusUpdates dealId={deal.id} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <section className="mb-4 rounded-xl border border-line bg-panel p-4 shadow-[0_1px_2px_rgba(16,20,24,0.04)]">
        <h2 className="text-[15px] font-semibold">Needed for this stage</h2>
        {detail.stageFile && detail.stageFile.summary.length > 0 ? (
          <ul className="mt-2 flex flex-wrap gap-1">
            {detail.stageFile.summary.map((line) => <li key={line} className="rounded-full bg-sand px-2 py-1 text-xs">{line}</li>)}
          </ul>
        ) : <p className="mt-2 text-sm text-muted">Nothing is blocking this stage.</p>}
        <p className="mt-3 text-sm">{detail.stageFile?.complianceLabel ?? "No broker sign-off yet"}</p>
        {reminders.length > 0 ? (
          <div className="mt-3">
            <h3 className="text-sm font-medium">Reminder drafts</h3>
            <ul className="mt-1 space-y-1 text-sm text-muted">
              {reminders.slice(0, 4).map((draft) => <li key={draft.id}>{draft.recipientName} · {draft.body}</li>)}
            </ul>
          </div>
        ) : null}
      </section>
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <section className="rounded-xl border border-line bg-panel p-4 shadow-[0_1px_2px_rgba(16,20,24,0.04)]">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-sm">
              Stage
              <select className="ml-2 rounded-lg border border-line px-2 py-1" value={stage} onChange={(event) => setStage(event.target.value)}>
                {DEAL_STAGES.map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </label>
            <button
              className="rounded-lg bg-teal px-3 py-1.5 text-[13px] font-semibold text-white"
              onClick={() => api(`/dealsteward/deals/${deal.id}`, { method: "PATCH", body: JSON.stringify({ stage }) }).then(() => { pushToast("Stage saved"); return load(); }).catch((err: Error) => setError(err.message))}
            >
              Save stage
            </button>
          </div>
          <h2 className="mt-5 text-[15px] font-semibold">Contingency dates</h2>
          <ul className="mt-2 divide-y divide-line text-sm">
            {detail.deadlines.map((item) => {
              const due = duePhrase(item.dueDate);
              return (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                  <span>{titleCase(item.type)}</span>
                  <span className={due.overdue && item.status !== "done" ? "font-medium text-coral" : "text-muted"}>{item.status === "done" ? `Done ${duePhrase(item.dueDate).text.replace("Overdue ", "").replace("Due ", "")}` : due.text}</span>
                </li>
              );
            })}
            {detail.deadlines.length === 0 ? <li className="py-2 text-muted">Add an effective date on the contract intake to count escrow, inspection, financing, appraisal, title, and closing.</li> : null}
          </ul>
          {detail.deadlineWarnings.map((warning) => (
            <p key={warning.message} className="mt-2 text-sm text-coral">{warning.message.replace(/\d{4}-\d{2}-\d{2}/g, (iso) => formatDay(iso))}</p>
          ))}
        </section>
        <section className="rounded-xl border border-line bg-panel p-4 shadow-[0_1px_2px_rgba(16,20,24,0.04)]">
          <h2 className="text-[15px] font-semibold">Checklist</h2>
          <ul className="mt-2 space-y-2 text-sm">
            {detail.checklist.map((item) => (
              <li key={item.id}>
                <label className="flex gap-2">
                  <input
                    className={item.done ? "check-done" : ""}
                    type="checkbox"
                    checked={item.done}
                    onChange={(event) => api(`/dealsteward/deals/${deal.id}/checklist/${item.id}`, { method: "POST", body: JSON.stringify({ done: event.target.checked }) }).then(() => { pushToast(event.target.checked ? "Checked off" : "Unchecked"); return load(); }).catch((err: Error) => setError(err.message))}
                  />
                  <span>{item.label}</span>
                </label>
              </li>
            ))}
          </ul>
          <h2 className="mt-5 text-[15px] font-semibold">People</h2>
          <ul className="mt-2 space-y-2 text-sm">
            {detail.parties.map((party) => (
              <li key={party.id} className="flex gap-2 rounded-lg bg-paper px-3 py-2">
                <Avatar name={party.name} size="sm" />
                <div>
                <p className="font-medium">{party.name} <span className="font-normal text-muted">{titleCase(party.role)}</span></p>
                <p className="text-xs text-muted">{[party.phone, party.email].filter(Boolean).join(" · ") || "No phone or email yet"}</p>
                {party.followUp?.label ? <p className="text-xs text-coral">{party.followUp.label}. Add it before you follow up.</p> : null}
                <p className="text-xs text-muted">Texting consent: {party.smsConsentStatus.replaceAll("_", " ")}</p>
                </div>
              </li>
            ))}
            {detail.parties.length === 0 ? <li className="text-muted">Add parties from Comms.</li> : null}
          </ul>
          <h2 className="mt-5 text-[15px] font-semibold">Vendors</h2>
          <ul className="mt-2 space-y-2 text-sm" data-testid="deal-vendors">
            {assigned.map((vendor) => (
              <li key={vendor.id} className="rounded-lg bg-paper px-3 py-2">
                <p className="font-medium">{vendor.categoryLabel}: {vendor.company}</p>
                <p className="text-xs text-muted">{vendor.contactName}</p>
                <p className="text-xs">
                  {vendor.phone ? <><a className="text-teal" href={`tel:${vendor.phone}`}>Call</a> · <a className="text-teal" href={`sms:${vendor.phone}`}>Text</a></> : null}
                  {vendor.email ? <> · <a className="text-teal" href={`mailto:${vendor.email}`}>Email</a></> : null}
                </p>
              </li>
            ))}
            {assigned.length === 0 ? <li className="text-muted">No vendor on this file yet.</li> : null}
          </ul>
          {catalog.length > 0 ? (
            <form className="mt-2 flex gap-2" onSubmit={(event) => {
              event.preventDefault();
              if (!pick) return;
              api(`/dealsteward/deals/${deal.id}/vendors/${pick}`, { method: "POST" }).then(() => load()).catch((err: Error) => setError(err.message));
            }}>
              <select className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-white px-2 text-sm" data-testid="deal-vendor-pick" value={pick} onChange={(event) => setPick(event.target.value)}>
                {catalog.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.categoryLabel}: {vendor.company}</option>)}
              </select>
              <button type="submit" className="rounded-lg bg-ink px-3 text-sm text-white" data-testid="deal-vendor-assign">Assign</button>
            </form>
          ) : null}
        </section>
      </div>
      <div className="mt-4">
        <CommsPanel dealId={deal.id} />
      </div>
    </div>
  );
}

function Milestone({ stage, closing }: { stage: string; closing: string | null }) {
  const index = Math.max(0, DEAL_STAGES.findIndex((item) => item.id === stage));
  const due = closing ? duePhrase(closing) : null;
  return (
    <div className="mt-4 rounded-xl border border-line bg-panel p-4" data-testid="deal-timeline">
      <div className="mb-3 flex items-center justify-between gap-3">
        <p className="text-[13px] font-medium">Path to close</p>
        <p className={`text-[13px] ${due?.overdue ? "font-medium text-coral" : "text-muted"}`}>{due ? due.text : "Set a closing date"}</p>
      </div>
      <ol className="flex gap-1 overflow-x-auto">
        {DEAL_STAGES.map((item, step) => {
          const done = step < index;
          const current = step === index;
          return (
            <li key={item.id} className="min-w-[72px] flex-1">
              <div className={`mb-1 h-1.5 rounded-full ${done || current ? "bg-teal" : "bg-line"}`} />
              <p className={`text-[10px] font-medium ${current ? "text-ink" : "text-faint"}`}>{done ? "✓ " : ""}{item.label}</p>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function StatusUpdates({ dealId }: { dealId: string }) {
  const [enabled, setEnabled] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    api<{ enabled: boolean }>(`/dealsteward/deals/${dealId}/status-updates`).then((data) => setEnabled(data.enabled)).catch(() => setEnabled(false));
  }, [dealId]);
  return (
    <section className="mb-4 rounded-xl border border-line bg-panel p-4" data-testid="status-updates">
      <h2 className="text-[15px] font-semibold">Weekly client update</h2>
      <p className="mt-1 text-sm text-muted">Off by default. When it is on, a weekly “where the deal stands” note is saved as a draft for the buyer or seller. It is not sent.</p>
      <label className="mt-2 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={(event) => {
          const next = event.target.checked;
          setEnabled(next);
          api(`/dealsteward/deals/${dealId}/status-updates`, { method: "PUT", body: JSON.stringify({ enabled: next }) }).then(() => setNote(next ? "On for this file. Drafts wait for your approval." : "Off for this file.")).catch(() => setEnabled(!next));
        }} />
        Send a weekly draft
      </label>
      {note ? <p className="mt-1 text-sm">{note}</p> : null}
    </section>
  );
}
