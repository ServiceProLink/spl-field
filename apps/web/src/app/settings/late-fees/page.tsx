"use client";

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { ApiError, api } from "@/lib/api";

type Settings = { kind: "flat" | "percent"; amount: number; graceDays: number; repeat: "once" | "monthly"; maxFees: number };

/** Late fees (HCP gaps round 2, Dec 9 2026). Added to overdue sent invoices; never messaged to the customer by SPL. */
export default function LateFeesPage() {
  const [s, setS] = useState<Settings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    api<{ settings: Settings; enabled: boolean; canEdit: boolean }>("/settings/late-fees")
      .then((d) => { setS(d.settings); setEnabled(d.enabled); setCanEdit(d.canEdit); })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Late fees didn't load."));
  }, []);
  async function save() {
    if (!s) return;
    setError("");
    try {
      const d = await api<{ settings: Settings }>("/settings/late-fees", { method: "PUT", body: JSON.stringify(s) });
      setS(d.settings);
      setMessage("Late fees saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save.");
    }
  }
  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-bold">Late fees</h1>
        <p className="mb-3 text-sm text-muted">A fee added to sent invoices still unpaid after the due date plus the grace days. It shows on the invoice; SPL doesn&apos;t text or email the customer about it. Waive it from the invoice in the phone app. {enabled ? "Late fees are on." : "Late fees are off. Turn them on in Settings > Features."}</p>
        {message ? <p className="mb-2 rounded-lg bg-tint px-3 py-2 text-sm" role="status">{message}</p> : null}
        {error ? <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p> : null}
        {s ? (
          <section className="grid gap-3 rounded-xl border border-line bg-white p-4 sm:max-w-md">
            <label className="text-sm font-semibold">Fee type
              <select disabled={!canEdit} className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={s.kind} onChange={(e) => setS({ ...s, kind: e.target.value === "percent" ? "percent" : "flat" })}>
                <option value="flat">Dollar amount</option>
                <option value="percent">Percent of balance</option>
              </select>
            </label>
            <label className="text-sm font-semibold">{s.kind === "flat" ? "Amount ($)" : "Percent (%)"}<input disabled={!canEdit} type="number" className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={s.amount} onChange={(e) => setS({ ...s, amount: Number(e.target.value) })} data-testid="late-fee-amount" /></label>
            <label className="text-sm font-semibold">Grace days after the due date<input disabled={!canEdit} type="number" className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={s.graceDays} onChange={(e) => setS({ ...s, graceDays: Number(e.target.value) })} /></label>
            <label className="text-sm font-semibold">How often
              <select disabled={!canEdit} className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={s.repeat} onChange={(e) => setS({ ...s, repeat: e.target.value === "monthly" ? "monthly" : "once" })}>
                <option value="once">Once</option>
                <option value="monthly">Every 30 days</option>
              </select>
            </label>
            {s.repeat === "monthly" ? <label className="text-sm font-semibold">Most fees per invoice<input disabled={!canEdit} type="number" className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={s.maxFees} onChange={(e) => setS({ ...s, maxFees: Number(e.target.value) })} /></label> : null}
            {canEdit ? <button type="button" className="rounded-lg bg-accent px-4 py-2 text-sm font-bold" onClick={() => void save()} data-testid="late-fee-save">Save</button> : <p className="text-sm text-muted">Only the owner can change these.</p>}
          </section>
        ) : null}
      </div>
    </div>
  );
}
