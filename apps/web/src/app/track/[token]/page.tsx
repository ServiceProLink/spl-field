"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { API_URL } from "@/lib/api";

type Track = {
  expired: boolean;
  companyName: string;
  techFirstName: string;
  techInitials: string;
  status: string;
  etaMinutes: number | null;
  etaAt: string | null;
  location: { lat: number; lng: number; at: string | null } | null;
};

const LABEL: Record<string, string> = {
  on_the_way: "On the way",
  arrived: "Arrived",
  in_progress: "In progress",
  complete: "Complete",
  expired: "Link expired",
};

/** Public customer tracking page. Shows only company name, tech first name, ETA, and status. */
export default function TrackPage() {
  const params = useParams<{ token: string }>();
  const [data, setData] = useState<Track | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stop = false;
    async function load() {
      try {
        const response = await fetch(`${API_URL}/public/track/${params.token}`, { cache: "no-store" });
        if (!response.ok) {
          if (!stop) setError("This tracking link isn't valid.");
          return;
        }
        const payload = (await response.json()) as Track;
        if (!stop) {
          setData(payload);
          setError("");
        }
      } catch {
        if (!stop) setError("We couldn't load this tracking link.");
      }
    }
    void load();
    const timer = window.setInterval(() => void load(), 10000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [params.token]);

  if (error) {
    return (
      <div className="mx-auto max-w-md p-6">
        <div className="rounded-2xl border border-line bg-white p-6 text-sm">
          <h1 className="text-lg font-medium">Tracking unavailable</h1>
          <p className="mt-2 text-muted">{error}</p>
        </div>
      </div>
    );
  }
  if (!data) return <p className="p-6 text-sm text-muted">Loading arrival status…</p>;

  return (
    <div className="mx-auto max-w-md p-6">
      <div className="rounded-2xl border border-line bg-white p-6 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">{data.companyName}</p>
        <div className="mt-4 flex items-center gap-3">
          <span className="grid h-12 w-12 place-items-center rounded-full bg-accent text-sm font-bold text-white">{data.techInitials}</span>
          <div>
            <h1 className="text-xl font-medium">{data.techFirstName} is {LABEL[data.status]?.toLowerCase() ?? data.status}</h1>
            <p className="text-sm text-muted">{LABEL[data.status] ?? data.status}</p>
          </div>
        </div>
        {data.expired ? (
          <p className="mt-4 rounded-lg bg-paper p-3 text-sm">This tracking link has expired. Your technician has arrived or the visit is finished, so live location is no longer shared.</p>
        ) : (
          <>
            {data.etaMinutes ? <p className="mt-4 text-sm">Estimated arrival in about {data.etaMinutes} minutes.</p> : null}
            {data.location ? <p className="mt-2 text-xs text-muted">Live location updated {data.location.at ? new Date(data.location.at).toLocaleTimeString() : "just now"}.</p> : <p className="mt-2 text-xs text-muted">Waiting for a live location update.</p>}
          </>
        )}
        <ol className="mt-5 grid grid-cols-4 gap-1 text-center text-[10px] font-semibold uppercase text-muted">
          {["on_the_way", "arrived", "in_progress", "complete"].map((step) => (
            <li key={step} className={data.status === step || (data.expired && (step === "arrived" || data.status === "complete")) ? "text-accent" : ""}>{LABEL[step]}</li>
          ))}
        </ol>
      </div>
    </div>
  );
}
