"use client";

import { useEffect, useState } from "react";
import { api, type Job } from "@/lib/api";
import { money } from "@/lib/palette";

export default function ReportingPage() {
  const [jobs, setJobs] = useState<Job[]>([]);

  useEffect(() => {
    api<{ jobs: Job[] }>("/jobs").then((data) => setJobs(data.jobs)).catch(() => setJobs([]));
  }, []);

  const complete = jobs.filter((job) => job.status === "complete");
  const revenue = complete.reduce((sum, job) => sum + (job.monetaryValue ?? 0), 0);

  return (
    <div>
      <h1 className="text-2xl font-medium">Reporting</h1>
      <p className="mt-1 text-xs text-muted">Completed-job dollars are revenue recorded in ServiceProLink, not profit. Owners see profit, costs and the QuickBooks / Wave connectors on the Profit page.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <Card label="Job revenue earned" value={money(revenue)} />
        <Card label="Job count" value={String(jobs.length)} />
        <Card label="Jobs completed" value={String(complete.length)} />
      </div>
    </div>
  );
}

function Card({ label, value }: { label: string; value: string }) {
  return <section className="rounded-lg border border-line bg-white p-4"><p className="text-[10px] uppercase text-muted">{label}</p><p className="mt-2 text-xl">{value}</p></section>;
}
