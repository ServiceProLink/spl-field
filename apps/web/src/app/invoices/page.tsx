"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PaymentBadge } from "@/components/demo-pay-form";
import { api } from "@/lib/api";
import { money, prettyDate } from "@/lib/palette";
import { OptionPicker } from "@/components/option-picker";

type InvoiceRow = {
  id: string;
  number: string;
  title: string | null;
  jobId: string | null;
  jobNumber: string | null;
  customer: { firstName: string; lastName: string } | null;
  total: number;
  paid: number;
  balance: number;
  status: "paid" | "partial" | "unpaid";
  dueDate: string | null;
  sentAt: string | null;
};
type Uninvoiced = { id: string; number: string; title: string; amount: number; customerName: string };

export default function InvoicesPage() {
  const router = useRouter();
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [jobs, setJobs] = useState<Uninvoiced[]>([]);
  const [tab, setTab] = useState<"all" | "unsent" | "unpaid" | "partial" | "paid">("all");
  const [message, setMessage] = useState("");
  // Crew can see their own jobs' invoices but can't create them (the API refuses), so the button is office-only (QA R20).
  const [office, setOffice] = useState(true);
  useEffect(() => {
    api<{ features?: { office?: boolean } }>("/auth/me").then((me) => setOffice(me.features?.office !== false)).catch(() => undefined);
  }, []);

  function load() {
    api<{ invoices: InvoiceRow[]; uninvoicedJobs: Uninvoiced[] }>("/invoices")
      .then((data) => { setInvoices(data.invoices); setJobs(data.uninvoicedJobs); })
      .catch((err) => setMessage(err instanceof Error ? err.message : "Invoices didn't load."));
  }
  useEffect(load, []);

  const rows = invoices.filter((row) => tab === "all" || (tab === "unsent" ? !row.sentAt : row.status === tab));
  const outstanding = invoices.reduce((sum, row) => sum + row.balance, 0);

  return (
    <div>
      <h1 className="text-2xl font-medium">Invoices <span className="text-sm text-muted">{invoices.length} · {money(outstanding)} outstanding</span></h1>
      <p className="mt-1 text-xs text-muted">Send a Pay now link by text and email, take card or bank payments online, or record cash and checks.</p>
      <div className="mt-3">
        <OptionPicker className="w-44" options={(["all", "unsent", "unpaid", "partial", "paid"] as const).map((item) => ({ id: item, label: item }))} value={tab} onChange={(id) => { if (id) setTab(id as typeof tab); }} allowEmpty={false} emptyLabel="all" searchable={false} testId="invoices-filter" />
      </div>
      <div className="spl-table-wrap mt-3 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="w-full text-left text-[12px]">
          <thead className="text-[10px] uppercase text-muted"><tr><th className="px-3 py-2">Invoice</th><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Total</th><th className="px-3 py-2">Balance</th><th className="px-3 py-2">Due</th><th className="px-3 py-2">Job</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="cursor-pointer border-t border-line hover:bg-paper" onClick={() => router.push(`/invoices/${row.id}`)}>
                <td className="px-3 py-2 font-medium text-accent"><Link href={`/invoices/${row.id}`}>{row.number}</Link></td>
                <td className="px-3 py-2">{row.customer ? `${row.customer.firstName} ${row.customer.lastName}` : ""}</td>
                <td className="px-3 py-2"><PaymentBadge status={row.status} />{!row.sentAt ? <span className="ml-1 rounded-full bg-tint px-2 py-0.5 text-[10px]">Unsent</span> : null}</td>
                <td className="px-3 py-2">{money(row.total)}</td>
                <td className="px-3 py-2 font-medium">{money(row.balance)}</td>
                <td className="px-3 py-2">{row.dueDate ? prettyDate(row.dueDate) : ""}</td>
                <td className="px-3 py-2">{row.jobId ? <Link className="text-accent" href={`/jobs/${row.jobId}`} onClick={(event) => event.stopPropagation()}>{row.jobNumber}</Link> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 ? <p className="p-3 text-xs text-muted">No invoices in this view.</p> : null}
      </div>
      {jobs.length ? (
        <section className="mt-4 rounded-lg border border-line bg-white p-3">
          <h2 className="text-sm font-medium">Completed jobs without an invoice</h2>
          <ul className="mt-2 space-y-1 text-[12px]">
            {jobs.map((job) => (
              <li key={job.id} className="flex items-center justify-between border-t border-line pt-1">
                <span>{job.number} · {job.customerName} · {job.title} · {money(job.amount)}</span>
                {office ? <button type="button" className="rounded-full border border-accent px-3 py-0.5 text-[11px] text-accent" onClick={() => void api<{ invoice: { id: string } }>(`/jobs/${job.id}/invoice`, { method: "POST" }).then((data) => router.push(`/invoices/${data.invoice.id}`)).catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't create it."))}>Create invoice</button> : <span className="text-muted">The office invoices this job</span>}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {message ? <p className="mt-3 text-xs">{message}</p> : null}
    </div>
  );
}
