"use client";

import { use, useEffect, useState } from "react";
import { API_URL } from "@/lib/api";

type PortalData = {
  homeownerName: string;
  propertyAddress: string;
  closingDate: string | null;
  purchasePrice: number | null;
  estimatedValueLow: number | null;
  estimatedValueHigh: number | null;
  estimatedMortgageBalance: number | null;
  estimatedEquityLow: number;
  estimatedEquityHigh: number;
  valueSourceLabel: string;
  valueUpdatedAt: string;
  agentMarketNote: string | null;
  optedOut: boolean;
};

type Reminder = { title: string; detail: string; sourceUrl: string; sourceLabel: string };

export default function PublicHomeownerPortalPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [portal, setPortal] = useState<PortalData | null>(null);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [disclaimers, setDisclaimers] = useState<string[]>([]);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    fetch(`${API_URL}/dealsteward/public/homeowner-portal/${encodeURIComponent(token)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error("Portal link not found.");
        const d = await r.json();
        setPortal(d.portal);
        setReminders(d.reminders || []);
        setDisclaimers(d.disclaimers || []);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load portal."));
  }, [token]);

  async function sendSignal(signalType: string, label: string) {
    setStatusMsg("");
    setError("");
    const res = await fetch(`${API_URL}/dealsteward/public/homeowner-portal/${encodeURIComponent(token)}/signal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signalType }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setError(d?.error?.message || "Could not send request.");
      return;
    }
    setStatusMsg(`Sent: ${label}. Your agent has been notified.`);
  }

  async function optOut() {
    const res = await fetch(`${API_URL}/dealsteward/public/homeowner-portal/${encodeURIComponent(token)}/opt-out`, { method: "POST" });
    if (res.ok && portal) {
      setPortal({ ...portal, optedOut: true });
      setStatusMsg("You have been opted out of all homeowner portal updates.");
    }
  }

  if (error && !portal) return <div className="mx-auto max-w-3xl p-8 text-sm text-red-600">{error}</div>;
  if (!portal) return <div className="mx-auto max-w-3xl p-8 text-sm">Loading Homeowner Portal…</div>;

  return (
    <main className="mx-auto max-w-4xl px-4 py-8 space-y-6">
      <header className="rounded-xl border p-6 border-t-4 border-t-slate-800">
        <p className="text-xs font-semibold uppercase tracking-wide opacity-70">Post-Closing Homeowner Portal</p>
        <h1 className="mt-1 text-2xl font-bold">{portal.propertyAddress}</h1>
        <p className="mt-1 text-sm opacity-80">Welcome back, {portal.homeownerName}.</p>
      </header>

      {statusMsg && <div className="rounded-lg border border-green-300 bg-green-50 p-3 text-sm text-green-800">{statusMsg}</div>}
      {error && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <section className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border p-5">
          <p className="text-xs uppercase opacity-70">Estimated Value Range (Not an Appraisal)</p>
          <p className="mt-1 text-2xl font-bold">
            ${(portal.estimatedValueLow || 0).toLocaleString()} – ${(portal.estimatedValueHigh || 0).toLocaleString()}
          </p>
          <p className="mt-1 text-xs opacity-70">Source: {portal.valueSourceLabel}</p>
        </div>
        <div className="rounded-xl border p-5">
          <p className="text-xs uppercase opacity-70">Estimated Equity Range</p>
          <p className="mt-1 text-2xl font-bold">
            ${portal.estimatedEquityLow.toLocaleString()} – ${portal.estimatedEquityHigh.toLocaleString()}
          </p>
          <p className="mt-1 text-xs opacity-70">Based on est. mortgage balance: ${(portal.estimatedMortgageBalance || 0).toLocaleString()}</p>
        </div>
      </section>

      {portal.agentMarketNote && (
        <section className="rounded-xl border p-5">
          <h2 className="text-sm font-semibold">Local Market Note from Your Agent</h2>
          <p className="mt-1 text-sm opacity-85">{portal.agentMarketNote}</p>
        </section>
      )}

      {!portal.optedOut && (
        <section className="rounded-xl border p-5 space-y-3">
          <h2 className="text-base font-semibold">Planning Next Steps?</h2>
          <div className="flex flex-wrap gap-3">
            <button type="button" onClick={() => sendSignal("valuation_check", "Updated valuation check")} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white">
              Request Updated Value Estimate
            </button>
            <button type="button" onClick={() => sendSignal("refi_equity_check", "Refinance / equity check")} className="rounded-lg border px-4 py-2 text-sm font-medium">
              Explore Equity / Refinance Options
            </button>
            <button type="button" onClick={() => sendSignal("thinking_of_selling", "Thinking of selling")} className="rounded-lg border px-4 py-2 text-sm font-medium">
              Thinking About Selling
            </button>
          </div>
        </section>
      )}

      <section className="rounded-xl border p-5 space-y-3">
        <h2 className="text-base font-semibold">Florida Homeowner Reminders</h2>
        {reminders.map((r, i) => (
          <div key={i} className="rounded-lg border p-3 text-sm">
            <p className="font-medium">{r.title}</p>
            <p className="mt-1 text-xs opacity-80">{r.detail}</p>
            <a href={r.sourceUrl} target="_blank" rel="noreferrer" className="mt-1 inline-block text-xs underline">
              Source: {r.sourceLabel}
            </a>
          </div>
        ))}
      </section>

      <footer className="space-y-2 border-t pt-4 text-xs opacity-75">
        {disclaimers.map((d, i) => <p key={i}>• {d}</p>)}
        {!portal.optedOut && (
          <button type="button" onClick={optOut} className="mt-2 underline">
            Unsubscribe / Opt out of homeowner portal updates
          </button>
        )}
      </footer>
    </main>
  );
}
