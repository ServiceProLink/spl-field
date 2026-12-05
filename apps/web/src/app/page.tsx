"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type Job, type Session } from "@/lib/api";
import { colorForName, initials, money } from "@/lib/palette";

export default function HomePage() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [name, setName] = useState("there");
  const [reports, setReports] = useState(false);

  useEffect(() => {
    api<{ jobs: Job[] }>("/jobs").then((data) => setJobs(data.jobs)).catch(() => setJobs([]));
    api<Session>("/auth/me").then((me) => { setName(me.user.name.split(" ")[0] || me.user.name); setReports(Boolean(me.features?.phase2 ?? me.features?.ai) && Boolean(me.features?.office)); }).catch(() => undefined);
  }, []);

  const openEstimates = jobs.filter((job) => job.source === "estimate" || job.status === "scheduled");
  const unscheduled = jobs.filter((job) => !job.scheduledStart);
  const complete = jobs.filter((job) => job.status === "complete");
  const revenue = complete.reduce((sum, job) => sum + (job.monetaryValue ?? 0), 0);

  return (
    <div>
      <h1 className="text-3xl">Hi, {name}</h1>
      <div className="mt-4 grid gap-3 md:grid-cols-4">
        <Card title="Estimates" stat={`${openEstimates.length} Open estimates`} href="/estimates" />
        <Card title="Jobs" stat={`${unscheduled.length} Unscheduled jobs`} href="/jobs" />
        <Card title="Invoices" stat={`${complete.length} Open invoices`} href="/invoices" />
        {reports ? <Card title="Reporting" stat="Month to date" href="/reporting" /> : null}
      </div>
      <section className="mt-4 rounded-lg border border-line bg-white p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium">Month to date</h2>
          {reports ? <Link href="/reporting" className="text-xs font-semibold text-accent">View all reports</Link> : null}
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          <Kpi label="Job revenue earned" value={money(revenue)} note="Not profit" />
          <Kpi label="Jobs completed" value={String(complete.length)} />
          <Kpi label="Average job size" value={money(complete.length ? revenue / complete.length : 0)} />
          <Kpi label="Jobs on the board" value={String(jobs.length)} />
        </div>
      </section>
      <section className="mt-4 rounded-lg border border-line bg-white p-4">
        <h2 className="text-sm font-medium">Employee status</h2>
        <ul className="mt-3 divide-y divide-line">
          {jobs.slice(0, 6).map((job) => (
            <li key={job.id} className="flex items-center justify-between py-2 text-xs">
              <span className="flex items-center gap-2">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[10px] text-white" style={{ background: colorForName(job.crew?.name || "Unassigned") }}>{initials(job.crew?.name || "Unassigned")}</span>
                {job.crew?.name || "Unassigned"} · {job.customer.firstName} {job.customer.lastName}
              </span>
              <Link href={`/jobs/${job.id}`} className="font-semibold text-accent">{job.number}</Link>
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
