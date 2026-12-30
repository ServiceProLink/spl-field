"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { JOB_STATUS_LABEL, formatDateInZone, formatTimeInZone, type JobStatus } from "@serviceprolink/shared";
import { Button } from "@/components/ui/button";
import { api, type Job, type ListPage } from "@/lib/api";
import { colorForName, initials } from "@/lib/palette";
import { companyTz, useCompanyTimeZone } from "@/lib/company-tz";
import { LightningBadge } from "@/components/lightning-badge";
import { statusForJob, useLightningBoard } from "@/lib/lightning";
import { OptionPicker } from "@/components/option-picker";

const PAGE_SIZE = 200;
const TABS = ["all", "scheduled", "unscheduled", "in_progress", "complete"] as const;

export default function JobsPage() {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const [jobs, setJobs] = useState<Job[]>([]);
  const [tab, setTab] = useState<(typeof TABS)[number]>("all");
  const [q, setQ] = useState("");

  const [page, setPage] = useState<ListPage | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const lightning = useLightningBoard();

  useEffect(() => {
    api<{ jobs: Job[]; page?: ListPage }>(`/jobs?limit=${PAGE_SIZE}`).then((data) => { setJobs(data.jobs); setPage(data.page ?? null); }).catch(() => setJobs([]));
  }, []);

  async function loadMore() {
    if (!page?.nextOffset) return;
    setLoadingMore(true);
    try {
      const data = await api<{ jobs: Job[]; page?: ListPage }>(`/jobs?limit=${PAGE_SIZE}&offset=${page.nextOffset}`);
      setJobs((previous) => [...previous, ...data.jobs.filter((job) => !previous.some((item) => item.id === job.id))]);
      setPage(data.page ?? null);
    } finally {
      setLoadingMore(false);
    }
  }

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
        <h1 className="text-2xl font-medium">Jobs <span className="text-sm text-muted">{page ? page.total : jobs.length} records</span></h1>
        <Link href="/jobs/new"><Button>Create job</Button></Link>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <input className="h-8 rounded-full border border-line px-3 text-xs" placeholder="Search jobs" value={q} onChange={(event) => setQ(event.target.value)} />
        <OptionPicker className="w-44" options={TABS.map((item) => ({ id: item, label: item.replace("_", " ") }))} value={tab} onChange={(id) => { if (id) setTab(id as (typeof TABS)[number]); }} allowEmpty={false} emptyLabel="all" searchable={false} testId="jobs-filter" />
      </div>
      <div className="spl-table-wrap mt-3 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="w-full text-left text-[12px]">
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
                <td className="px-3 py-2"><span className="rounded-full bg-tint px-2 py-0.5 text-[10px]">{JOB_STATUS_LABEL[job.status as JobStatus]}</span> <LightningBadge status={statusForJob(lightning, job.id)} compact /></td>
                <td className="px-3 py-2">{[job.address1, job.city, job.state].filter(Boolean).join(", ")}</td>
                <td className="px-3 py-2">{job.scheduledStart ? `${formatDateInZone(new Date(job.scheduledStart), companyTz())} ${formatTimeInZone(new Date(job.scheduledStart), companyTz())}` : "Not scheduled"}</td>
                <td className="px-3 py-2"><span className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[10px] text-white" style={{ background: colorForName(job.crew?.name || "Unassigned") }}>{initials(job.crew?.name || "NA")}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {page?.nextOffset ? (
        <div className="mt-3 flex items-center gap-3 text-[12px] text-muted" data-testid="jobs-load-more">
          <span>Showing {jobs.length} of {page.total}. Search and tabs cover the loaded jobs.</span>
          <Button variant="outline" size="sm" type="button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Loading…" : `Load ${Math.min(PAGE_SIZE, page.total - jobs.length)} more`}</Button>
        </div>
      ) : null}
    </div>
  );
}
