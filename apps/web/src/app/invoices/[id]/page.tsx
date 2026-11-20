"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { PaymentBadge } from "@/components/demo-pay-form";
import { Button } from "@/components/ui/button";
import { DEMO_MODE, api } from "@/lib/api";
import { money, prettyDate } from "@/lib/palette";

type Payment = { id: string; purposeLabel: string; methodLabel: string; provider: string; amount: number; status: string; createdAt: string; note?: string | null; recordedBy?: string | null; payerName?: string | null };
type Invoice = {
  id: string;
  number: string;
  title: string | null;
  jobId: string | null;
  jobNumber: string | null;
  customer: { firstName: string; lastName: string; phone: string | null; email: string | null; address1: string | null; city: string | null; state: string | null } | null;
  lines: { name: string; description: string | null; qty: number; unit: string | null; unitPrice: number; total: number }[];
  subtotal: number;
  tax: number;
  total: number;
  paid: number;
  balance: number;
  status: string;
  dueDate: string | null;
  sentAt: string | null;
  publicToken: string;
  payments: Payment[];
};
type SendResult = { messages: { status: string; body: string; reason: string | null }[]; payUrl: string; outbound: string };

export default function InvoiceDetailPage() {
  const params = useParams<{ id: string }>();
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState<SendResult | null>(null);
  const [manual, setManual] = useState({ method: "check", amount: "", checkNumber: "", note: "" });

  function load() {
    api<{ invoice: Invoice }>(`/invoices/${params.id}`).then((data) => setInvoice(data.invoice)).catch((err) => setMessage(err instanceof Error ? err.message : "Invoice didn't load."));
  }
  useEffect(load, [params.id]);

  if (!invoice) return <p className="text-xs text-muted">{message || "Loading invoice…"}</p>;
  const payPath = `/pay/${invoice.publicToken}`;

  return (
    <div>
      <p className="text-[11px] text-muted"><Link href="/invoices">Invoices</Link> / {invoice.number}</p>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-2">
        <h1 className="text-2xl font-medium">Invoice {invoice.number} <PaymentBadge status={invoice.status} /></h1>
        <div className="flex flex-wrap gap-2">
          <a className="rounded-full border border-accent px-3 py-1 text-[11px] text-accent" href={payPath} target="_blank" rel="noreferrer">Open customer pay page</a>
          {invoice.jobId ? <Link className="rounded-full border border-line px-3 py-1 text-[11px]" href={`/jobs/${invoice.jobId}`}>Job {invoice.jobNumber}</Link> : null}
        </div>
      </div>
      <div className="mt-3 grid gap-3 lg:grid-cols-[1fr_340px]">
        <section className="rounded-lg border border-line bg-white p-4">
          <p className="text-sm font-medium">{invoice.customer ? `${invoice.customer.firstName} ${invoice.customer.lastName}` : ""}</p>
          <p className="text-[12px] text-muted">{invoice.customer?.address1} {invoice.customer?.city} {invoice.customer?.state} · {invoice.customer?.phone} · {invoice.customer?.email}</p>
          <table className="mt-3 w-full text-left text-[12px]">
            <thead className="text-[10px] uppercase text-muted"><tr><th>Item</th><th className="text-right">Qty</th><th className="text-right">Price</th><th className="text-right">Amount</th></tr></thead>
            <tbody>
              {invoice.lines.map((line, index) => (
                <tr key={`${line.name}-${index}`} className="border-t border-line"><td className="py-1">{line.name}</td><td className="text-right">{line.qty}{line.unit && line.unit !== "each" ? ` ${line.unit}` : ""}</td><td className="text-right">{money(line.unitPrice)}</td><td className="text-right">{money(line.total)}</td></tr>
              ))}
            </tbody>
          </table>
          <div className="mt-3 space-y-1 text-right text-[12px]">
            <p>Subtotal {money(invoice.subtotal)}</p>
            {invoice.tax ? <p>Tax {money(invoice.tax)}</p> : null}
            <p className="font-semibold">Total {money(invoice.total)}</p>
            <p>Paid {money(invoice.paid)}</p>
            <p className="text-base font-semibold">Balance {money(invoice.balance)}</p>
            <p className="text-[11px] text-muted">Due {invoice.dueDate ? prettyDate(invoice.dueDate) : "on receipt"} · {invoice.sentAt ? `Sent ${prettyDate(invoice.sentAt)}` : "Not sent yet"}</p>
          </div>
          <h2 className="mt-4 text-sm font-medium">Payment history</h2>
          {invoice.payments.length === 0 ? <p className="mt-1 text-[12px] text-muted">No payments yet.</p> : null}
          <ul className="mt-1 space-y-1 text-[12px]">
            {invoice.payments.map((payment) => (
              <li key={payment.id} className="flex justify-between gap-2 border-t border-line pt-1">
                <span>
                  {payment.purposeLabel} · {payment.methodLabel}{payment.provider === "demo" ? " (DEMO)" : ""}{payment.note ? ` · ${payment.note}` : ""}{payment.payerName ? ` · ${payment.payerName}` : ""}{payment.recordedBy ? ` · recorded by ${payment.recordedBy}` : ""}
                  <span className="block text-[10px] text-muted">{prettyDate(payment.createdAt)}</span>
                </span>
                <span className={payment.status === "succeeded" ? "font-medium" : "text-attention"}>{payment.status === "succeeded" ? money(payment.amount) : `Declined ${money(payment.amount)}`}</span>
              </li>
            ))}
          </ul>
        </section>
        <div className="space-y-3">
          <section className="rounded-lg border border-line bg-white p-4 text-[12px]">
            <h2 className="text-sm font-medium">Send Pay now link</h2>
            <p className="mt-1 text-[11px] text-muted">Texts and emails the customer a link to the branded pay page.{DEMO_MODE ? " In this demo nothing is sent: messages land in the outbox preview." : " While outbound is off, messages stay in the outbox."}</p>
            <Button className="mt-2" type="button" disabled={invoice.balance <= 0} onClick={() => void api<SendResult>(`/invoices/${invoice.id}/send`, { method: "POST", body: JSON.stringify({ text: true, email: true }) }).then((data) => { setSent(data); load(); }).catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't send."))}>
              Send by text and email
            </Button>
            {sent ? (
              <div className="mt-2 space-y-1">
                {sent.messages.map((item, index) => (
                  <p key={index} className="rounded bg-paper px-2 py-1 text-[11px]"><span className="font-semibold uppercase">{item.status}</span> · {item.reason || ""}<span className="mt-0.5 block whitespace-pre-wrap text-muted">{item.body}</span></p>
                ))}
                <Link className="text-[11px] text-accent" href="/settings/outbox">Open outbox preview</Link>
              </div>
            ) : null}
          </section>
          <section className="rounded-lg border border-line bg-white p-4 text-[12px]">
            <h2 className="text-sm font-medium">Record cash or check</h2>
            {invoice.balance <= 0 ? <p className="mt-1 text-[11px] text-muted">Paid in full.</p> : (
              <form className="mt-2 space-y-2" onSubmit={(event) => {
                event.preventDefault();
                void api<{ invoice: Invoice }>(`/invoices/${invoice.id}/payments`, { method: "POST", body: JSON.stringify({ method: manual.method, amount: Number(manual.amount || invoice.balance), checkNumber: manual.checkNumber, note: manual.note }) })
                  .then((data) => { setInvoice(data.invoice); setManual({ method: "check", amount: "", checkNumber: "", note: "" }); setMessage("Payment recorded."); })
                  .catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't record that."));
              }}>
                <div className="flex gap-2">
                  {(["cash", "check", "other"] as const).map((method) => (
                    <button key={method} type="button" className={`rounded-full border px-3 py-1 text-[11px] ${manual.method === method ? "border-accent bg-tint font-semibold text-accent" : "border-line"}`} onClick={() => setManual({ ...manual, method })}>{method}</button>
                  ))}
                </div>
                <label className="block text-[11px] text-muted">Amount<input aria-label="Amount received" className="mt-1 h-8 w-full rounded border border-line px-2 text-[12px] text-ink" inputMode="decimal" placeholder={invoice.balance.toFixed(2)} value={manual.amount} onChange={(event) => setManual({ ...manual, amount: event.target.value })} /></label>
                {manual.method === "check" ? <label className="block text-[11px] text-muted">Check number<input className="mt-1 h-8 w-full rounded border border-line px-2 text-[12px] text-ink" value={manual.checkNumber} onChange={(event) => setManual({ ...manual, checkNumber: event.target.value })} /></label> : null}
                <label className="block text-[11px] text-muted">Note (office only)<input className="mt-1 h-8 w-full rounded border border-line px-2 text-[12px] text-ink" value={manual.note} onChange={(event) => setManual({ ...manual, note: event.target.value })} /></label>
                <Button type="submit" variant="outline">Record payment</Button>
              </form>
            )}
          </section>
          {message ? <p className="text-xs">{message}</p> : null}
        </div>
      </div>
    </div>
  );
}
