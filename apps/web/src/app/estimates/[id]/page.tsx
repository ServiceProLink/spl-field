"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { DecimalInput } from "@/components/decimal-input";
import { api } from "@/lib/api";
import { money, prettyDate } from "@/lib/palette";

type Line = { id?: string; kind: string; name: string; qty: number; unitPrice: number; unitCost: number; unit?: string; total?: number };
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
  return status === "awaiting_approval" || status === "customer_approved";
}

export default function EstimateDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [optionId, setOptionId] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [book, setBook] = useState<Book>({ services: [], materials: [] });
  const [message, setMessage] = useState("");
  const [showCosts, setShowCosts] = useState(false);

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
  const liveSubtotal = Math.round(lines.reduce((sum, line) => sum + lineTotal(line), 0) * 100) / 100;
  const liveTax = Math.round((liveSubtotal - estimate.discountAmount) * (estimate.taxRate / 100) * 100) / 100;
  const liveTotal = Math.round((liveSubtotal - estimate.discountAmount + liveTax) * 100) / 100;
  const liveCost = Math.round(lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.unitCost) || 0), 0) * 100) / 100;
  const liveProfit = Math.round((liveTotal - liveCost) * 100) / 100;
  const scheduled = Boolean(estimate.status && FIELD_VISIT.includes(estimate.status));
  const omw = estimate.status === "on_my_way" || estimate.status === "finished";
  const sent = sentOrLater(estimate.status);
  const approved = estimate.status === "customer_approved";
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
    { label: "OMW", done: omw, current: false, hint: "Optional on-my-way step for a scheduled visit. Nothing is texted while outbound is off." },
    { label: "Finish", done: estimate.status === "finished", current: false, hint: "Optional finish step for a scheduled visit. Then send the estimate." },
    { label: "Send", done: sent, current: current === "Send", hint: "Review the customer view, then send by text or email." },
    { label: "Approval", done: approved, current: current === "Approval", hint: approved ? "The customer approved." : "Opens the customer approval page after you send." },
    { label: "Copy to job", done: copied, current: current === "Copy to job", hint: copied ? "Copied to a job." : "Available after the customer approves." },
  ];

  async function runStep(label: string) {
    if (label === "Schedule") {
      if (sent) { setMessage("This estimate was already sent. Use Review & send to resend, or convert it to a job after approval."); return; }
      await api(`/estimates/${estimate!.id}`, { method: "PATCH", body: JSON.stringify({ status: "scheduled" }) });
      load();
      return;
    }
    if (label === "OMW") {
      if (sent) { setMessage("This estimate was already sent."); return; }
      if (!scheduled && estimate!.status !== "finished") { setMessage("Schedule the visit first, or skip ahead to Review & send."); return; }
      await api(`/estimates/${estimate!.id}`, { method: "PATCH", body: JSON.stringify({ status: "on_my_way" }) });
      load();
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
      if (!approved && !copied) { setMessage("The customer needs to approve before you can convert this to a job."); return; }
      const result = await api<{ jobId: string }>(`/estimates/${estimate!.id}/copy`, { method: "POST" });
      load();
      if (result.jobId) router.push(`/jobs/${result.jobId}`);
    }
  }

  return (
    <div>
      <p className="text-[11px] text-muted"><Link href="/estimates">Estimates</Link> / {estimate.number}</p>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-2">
        <h1 className="text-2xl font-medium">Estimate</h1>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-muted">Status {estimate.status.replaceAll("_", " ")}</span>
          <Link className="rounded-full border border-accent px-3 py-1 text-[11px] text-accent" href={`/estimates/${estimate.id}/present`}>Review & send</Link>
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
              <thead className="text-[10px] uppercase text-muted">
                <tr>
                  <th>Name</th>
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
                    <td className="py-1">{line.name}</td>
                    <td>
                      <DecimalInput
                        className="h-8 w-20 rounded border border-line bg-white px-2"
                        aria-label={`Quantity for ${line.name}`}
                        value={line.qty}
                        onChange={(qty) => setLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, qty } : item))}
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
                          onChange={(unitPrice) => setLines(lines.map((item, itemIndex) => itemIndex === index ? { ...item, unitPrice } : item))}
                        />
                        <span className="whitespace-nowrap text-[10px] text-muted">{unit === "sq ft" ? "/ sq ft" : unit === "each" ? "each" : unit !== "unit" ? `/ ${unit}` : ""}</span>
                      </label>
                    </td>
                    <td className="font-medium">{money(lineTotal(line))}</td>
                    {showCosts ? <td className="text-muted">{money(line.unitCost)}</td> : null}
                    <td><button type="button" onClick={() => setLines(lines.filter((_, itemIndex) => itemIndex !== index))}>×</button></td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" onClick={() => void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ optionId, lines }) }).then(load)}>Save lines</Button>
              {!sent ? (
                <Button type="button" onClick={() => {
                  void api(`/estimates/${estimate.id}`, { method: "PATCH", body: JSON.stringify({ optionId, lines }) }).then(() => router.push(`/estimates/${estimate.id}/present`));
                }}>Review & send</Button>
              ) : !approved ? (
                <Button type="button" onClick={() => window.open(`/e/${estimate.publicToken}`, "_blank")}>Open customer approval</Button>
              ) : !copied ? (
                <Button type="button" onClick={() => void runStep("Copy to job")}>Convert to job</Button>
              ) : (
                <Button type="button" onClick={() => router.push(`/jobs/${estimate.jobId}`)}>Open job</Button>
              )}
            </div>
            <div className="mt-4 space-y-1 text-right text-[12px]">
              <p>Subtotal {money(liveSubtotal)}</p>
              <p>Discount {estimate.discountName || "none"} {money(estimate.discountAmount)}</p>
              <p>Tax rate {estimate.taxRate}% {money(liveTax)}</p>
              <p className="font-semibold">Total {money(liveTotal)}</p>
              <p>Deposit {money(estimate.depositAmount)}</p>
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
