"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiError, api, type Job, type Session } from "@/lib/api";
import { saveCsv } from "@/lib/csv";
import { money } from "@/lib/palette";

type Kpi = { key: string; label: string; value: number | null; money: boolean; percent?: boolean; delta: number | null; note?: string };
type Month = { key: string; label: string; jobsBooked: number; jobsCompleted: number; estimatesCreated: number; estimatesSent: number; estimatesApproved: number; leads: number; revenue?: number; avgJobSize?: number };
type Report = {
  period: { key: string; label: string };
  canSeeMoney: boolean;
  kpis: Kpi[];
  months: Month[];
  byServiceType: { type: string; jobs: number; revenue?: number; avgJobSize?: number }[];
  byTeamMember: { userId: string; name: string; jobsCompleted: number; hoursWorked: number; hoursOnJobs: number; revenue?: number; avgJobSize?: number }[];
  estimators: { userId: string; name: string; assigned: number; sent: number; won: number; lost: number; open: number; winRate: number | null; closeRate: number | null; wonValue?: number }[];
  sources: { source: string; leads: number; estimates: number; won: number; jobsBooked: number; jobsCompleted: number; leadToEstimate: number | null; estimateToWon: number | null; leadToWon: number | null; revenue?: number; revenuePerLead?: number | null }[];
  aging: { key: string; label: string; count: number; balance: number }[];
  timeTracking: { userId: string; name: string; hours: number; approvedHours: number; jobHours: number; laborCost?: number }[];
  notes: string[];
};

const PERIODS: [string, string][] = [["this_year", "This year"], ["this_month", "This month"], ["last_month", "Last month"], ["last_30", "Last 30 days"], ["this_week", "This week"], ["last_year", "Last year"], ["all", "All time"]];
const TEAL = "#0297A7";
const INK = "#253239";
const AMBER = "#F9A825";

const pct = (value: number | null | undefined) => (value == null ? "–" : `${value}%`);

export default function ReportingPage() {
  const [period, setPeriod] = useState("this_year");
  const [report, setReport] = useState<Report | null>(null);
  const [fallback, setFallback] = useState<{ jobs: Job[]; finance: boolean } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Report>(`/reports?period=${period}`)
      .then((data) => {
        setReport(data);
        setError("");
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 404) {
          void Promise.all([api<{ jobs: Job[] }>("/jobs"), api<Session>("/auth/me")]).then(([data, me]) => setFallback({ jobs: data.jobs, finance: Boolean(me.features?.finance) }));
        } else setError(err instanceof Error ? err.message : "Didn't load.");
      });
  }, [period]);

  if (fallback && !report) return <BasicReport jobs={fallback.jobs} finance={fallback.finance} />;
  if (!report) {
    return (
      <div>
        <h1 className="text-2xl font-medium">Reporting</h1>
        <p className="mt-2 text-xs text-muted">{error || "Loading…"}</p>
      </div>
    );
  }
  const m = report.canSeeMoney;

  function exportCsv() {
    if (!report) return;
    const rows: (string | number)[][] = [["Month", "Leads", "Jobs booked", "Jobs completed", "Estimates created", "Estimates sent", "Estimates approved", ...(m ? ["Revenue", "Avg job size"] : [])]];
    for (const month of report.months) rows.push([month.key, month.leads, month.jobsBooked, month.jobsCompleted, month.estimatesCreated, month.estimatesSent, month.estimatesApproved, ...(m ? [month.revenue ?? 0, month.avgJobSize ?? 0] : [])]);
    rows.push([]);
    rows.push(["Lead source", "Leads", "Estimates", "Won", "Jobs booked", "Jobs completed", "Lead→estimate %", "Estimate→won %", "Lead→won %", ...(m ? ["Revenue", "Revenue per lead"] : [])]);
    for (const row of report.sources) rows.push([row.source, row.leads, row.estimates, row.won, row.jobsBooked, row.jobsCompleted, row.leadToEstimate ?? "", row.estimateToWon ?? "", row.leadToWon ?? "", ...(m ? [row.revenue ?? 0, row.revenuePerLead ?? ""] : [])]);
    rows.push([]);
    rows.push(["Estimator", "Assigned", "Sent", "Won", "Lost", "Open", "Win rate %", "Close rate %", ...(m ? ["Won value"] : [])]);
    for (const row of report.estimators) rows.push([row.name, row.assigned, row.sent, row.won, row.lost, row.open, row.winRate ?? "", row.closeRate ?? "", ...(m ? [row.wonValue ?? 0] : [])]);
    saveCsv(`reporting-${report.period.key}.csv`, rows);
  }

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-medium">Reporting</h1>
          <p className="mt-1 text-xs text-muted">{report.period.label}. {m ? "Revenue is the same number as the Profit page." : "Dollar amounts are owner only, so this view shows counts and rates."}</p>
        </div>
        <div className="flex gap-2 text-[12px]">
          <select aria-label="Period" className="h-8 rounded-full border border-line bg-white px-3" value={period} onChange={(event) => setPeriod(event.target.value)}>
            {PERIODS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <button type="button" className="h-8 rounded-full border border-accent px-3 font-semibold text-accent" onClick={exportCsv}>Export CSV</button>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {report.kpis.map((kpi) => (
          <section key={kpi.key} className="rounded-lg border border-line bg-white p-3">
            <p className="text-[11px] text-muted">{kpi.label}</p>
            <p className="mt-1 text-xl font-semibold tabular-nums">{kpi.money ? money(kpi.value ?? 0) : kpi.percent ? pct(kpi.value) : kpi.value ?? 0}</p>
            <p className="mt-0.5 text-[11px]">
              {kpi.delta == null ? <span className="text-muted">{kpi.note ?? "No earlier period to compare"}</span> : <span className={kpi.delta >= 0 ? "text-emerald-700" : "text-attention"}>{kpi.delta >= 0 ? "▲" : "▼"} {Math.abs(kpi.delta)}% vs previous period</span>}
            </p>
          </section>
        ))}
      </div>

      <p className="mt-4 text-[11px] text-muted">Charts show the last 12 months.</p>
      <div className="mt-1 grid gap-3 lg:grid-cols-2">
        {m ? (
          <ChartCard title="Monthly revenue" subtitle="Jobs completed, by month" legend={[["Revenue", TEAL]]}>
            <Bars months={report.months} series={[{ key: "revenue", color: TEAL }]} format={(v) => money(v)} />
          </ChartCard>
        ) : null}
        <ChartCard title="Monthly jobs" subtitle="New jobs booked vs jobs completed" legend={[["Booked", INK], ["Completed", TEAL]]}>
          <Bars months={report.months} series={[{ key: "jobsBooked", color: INK }, { key: "jobsCompleted", color: TEAL }]} />
        </ChartCard>
        <ChartCard title="Estimates sent vs approved" subtitle="By month the estimate was created" legend={[["Sent", AMBER], ["Approved", TEAL]]}>
          <Bars months={report.months} series={[{ key: "estimatesSent", color: AMBER }, { key: "estimatesApproved", color: TEAL }]} />
        </ChartCard>
        {m ? (
          <ChartCard title="Average job size" subtitle="Revenue ÷ jobs completed" legend={[["Avg job size", INK]]}>
            <Bars months={report.months} series={[{ key: "avgJobSize", color: INK }]} format={(v) => money(v)} />
          </ChartCard>
        ) : (
          <ChartCard title="New leads" subtitle="By month" legend={[["Leads", INK]]}>
            <Bars months={report.months} series={[{ key: "leads", color: INK }]} />
          </ChartCard>
        )}
      </div>

      <Section title="Lead source conversion" hint="Leads → estimates → won → revenue, by where the customer came from. Edit the list in Settings › Lead sources.">
        <table className="w-full min-w-[46rem] text-left text-[12px]">
          <thead className="text-[11px] text-muted">
            <tr><th className="py-2">Source</th><th className="text-right">Leads</th><th className="text-right">Estimates</th><th className="text-right">Won</th><th className="text-right">Jobs done</th><th className="pl-4">Funnel</th><th className="text-right">Lead→won</th>{m ? <><th className="text-right">Revenue</th><th className="pr-2 text-right">Per lead</th></> : null}</tr>
          </thead>
          <tbody>
            {report.sources.map((row) => {
              const top = Math.max(1, row.leads, row.estimates);
              return (
                <tr key={row.source} className="border-t border-line">
                  <td className="py-2 font-medium">{row.source}</td>
                  <td className="text-right tabular-nums">{row.leads}</td>
                  <td className="text-right tabular-nums">{row.estimates}<span className="ml-1 text-[10px] text-muted">{pct(row.leadToEstimate)}</span></td>
                  <td className="text-right tabular-nums">{row.won}<span className="ml-1 text-[10px] text-muted">{pct(row.estimateToWon)}</span></td>
                  <td className="text-right tabular-nums">{row.jobsCompleted}</td>
                  <td className="pl-4">
                    <div className="w-40 space-y-0.5" title={`${row.leads} leads, ${row.estimates} estimates, ${row.won} won`}>
                      <div className="h-1.5 rounded bg-slate-300" style={{ width: `${(row.leads / top) * 100}%` }} />
                      <div className="h-1.5 rounded" style={{ width: `${(row.estimates / top) * 100}%`, background: AMBER }} />
                      <div className="h-1.5 rounded" style={{ width: `${(row.won / top) * 100}%`, background: TEAL }} />
                    </div>
                  </td>
                  <td className="text-right font-semibold tabular-nums">{pct(row.leadToWon)}</td>
                  {m ? <><td className="text-right tabular-nums">{money(row.revenue ?? 0)}</td><td className="pr-2 text-right tabular-nums">{row.revenuePerLead == null ? "–" : money(row.revenuePerLead)}</td></> : null}
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-2 text-[10px] text-muted">Bars: grey leads, amber estimates, teal won.</p>
      </Section>

      <div className="grid gap-3 lg:grid-cols-2">
        <Section title="Estimate win rate by team member" hint="Who's assigned to each estimate, and how many they won.">
          <table className="w-full text-left text-[12px]">
            <thead className="text-[11px] text-muted"><tr><th className="py-2">Estimator</th><th className="text-right">Assigned</th><th className="text-right">Won</th><th className="text-right">Lost</th><th className="text-right">Open</th><th className="pl-3">Win rate</th>{m ? <th className="text-right">Won value</th> : null}</tr></thead>
            <tbody>
              {report.estimators.map((row) => (
                <tr key={row.userId} className="border-t border-line">
                  <td className="py-2 font-medium">{row.name}</td>
                  <td className="text-right tabular-nums">{row.assigned}</td>
                  <td className="text-right tabular-nums">{row.won}</td>
                  <td className="text-right tabular-nums">{row.lost}</td>
                  <td className="text-right tabular-nums">{row.open}</td>
                  <td className="pl-3"><Meter value={row.winRate ?? 0} label={`${pct(row.winRate)}${row.closeRate != null ? ` · close ${row.closeRate}%` : ""}`} /></td>
                  {m ? <td className="text-right tabular-nums">{money(row.wonValue ?? 0)}</td> : null}
                </tr>
              ))}
              {report.estimators.length === 0 ? <tr><td className="py-2 text-muted" colSpan={7}>No assigned estimates in this period.</td></tr> : null}
            </tbody>
          </table>
        </Section>
        <Section title={m ? "Revenue by service type" : "Jobs by service type"} hint="Completed jobs, grouped by type of work.">
          <HBar rows={report.byServiceType.map((row) => ({ label: row.type, value: m ? row.revenue ?? 0 : row.jobs, text: m ? `${money(row.revenue ?? 0)} · ${row.jobs} jobs · avg ${money(row.avgJobSize ?? 0)}` : `${row.jobs} jobs` }))} />
        </Section>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Section title="Team leaderboard" hint="Jobs completed by the assigned lead, plus clocked hours.">
          <table className="w-full text-left text-[12px]">
            <thead className="text-[11px] text-muted"><tr><th className="py-2">Team member</th><th className="text-right">Jobs done</th>{m ? <><th className="text-right">Revenue</th><th className="text-right">Avg job</th></> : null}<th className="text-right">Hours</th><th className="text-right">On jobs</th></tr></thead>
            <tbody>
              {report.byTeamMember.map((row) => (
                <tr key={row.userId} className="border-t border-line">
                  <td className="py-2 font-medium">{row.name}</td>
                  <td className="text-right tabular-nums">{row.jobsCompleted}</td>
                  {m ? <><td className="text-right tabular-nums">{money(row.revenue ?? 0)}</td><td className="text-right tabular-nums">{money(row.avgJobSize ?? 0)}</td></> : null}
                  <td className="text-right tabular-nums">{row.hoursWorked.toFixed(1)}</td>
                  <td className="text-right tabular-nums">{row.hoursOnJobs.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
        <Section title="Open invoices by age" hint="Unpaid balances, like HCP's past due / due / unsent.">
          <HBar rows={report.aging.map((row) => ({ label: row.label, value: row.balance || row.count, text: `${row.count} · ${money(row.balance)}`, color: row.key === "current" ? TEAL : row.key === "unsent" ? "#94a3b8" : row.key === "1_30" ? AMBER : "#E65100" }))} />
          <p className="mt-2 text-[11px]"><Link href="/invoices">Open invoices ›</Link></p>
        </Section>
      </div>

      <Section title="Time tracking" hint={`Clocked hours in the period. ${m ? "Labor cost uses approved hours only." : ""}`} action={<Link className="text-[11px]" href="/timesheets">Timesheets ›</Link>}>
        <table className="w-full text-left text-[12px]">
          <thead className="text-[11px] text-muted"><tr><th className="py-2">Team member</th><th className="text-right">Hours</th><th className="text-right">Approved</th><th className="text-right">On jobs</th><th className="text-right">Shop / office</th>{m ? <th className="text-right">Labor cost</th> : null}</tr></thead>
          <tbody>
            {report.timeTracking.map((row) => (
              <tr key={row.userId} className="border-t border-line">
                <td className="py-2 font-medium">{row.name}</td>
                <td className="text-right tabular-nums">{row.hours.toFixed(1)}</td>
                <td className="text-right tabular-nums">{row.approvedHours.toFixed(1)}</td>
                <td className="text-right tabular-nums">{row.jobHours.toFixed(1)}</td>
                <td className="text-right tabular-nums">{Math.max(0, row.hours - row.jobHours).toFixed(1)}</td>
                {m ? <td className="text-right tabular-nums">{money(row.laborCost ?? 0)}</td> : null}
              </tr>
            ))}
            {report.timeTracking.length === 0 ? <tr><td className="py-2 text-muted" colSpan={6}>No clocked time in this period.</td></tr> : null}
          </tbody>
        </table>
      </Section>

      <ul className="mt-3 list-disc pl-5 text-[11px] text-muted">{report.notes.map((note) => <li key={note}>{note}</li>)}</ul>
    </div>
  );
}

function ChartCard({ title, subtitle, legend, children }: { title: string; subtitle: string; legend: [string, string][]; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-white p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div><h2 className="text-sm font-medium">{title}</h2><p className="text-[11px] text-muted">{subtitle}</p></div>
        <div className="flex gap-3 text-[11px]">{legend.map(([label, color]) => <span key={label} className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm" style={{ background: color }} />{label}</span>)}</div>
      </div>
      {children}
    </section>
  );
}

function Bars({ months, series, format = (v) => String(v) }: { months: Month[]; series: { key: keyof Month; color: string }[]; format?: (value: number) => string }) {
  const max = Math.max(1, ...months.flatMap((month) => series.map((item) => Number(month[item.key] ?? 0))));
  return (
    <div className="mt-3">
      <div className="flex h-40 items-end gap-1 border-b border-line">
        {months.map((month) => (
          <div key={month.key} className="flex h-full flex-1 items-end justify-center gap-0.5" title={`${month.label}: ${series.map((item) => format(Number(month[item.key] ?? 0))).join(" / ")}`}>
            {series.map((item) => {
              const value = Number(month[item.key] ?? 0);
              return (
                <div key={String(item.key)} className="relative flex w-full max-w-[18px] flex-col items-center justify-end" style={{ height: "100%" }}>
                  {value > 0 ? <span className="mb-0.5 whitespace-nowrap text-[9px] text-muted">{series.length === 1 ? format(value).replace(/\.\d\d$/, "") : value}</span> : null}
                  <div className="w-full rounded-t" style={{ height: `${(value / max) * 82}%`, minHeight: value > 0 ? 2 : 0, background: item.color }} />
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-1 text-center text-[10px] text-muted">{months.map((month) => <span key={month.key} className="flex-1">{month.label}</span>)}</div>
    </div>
  );
}

function HBar({ rows }: { rows: { label: string; value: number; text: string; color?: string }[] }) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  if (!rows.length) return <p className="text-[12px] text-muted">Nothing in this period.</p>;
  return (
    <div className="space-y-2 text-[12px]">
      {rows.map((row) => (
        <div key={row.label}>
          <div className="flex justify-between"><span>{row.label}</span><span className="tabular-nums text-muted">{row.text}</span></div>
          <div className="mt-0.5 h-2 rounded bg-paper"><div className="h-2 rounded" style={{ width: `${(row.value / max) * 100}%`, background: row.color ?? TEAL }} /></div>
        </div>
      ))}
    </div>
  );
}

function Meter({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-16 rounded bg-paper"><div className="h-2 rounded" style={{ width: `${Math.min(100, value)}%`, background: TEAL }} /></div>
      <span className="whitespace-nowrap tabular-nums">{label}</span>
    </div>
  );
}

function Section({ title, hint, action, children }: { title: string; hint?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="spl-table-wrap mt-3 overflow-x-auto rounded-lg border border-line bg-white p-3">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <div><h2 className="text-sm font-medium">{title}</h2>{hint ? <p className="text-[11px] text-muted">{hint}</p> : null}</div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Live (phase 2 off): the simple counts that were here before. Dollars only for owners. */
function BasicReport({ jobs, finance }: { jobs: Job[]; finance: boolean }) {
  const complete = jobs.filter((job) => job.status === "complete");
  const revenue = complete.reduce((sum, job) => sum + (job.monetaryValue ?? 0), 0);
  return (
    <div>
      <h1 className="text-2xl font-medium">Reporting</h1>
      <p className="mt-1 text-xs text-muted">Completed-job dollars are revenue recorded in ServiceProLink, not profit.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        {finance ? <section className="rounded-lg border border-line bg-white p-4"><p className="text-[10px] uppercase text-muted">Job revenue earned</p><p className="mt-2 text-xl">{money(revenue)}</p></section> : null}
        <section className="rounded-lg border border-line bg-white p-4"><p className="text-[10px] uppercase text-muted">Job count</p><p className="mt-2 text-xl">{jobs.length}</p></section>
        <section className="rounded-lg border border-line bg-white p-4"><p className="text-[10px] uppercase text-muted">Jobs completed</p><p className="mt-2 text-xl">{complete.length}</p></section>
      </div>
    </div>
  );
}
