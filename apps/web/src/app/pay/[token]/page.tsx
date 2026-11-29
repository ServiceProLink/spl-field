"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { PayBox, PaymentBadge, type PublicPaymentOptions } from "@/components/demo-pay-form";
import { API_URL } from "@/lib/api";
import { money, prettyDate } from "@/lib/palette";

type Brand = { name: string; logoDataUrl: string | null; phone: string | null; email: string | null; website: string | null; address: string; footerMessage: string | null };
type PublicInvoice = {
  number: string;
  title: string | null;
  customer: { firstName: string; lastName: string; address1: string | null; city: string | null; state: string | null } | null;
  lines: { name: string; description: string | null; qty: number; unit: string | null; unitPrice: number; total: number }[];
  subtotal: number;
  tax: number;
  total: number;
  paid: number;
  balance: number;
  status: string;
  dueDate: string | null;
  payments: { id: string; purposeLabel: string; methodLabel: string; amount: number; createdAt: string }[];
};
type Payload = { company: Brand; invoice: PublicInvoice; payments: PublicPaymentOptions };

/** Public, customer-facing invoice pay page with the contractor's own branding. */
export default function PayInvoicePage() {
  const params = useParams<{ token: string }>();
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch(`${API_URL}/public/invoices/${params.token}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("This invoice link isn't valid.");
        setData((await response.json()) as Payload);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Invoice didn't load."));
  }, [params.token]);

  if (!data) return <p className="p-6 text-xs text-muted">{error || "Loading invoice…"}</p>;
  const { company, invoice } = data;

  return (
    <div className="min-h-screen bg-paper">
      <div className="mx-auto max-w-3xl p-4">
        <header className="flex items-center justify-between gap-3 rounded-t-lg border border-line bg-white px-5 py-4">
          <div className="flex items-center gap-3">
            {company.logoDataUrl ? <img alt={`${company.name} logo`} src={company.logoDataUrl} className="h-12 w-12 rounded-lg" /> : <div className="grid h-12 w-12 place-items-center rounded-lg bg-tint text-sm font-bold text-accent">{company.name.slice(0, 2).toUpperCase()}</div>}
            <div>
              <p className="text-base font-semibold">{company.name}</p>
              <p className="text-[11px] text-muted">{[company.phone, company.email].filter(Boolean).join(" · ")}</p>
            </div>
          </div>
          <div className="text-right text-[11px] text-muted">
            <p className="font-medium text-ink">Invoice {invoice.number}</p>
            {invoice.dueDate ? <p>Due {prettyDate(invoice.dueDate)}</p> : null}
            <PaymentBadge status={invoice.status} />
          </div>
        </header>
        <div className="grid gap-4 border-x border-b border-line bg-white p-5 md:grid-cols-[1fr_300px]">
          <section>
            <p className="text-[11px] text-muted">Bill to</p>
            <p className="text-sm font-medium">{invoice.customer ? `${invoice.customer.firstName} ${invoice.customer.lastName}` : ""}</p>
            <p className="text-[12px] text-muted">{invoice.customer?.address1} {invoice.customer?.city} {invoice.customer?.state}</p>
            <table className="mt-4 w-full text-left text-[12px]">
              <thead className="text-[10px] uppercase text-muted"><tr><th className="py-1">Item</th><th className="py-1 pl-3 text-right">Qty</th><th className="py-1 pl-3 text-right">Price</th><th className="py-1 pl-3 text-right">Amount</th></tr></thead>
              <tbody>
                {invoice.lines.map((line, index) => (
                  <tr key={`${line.name}-${index}`} className="border-t border-line">
                    <td className="py-2">{line.name}{line.description ? <span className="block text-[11px] text-muted">{line.description}</span> : null}</td>
                    <td className="whitespace-nowrap py-2 pl-3 text-right">{line.qty}{line.unit && line.unit !== "each" ? ` ${line.unit}` : ""}</td>
                    <td className="whitespace-nowrap py-2 pl-3 text-right">{money(line.unitPrice)}</td>
                    <td className="whitespace-nowrap py-2 pl-3 text-right">{money(line.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-3 space-y-1 text-right text-[12px]">
              <p>Subtotal {money(invoice.subtotal)}</p>
              {invoice.tax ? <p>Tax {money(invoice.tax)}</p> : null}
              <p className="font-semibold">Total {money(invoice.total)}</p>
              <p>Paid {money(invoice.paid)}</p>
              <p className="text-base font-semibold">Balance due {money(invoice.balance)}</p>
            </div>
            {invoice.payments.length ? (
              <div className="mt-4">
                <p className="text-[11px] font-medium uppercase text-muted">Payments</p>
                <ul className="mt-1 space-y-1 text-[12px]">
                  {invoice.payments.map((payment) => (
                    <li key={payment.id} className="flex justify-between border-t border-line pt-1"><span>{payment.purposeLabel} · {payment.methodLabel} · {prettyDate(payment.createdAt)}</span><span>{money(payment.amount)}</span></li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
          <aside>
            {invoice.balance > 0 ? (
              <PayBox
                basePath={`/public/invoices/${params.token}`}
                amount={invoice.balance}
                allowPartial
                options={data.payments}
                label="Pay now"
                contactPhone={data.company.phone ?? null}
                onPaid={(next) => {
                  const body = next as Partial<Payload>;
                  if (body.invoice && body.company && body.payments) setData(body as Payload);
                }}
              />
            ) : (
              <div className="rounded-lg border border-[#b7dfb9] bg-[#e8f5e9] p-4 text-[13px] text-[#1b5e20]">
                <p className="font-semibold">Paid in full</p>
                <p className="mt-1 text-[12px]">Thank you for choosing {company.name}.</p>
              </div>
            )}
            <p className="mt-3 text-[11px] text-muted">Questions? Call {company.name}{company.phone ? ` at ${company.phone}` : ""}.</p>
          </aside>
        </div>
      </div>
    </div>
  );
}
