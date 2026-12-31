"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Bell, ChevronRight, Phone } from "lucide-react";
import { api } from "@/lib/api";
import { displayAddress } from "@/lib/format";
import { formatDuration, watchPwaStatus, timeAgo, type MobileLead } from "@/lib/pwa";

type Summary = { total: number; waiting: number; contacted: number; medianSpeedSeconds: number | null; withinFiveMinutes: number };
type Filter = "all" | "new" | "contacted";

export default function MobileLeadsPage() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [statusUnknown, setStatusUnknown] = useState(false);
  const [leads, setLeads] = useState<MobileLead[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);

  const [statusWatch, setStatusWatch] = useState<{ retry: () => void } | null>(null);
  const retryStatus = () => statusWatch?.retry();

  useEffect(() => {
    const watch = watchPwaStatus((s) => {
      setEnabled(s.enabled);
      setStatusUnknown(s.enabled === null);
    });
    setStatusWatch(watch);
    return () => watch.stop();
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () =>
      api<{ leads: MobileLead[]; summary: Summary }>("/dealsteward/pwa/leads")
        .then((data) => {
          if (!alive) return;
          setLeads(data.leads);
          setSummary(data.summary);
          setError("");
        })
        .catch((err: Error) => alive && setError(err.message));
    void load();
    const refresh = window.setInterval(load, 30_000);
    const clock = window.setInterval(() => setTick((t) => t + 1), 30_000);
    return () => {
      alive = false;
      window.clearInterval(refresh);
      window.clearInterval(clock);
    };
  }, [enabled]);

  const shown = useMemo(() => {
    if (filter === "new") return leads.filter((l) => !l.contacted);
    if (filter === "contacted") return leads.filter((l) => l.contacted);
    return leads;
  }, [leads, filter]);

  if (statusUnknown) return <div className="mx-auto mt-8 max-w-md text-center" data-testid="pwa-unknown">
        <p className="text-sm text-muted">Could not reach DealSteward. Check your connection and try again.</p>
        <button type="button" onClick={retryStatus} className="mt-3 rounded-xl bg-teal px-5 py-2.5 text-[14px] font-semibold text-white" data-testid="pwa-retry">Try again</button>
      </div>;
  if (enabled === false) return <p className="mx-auto mt-8 max-w-md text-center text-sm text-muted" data-testid="pwa-off">The DealSteward phone app is not turned on yet.</p>;

  return (
    <div className="mx-auto w-full min-w-0 max-w-xl pb-4" data-testid="mobile-lead-inbox">
      <header className="mb-4 flex items-start justify-between gap-3 pt-4">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-ink">Leads</h1>
          <p className="mt-1 text-[13px] text-muted">Call new leads fast. Speed-to-lead is the time until first contact.</p>
        </div>
        <Link href="/m/notifications" className="flex h-10 w-10 items-center justify-center rounded-full border border-line bg-panel text-ink" aria-label="Lead alert settings" data-testid="open-alert-settings">
          <Bell size={18} />
        </Link>
      </header>

      {summary ? (
        <div className="mb-4 grid grid-cols-3 gap-2" data-testid="speed-summary">
          <div className="min-w-0 rounded-xl border border-line bg-panel px-2.5 py-3">
            <p className="text-[11px] uppercase tracking-wide text-faint">Waiting</p>
            <p className="whitespace-nowrap text-[18px] font-semibold text-ink" data-testid="summary-waiting">{summary.waiting}</p>
          </div>
          <div className="min-w-0 rounded-xl border border-line bg-panel px-2.5 py-3">
            <p className="text-[11px] uppercase tracking-wide text-faint">Contacted</p>
            <p className="whitespace-nowrap text-[18px] font-semibold text-ink">{summary.contacted}</p>
          </div>
          <div className="min-w-0 rounded-xl border border-line bg-panel px-2.5 py-3">
            <p className="text-[11px] uppercase tracking-wide text-faint">Median speed</p>
            <p className="whitespace-nowrap text-[18px] font-semibold text-ink" data-testid="summary-median">{formatDuration(summary.medianSpeedSeconds)}</p>
          </div>
        </div>
      ) : null}

      <div className="mb-3 flex gap-1" role="tablist" aria-label="Filter leads">
        {(["all", "new", "contacted"] as const).map((f) => (
          <button
            key={f}
            type="button"
            role="tab"
            aria-selected={filter === f}
            data-testid={`filter-${f}`}
            onClick={() => setFilter(f)}
            className={`rounded-full px-3 py-1.5 text-[13px] font-medium capitalize ${filter === f ? "bg-teal text-white" : "bg-panel text-muted border border-line"}`}
          >
            {f === "new" ? "Not contacted" : f}
          </button>
        ))}
      </div>

      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}

      <ul className="space-y-2">
        {shown.map((lead) => {
          const waiting = lead.contacted ? null : Math.max(0, Math.round((Date.now() - Date.parse(lead.createdAt)) / 1000));
          const late = waiting !== null && waiting > 300;
          return (
            <li key={lead.dealId} className="rounded-2xl border border-line bg-panel" data-testid={`mobile-lead-${lead.contacted ? "contacted" : "new"}`}>
              <Link href={`/m/leads/${lead.dealId}`} className="flex items-center gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <p className="truncate text-[16px] font-semibold text-ink">{lead.name}</p>
                    {!lead.contacted ? <span className="rounded-full bg-sand px-2 py-0.5 text-[10px] font-semibold uppercase text-teal">New</span> : null}
                  </div>
                  <p className="truncate text-[13px] text-muted">{lead.source || "Lead"}{lead.address ? ` · ${displayAddress(lead.address)}` : ""}</p>
                  <p className={`mt-1 text-[12px] ${late ? "font-semibold text-coral" : "text-muted"}`} data-testid="lead-speed">
                    {lead.contacted
                      ? `Contacted in ${formatDuration(lead.speedToLeadSeconds)}`
                      : `Waiting ${formatDuration(waiting)} · came in ${timeAgo(lead.createdAt)}`}
                  </p>
                </div>
                {lead.callHref ? (
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-sand text-teal" aria-hidden><Phone size={18} /></span>
                ) : null}
                <ChevronRight size={18} className="text-faint" aria-hidden />
              </Link>
            </li>
          );
        })}
      </ul>
      {enabled && shown.length === 0 && !error ? <p className="mt-6 text-center text-sm text-muted">No leads here yet.</p> : null}
    </div>
  );
}
