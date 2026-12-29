"use client";

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { ApiError, api } from "@/lib/api";
import { resetCompanyFeaturesCache } from "@/lib/company-features";
import { PublicVisualizerSettingsCard } from "@/components/public-visualizer-settings";
import { LightningSettingsCard } from "@/components/lightning-settings";

type Item = { key: string; label: string; description: string; on: boolean; defaultOn: boolean };
type Data = { canEdit: boolean; groups: { group: string; items: Item[] }[] };

/** Company feature switches (HCP parity, Dec 2026). The owner turns parts of the app on or off for everyone. */
export default function FeaturesPage() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    api<Data>("/settings/features").then(setData).catch((err) => setError(err instanceof ApiError ? err.message : "Features didn't load."));
  }, []);

  async function toggle(item: Item) {
    setBusy(item.key);
    setError("");
    try {
      const next = await api<Data>("/settings/features", { method: "PATCH", body: JSON.stringify({ features: { [item.key]: !item.on } }) });
      resetCompanyFeaturesCache();
      setData(next);
      setMessage(`${item.label} turned ${item.on ? "off" : "on"}. When a feature is off, its buttons and customer widgets stay hidden.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-bold">Features</h1>
        <p className="mb-3 text-sm text-muted">Turn parts of the app on or off for your whole company, on the web and in the phone app. Optional tools that are off stay completely hidden. {data && !data.canEdit ? "Only the owner can change these." : ""}</p>
        {message ? <p className="mb-2 rounded-lg bg-tint px-3 py-2 text-sm" role="status">{message}</p> : null}
        {error ? <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p> : null}
        {!data && !error ? <p className="text-sm text-muted">Loading…</p> : null}
        <div className="mb-4">
          <PublicVisualizerSettingsCard />
        </div>
        {data?.groups.map((group) => (
          <section key={group.group} className="mb-4 rounded-xl border border-line bg-white">
            <h2 className="border-b border-line px-4 py-2 font-display text-base font-bold">{group.group}</h2>
            {group.items.map((item) => (
              <div key={item.key} className="flex items-center justify-between gap-4 border-b border-line px-4 py-3 last:border-b-0">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{item.label}</p>
                  <p className="text-xs text-muted">{item.description}</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={item.on}
                  aria-label={item.label}
                  data-testid={`feature-${item.key}`}
                  disabled={!data.canEdit || busy === item.key}
                  onClick={() => void toggle(item)}
                  className={`relative h-6 w-11 shrink-0 rounded-full transition ${item.on ? "bg-accent" : "bg-line"} disabled:opacity-60`}
                >
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition ${item.on ? "left-[22px]" : "left-0.5"}`} />
                </button>
              </div>
            ))}
          </section>
        ))}
        <LightningSettingsCard />
      </div>
    </div>
  );
}
