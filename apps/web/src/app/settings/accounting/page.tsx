"use client";

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { downloadCsv } from "@/lib/csv";
import { companyTz, useCompanyTimeZone, zoneLabel } from "@/lib/company-tz";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";

type Connector = {
  provider: "quickbooks" | "wave";
  name: string;
  mode: "mock" | "live";
  status: "disconnected" | "pending" | "connected" | "error";
  companyName: string | null;
  connectedAt: string | null;
  lastSyncAt: string | null;
  lastSync: { customers: number; invoices: number; payments: number; expenses: number; skipped: number; errors: string[] } | null;
  lastError: string | null;
  syncs: string[];
  requirements: string[];
  note: string;
};

const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: companyTz() }).format(new Date(iso)) + ` ${zoneLabel(companyTz())}` : "never");

export default function AccountingSettingsPage() {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const companyFeatures = useCompanyFeatures();
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [syncRuns, setSyncRuns] = useState<{ id: string; provider: string; status: string; startedAt: string; error: string | null }[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [period, setPeriod] = useState("this_year");

  useEffect(() => {
    api<{ connectors: Connector[]; syncRuns?: { id: string; provider: string; status: string; startedAt: string; error: string | null }[] }>("/accounting").then((data) => { setConnectors(data.connectors); setSyncRuns(data.syncRuns ?? []); }).catch((err) => setMessage(err instanceof Error ? err.message : "Didn't load."));
    const result = new URLSearchParams(window.location.search).get("result");
    if (result) setMessage(result === "connected" ? "Connected." : `Connect did not finish (${result.replace(/_/g, " ")}).`);
  }, []);

  async function run(provider: string, action: "connect" | "sync" | "disconnect" | "retry") {
    setBusy(`${provider}:${action}`);
    setMessage("");
    try {
      const data = await api<{ connector: Connector; authorizeUrl?: string | null; result?: Connector["lastSync"] }>(`/accounting/${provider}/${action}`, { method: "POST" });
      if (data.authorizeUrl) {
        window.location.href = data.authorizeUrl;
        return;
      }
      setConnectors((list) => list.map((item) => (item.provider === data.connector.provider ? data.connector : item)));
      if (action === "sync" && data.result) setMessage(`Synced to ${data.connector.name}: ${data.result.customers} customers, ${data.result.invoices} invoices, ${data.result.payments} payments, ${data.result.expenses} expenses${data.result.skipped ? `, ${data.result.skipped} skipped` : ""}.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy("");
    }
  }

  if (!companyFeatureOn(companyFeatures, "quickbooksSync") && connectors.every((item) => item.provider !== "wave")) {
    return (
      <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
        <SettingsNav />
        <p className="text-sm text-muted">QuickBooks Online sync is turned off. The owner can turn it on in Settings &gt; Features.</p>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="space-y-3">
        <div>
          <h1 className="text-2xl font-medium">Accounting</h1>
          <p className="text-xs text-muted">Connect this company&apos;s own QuickBooks Online or Wave. ServiceProLink pushes customers, invoices, payments and expenses. It is not bookkeeping: no tax, payroll or bank reconciliation.</p>
        </div>
        {connectors.some((item) => item.mode === "mock") ? (
          <p className="rounded border border-dashed border-[#e0b000] bg-[#fffbea] px-3 py-2 text-[12px] text-[#5c4300]">
            <b>Mock connectors.</b> No Intuit or Wave app keys are set on this server, so Connect and Sync run locally. Nothing is sent to QuickBooks or Wave.
          </p>
        ) : null}
        {message ? <p className="text-xs text-muted">{message}</p> : null}
        <div className="grid gap-3 md:grid-cols-2">
          {connectors.map((item) => (
            <section key={item.provider} className="rounded-lg border border-line bg-white p-4 text-[12px]">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-medium">{item.name}</h2>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${item.status === "connected" ? "bg-[#e8f5e9] text-[#1b5e20]" : item.status === "error" ? "bg-[#fdecea] text-attention" : "bg-search text-muted"}`}>
                  {item.status === "connected" ? "Connected" : item.status === "pending" ? "Waiting for sign-in" : item.status === "error" ? "Error" : "Not connected"}{item.mode === "mock" ? " · mock" : ""}
                </span>
              </div>
              {item.companyName ? <p className="mt-1">Company: <b>{item.companyName}</b></p> : null}
              <p className="mt-1 text-[11px] text-muted">Last sync: {when(item.lastSyncAt)}</p>
              {item.lastSync ? <p className="text-[11px] text-muted">{item.lastSync.customers} customers · {item.lastSync.invoices} invoices · {item.lastSync.payments} payments · {item.lastSync.expenses} expenses{item.lastSync.skipped ? ` · ${item.lastSync.skipped} skipped` : ""}</p> : null}
              {item.lastError ? <p className="mt-1 text-[11px] text-attention">{item.lastError}</p> : null}
              <p className="mt-2 text-[10px] font-semibold uppercase text-muted">Syncs</p>
              <ul className="list-disc pl-4 text-[11px]">{item.syncs.map((line) => <li key={line}>{line}</li>)}</ul>
              <p className="mt-2 text-[10px] font-semibold uppercase text-muted">Needs</p>
              <ul className="list-disc pl-4 text-[11px]">{item.requirements.map((line) => <li key={line}>{line}</li>)}</ul>
              <div className="mt-3 flex flex-wrap gap-2">
                {item.status !== "connected" ? (
                  <Button type="button" disabled={Boolean(busy)} onClick={() => void run(item.provider, "connect")}>Connect {item.name}{item.mode === "mock" ? " (mock)" : ""}</Button>
                ) : (
                  <>
                    <Button type="button" disabled={Boolean(busy)} onClick={() => void run(item.provider, "sync")}>{busy === `${item.provider}:sync` ? "Syncing…" : "Sync now"}</Button>
                    {item.lastError ? <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void run(item.provider, "retry")}>Retry sync</Button> : null}
                    <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => void run(item.provider, "disconnect")}>Disconnect</Button>
                  </>
                )}
              </div>
            </section>
          ))}
        </div>
        {syncRuns.length ? (
          <section className="rounded-lg border border-line bg-white p-4 text-[12px]" data-testid="accounting-sync-log">
            <h2 className="text-sm font-medium">Sync log</h2>
            <ul className="mt-2 space-y-1">{syncRuns.slice(0, 8).map((run) => <li key={run.id}>{run.provider} · {run.status} · {when(run.startedAt)}{run.error ? ` · ${run.error}` : ""}</li>)}</ul>
          </section>
        ) : null}
        <section className="rounded-lg border border-line bg-white p-4 text-[12px]">
          <h2 className="text-sm font-medium">CSV export</h2>
          <p className="mt-1 text-[11px] text-muted">For bookkeepers, and for free Wave or any other software: the full ledger (invoices, payments, expenses), or a bank-style Date / Description / Amount file that QuickBooks and Wave can import.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <select className="h-8 rounded-full border border-line bg-white px-3 text-[11px]" value={period} onChange={(event) => setPeriod(event.target.value)} aria-label="Export period">
              {[["this_month", "This month"], ["last_month", "Last month"], ["this_year", "This year"], ["last_year", "Last year"], ["all", "All time"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <Button type="button" variant="outline" onClick={() => void downloadCsv(`period=${period}`).catch((err: Error) => setMessage(err.message))}>Full ledger CSV</Button>
            <Button type="button" variant="outline" onClick={() => void downloadCsv(`period=${period}&type=expenses`).catch((err: Error) => setMessage(err.message))}>Expenses CSV</Button>
            <Button type="button" variant="outline" onClick={() => void downloadCsv(`period=${period}&format=bank`).catch((err: Error) => setMessage(err.message))}>Bank-style CSV</Button>
          </div>
        </section>
      </div>
    </div>
  );
}
