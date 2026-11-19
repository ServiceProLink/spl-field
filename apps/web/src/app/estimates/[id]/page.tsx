"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { money, prettyDate } from "@/lib/palette";

type Line = { id?: string; kind: string; name: string; qty: number; unitPrice: number; unitCost: number; total?: number };
type Option = { id: string; name: string; description: string | null; lines: Line[]; subtotal: number };
type Estimate = {
  id: string;
  number: string;
  status: string;
  expirationDate: string | null;
  customerCanApprove: string;
  layout: string;
  summary: string | null;
  leadSource: string | null;
  privateNotes: string | null;
  taxRate: number;
  discountName: string | null;
  discountAmount: number;
  depositAmount: number;
  subtotal: number;
  tax: number;
  total: number;
  cost: number;
  profit: number;
  jobId: string | null;
  publicToken: string;
  customer: { firstName: string; lastName: string; phone: string | null; phoneType?: string; smsOptedOut?: boolean; email: string | null; address1: string | null; city: string | null; state: string | null } | null;
  termsVersion?: { version: number; newer: boolean } | null;
  termsSlug?: string;
  assignee: { name: string } | null;
  options: Option[];
  activity: { id: string; detail: string; createdAt: string; actorName: string | null; type: string }[];
};
type Book = { services: Line[]; materials: Line[] };

export default function EstimateDetailPage() {
  const params = useParams<{ id: string }>();
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [optionId, setOptionId] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [book, setBook] = useState<Book>({ services: [], materials: [] });
  const [sendOpen, setSendOpen] = useState(false);
  const [message, setMessage] = useState("");

  function load() {
    api<{ estimate: Estimate }>(`/estimates/${params.id}`).then((data) => {
      setEstimate(data.estimate);
      const option = data.estimate.options.find((item) => item.id === optionId) ?? data.estimate.options[0];
      setOptionId(option?.id ?? "");
      setLines(option?.lines ?? []);
    }).catch(() => setEstimate(null));
  }
  useEffect(() => { load(); api<Book>("/price-book").then(setBook).catch(() => undefined); }, [params.id]);

  if (!estimate) return <p className="text-xs text-muted">Loading the estimate…</p>;
  const customer = estimate.customer;
  const steps = [
    ["Schedule", estimate.status !== "unscheduled"],
    ["OMW", false],
    ["Finish", false],
    ["Send", estimate.status === "awaiting_approval" || estimate.status === "customer_approved"],
    ["Approval", estimate.status === "customer_approved"],
    ["Copy to job", Boolean(estimate.jobId)],
  ] as const;

  return (
    <div>
      <p className="text-[11px] text-muted"><Link href="/estimates">Estimates</Link> / {estimate.number}</p>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-2">
        <h1 className="text-2xl font-medium">Estimate</h1>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-muted">Status {estimate.status.replaceAll("_", " ")}</span>
          <Link className="rounded-full border border-accent px-3 py-1 text-[11px] text-accent" href={`/estimates/${estimate.id}/present`}>Present</Link>
        </div>
      </div>
      <div className="mt-3 flex gap-1 overflow-x-auto">
        {estimate.options.map((option) => (
          <button key={option.id} className={`rounded-t px-3 py-1 text-[12px] ${option.id === optionId ? "bg-white font-semibold text-accent" : "text-muted"}`} type="button" onClick={() => { setOptionId(option.id); setLines(option.lines); }}>{option.name}</button>
        ))}
        <button className="px-3 py-1 text-[12px] text-accent" type="button" onClick={() => void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ addOption: true }) }).then(load)}>Add option</button>
      </div>
      <div className="grid gap-3 lg:grid-cols-[280px_1fr]">
        <aside className="space-y-3">
          <section className="rounded-lg border border-line bg-white p-3">
            <p className="text-sm font-medium">{customer ? `${customer.firstName} ${customer.lastName}` : "Customer"}</p>
            <p className="mt-1 text-[12px]">{customer?.address1}<br />{customer?.city} {customer?.state}</p>
            <p className="mt-1 text-[12px]">{customer?.phone}<br />{customer?.email}</p>
            <p className="mt-2 text-[11px] text-muted">Notifications on · No payment method</p>
          </section>
          <section className="rounded-lg border border-line bg-white p-3 text-[12px]">
            <div className="grid h-28 place-items-center rounded bg-paper text-muted">Map</div>
            <p className="mt-1 text-[10px] uppercase text-muted">Location on</p>
          </section>
          {["Checklists", "Tasks", "Estimate tags", "Attachments"].map((title) => (
            <section key={title} className="rounded-lg border border-line bg-white p-3 text-[12px]"><div className="flex justify-between"><span>{title}</span><span className="text-accent">+</span></div></section>
          ))}
          <section className="rounded-lg border border-line bg-white p-3 text-[12px]">
            <p className="font-medium">Private notes</p>
            <p className="mt-1 text-muted">{estimate.privateNotes || "None yet."}</p>
          </section>
          <section className="rounded-lg border border-line bg-white p-3 text-[12px]">Lead source · {estimate.leadSource || "Office"}</section>
        </aside>
        <div className="space-y-3">
          <section className="grid grid-cols-3 gap-2 rounded-lg border border-line bg-white p-3 sm:grid-cols-6">
            {steps.map(([label, done]) => (
              <button
                key={label}
                className="text-center text-[10px]"
                type="button"
                onClick={() => {
                  if (label === "Send") setSendOpen(true);
                  if (label === "Copy to job") void api(`/estimates/${estimate.id}/copy`, { method: "POST" }).then(load);
                  if (label === "Schedule") void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ status: "scheduled" }) }).then(load);
                }}
              >
                <span className={`mx-auto grid h-8 w-8 place-items-center rounded-full border ${done ? "border-accent bg-accent text-white" : "border-accent text-accent"}`}>{done ? "✓" : ""}</span>
                {label}
              </button>
            ))}
          </section>
          <section className="rounded-lg border border-line bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-medium">{estimate.number}</h2>
              <p className="text-[11px]">Expires {estimate.expirationDate ? prettyDate(estimate.expirationDate) : "none"} · Customer can approve {estimate.customerCanApprove === "one" ? "only one option" : "multiple options"}{estimate.termsVersion ? <> · <Link href={`/terms/${estimate.termsSlug}/v/${estimate.termsVersion.version}`}>Terms version {estimate.termsVersion.version}</Link>{estimate.termsVersion.newer ? " (a newer version exists)" : ""}</> : null}</p>
            </div>
            <div className="mt-3 flex gap-3 text-[11px]">
              {(["simple", "side", "stacked"] as const).map((layout) => (
                <button key={layout} className={estimate.layout === layout ? "font-semibold text-accent" : ""} type="button" onClick={() => void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ layout }) }).then(load)}>{layout}</button>
              ))}
            </div>
            <p className="mt-3 text-[12px]">{estimate.summary}</p>
            <div className="mt-3 flex items-center justify-between">
              <p className="text-sm font-medium">Line items</p>
              <p className="text-[11px] text-muted">{estimate.assignee?.name ?? "Unassigned"}</p>
            </div>
            <div className="mt-2 flex gap-2 text-[11px]">
              <select className="h-7 rounded-full border border-line px-2" onChange={(event) => { const item = book.services.find((line) => line.name === event.target.value); if (item) setLines([...lines, { ...item, kind: "service", qty: 1 }]); }}>
                <option>Add service</option>
                {book.services.map((item) => <option key={item.name}>{item.name}</option>)}
              </select>
              <select className="h-7 rounded-full border border-line px-2" onChange={(event) => { const item = book.materials.find((line) => line.name === event.target.value); if (item) setLines([...lines, { ...item, kind: "material", qty: 1 }]); }}>
                <option>Add material</option>
                {book.materials.map((item) => <option key={item.name}>{item.name}</option>)}
              </select>
            </div>
            <table className="mt-2 w-full text-left text-[12px]">
              <thead className="text-[10px] uppercase text-muted"><tr><th>Name</th><th>Qty</th><th>Unit price</th><th>Total</th><th>Unit cost</th><th /></tr></thead>
              <tbody>
                {lines.map((line, index) => (
                  <tr key={`${line.name}-${index}`} className="border-t border-line">
                    <td className="py-1">{line.name}</td>
                    <td><input className="h-7 w-16 rounded border border-line px-1" type="number" value={line.qty} onChange={(event) => setLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, qty: Number(event.target.value) } : item))} /></td>
                    <td><input className="h-7 w-20 rounded border border-line px-1" type="number" value={line.unitPrice} onChange={(event) => setLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, unitPrice: Number(event.target.value) } : item))} /></td>
                    <td>{money(line.qty * line.unitPrice)}</td>
                    <td className="text-muted">{money(line.unitCost)}</td>
                    <td><button type="button" onClick={() => setLines(lines.filter((_, itemIndex) => itemIndex !== index))}>×</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Button className="mt-2" type="button" onClick={() => void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ optionId, lines }) }).then(load)}>Save lines</Button>
            <div className="mt-4 space-y-1 text-right text-[12px]">
              <p>Subtotal {money(estimate.subtotal)}</p>
              <p>Discount {estimate.discountName || "none"} {money(estimate.discountAmount)}</p>
              <p>Tax rate {estimate.taxRate}% {money(estimate.tax)}</p>
              <p className="font-semibold">Total {money(estimate.total)}</p>
              <p>Deposit {money(estimate.depositAmount)}</p>
            </div>
            <div className="mt-3 grid grid-cols-3 rounded bg-paper p-2 text-[11px]">
              <span>Total cost {money(estimate.cost)}</span>
              <span>Profit {money(estimate.profit)}</span>
              <span>{estimate.total ? `${Math.round((estimate.profit / estimate.total) * 100)}%` : "0%"}</span>
            </div>
            <p className="mt-3 rounded bg-tint px-2 py-1 text-[11px]">The estimate message is edited in Send and present. This screen does not text or email while outbound is off.</p>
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
      {sendOpen ? <SendDialog estimate={estimate} onClose={() => setSendOpen(false)} onDone={(text) => { setMessage(text); setSendOpen(false); load(); }} /> : null}
      {message ? <p className="mt-3 text-xs">{message}</p> : null}
    </div>
  );
}

function SendDialog({ estimate, onClose, onDone }: { estimate: Estimate; onClose: () => void; onDone: (text: string) => void }) {
  const phoneType = estimate.customer?.phoneType || "mobile";
  const textReason = !estimate.customer?.phone
    ? "No phone number on the customer."
    : estimate.customer.smsOptedOut
      ? "This number opted out. Text stays off until they reply START."
      : phoneType !== "mobile"
        ? `Text is only sent to mobile numbers. This number is a ${phoneType}.`
        : "";
  const [emailOn, setEmailOn] = useState(true);
  const [textOn, setTextOn] = useState(!textReason);
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/30 p-4">
      <form
        className="max-h-[90vh] w-full max-w-lg overflow-auto rounded-lg bg-white p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void api<{ outbound: string }>(`/estimates/${estimate.id}/send`, { method: "POST", body: JSON.stringify({ email: emailOn, text: textOn }) })
            .then((result) => onDone(result.outbound === "blocked" ? "Recorded in the outbox. Nothing was sent." : "Sent."));
        }}
      >
        <h2 className="text-lg font-medium">Send and present estimate</h2>
        <section className="mt-3 rounded-lg border border-line p-3">
          <div className="flex items-center justify-between"><strong className="text-sm">Email</strong><input type="checkbox" checked={emailOn} onChange={(event) => setEmailOn(event.target.checked)} /></div>
          <p className="mt-2 text-[11px] text-muted">To {estimate.customer?.email || "No email on file"}</p>
          <p className="mt-1 text-[12px]">Subject Estimate {estimate.number} from this company</p>
          <p className="mt-1 text-[12px]">Hi {estimate.customer?.firstName} {estimate.customer?.lastName}, Attached please find estimate {estimate.number}. Thank you.</p>
          <p className="mt-1 text-[11px]">Attachment {estimate.number}.pdf</p>
          <p className="mt-2 rounded bg-tint px-2 py-1 text-[11px]">The terms link is added automatically. This message is not delivered while outbound is off.</p>
        </section>
        <section className="mt-3 rounded-lg border border-line p-3">
          <div className="flex items-center justify-between"><strong className="text-sm">Text</strong><input type="checkbox" checked={textOn && !textReason} disabled={Boolean(textReason)} onChange={(event) => setTextOn(event.target.checked)} /></div>
          <p className="mt-2 text-[11px]">To {estimate.customer?.phone || "No phone"} · {phoneType}</p>
          {textReason ? <p className="mt-1 text-[11px] text-attention">{textReason}</p> : null}
          <p className="mt-1 text-[12px]">Click to view your estimate. The online link and terms link are added when you send.</p>
        </section>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!estimate.customer?.email && !estimate.customer?.phone}>Send</Button>
        </div>
      </form>
    </div>
  );
}
