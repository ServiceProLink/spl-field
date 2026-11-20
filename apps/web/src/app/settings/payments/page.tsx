"use client";

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

type Settings = {
  mode: "demo" | "stripe" | "off";
  demo: boolean;
  connected: boolean;
  chargesEnabled: boolean;
  accountIdHint: string | null;
  dashboard: string;
  acceptCard: boolean;
  acceptAch: boolean;
  applicationFeePercent: number;
  onlineReady: boolean;
  stripeConfigured: boolean;
  webhookConfigured: boolean;
};

export default function PaymentSettingsPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<{ settings: Settings }>("/settings/payments").then((data) => setSettings(data.settings)).catch((err) => setMessage(err instanceof Error ? err.message : "Didn't load."));
  }, []);

  async function patch(body: Record<string, unknown>) {
    try {
      const data = await api<{ settings: Settings }>("/settings/payments", { method: "PATCH", body: JSON.stringify(body) });
      setSettings(data.settings);
      setMessage("Saved for this company only.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't save.");
    }
  }

  async function connect() {
    try {
      const data = await api<{ settings: Settings; onboardingUrl: string | null; note: string | null }>("/settings/payments/connect", { method: "POST" });
      setSettings(data.settings);
      if (data.onboardingUrl) window.location.href = data.onboardingUrl;
      else setMessage(data.note || "Connected.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't connect.");
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="space-y-3">
        <div>
          <h1 className="text-2xl font-medium">Payments</h1>
          <p className="text-xs text-muted">Customers pay deposits and invoices online. Money goes straight to this company&apos;s own Stripe account.</p>
        </div>
        {!settings ? <p className="text-xs text-muted">{message || "Loading…"}</p> : (
          <>
            {settings.demo ? (
              <p className="rounded border border-dashed border-[#e0b000] bg-[#fffbea] px-3 py-2 text-[12px] text-[#5c4300]">
                <b>DEMO mode.</b> Payments use a pretend provider. No Stripe account is created, no card is charged, and no money moves.
              </p>
            ) : null}
            <section className="rounded-lg border border-line bg-white p-4 text-[12px]">
              <h2 className="text-sm font-medium">Stripe account</h2>
              <p className="mt-1">
                Status:{" "}
                {settings.chargesEnabled ? <span className="font-semibold text-[#1b5e20]">Connected, accepting payments</span> : settings.connected ? <span className="font-semibold text-[#7a5600]">Connected, finish onboarding</span> : <span className="font-semibold text-attention">Not connected</span>}
                {settings.accountIdHint ? <span className="ml-2 text-muted">{settings.accountIdHint}{settings.demo ? " (demo)" : ""}</span> : null}
              </p>
              <p className="mt-1 text-[11px] text-muted">Each contractor connects its own Stripe account (Stripe Connect, direct charges). Customers see this company&apos;s name and logo, payouts land in its bank, and it handles its own refunds and disputes in the Stripe Dashboard.</p>
              <div className="mt-2 flex gap-2">
                {settings.mode === "off" ? <p className="text-[11px] text-attention">Online payments are not set up on this server yet.</p> : (
                  <Button type="button" onClick={() => void connect()}>{settings.connected ? (settings.demo ? "Reconnect (demo)" : "Continue Stripe onboarding") : settings.demo ? "Connect Stripe (demo)" : "Connect Stripe"}</Button>
                )}
                {settings.connected ? <Button type="button" variant="ghost" onClick={() => void patch({ disconnect: true })}>Disconnect</Button> : null}
              </div>
            </section>
            <section className="rounded-lg border border-line bg-white p-4 text-[12px]">
              <h2 className="text-sm font-medium">Payment methods</h2>
              <label className="mt-2 flex items-center gap-2"><input type="checkbox" checked={settings.acceptCard} onChange={(event) => void patch({ acceptCard: event.target.checked })} /> Cards (credit and debit)</label>
              <label className="mt-1 flex items-center gap-2"><input type="checkbox" checked={settings.acceptAch} onChange={(event) => void patch({ acceptAch: event.target.checked })} /> Bank transfer (ACH)</label>
              <p className="mt-2 text-[11px] text-muted">Stripe processing fees are paid by this company out of each payment. ServiceProLink platform fee: {settings.applicationFeePercent}%.</p>
            </section>
            {message ? <p className="text-xs">{message}</p> : null}
          </>
        )}
      </div>
    </div>
  );
}
