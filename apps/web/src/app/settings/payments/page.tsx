"use client";

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { Button } from "@/components/ui/button";
import { Toast } from "@/components/toast";
import { api } from "@/lib/api";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";

type Settings = {
  mode: "demo" | "stripe" | "off";
  demo: boolean;
  connected: boolean;
  chargesEnabled: boolean;
  accountIdHint: string | null;
  connectKind: "new" | "existing" | null;
  existingConnectAvailable: boolean;
  connectIntent: "existing" | "new" | "unsure" | "later" | null;
  stripeEmail: string | null;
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
  financingEnabled: boolean;
  financingApr: number;
  financingTermMonths: number;
  financingApplyUrl: string | null;
  financingUrl?: string | null;
  financingProvider?: string;
  financingMinAmount?: number;
  financingNote?: string | null;
  flakeSwatches: { id: string; name: string; hex: string }[];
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
  const companyFeatures = useCompanyFeatures();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    // Coming back from Stripe (or the demo) after "Connect your existing Stripe account": finish the link, then tidy the address bar.
    const query = new URLSearchParams(window.location.search);
    const code = query.get("code");
    const state = query.get("state");
    const failed = query.get("error");
    const load = () => api<{ settings: Settings }>("/settings/payments").then(async (data) => {
      setSettings(data.settings);
      // Linked but Stripe hasn't said "ready" yet: ask Stripe now, so card and bank turn on as soon as it's verified.
      if (data.settings.connected && !data.settings.chargesEnabled && data.settings.mode === "stripe") {
        const fresh = await api<{ settings: Settings }>("/settings/payments/refresh", { method: "POST" }).catch(() => null);
        if (fresh) setSettings(fresh.settings);
      }
    }).catch((err) => setMessage(err instanceof Error ? err.message : "Didn't load."));
    if (code || failed) {
      window.history.replaceState(null, "", window.location.pathname);
      api<{ settings: Settings }>("/settings/payments/connect-existing/complete", { method: "POST", body: JSON.stringify({ code, state, error: failed, errorDescription: query.get("error_description") }) })
        .then((data) => {
          setSettings(data.settings);
          setMessage("Your existing Stripe account is connected.");
        })
        .catch((err) => {
          setMessage(err instanceof Error ? err.message : "Couldn't finish connecting Stripe.");
          void load();
        });
      return;
    }
    void load();
  }, []);

  async function patch(body: Record<string, unknown>) {
    try {
      const data = await api<{ settings: Settings }>("/settings/payments", { method: "PATCH", body: JSON.stringify(body) });
      setSettings(data.settings);
      setMessage("Saved. Customers see this on new estimates and payment pages.");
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

  async function connectExisting() {
    try {
      const data = await api<{ authorizeUrl: string; demo: boolean; note: string | null }>("/settings/payments/connect-existing", { method: "POST" });
      window.location.href = data.authorizeUrl;
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't start connecting Stripe.");
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="space-y-3">
        <div>
          <h1 className="text-3xl">Payments</h1>
          <p className="mt-1 text-[13px] text-muted">Customers pay deposits and invoices online. Money goes straight to this company&apos;s own Stripe account.</p>
        </div>
        {!settings ? <p className="text-xs text-muted">{message || "Loading…"}</p> : (
          <>
            {settings.demo ? (
              <p className="rounded border border-dashed border-[#e0b000] bg-[#fffbea] px-3 py-2 text-[12px] text-[#5c4300]">
                <b>DEMO mode.</b> Payments use a pretend provider. No Stripe account is created, no card is charged, and no money moves.
              </p>
            ) : null}
            <section className="rounded-lg border border-line bg-white p-4 text-[12px]">
              <h2 className="text-lg">Stripe account</h2>
              <p className="mt-1">
                Status:{" "}
                {settings.chargesEnabled ? <span className="font-semibold text-[#1b5e20]">Connected, accepting payments</span> : settings.connected ? <span className="font-semibold text-[#7a5600]">Connected, finish onboarding</span> : <span className="font-semibold text-attention">Not connected</span>}
                {settings.accountIdHint ? <span className="ml-2 text-muted">{settings.accountIdHint}{settings.demo ? " (demo)" : ""}</span> : null}
              </p>
              <p className="mt-1 text-[11px] text-muted">Each contractor connects its own Stripe account (Stripe Connect, direct charges). Customers see this company&apos;s name and logo, payouts land in its bank, and it handles its own refunds and disputes in the Stripe Dashboard.</p>
              {!settings.connected && (settings.connectIntent === "existing" || settings.connectIntent === "new") ? (
                <p className="mt-1 text-[11px]" data-testid="settings-intent-note">On your onboarding form you chose {settings.connectIntent === "existing" ? "to connect an account you already have" : "to create a new Stripe account"}{settings.stripeEmail ? ` (${settings.stripeEmail})` : ""}.</p>
              ) : null}
              {settings.connected && settings.connectKind ? (
                <p className="mt-1 text-[11px]" data-testid="connect-kind">{settings.connectKind === "existing" ? "Linked from the company's existing Stripe account." : "Created through ServiceProLink for this company."}</p>
              ) : null}
              <div className="mt-2 flex flex-wrap gap-2">
                {settings.mode === "off" ? <p className="text-[11px] text-attention">Online payments are not set up on this server yet.</p> : (
                  <>
                    {!settings.connected && settings.existingConnectAvailable ? (
                      <Button type="button" variant={settings.connectIntent === "new" ? "outline" : "default"} data-testid="connect-existing" onClick={() => void connectExisting()}>Connect your existing Stripe account</Button>
                    ) : null}
                    <Button type="button" variant={!settings.connected && settings.existingConnectAvailable && settings.connectIntent !== "new" ? "ghost" : "default"} data-testid="connect-new" onClick={() => void connect()}>{settings.connected ? (settings.demo ? "Reconnect (demo)" : settings.connectKind === "existing" ? "Re-check connection" : "Continue Stripe onboarding") : settings.demo ? "Create a new Stripe account (demo)" : "Create a new Stripe account"}</Button>
                  </>
                )}
                {settings.connected ? <Button type="button" variant="ghost" onClick={() => void patch({ disconnect: true })}>Disconnect</Button> : null}
              </div>
              {!settings.connected && settings.existingConnectAvailable ? (
                <p className="mt-2 text-[11px] text-muted">Already have a Stripe account? Link it: you sign in to Stripe, approve, and come right back. No keys to copy. Only one app can control a Stripe account at a time, so if Stripe says the account is already connected elsewhere, create a new one here instead.</p>
              ) : null}
            </section>
            <section className="rounded-lg border border-line bg-white p-4 text-[12px]">
              <h2 className="text-lg">Payment methods</h2>
              <label className="mt-2 flex items-center gap-2 py-1 text-[13px]"><input className="h-4 w-4 accent-[#ff7a1a]" type="checkbox" checked={settings.acceptCard} onChange={(event) => void patch({ acceptCard: event.target.checked })} /> Cards (credit and debit)</label>
              <label className="mt-1 flex items-center gap-2 py-1 text-[13px]"><input className="h-4 w-4 accent-[#ff7a1a]" type="checkbox" checked={settings.acceptAch} onChange={(event) => void patch({ acceptAch: event.target.checked })} /> Bank transfer (ACH)</label>
              <label className="mt-1 flex items-center gap-2 py-1 text-[13px]"><input className="h-4 w-4 accent-[#ff7a1a]" type="checkbox" name="acceptCash" checked={settings.acceptCash} onChange={(event) => void patch({ acceptCash: event.target.checked })} /> Cash (paid to the office)</label>
              <label className="mt-1 flex items-center gap-2 py-1 text-[13px]"><input className="h-4 w-4 accent-[#ff7a1a]" type="checkbox" name="acceptCheck" checked={settings.acceptCheck} onChange={(event) => void patch({ acceptCheck: event.target.checked })} /> Check (paid to the office)</label>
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
              <h2 className="text-lg">Processing fee paid by the customer</h2>
              <label className="mt-2 flex items-center gap-2 py-1 text-[13px]"><input className="h-4 w-4 accent-[#ff7a1a]" type="checkbox" name="passProcessingFees" defaultChecked={settings.passProcessingFees} /> Add a processing fee to credit card and ACH payments</label>
              <div className="mt-2 grid gap-3 sm:grid-cols-4">
                <label className="block text-[12px] font-semibold">Card fee (%)<input name="cardFeePercent" inputMode="decimal" className="mt-1 h-10 w-full rounded-lg border border-line px-3 text-[13px]" defaultValue={settings.cardFeePercent} /></label>
                <label className="block text-[12px] font-semibold">Card fee per payment ($)<input name="cardFeeFixed" inputMode="decimal" className="mt-1 h-10 w-full rounded-lg border border-line px-3 text-[13px]" defaultValue={settings.cardFeeFixed.toFixed(2)} /></label>
                <label className="block text-[12px] font-semibold">ACH fee (%)<input name="achFeePercent" inputMode="decimal" className="mt-1 h-10 w-full rounded-lg border border-line px-3 text-[13px]" defaultValue={settings.achFeePercent} /></label>
                <label className="block text-[12px] font-semibold">ACH fee maximum ($)<input name="achFeeCap" inputMode="decimal" className="mt-1 h-10 w-full rounded-lg border border-line px-3 text-[13px]" placeholder="0 = no maximum" defaultValue={settings.achFeeCap.toFixed(2)} /></label>
              </div>
              <p className="mt-2 text-[12px]">In plain terms: when this is on, the customer covers the card or bank fee, so you keep the full deposit or invoice amount. Cash and check never have a fee. The usual Stripe rates (2.9% + $0.30 for cards, 0.8% up to $5 for ACH) are filled in for you.</p>
              <details className="mt-1 text-[11px] text-muted"><summary className="cursor-pointer font-semibold text-accent">How the fee is worked out</summary><p className="mt-1">
                The customer pays the fee on top of the amount, worked out so the company nets the full amount after Stripe takes its cut: card total = (amount + per-payment fee) ÷ (1 − card %); ACH total = amount ÷ (1 − ACH %), never more than the maximum fee. Cash and check never have a fee. Stripe&apos;s published US rates are 2.9% + $0.30 for cards and 0.8% (max $5.00) for ACH. Each payment keeps the fee it was charged, so changing these doesn&apos;t change payments already recorded.
                {" "}When this is off, Stripe&apos;s processing fees come out of each payment to this company. ServiceProLink platform fee: {settings.applicationFeePercent}% (separate from the customer&apos;s processing fee).
              </p></details>
              {settings.passProcessingFees ? (
                <p className="mt-2 rounded border border-line bg-[#f7f9fc] px-3 py-2 text-[11px]" data-testid="fee-example">
                  {(() => {
                    const card = feeExample(1404, "card", settings);
                    const ach = feeExample(1404, "ach", settings);
                    return <>Example, a {money(1404)} deposit: by card the customer pays {money(card.total)} ({money(card.fee)} fee) and the company nets {money(card.net)}. By ACH the customer pays {money(ach.total)} ({money(ach.fee)} fee) and the company nets {money(ach.net)}.</>;
                  })()}
                </p>
              ) : null}
              <Button type="submit" className="mt-3">Save processing fee</Button>
            </form>
            {companyFeatureOn(companyFeatures, "financingCalculator") ? (
            <form
              className="rounded-lg border border-line bg-white p-4 text-[12px]"
              data-testid="financing-settings"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                void patch({
                  financingEnabled: form.get("financingEnabled") === "on",
                  financingProvider: form.get("financingProvider"),
                  financingUrl: form.get("financingUrl"),
                  financingMinAmount: form.get("financingMinAmount"),
                  financingNote: form.get("financingNote"),
                });
              }}
            >
              <h2 className="text-lg">Customer financing</h2>
              <p className="mt-1 text-[12px] text-muted">Paste your Wisetack prequalification link. Customers see a financing option only when this is on and a link is saved. The same settings are on Company settings.</p>
              <label className="mt-2 flex items-center gap-2 py-1 text-[13px]"><input className="h-4 w-4 accent-[#ff7a1a]" type="checkbox" name="financingEnabled" defaultChecked={settings.financingEnabled} /> Offer financing on estimates</label>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <label className="block text-[12px] font-semibold">Provider<input name="financingProvider" className="mt-1 h-10 w-full rounded-lg border border-line px-3 text-[13px]" defaultValue={settings.financingProvider ?? "wisetack"} /></label>
                <label className="block text-[12px] font-semibold">Minimum amount ($)<input name="financingMinAmount" inputMode="decimal" className="mt-1 h-10 w-full rounded-lg border border-line px-3 text-[13px]" defaultValue={settings.financingMinAmount ?? 500} /></label>
                <label className="block text-[12px] font-semibold sm:col-span-2">Prequalification link<input name="financingUrl" className="mt-1 h-10 w-full rounded-lg border border-line px-3 text-[13px]" placeholder="https://" defaultValue={settings.financingUrl ?? settings.financingApplyUrl ?? ""} /></label>
                <label className="block text-[12px] font-semibold sm:col-span-2">Optional note<textarea name="financingNote" className="mt-1 min-h-16 w-full rounded-lg border border-line p-2 text-[13px]" defaultValue={settings.financingNote ?? ""} /></label>
              </div>
              <p className="mt-2 text-[11px] text-muted">All financing is subject to credit approval. Terms may vary.</p>
              <Button type="submit" className="mt-3">Save financing</Button>
            </form>
            ) : null}
            {companyFeatureOn(companyFeatures, "flakeColorPicker") ? (
            <form
              className="rounded-lg border border-line bg-white p-4 text-[12px]"
              data-testid="flake-swatch-settings"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                const names = String(form.get("flakeNames") ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
                void patch({ flakeSwatches: names.map((name, index) => ({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name, hex: settings.flakeSwatches[index]?.hex ?? "#8a8175" })) });
              }}
            >
              <h2 className="text-lg">Flake color swatches</h2>
              <p className="mt-1 text-[12px] text-muted">One color name per line. Homeowners pick from this list when an estimate offers the flake picker.</p>
              <textarea name="flakeNames" className="mt-2 min-h-32 w-full rounded-lg border border-line p-3 text-[13px]" defaultValue={settings.flakeSwatches.map((item) => item.name).join("\n")} />
              <Button type="submit" className="mt-3">Save flake colors</Button>
            </form>
            ) : null}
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
            <Toast message={message} onClose={() => setMessage("")} tone={/n't|error|fail/i.test(message) ? "error" : "ok"} />
          </>
        )}
      </div>
    </div>
  );
}
