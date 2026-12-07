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
  acceptCash: boolean;
  acceptCheck: boolean;
  passProcessingFees: boolean;
  cardFeePercent: number;
  cardFeeFixed: number;
  achFeePercent: number;
  achFeeCap: number;
  applicationFeePercent: number;
  onlineReady: boolean;
  stripeConfigured: boolean;
  webhookConfigured: boolean;
  autoSendReceipts: boolean;
};

const money = (value: number) => `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Same gross-up the server uses, so the example on this page matches what customers are charged. */
function feeExample(base: number, method: "card" | "ach", s: Settings) {
  const pct = (method === "card" ? s.cardFeePercent : s.achFeePercent) / 100;
  const fixed = method === "card" ? s.cardFeeFixed : 0;
  const cap = method === "ach" && s.achFeeCap > 0 ? s.achFeeCap : Infinity;
  const cost = (total: number) => Math.min(Math.round((total * pct + fixed) * 100) / 100, cap);
  let fee = Math.min(Math.ceil(((base + fixed) / (1 - pct) - base) * 100 - 1e-6) / 100, cap);
  for (let i = 0; i < 5; i += 1) {
    const total = Math.round((base + fee) * 100) / 100;
    if (Math.round((total - cost(total)) * 100) / 100 >= base - 1e-9 || fee >= cap) break;
    fee = Math.round((fee + 0.01) * 100) / 100;
  }
  const total = Math.round((base + fee) * 100) / 100;
  return { fee, total, net: Math.round((total - cost(total)) * 100) / 100 };
}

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
              <label className="mt-1 flex items-center gap-2"><input type="checkbox" name="acceptCash" checked={settings.acceptCash} onChange={(event) => void patch({ acceptCash: event.target.checked })} /> Cash (paid to the office)</label>
              <label className="mt-1 flex items-center gap-2"><input type="checkbox" name="acceptCheck" checked={settings.acceptCheck} onChange={(event) => void patch({ acceptCheck: event.target.checked })} /> Check (paid to the office)</label>
              <p className="mt-2 text-[11px] text-muted">Accepted methods are listed on the customer estimate and on the payment screen. The office records cash and check payments when they come in.</p>
            </section>
            <form
              className="rounded-lg border border-line bg-white p-4 text-[12px]"
              data-testid="processing-fee-settings"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                void patch({
                  passProcessingFees: form.get("passProcessingFees") === "on",
                  cardFeePercent: form.get("cardFeePercent"),
                  cardFeeFixed: form.get("cardFeeFixed"),
                  achFeePercent: form.get("achFeePercent"),
                  achFeeCap: form.get("achFeeCap"),
                });
              }}
            >
              <h2 className="text-sm font-medium">Processing fee paid by the customer</h2>
              <label className="mt-2 flex items-center gap-2"><input type="checkbox" name="passProcessingFees" defaultChecked={settings.passProcessingFees} /> Add a processing fee to credit card and ACH payments</label>
              <div className="mt-2 grid gap-3 sm:grid-cols-4">
                <label className="block text-[11px] font-medium">Card fee (%)<input name="cardFeePercent" inputMode="decimal" className="mt-1 h-8 w-full rounded border border-line px-2" defaultValue={settings.cardFeePercent} /></label>
                <label className="block text-[11px] font-medium">Card fee per payment ($)<input name="cardFeeFixed" inputMode="decimal" className="mt-1 h-8 w-full rounded border border-line px-2" defaultValue={settings.cardFeeFixed.toFixed(2)} /></label>
                <label className="block text-[11px] font-medium">ACH fee (%)<input name="achFeePercent" inputMode="decimal" className="mt-1 h-8 w-full rounded border border-line px-2" defaultValue={settings.achFeePercent} /></label>
                <label className="block text-[11px] font-medium">ACH fee maximum ($)<input name="achFeeCap" inputMode="decimal" className="mt-1 h-8 w-full rounded border border-line px-2" placeholder="0 = no maximum" defaultValue={settings.achFeeCap.toFixed(2)} /></label>
              </div>
              <p className="mt-2 text-[11px] text-muted">
                When this is on, the customer pays the fee on top of the amount, worked out so the company nets the full amount after Stripe takes its cut: card total = (amount + per-payment fee) ÷ (1 − card %); ACH total = amount ÷ (1 − ACH %), never more than the maximum fee. Cash and check never have a fee. Stripe&apos;s published US rates are 2.9% + $0.30 for cards and 0.8% (max $5.00) for ACH. Each payment keeps the fee it was charged, so changing these doesn&apos;t change payments already recorded.
                {" "}When this is off, Stripe&apos;s processing fees come out of each payment to this company. ServiceProLink platform fee: {settings.applicationFeePercent}% (separate from the customer&apos;s processing fee).
              </p>
              {settings.passProcessingFees ? (
                <p className="mt-2 rounded border border-line bg-[#f7f9fc] px-3 py-2 text-[11px]" data-testid="fee-example">
                  {(() => {
                    const card = feeExample(1000, "card", settings);
                    const ach = feeExample(1000, "ach", settings);
                    return <>Example, a {money(1000)} payment: by card the customer pays {money(card.total)} ({money(card.fee)} fee) and the company nets {money(card.net)}. By ACH the customer pays {money(ach.total)} ({money(ach.fee)} fee) and the company nets {money(ach.net)}.</>;
                  })()}
                </p>
              ) : null}
              <Button type="submit" className="mt-2" size="sm">Save processing fee</Button>
            </form>
            <div className="mt-6 rounded-lg border border-line bg-white p-4">
              <h2 className="text-sm font-medium">Payment receipts</h2>
              <label className="mt-2 flex items-start gap-2 text-[13px]">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={settings.autoSendReceipts}
                  onChange={(event) => void patch({ autoSendReceipts: event.target.checked })}
                />
                <span>
                  Automatically send a receipt after online card/ACH payments
                  <span className="mt-1 block text-[11px] text-muted">Off by default. When this is on, a successful card or bank payment on the customer pay page sends the default receipt text and email. Cash and check still use the Send receipt step after you record them. You can change the wording under Notifications (Payment receipt).</span>
                </span>
              </label>
            </div>
            {message ? <p className="text-xs">{message}</p> : null}
          </>
        )}
      </div>
    </div>
  );
}
