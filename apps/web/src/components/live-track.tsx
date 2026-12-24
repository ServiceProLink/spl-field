"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";

type Kind = "job" | "estimate";
type Tracking = {
  url: string;
  status: string;
  etaMinutes: number | null;
  techFirstName: string;
  lat: number | null;
  lng: number | null;
};

const STATUS_LABEL: Record<string, string> = {
  on_the_way: "On the way",
  arrived: "Arrived",
  in_progress: "In progress",
  complete: "Complete",
};

/** Staff controls for the customer live tracking link. */
export function LiveTrackPanel({ kind, id, disabled }: { kind: Kind; id: string; disabled?: boolean }) {
  const base = `/${kind === "estimate" ? "estimates" : "jobs"}/${id}/tracking`;
  const [tracking, setTracking] = useState<Tracking | null>(null);
  const [eta, setEta] = useState("20");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function load() {
    api<{ tracking: Tracking | null }>(base)
      .then((data) => {
        setTracking(data.tracking);
        if (data.tracking?.etaMinutes) setEta(String(data.tracking.etaMinutes));
      })
      .catch(() => setTracking(null));
  }
  useEffect(load, [kind, id]);

  async function run(path: string, body?: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      const data = await api<{ tracking: Tracking }>(path, { method: "POST", body: JSON.stringify(body ?? {}) });
      setTracking(data.tracking);
      setMessage("Tracking updated.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Tracking didn't update.");
    } finally {
      setBusy(false);
    }
  }

  async function shareLocation() {
    if (!navigator.geolocation) {
      setError("This browser can't share location.");
      return;
    }
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        void run(`${base}/location`, { lat: position.coords.latitude, lng: position.coords.longitude, etaMinutes: Number(eta) || 20 }).finally(() => setBusy(false));
      },
      () => {
        setBusy(false);
        setError("Location permission is needed to update the live pin.");
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }

  async function copyLink() {
    if (!tracking?.url) return;
    try {
      await navigator.clipboard.writeText(tracking.url);
      setMessage("Tracking link copied.");
    } catch {
      setMessage(tracking.url);
    }
  }

  async function sendWithLink() {
    setBusy(true);
    setError("");
    try {
      await api(`/${kind === "estimate" ? "estimates" : "jobs"}/${id}/on-my-way`, { method: "POST", body: JSON.stringify({ confirm: true, includeTrackingLink: true }) });
      setMessage("On my way text sent with the tracking link.");
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The text didn't go out.");
    } finally {
      setBusy(false);
    }
  }

  if (disabled) return null;
  return (
    <div className="rounded-lg border border-line bg-white p-3 text-[12px]" data-testid="live-track-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Live On my way tracking</h2>
        {tracking ? <span className="rounded-full bg-tint px-2 py-0.5 text-[11px]">{STATUS_LABEL[tracking.status] ?? tracking.status}</span> : null}
      </div>
      <p className="mt-1 text-muted">Customers see your first name, ETA, and status. The link expires when you mark Arrived or Complete.</p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="grid gap-1">
          ETA (minutes)
          <input className="h-8 w-20 rounded border border-line px-2" value={eta} onChange={(event) => setEta(event.target.value)} inputMode="numeric" />
        </label>
        <Button type="button" size="sm" disabled={busy} onClick={() => void run(`${base}/start`, { etaMinutes: Number(eta) || 20 })} data-testid="track-start">
          {tracking ? "Refresh link" : "Start tracking"}
        </Button>
        {tracking ? (
          <>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void shareLocation()}>Update location</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void copyLink()} data-testid="track-copy">Copy link</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void sendWithLink()}>Text link</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(`${base}/status`, { status: "arrived" })} data-testid="track-arrived">Arrived</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(`${base}/status`, { status: "in_progress" })}>In progress</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(`${base}/status`, { status: "complete" })}>Complete</Button>
          </>
        ) : null}
      </div>
      {tracking?.url ? <p className="mt-2 break-all text-[11px] text-muted">{tracking.url}</p> : null}
      {message ? <p className="mt-2 text-emerald-700">{message}</p> : null}
      {error ? <p className="mt-2 text-attention" role="alert">{error}</p> : null}
    </div>
  );
}
