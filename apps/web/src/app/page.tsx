"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type Session } from "@/lib/api";
import { EMPTY_HOME_SUMMARY, homePageModel, type HomeSummary } from "@/lib/homeDashboard";
import { colorForName, initials } from "@/lib/palette";
import { LightningBadge } from "@/components/lightning-badge";
import { statusForJob, useLightningBoard } from "@/lib/lightning";

export default function HomePage() {
  const [model, setModel] = useState(homePageModel(EMPTY_HOME_SUMMARY));
  const [name, setName] = useState("there");
  const [reports, setReports] = useState(false);
  const [unopened, setUnopened] = useState<HomeSummary["unopenedEstimates"]>();
  const lightning = useLightningBoard();

  useEffect(() => {
    api<HomeSummary>("/home").then((home) => { setModel(homePageModel(home)); setUnopened(home.unopenedEstimates); }).catch(() => setModel(homePageModel(EMPTY_HOME_SUMMARY)));
    api<Session>("/auth/me").then((me) => { setName(me.user.name.split(" ")[0] || me.user.name); setReports(Boolean(me.features?.phase2 ?? me.features?.ai) && Boolean(me.features?.office)); }).catch(() => undefined);
  }, []);

  return (
    <div>
      <h1 className="text-3xl">Hi, {name}</h1>
      <div className="mt-4 grid gap-3 md:grid-cols-4">
        <Card title="Estimates" stat={model.openEstimates} href="/estimates" />
        <Card title="Jobs" stat={model.unscheduledJobs} href="/jobs" />
        {model.openInvoices ? <Card title="Invoices" stat={model.openInvoices} href="/invoices" /> : null}
        {reports ? <Card title="Reporting" stat="Month to date" href="/reporting" /> : null}
      </div>
      <section className="mt-4 rounded-lg border border-line bg-white p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium">Month to date</h2>
          {reports ? <Link href="/reporting" className="text-xs font-semibold text-accent">View all reports</Link> : null}
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          {model.monthToDate.map((kpi) => (
            <Kpi key={kpi.key} label={kpi.label} value={kpi.value} note={kpi.note} />
          ))}
        </div>
      </section>
      {unopened?.settings.enabled ? (
        <section className="mt-4 rounded-lg border border-line bg-white p-4" data-testid="unopened-queue">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">Unopened estimates (24h+)</h2>
            <Link href="/follow-ups" className="text-xs font-semibold text-accent">Follow-ups</Link>
          </div>
          {unopened.estimates.length === 0 ? <p className="mt-3 text-xs text-muted">No estimates waiting unopened past 24 hours.</p> : null}
          <ul className="mt-3 divide-y divide-line">
            {unopened.estimates.map((estimate) => (
              <li key={estimate.id} className="flex items-center justify-between py-2 text-xs">
                <span>{estimate.customerName} · {estimate.number}</span>
                <Link href={`/estimates/${estimate.id}`} className="font-semibold text-accent">Open</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="mt-4 rounded-lg border border-line bg-white p-4">
        <h2 className="text-sm font-medium">Employee status</h2>
        {model.employeeStatus.length === 0 ? <p className="mt-3 text-xs text-muted">Nothing on today's schedule.</p> : null}
        <ul className="mt-3 divide-y divide-line">
          {model.employeeStatus.map((job) => (
            <li key={job.id} className="flex items-center justify-between py-2 text-xs">
              <span className="flex items-center gap-2">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[10px] text-white" style={{ background: colorForName(job.who) }}>{initials(job.who)}</span>
                {job.who} · {job.customerName}
              </span>
              <span className="flex items-center gap-2">
                <LightningBadge status={statusForJob(lightning, job.id)} compact />
                <Link href={`/jobs/${job.id}`} className="font-semibold text-accent">{job.number}</Link>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Card({ title, stat, href }: { title: string; stat: string; href: string }) {
  return (
    <Link href={href} className="rounded-xl border border-line bg-white p-3 shadow-sm transition hover:border-accent">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</p>
      <p className="mt-3 rounded-lg bg-tint px-3 py-2 text-sm font-bold text-ink">{stat} →</p>
    </Link>
  );
}

function Kpi({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase text-muted">{label}</p>
      <p className="mt-1 font-display text-2xl font-bold">{value}</p>
      {note ? <p className="text-[10px] text-muted">{note}</p> : null}
    </div>
  );
}
