"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type Job } from "@/lib/api";
import { money } from "@/lib/palette";

export default function InvoicesPage() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [tab, setTab] = useState<"all" | "unsent" | "due" | "past" | "paid">("all");

  useEffect(() => {
    api<{ jobs: Job[] }>("/jobs").then((data) => setJobs(data.jobs.filter((job) => job.status === "complete"))).catch(() => setJobs([]));
  }, []);

  const rows = tab === "paid" || tab === "past" ? [] : jobs;

  return (
    <div>
      <h1 className="text-2xl font-medium">Invoices <span className="text-sm text-muted">{jobs.length} from completed jobs</span></h1>
      <p className="mt-1 text-xs text-muted">Invoices are a view of completed jobs. Sending an invoice is not available here.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {(["all", "unsent", "due", "past", "paid"] as const).map((item) => (
          <button key={item} className={`rounded-full px-3 py-1 text-[11px] ${tab === item ? "bg-tint font-semibold" : "bg-white"}`} type="button" onClick={() => setTab(item)}>{item}</button>
        ))}
      </div>
      <div className="mt-3 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="min-w-full text-left text-[12px]">
          <thead className="text-[10px] uppercase text-muted"><tr><th className="px-3 py-2">Invoice</th><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Amount</th><th className="px-3 py-2">Job</th></tr></thead>
          <tbody>
            {rows.map((job) => (
              <tr key={job.id} className="border-t border-line">
                <td className="px-3 py-2">{job.number}</td>
                <td className="px-3 py-2">{job.customer.firstName} {job.customer.lastName}</td>
                <td className="px-3 py-2"><span className="rounded-full bg-tint px-2 py-0.5 text-[10px]">{tab === "unsent" ? "Unsent" : "Due"}</span></td>
                <td className="px-3 py-2">{money(job.monetaryValue)}</td>
                <td className="px-3 py-2"><Link className="text-accent" href={`/jobs/${job.id}`}>{job.number}</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 ? <p className="p-3 text-xs text-muted">{tab === "paid" || tab === "past" ? "No paid or past-due invoices are tracked in this app yet." : "No completed jobs to show as invoices."}</p> : null}
      </div>
    </div>
  );
}
