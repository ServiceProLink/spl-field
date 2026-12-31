"use client";

import { useEffect, useState } from "react";
import { PageHeader, Panel } from "@/components/ui";
import { api } from "@/lib/api";

type Farm = { id: string; name: string; county: string; parcelCount: number };
type Provider = { key: string; name: string; status: string; note: string };
type FreeSource = { name: string; url: string; cost: string };

export default function FarmDashboardAgentPage() {
  const [farms, setFarms] = useState<Farm[]>([]);
  const [freeSources, setFreeSources] = useState<FreeSource[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [name, setName] = useState("");
  const [county, setCounty] = useState("Escambia");
  const [selectedFarmId, setSelectedFarmId] = useState("");
  const [csvText, setCsvText] = useState("parcel_id,property_address,owner_name,mailing_address,years_owned,listing_status\n12345,101 Main St Pensacola FL,Taylor Owner,PO Box 99 Atlanta GA,16,off_market");
  const [exportCsv, setExportCsv] = useState("");
  const [sampleQrSvg, setSampleQrSvg] = useState("");
  const [suppMatch, setSuppMatch] = useState("");
  const [suppReason, setSuppReason] = useState("Owner requested Do Not Mail");
  const [error, setError] = useState("");

  async function load() {
    try {
      const d = await api<{ farms: Farm[]; freePublicSources: FreeSource[]; pluggableProviders: Provider[] }>("/dealsteward/seller-modules/farm");
      setFarms(d.farms);
      setFreeSources(d.freePublicSources);
      setProviders(d.pluggableProviders);
      if (!selectedFarmId && d.farms[0]) setSelectedFarmId(d.farms[0].id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Enable DEALSTEWARD_SELLER_MODULES=1 on the API.");
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function createFarm() {
    setError("");
    try {
      const res = await api<{ id: string }>("/dealsteward/seller-modules/farm", {
        method: "POST",
        body: JSON.stringify({ name, county }),
      });
      setName("");
      setSelectedFarmId(res.id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create farm.");
    }
  }

  async function importCsv() {
    if (!selectedFarmId) return;
    setError("");
    try {
      await api(`/dealsteward/seller-modules/farm/${selectedFarmId}/import-csv`, {
        method: "POST",
        body: JSON.stringify({ csvText }),
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not import CSV.");
    }
  }

  async function addSuppression() {
    if (!suppMatch.trim()) return;
    setError("");
    try {
      await api("/dealsteward/seller-modules/farm/suppressions", {
        method: "POST",
        body: JSON.stringify({ matchValue: suppMatch, reason: suppReason }),
      });
      setSuppMatch("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add suppression.");
    }
  }

  async function exportMail() {
    if (!selectedFarmId) return;
    setError("");
    try {
      const res = await api<{ csv: string; sampleQrSvg: string }>(`/dealsteward/seller-modules/farm/${selectedFarmId}/export-mail`, {
        method: "POST",
        body: JSON.stringify({ minScore: 0, unitCost: 0.85 }),
      });
      setExportCsv(res.csv);
      setSampleQrSvg(res.sampleQrSvg);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not export direct mail.");
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Farm & Expired-Listing Dashboard" detail="Import free Florida DOR / county property appraiser CSVs, score strictly on public property signals (Fair Housing safe), manage suppressions, and export QR direct-mail lists." />
      {error && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <Panel>
        <h2 className="mb-3 text-base font-semibold">1. Create Farm Area</h2>
        <div className="flex flex-wrap gap-3">
          <input className="rounded border px-3 py-2 text-sm" placeholder="Farm name (e.g. East Hill)" value={name} onChange={(e) => setName(e.target.value)} />
          <input className="rounded border px-3 py-2 text-sm" placeholder="Florida County" value={county} onChange={(e) => setCounty(e.target.value)} />
          <button type="button" onClick={createFarm} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white">Create Farm</button>
        </div>
      </Panel>

      <Panel>
        <h2 className="mb-3 text-base font-semibold">2. Import Free Public Parcel / Expired CSV</h2>
        <select className="mb-3 rounded border px-3 py-2 text-sm" value={selectedFarmId} onChange={(e) => setSelectedFarmId(e.target.value)}>
          <option value="">Select farm…</option>
          {farms.map((f) => <option key={f.id} value={f.id}>{f.name} ({f.county}) — {f.parcelCount} parcels</option>)}
        </select>
        <textarea className="w-full rounded border p-2 font-mono text-xs" rows={4} value={csvText} onChange={(e) => setCsvText(e.target.value)} />
        <div className="mt-3 flex gap-3">
          <button type="button" onClick={importCsv} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white">Import CSV</button>
          <button type="button" onClick={exportMail} className="rounded-lg border px-4 py-2 text-sm font-medium">Export QR Direct-Mail CSV</button>
        </div>
        {exportCsv && (
          <div className="mt-4 grid gap-4 md:grid-cols-3">
            <pre className="md:col-span-2 overflow-x-auto rounded border bg-slate-50 p-3 text-xs">{exportCsv}</pre>
            <div className="flex items-center justify-center rounded border p-3">
              {sampleQrSvg && <div dangerouslySetInnerHTML={{ __html: sampleQrSvg }} />}
            </div>
          </div>
        )}
      </Panel>

      <Panel>
        <h2 className="mb-3 text-base font-semibold">3. Internal Do-Not-Mail / Suppression List</h2>
        <div className="flex flex-wrap gap-3">
          <input className="rounded border px-3 py-2 text-sm" placeholder="Parcel ID, address, or owner name" value={suppMatch} onChange={(e) => setSuppMatch(e.target.value)} />
          <input className="rounded border px-3 py-2 text-sm" placeholder="Reason" value={suppReason} onChange={(e) => setSuppReason(e.target.value)} />
          <button type="button" onClick={addSuppression} className="rounded-lg border px-4 py-2 text-sm font-medium">Add Suppression</button>
        </div>
      </Panel>

      <Panel>
        <h2 className="mb-2 text-base font-semibold">Free Public Florida Data Sources & Pluggable Stubs</h2>
        <div className="grid gap-4 md:grid-cols-2 text-xs">
          <div className="space-y-1">
            <p className="font-semibold">Free Public Sources (No Data Purchased)</p>
            {freeSources.map((s) => (
              <p key={s.url}>• <a href={s.url} target="_blank" rel="noreferrer" className="underline">{s.name}</a> ({s.cost})</p>
            ))}
          </div>
          <div className="space-y-1">
            <p className="font-semibold">Pluggable Paid / MLS Stubs (Disconnected)</p>
            {providers.map((p) => (
              <p key={p.key}>• <strong>{p.name}</strong> [{p.status}]: {p.note}</p>
            ))}
          </div>
        </div>
      </Panel>
    </div>
  );
}
