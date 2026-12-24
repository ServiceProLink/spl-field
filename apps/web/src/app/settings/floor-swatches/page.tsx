"use client";

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";

type Swatch = { id: string; name: string; colors: string[]; preset: boolean; archived: boolean; system?: string };

export default function FloorSwatchesPage() {
  const [swatches, setSwatches] = useState<Swatch[]>([]);
  const [name, setName] = useState("");
  const [colors, setColors] = useState("#C4A574, #8D6B45, #E6D3B0");
  const [system, setSystem] = useState("flake");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const data = await api<{ swatches: Swatch[] }>("/visualizer/swatches?archived=1");
    setSwatches(data.swatches);
  }

  useEffect(() => {
    void load().catch((err) => setError(err instanceof ApiError ? err.message : "Swatches didn't load."));
  }, []);

  async function addSwatch(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/visualizer/swatches", { method: "POST", body: JSON.stringify({ name, colors: colors.split(",").map((item) => item.trim()), system }) });
      setName("");
      setColors("#C4A574, #8D6B45, #E6D3B0");
      setSystem("flake");
      setMessage("Company swatch saved. Estimators will see it in Visualize Floor.");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The swatch didn't save.");
    } finally {
      setBusy(false);
    }
  }

  async function archive(swatch: Swatch, archived: boolean) {
    setBusy(true);
    setError("");
    try {
      await api(`/visualizer/swatches/${swatch.id}`, { method: "PATCH", body: JSON.stringify({ archived }) });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The swatch didn't update.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-bold">Floor swatches</h1>
        <p className="mb-3 text-sm text-muted">Built-in flake blends stay available for every company. Add your own blends for Visualize Floor and the public floor visualizer. Each company only sees its own custom swatches.</p>
        {error ? <p className="mb-2 text-sm text-attention">{error}</p> : null}
        {message ? <p className="mb-2 text-sm">{message}</p> : null}
        <form className="mb-4 grid gap-2 rounded-lg border border-line bg-white p-3 sm:grid-cols-[1fr_1fr_10rem_auto]" onSubmit={(event) => void addSwatch(event)}>
          <label className="grid gap-1 text-[12px]">
            Swatch name
            <input className="h-9 rounded-lg border border-line px-2" value={name} onChange={(event) => setName(event.target.value)} required maxLength={60} />
          </label>
          <label className="grid gap-1 text-[12px]">
            Flake colors (hex, comma separated)
            <input className="h-9 rounded-lg border border-line px-2" value={colors} onChange={(event) => setColors(event.target.value)} required />
          </label>
          <label className="grid gap-1 text-[12px]">
            Floor system
            <select className="h-9 rounded-lg border border-line px-2" value={system} onChange={(event) => setSystem(event.target.value)}>
              <option value="flake">Flake Blends</option>
              <option value="quartz">Quartz</option>
              <option value="metallic">Metallic</option>
              <option value="solid">Solid Color</option>
              <option value="stain">Concrete Stain</option>
            </select>
          </label>
          <div className="flex items-end">
            <Button type="submit" disabled={busy}>
              Add swatch
            </Button>
          </div>
        </form>
        <ul className="grid gap-2 sm:grid-cols-2">
          {swatches.map((swatch) => (
            <li key={swatch.id} className="rounded-lg border border-line bg-white p-3">
              <span className="flex h-10 overflow-hidden rounded">
                {swatch.colors.map((color) => (
                  <span key={color} className="flex-1" style={{ background: color }} />
                ))}
              </span>
              <p className="mt-2 text-sm font-semibold">
                {swatch.name} {swatch.preset ? <span className="text-[11px] font-normal text-muted">Built-in</span> : <span className="text-[11px] font-normal text-muted">{swatch.system || "flake"}</span>}
                {swatch.archived ? <span className="text-[11px] font-normal text-muted"> · Archived</span> : null}
              </p>
              {!swatch.preset ? (
                <Button type="button" size="sm" variant="outline" className="mt-2" disabled={busy} onClick={() => void archive(swatch, !swatch.archived)}>
                  {swatch.archived ? "Restore" : "Archive"}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
