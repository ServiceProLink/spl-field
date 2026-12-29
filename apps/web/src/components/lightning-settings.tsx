"use client";

import { useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";
import { LightningDisclaimer } from "@/components/lightning-badge";

type Settings = {
  canEdit: boolean;
  radiusMiles: number;
  allClearMinutes: number;
  disclaimer: string;
  provider: string;
};

export function LightningSettingsCard() {
  const features = useCompanyFeatures();
  const on = companyFeatureOn(features, "lightningStormSafety");
  const [data, setData] = useState<Settings | null>(null);
  const [radius, setRadius] = useState("10");
  const [minutes, setMinutes] = useState("30");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!on) return;
    api<Settings>("/lightning/settings")
      .then((next) => {
        setData(next);
        setRadius(String(next.radiusMiles));
        setMinutes(String(next.allClearMinutes));
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Lightning settings didn't load."));
  }, [on]);

  if (!on) return null;

  async function save() {
    setError("");
    setMessage("");
    try {
      const next = await api<Settings>("/lightning/settings", {
        method: "PATCH",
        body: JSON.stringify({ radiusMiles: Number(radius), allClearMinutes: Number(minutes) }),
      });
      setData(next);
      setMessage("Lightning safety settings saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save.");
    }
  }

  return (
    <section className="mb-4 rounded-xl border border-line bg-white p-4" data-testid="lightning-settings">
      <h2 className="font-display text-base font-bold">Lightning & Storm Safety</h2>
      <p className="mt-1 text-xs text-muted">Default radius is 10 miles and the all-clear countdown is 30 minutes, following the NWS/NOAA 30-minute rule. A new strike inside the radius resets the countdown.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-xs font-semibold">
          Radius (miles)
          <input className="h-8 rounded-full border border-line px-3 font-normal" type="number" min={1} max={50} step={0.5} value={radius} disabled={!data?.canEdit} onChange={(event) => setRadius(event.target.value)} data-testid="lightning-radius" />
        </label>
        <label className="grid gap-1 text-xs font-semibold">
          All-clear minutes
          <input className="h-8 rounded-full border border-line px-3 font-normal" type="number" min={10} max={60} step={1} value={minutes} disabled={!data?.canEdit} onChange={(event) => setMinutes(event.target.value)} data-testid="lightning-minutes" />
        </label>
      </div>
      {data?.canEdit ? (
        <button type="button" className="mt-3 rounded-full bg-accent px-3 py-1.5 text-xs font-semibold text-white" onClick={() => void save()} data-testid="lightning-settings-save">
          Save lightning settings
        </button>
      ) : (
        <p className="mt-2 text-xs text-muted">Only the owner can change the radius and countdown.</p>
      )}
      {message ? <p className="mt-2 text-xs text-accent" role="status">{message}</p> : null}
      {error ? <p className="mt-2 text-xs text-red-700" role="alert">{error}</p> : null}
      <div className="mt-3">
        <LightningDisclaimer text={data?.disclaimer} />
      </div>
    </section>
  );
}
