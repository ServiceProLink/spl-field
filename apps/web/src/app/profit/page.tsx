"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { downloadCsv } from "@/lib/csv";
import { money } from "@/lib/palette";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";

type JobFin = { jobId: string; number: string; title: string; status: string; customerName: string; earnedAt: string | null; revenue: number; revenueSource: string; materials: number; labor: number; otherCosts: number; totalCost: number; profit: number; margin: number | null; collected: number };
type Report = {
  period: { key: string; label: string };
  revenue: number;
  materials: number;
  labor: number;
  jobExpenses: number;
  overhead: number;
  totalCosts: number;
  profit: number;
  margin: number | null;
  jobsCompleted: number;
  collected: number;
  unpaidBalance: number;
  unpaidCount: number;
  expensesByCategory: { category: string; amount: number }[];
  jobs: JobFin[];
  months: { key: string; label: string; revenue: number; costs: number; profit: number }[];
  overall: { revenue: number; totalCosts: number; profit: number; margin: number | null; jobsCompleted: number };
  note: string;
};

const PERIODS: [string, string][] = [["this_month", "This month"], ["last_month", "Last month"], ["this_week", "This week"], ["last_30", "Last 30 days"], ["this_year", "This year"], ["all", "All time"]];

export default function ProfitPage() {
  const companyFeatures = useCompanyFeatures();
  const [period, setPeriod] = useState("this_month");
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Report>(`/profit?period=${period}`).then((data) => { setReport(data); setError(""); }).catch((err) => setError(err instanceof Error ? err.message : "Didn't load."));
  }, [period]);

  if (error && !report) {
    return (
      <div>
        <h1 className="text-2xl font-medium">Profit</h1>
        <p className="mt-2 text-xs text-attention">{error}</p>
      </div>
    );
  }
  const max = Math.max(1, ...(report?.months ?? []).map((month) => Math.max(month.revenue, month.costs)));

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-medium">Profit <span className="ml-1 rounded-full bg-tint px-2 py-0.5 align-middle text-[10px] font-semibold text-accent">Owner only</span></h1>
          <p className="mt-1 text-xs text-muted">Revenue minus materials, labor and expenses. {report?.note}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select className="h-8 rounded-full border border-line bg-white px-3 text-[11px]" value={period} onChange={(event) => setPeriod(event.target.value)} aria-label="Period">
            {PERIODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <Button type="button" variant="outline" onClick={() => void downloadCsv(`period=${period}`)}>Export CSV</Button>
          {companyFeatureOn(companyFeatures, "quickbooksSync") ? <Button asChild variant="outline"><Link href="/settings/accounting">QuickBooks / Wave</Link></Button> : null}
        </div>
      </div>

      {report ? (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-6">
            {[
              ["Revenue", money(report.revenue)],
              ["Materials", money(report.materials)],
              ["Labor", money(report.labor)],
              ["Expenses", money(report.jobExpenses + report.overhead)],
              ["Profit", money(report.profit)],
              ["Margin", report.margin === null ? "–" : `${report.margin}%`],
            ].map(([label, value]) => (
              <div key={label} className={`rounded-lg border bg-white px-3 py-2 ${label === "Profit" ? "border-accent" : "border-line"}`}>
                <p className="text-[10px] uppercase text-muted">{label}</p>
                <p className={`text-lg font-medium ${label === "Profit" && report.profit < 0 ? "text-attention" : ""}`}>{value}</p>
              </div>
            ))}
          </div>
          <p className="mt-1 text-[11px] text-muted">
            {report.period.label}: {report.jobsCompleted} completed job{report.jobsCompleted === 1 ? "" : "s"} · {money(report.collected)} collected · {money(report.unpaidBalance)} unpaid on {report.unpaidCount} invoice{report.unpaidCount === 1 ? "" : "s"} · Overall: {money(report.overall.profit)} profit on {money(report.overall.revenue)} ({report.overall.margin ?? 0}%)
          </p>

          <div className="mt-4 grid gap-3 lg:grid-cols-[1fr_280px]">
            <section className="rounded-lg border border-line bg-white p-3">
              <p className="text-[10px] font-semibold uppercase text-muted">Last 6 months</p>
              <div className="mt-2 flex h-44 items-end gap-3">
                {report.months.map((month) => (
                  <div key={month.key} className="flex flex-1 flex-col items-center gap-1">
                    <div className="flex h-36 w-full items-end justify-center gap-0.5">
                      <div className="w-1/3 rounded-t bg-accent" style={{ height: `${(month.revenue / max) * 100}%` }} title={`Revenue ${money(month.revenue)}`} />
                      <div className="w-1/3 rounded-t bg-[#c9d3d8]" style={{ height: `${(month.costs / max) * 100}%` }} title={`Costs ${money(month.costs)}`} />
                    </div>
                    <p className="text-[10px] text-muted">{month.label}</p>
                    <p className={`text-[10px] font-semibold ${month.profit < 0 ? "text-attention" : ""}`}>{money(month.profit).replace(".00", "")}</p>
                  </div>
                ))}
              </div>
              <p className="mt-1 text-[10px] text-muted"><span className="mr-1 inline-block h-2 w-2 rounded-sm bg-accent" />Revenue <span className="ml-2 mr-1 inline-block h-2 w-2 rounded-sm bg-[#c9d3d8]" />Costs · profit under each month</p>
            </section>
            <section className="rounded-lg border border-line bg-white p-3 text-[12px]">
              <p className="text-[10px] font-semibold uppercase text-muted">Expenses by category · {report.period.label}</p>
              <ul className="mt-2 space-y-1">
                {report.expensesByCategory.map((row) => <li key={row.category} className="flex justify-between"><span>{row.category}</span><span className="font-medium">{money(row.amount)}</span></li>)}
                {report.expensesByCategory.length === 0 ? <li className="text-muted">No expenses.</li> : null}
              </ul>
              <Link className="mt-2 inline-block text-[11px] font-semibold text-accent" href="/expenses">Log an expense</Link>
            </section>
          </div>

          <section className="spl-table-wrap mt-4 overflow-x-auto rounded-lg border border-line bg-white">
            <p className="px-3 pt-3 text-[10px] font-semibold uppercase text-muted">Profit per job · completed {report.period.label.toLowerCase()}</p>
            <table className="mt-1 min-w-full text-left text-[12px]">
              <thead className="text-[10px] uppercase text-muted"><tr>{["Job", "Customer", "Revenue", "Materials", "Labor", "Other", "Profit", "Margin"].map((heading) => <th key={heading} className="px-3 py-2">{heading}</th>)}</tr></thead>
              <tbody>
                {report.jobs.map((job) => (
                  <tr key={job.jobId} className="border-t border-line">
                    <td className="px-3 py-2"><Link className="font-semibold text-accent" href={`/jobs/${job.jobId}`}>{job.number}</Link> <span className="text-muted">{job.title}</span></td>
                    <td className="px-3 py-2">{job.customerName}</td>
                    <td className="px-3 py-2">{money(job.revenue)}{job.revenueSource === "job value" ? <span className="ml-1 text-[10px] text-muted">(job value)</span> : null}</td>
                    <td className="px-3 py-2">{money(job.materials)}</td>
                    <td className="px-3 py-2">{money(job.labor)}</td>
                    <td className="px-3 py-2">{money(job.otherCosts)}</td>
                    <td className={`px-3 py-2 font-semibold ${job.profit < 0 ? "text-attention" : ""}`}>{money(job.profit)}</td>
                    <td className="px-3 py-2">{job.margin === null ? "–" : `${job.margin}%`}{job.totalCost === 0 ? <span className="ml-1 text-[10px] text-attention">no costs logged</span> : null}</td>
                  </tr>
                ))}
                {report.jobs.length === 0 ? <tr><td colSpan={8} className="px-3 py-6 text-center text-muted">No completed jobs in this period.</td></tr> : null}
              </tbody>
            </table>
          </section>
          <p className="mt-2 text-[11px] text-muted">Overhead (expenses not on a job) this period: {money(report.overhead)}. Not bookkeeping: no tax, payroll or bank reconciliation. Your bookkeeper can take the CSV, or connect QuickBooks / Wave.</p>
        </>
      ) : <p className="mt-3 text-xs text-muted">Loading…</p>}
    </div>
  );
}
