"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { PageHeader, Panel, SectionLabel } from "@/components/ui";
import { api } from "@/lib/api";
import { displayAddress } from "@/lib/format";

type Period = "month" | "quarter" | "year" | "trailing12";

type Numbers = {
  agent: { id: string; name: string };
  readOnly: boolean;
  period: Period;
  zone: string;
  today: string;
  summary: { text: string; sourceLabel: string };
  production: { closingsMtd: number; closingsQtd: number; closingsYtd: number; salesVolume: number; pending: number; underContract: number };
  commissions: {
    paidGross: number;
    paidNet: number;
    pendingGross: number;
    pendingNet: number;
    cap: { amount: number | null; earned: number; pace: number | null };
    forecast: { days30: number; days60: number; days90: number };
    brokerageIncome: number;
  };
  pipeline: { activeListings: number; buyersUnderContract: number; atRisk: number; averageDaysToClose: number | null };
  leads: {
    newThisPeriod: number;
    hot: number;
    warm: number;
    cold: number;
    medianFirstResponseHours: number | null;
    conversion: number | null;
    bySource: { source: string; leads: number; closings: number; commission: number }[];
  };
  activity: { showings: number; feedback: number; quietClients: { dealId: string; partyId: string; name: string; address: string; days: number }[] };
  goals: { year: number; gciGoal: number | null; closingsGoal: number | null; gciActual: number; closingsActual: number; gciOnPace: boolean | null; closingsOnPace: boolean | null };
  nudges: { dealId: string; address: string; reason: "no_commission" | "not_approved" }[];
  charts: { month: string; label: string; closings: number; gci: number }[];
};

type Team = {
  period: Period;
  zone: string;
  today: string;
  agents: {
    agentId: string;
    name: string;
    closingsYtd: number;
    volume: number;
    gci: number;
    brokerageIncome: number;
    pending: number;
    underContract: number;
    forecast30: number;
    forecast90: number;
    leads: number;
  }[];
  leaderboard: { closings: { name: string; closingsYtd: number }[]; volume: { name: string; volume: number }[]; gci: { name: string; gci: number }[] };
  totals: { closingsYtd: number; volume: number; gci: number; brokerageIncome: number; pending: number; underContract: number; forecast30: number; forecast60: number; forecast90: number };
  sources: { source: string; leads: number; closings: number; commission: number }[];
};

const PERIODS: { id: Period; label: string }[] = [
  { id: "month", label: "This month" },
  { id: "quarter", label: "Quarter" },
  { id: "year", label: "Year" },
  { id: "trailing12", label: "Last 12 months" },
];

function money(value: number): string {
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function paceLabel(value: boolean | null): string {
  if (value === null) return "No goal yet";
  return value ? "On pace" : "Behind pace";
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-panel px-3 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-faint">{label}</p>
      <p className="mt-1 text-[18px] font-semibold tracking-[-0.02em]">{value}</p>
      {hint ? <p className="mt-0.5 text-[12px] text-muted">{hint}</p> : null}
    </div>
  );
}

function Bars({ rows, field, caption }: { rows: { label: string; closings: number; gci: number }[]; field: "closings" | "gci"; caption: string }) {
  const max = Math.max(1, ...rows.map((row) => row[field]));
  return (
    <div>
      <p className="text-[12px] text-muted">{caption}</p>
      <div className="mt-2 flex h-28 items-end gap-1">
        {rows.map((row) => (
          <div key={`${field}-${row.label}`} className="flex min-w-0 flex-1 flex-col items-center justify-end">
            <div className="w-full rounded-t bg-teal" style={{ height: `${Math.max(4, (row[field] / max) * 96)}px` }} />
            <span className="mt-1 text-[10px] text-muted">{row.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function PeriodPicker({ value, onChange }: { value: Period; onChange: (period: Period) => void }) {
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label="Period">
      {PERIODS.map((item) => (
        <button key={item.id} type="button" className={`rounded-full px-3 py-1 text-[12px] font-medium ${value === item.id ? "bg-ink text-white" : "border border-line bg-panel"}`} onClick={() => onChange(item.id)}>
          {item.label}
        </button>
      ))}
    </div>
  );
}

export function AgentDashboard({ agentId, embedded = false }: { agentId?: string; embedded?: boolean }) {
  const [period, setPeriod] = useState<Period>("year");
  const [data, setData] = useState<Numbers | null>(null);
  const [error, setError] = useState("");
  const [gci, setGci] = useState("");
  const [closings, setClosings] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const query = new URLSearchParams({ period });
    if (agentId) query.set("agentId", agentId);
    api<Numbers>(`/dealsteward/dashboard?${query}`).then((body) => {
      setData(body);
      setGci(body.goals.gciGoal == null ? "" : String(body.goals.gciGoal));
      setClosings(body.goals.closingsGoal == null ? "" : String(body.goals.closingsGoal));
    }).catch((err: Error) => setError(err.message));
  }, [period, agentId]);

  const title = data?.readOnly ? `${data.agent.name}` : "Your numbers";

  return (
    <div data-testid="agent-dashboard" className={embedded ? "" : "mx-auto max-w-5xl"}>
      <PageHeader title={title} detail={data ? `Dates use ${data.zone}. Today is ${data.today}.` : "Production, commissions, pipeline, and leads."} />
      <PeriodPicker value={period} onChange={setPeriod} />
      {error ? <p className="mt-3 text-sm text-coral">{error}</p> : null}
      {!data ? <p className="mt-4 text-sm text-muted">Loading the dashboard…</p> : (
        <div className="mt-4 space-y-6">
          <section className="rounded-xl border border-line bg-panel p-4" data-testid="dashboard-summary">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-brass" data-testid="dashboard-summary-source">{data.summary.sourceLabel}</p>
            <p className="mt-2 text-[14px] leading-6">{data.summary.text}</p>
          </section>

          <section>
            <SectionLabel>Production</SectionLabel>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              <Stat label="Closings MTD" value={String(data.production.closingsMtd)} />
              <Stat label="Closings QTD" value={String(data.production.closingsQtd)} />
              <Stat label="Closings YTD" value={String(data.production.closingsYtd)} />
              <Stat label="Volume" value={money(data.production.salesVolume)} hint="Closed in this period" />
              <Stat label="Pending" value={String(data.production.pending)} />
              <Stat label="Under contract" value={String(data.production.underContract)} />
            </div>
          </section>

          <section>
            <SectionLabel>Commissions</SectionLabel>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              <Stat label="Paid gross" value={money(data.commissions.paidGross)} hint="Closed and approved" />
              <Stat label="Paid agent net" value={money(data.commissions.paidNet)} hint="After split and fees" />
              <Stat label="Pending gross" value={money(data.commissions.pendingGross)} />
              <Stat label="Pending agent net" value={money(data.commissions.pendingNet)} />
            </div>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <Panel className="p-3">
                <p className="text-[12px] text-muted">Cap progress</p>
                <p className="mt-1 text-[14px] font-medium">{data.commissions.cap.amount ? `${money(data.commissions.cap.earned)} of ${money(data.commissions.cap.amount)}` : "No cap on file"}</p>
                {data.commissions.cap.pace != null ? <div className="mt-2 h-2 overflow-hidden rounded-full bg-paper"><div className="h-full bg-teal" style={{ width: `${Math.round(data.commissions.cap.pace * 100)}%` }} /></div> : null}
              </Panel>
              <Panel className="p-3">
                <p className="text-[12px] text-muted">Income forecast from expected closings</p>
                <p className="mt-1 text-[14px]">30 days {money(data.commissions.forecast.days30)}</p>
                <p className="text-[14px]">60 days {money(data.commissions.forecast.days60)}</p>
                <p className="text-[14px]">90 days {money(data.commissions.forecast.days90)}</p>
              </Panel>
            </div>
          </section>

          <section className="grid gap-4 lg:grid-cols-2">
            <Panel className="p-3"><Bars rows={data.charts} field="closings" caption="Monthly closings" /></Panel>
            <Panel className="p-3"><Bars rows={data.charts} field="gci" caption="Monthly GCI (agent share)" /></Panel>
          </section>

          <section>
            <SectionLabel>Pipeline</SectionLabel>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              <Stat label="Active listings" value={String(data.pipeline.activeListings)} />
              <Stat label="Buyers under contract" value={String(data.pipeline.buyersUnderContract)} />
              <Stat label="At risk" value={String(data.pipeline.atRisk)} />
              <Stat label="Avg days to close" value={data.pipeline.averageDaysToClose == null ? "—" : String(data.pipeline.averageDaysToClose)} />
            </div>
          </section>

          <section>
            <SectionLabel>Leads</SectionLabel>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              <Stat label="New this period" value={String(data.leads.newThisPeriod)} />
              <Stat label="Hot / warm / cold" value={`${data.leads.hot} / ${data.leads.warm} / ${data.leads.cold}`} />
              <Stat label="Median first reply" value={data.leads.medianFirstResponseHours == null ? "—" : `${data.leads.medianFirstResponseHours}h`} />
              <Stat label="Lead to closing" value={data.leads.conversion == null ? "—" : `${Math.round(data.leads.conversion * 100)}%`} />
            </div>
            <div className="ds-table-wrap mt-2 overflow-x-auto">
              <table className="w-full min-w-[320px] text-left text-[13px]">
                <thead className="text-[11px] uppercase tracking-wide text-faint"><tr><th className="py-2">Source</th><th>Leads</th><th>Closings</th><th>Commission</th></tr></thead>
                <tbody>
                  {data.leads.bySource.length === 0 ? <tr><td className="py-2 text-muted" colSpan={4}>No lead source on files in this period.</td></tr> : data.leads.bySource.map((row) => (
                    <tr key={row.source} className="border-t border-line"><td className="py-2">{row.source}</td><td>{row.leads}</td><td>{row.closings}</td><td>{money(row.commission)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section>
            <SectionLabel>Activity</SectionLabel>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stat label="Showings" value={String(data.activity.showings)} />
              <Stat label="Feedback" value={String(data.activity.feedback)} />
              <Stat label="Quiet 7+ days" value={String(data.activity.quietClients.length)} />
            </div>
            <ul className="mt-2 space-y-1 text-[13px]">
              {data.activity.quietClients.slice(0, 6).map((person) => (
                <li key={person.partyId}><Link className="font-medium" href={`/messages/${person.partyId}`}>{person.name}</Link> · {displayAddress(person.address)} · {person.days} days</li>
              ))}
            </ul>
          </section>

          <section>
            <SectionLabel>Goals · {data.goals.year}</SectionLabel>
            <div className="grid gap-2 sm:grid-cols-2">
              <Stat label="GCI" value={money(data.goals.gciActual)} hint={data.goals.gciGoal ? `${paceLabel(data.goals.gciOnPace)} of ${money(data.goals.gciGoal)}` : "Set a yearly GCI goal"} />
              <Stat label="Closings" value={String(data.goals.closingsActual)} hint={data.goals.closingsGoal ? `${paceLabel(data.goals.closingsOnPace)} of ${data.goals.closingsGoal}` : "Set a yearly closings goal"} />
            </div>
            {data.readOnly ? null : (
              <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event) => {
                event.preventDefault();
                api("/dealsteward/goals", { method: "PUT", body: JSON.stringify({ year: data.goals.year, gciGoal: gci === "" ? null : Number(gci), closingsGoal: closings === "" ? null : Number(closings) }) })
                  .then(() => setNotice("Goal saved."))
                  .catch((err: Error) => setNotice(err.message));
              }}>
                <label className="text-[12px]">Yearly GCI<input className="mt-1 block h-10 w-36 rounded-lg border border-line px-2" inputMode="decimal" value={gci} onChange={(event) => setGci(event.target.value)} /></label>
                <label className="text-[12px]">Yearly closings<input className="mt-1 block h-10 w-28 rounded-lg border border-line px-2" inputMode="numeric" value={closings} onChange={(event) => setClosings(event.target.value)} /></label>
                <button className="h-10 rounded-full bg-teal px-4 text-[13px] font-semibold text-white" type="submit">Save goal</button>
                {notice ? <p className="text-[12px] text-muted">{notice}</p> : null}
              </form>
            )}
          </section>

          <section data-testid="commission-nudges">
            <SectionLabel>Needs a commission</SectionLabel>
            {data.nudges.length === 0 ? <p className="text-[13px] text-muted">Every open file has a commission, and the broker has approved it.</p> : (
              <ul className="space-y-1 text-[13px]">
                {data.nudges.map((item) => (
                  <li key={`${item.dealId}-${item.reason}`}><Link className="font-medium" href={`/deals/${item.dealId}`}>{displayAddress(item.address)}</Link> · {item.reason === "no_commission" ? "No commission entered" : "Not broker-approved"}</li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

export function TeamDashboard() {
  const [period, setPeriod] = useState<Period>("year");
  const [sort, setSort] = useState<"gci" | "closingsYtd" | "volume" | "name">("gci");
  const [data, setData] = useState<Team | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Team>(`/dealsteward/team-dashboard?period=${period}`).then(setData).catch((err: Error) => setError(err.message));
  }, [period]);

  const rows = useMemo(() => {
    if (!data) return [];
    return [...data.agents].sort((a, b) => {
      if (sort === "name") return a.name.localeCompare(b.name);
      return b[sort] - a[sort] || a.name.localeCompare(b.name);
    });
  }, [data, sort]);

  return (
    <div data-testid="team-dashboard" className="mx-auto max-w-5xl">
      <PageHeader title="Team" detail={data ? `Brokerage view. Dates use ${data.zone}.` : "Every agent's production."} />
      <PeriodPicker value={period} onChange={setPeriod} />
      {error ? <p className="mt-3 text-sm text-coral">{error}</p> : null}
      {!data ? <p className="mt-4 text-sm text-muted">Loading the team…</p> : (
        <div className="mt-4 space-y-6">
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <Stat label="Company dollar" value={money(data.totals.brokerageIncome)} hint="After splits" />
            <Stat label="Team GCI" value={money(data.totals.gci)} hint="Paid agent net" />
            <Stat label="Team volume" value={money(data.totals.volume)} />
            <Stat label="Forecast 30 / 90" value={`${money(data.totals.forecast30)} / ${money(data.totals.forecast90)}`} />
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <Panel className="p-3"><p className="text-[12px] text-muted">Closings</p>{data.leaderboard.closings.slice(0, 5).map((row, index) => <p key={row.name} className="mt-1 text-[13px]">{index + 1}. {row.name} · {row.closingsYtd}</p>)}</Panel>
            <Panel className="p-3"><p className="text-[12px] text-muted">Volume</p>{data.leaderboard.volume.slice(0, 5).map((row, index) => <p key={row.name} className="mt-1 text-[13px]">{index + 1}. {row.name} · {money(row.volume)}</p>)}</Panel>
            <Panel className="p-3"><p className="text-[12px] text-muted">GCI</p>{data.leaderboard.gci.slice(0, 5).map((row, index) => <p key={row.name} className="mt-1 text-[13px]">{index + 1}. {row.name} · {money(row.gci)}</p>)}</Panel>
          </div>
          <div className="flex flex-wrap gap-1 text-[12px]">
            {(["gci", "closingsYtd", "volume", "name"] as const).map((key) => (
              <button key={key} type="button" className={`rounded-full px-3 py-1 ${sort === key ? "bg-ink text-white" : "border border-line"}`} onClick={() => setSort(key)}>{key === "closingsYtd" ? "Closings" : key === "gci" ? "GCI" : key === "volume" ? "Volume" : "Name"}</button>
            ))}
          </div>
          <div className="ds-table-wrap overflow-x-auto" data-testid="team-table">
            <table className="w-full min-w-[640px] text-left text-[13px]">
              <thead className="text-[11px] uppercase tracking-wide text-faint">
                <tr><th className="py-2">Agent</th><th>YTD</th><th>Volume</th><th>GCI</th><th>Company $</th><th>Pending</th><th>Forecast 30</th><th>Leads</th></tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.agentId} className="border-t border-line">
                    <td className="py-2"><Link className="font-medium" href={`/team/${row.agentId}`}>{row.name}</Link></td>
                    <td>{row.closingsYtd}</td>
                    <td>{money(row.volume)}</td>
                    <td>{money(row.gci)}</td>
                    <td>{money(row.brokerageIncome)}</td>
                    <td>{row.pending}</td>
                    <td>{money(row.forecast30)}</td>
                    <td>{row.leads}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <section>
            <SectionLabel>Lead source across the team</SectionLabel>
            <div className="ds-table-wrap overflow-x-auto">
              <table className="w-full min-w-[320px] text-left text-[13px]">
                <thead className="text-[11px] uppercase tracking-wide text-faint"><tr><th className="py-2">Source</th><th>Leads</th><th>Closings</th><th>Commission</th></tr></thead>
                <tbody>
                  {data.sources.map((row) => (
                    <tr key={row.source} className="border-t border-line"><td className="py-2">{row.source}</td><td>{row.leads}</td><td>{row.closings}</td><td>{money(row.commission)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <p className="text-[12px] text-muted">Pipeline: {data.totals.pending} pending, {data.totals.underContract} under contract. 60-day forecast {money(data.totals.forecast60)}.</p>
        </div>
      )}
    </div>
  );
}
