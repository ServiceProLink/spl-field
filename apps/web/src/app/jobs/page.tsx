"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { JOB_STATUS_LABEL, formatDateInZone, formatTimeInZone, type JobStatus } from "@serviceprolink/shared";
import { Button } from "@/components/ui/button";
import { api, type Job } from "@/lib/api";
import { colorForName, initials } from "@/lib/palette";

const TABS = ["all", "scheduled", "unscheduled", "in_progress", "complete"] as const;

export default function JobsPage() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [tab, setTab] = useState<(typeof TABS)[number]>("all");
  const [q, setQ] = useState("");

  useEffect(() => {
    api<{ jobs: Job[] }>("/jobs").then((data) => setJobs(data.jobs)).catch(() => setJobs([]));
  }, []);

  const visible = jobs.filter((job) => {
    if (tab === "scheduled" && !job.scheduledStart) return false;
    if (tab === "unscheduled" && job.scheduledStart) return false;
    if (tab === "in_progress" && job.status !== "in_progress" && job.status !== "en_route") return false;
    if (tab === "complete" && job.status !== "complete") return false;
    if (q && !`${job.number} ${job.customer.firstName} ${job.customer.lastName} ${job.address1 ?? ""}`.toLowerCase().includes(q.toLowerCase())) return false;
    return true;
  });

  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-medium">Jobs <span className="text-sm text-muted">{jobs.length} records</span></h1>
        <Link href="/jobs/new"><Button>Create job</Button></Link>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <input className="h-8 rounded-full border border-line px-3 text-xs" placeholder="Search jobs" value={q} onChange={(event) => setQ(event.target.value)} />
        {TABS.map((item) => (
          <button key={item} className={`rounded-full px-3 py-1 text-[11px] ${tab === item ? "bg-tint font-semibold" : "bg-white"}`} type="button" onClick={() => setTab(item)}>
            {item.replace("_", " ")}
          </button>
        ))}
      </div>
      <div className="mt-3 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="min-w-full text-left text-[12px]">
          <thead className="text-[10px] uppercase text-muted">
            <tr>
              <th className="px-3 py-2">Job #</th>
              <th className="px-3 py-2">Customer</th>
              <th className="px-3 py-2">Description</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Address</th>
              <th className="px-3 py-2">Start</th>
              <th className="px-3 py-2">Crew</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((job) => (
              <tr key={job.id} className="border-t border-line">
                <td className="px-3 py-2"><Link className="font-semibold text-accent" href={`/jobs/${job.id}`}>{job.number}</Link></td>
                <td className="px-3 py-2">{job.customer.firstName} {job.customer.lastName}</td>
                <td className="px-3 py-2">{job.title}</td>
                <td className="px-3 py-2"><span className="rounded-full bg-tint px-2 py-0.5 text-[10px]">{JOB_STATUS_LABEL[job.status as JobStatus]}</span></td>
                <td className="px-3 py-2">{[job.address1, job.city, job.state].filter(Boolean).join(", ")}</td>
                <td className="px-3 py-2">{job.scheduledStart ? `${formatDateInZone(new Date(job.scheduledStart), "America/Chicago")} ${formatTimeInZone(new Date(job.scheduledStart), "America/Chicago")}` : "Not scheduled"}</td>
                <td className="px-3 py-2"><span className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[10px] text-white" style={{ background: colorForName(job.crew?.name || "Unassigned") }}>{initials(job.crew?.name || "NA")}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
