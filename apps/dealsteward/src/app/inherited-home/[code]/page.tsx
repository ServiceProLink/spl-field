"use client";

import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { API_URL } from "@/lib/api";

export default function PublicInheritedHomeLanding({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  const router = useRouter();
  const [branding, setBranding] = useState<{ displayName: string; brokerageName: string | null; brandColor: string; headline: string } | null>(null);
  const [disclaimers, setDisclaimers] = useState<string[]>([]);
  const [propertyAddress, setPropertyAddress] = useState("");
  const [county, setCounty] = useState("Escambia");
  const [familyLabel, setFamilyLabel] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    fetch(`${API_URL}/dealsteward/public/inherited-home/${encodeURIComponent(code)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error("This Inherited Home Navigator link is unavailable.");
        const d = await r.json();
        setBranding(d.branding);
        setDisclaimers(d.disclaimers || []);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load page."));
  }, [code]);

  async function createWorkspace() {
    setError("");
    const res = await fetch(`${API_URL}/dealsteward/public/inherited-home/${encodeURIComponent(code)}/workspaces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ propertyAddress, county, familyLabel }),
    });
    const d = await res.json();
    if (!res.ok) {
      setError(d?.error?.message || "Could not create workspace.");
      return;
    }
    if (d.workspacePath) router.push(d.workspacePath);
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 space-y-6">
      <header className="rounded-xl border p-6" style={{ borderTop: `4px solid ${branding?.brandColor || "#0f4c81"}` }}>
        <p className="text-xs font-semibold uppercase tracking-wide opacity-70">{branding?.brokerageName || branding?.displayName} • Inherited Home Navigator</p>
        <h1 className="mt-1 text-2xl font-bold">{branding?.headline || "Organize an Inherited Florida Home Together"}</h1>
        <p className="mt-2 text-sm opacity-80">Create a private shared checklist for siblings and co-heirs. Nothing is shared with the agent unless your family chooses to share it.</p>
      </header>
      {error && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      <section className="rounded-xl border p-6 space-y-4">
        <label className="block text-sm space-y-1">
          <span className="font-medium">Inherited Property Address</span>
          <input className="w-full rounded border px-3 py-2" value={propertyAddress} onChange={(e) => setPropertyAddress(e.target.value)} placeholder="704 N 12th Ave, Pensacola, FL 32501" />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm space-y-1">
            <span className="font-medium">Florida County</span>
            <input className="w-full rounded border px-3 py-2" value={county} onChange={(e) => setCounty(e.target.value)} />
          </label>
          <label className="text-sm space-y-1">
            <span className="font-medium">Workspace Name (e.g., Smith Family)</span>
            <input className="w-full rounded border px-3 py-2" value={familyLabel} onChange={(e) => setFamilyLabel(e.target.value)} />
          </label>
        </div>
        <button type="button" onClick={createWorkspace} className="rounded-lg px-5 py-2.5 text-sm font-semibold text-white" style={{ backgroundColor: branding?.brandColor || "#0f4c81" }}>
          Create Private Family Workspace
        </button>
      </section>
      <footer className="space-y-1 text-xs opacity-70">{disclaimers.map((d, i) => <p key={i}>• {d}</p>)}</footer>
    </main>
  );
}
