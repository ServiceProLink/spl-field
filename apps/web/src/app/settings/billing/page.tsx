"use client";

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { Button } from "@/components/ui/button";
import { DEMO_MODE, api, type Access } from "@/lib/api";
import { companyTz, useCompanyTimeZone } from "@/lib/company-tz";

type Plan = { key: string; name: string; monthlyCents: number | null; features: string[] };
type Quote = { seats: number; includedSeats: number; extraSeats: number; baseCents: number; extraCents: number; totalCents: number; label: string };
type Billing = {
  provider: "mock" | "stripe_test" | "stripe_live";
  providerNote: string;
  pricing: { baseCents: number; includedSeats: number; extraSeatCents: number };
  plans: Plan[];
  subscription: { plan: string; planName: string; status: string; trialEndsAt: string | null; currentPeriodEnd: string | null; provider: string; priceLabel: string; freeUntil?: string | null } | null;
  seats: number;
  quote: Quote;
  access: Access;
  canManage: boolean;
  events: { id: string; kind: string; detail: string | null; amountCents: number | null; at: string }[];
  graceDays: number;
  trialDays: number;
  cardCollection: "stripe" | "demo" | "off";
  trial: { started: boolean; active: boolean; daysLeft: number; endsAt: string | null; cardRequired: boolean; cardOnFile: boolean; cardLabel: string | null; cancelScheduled: boolean; firstChargeCents: number; firstChargeLabel: string } | null;
};

const STATUS: Record<string, string> = { trialing: "Free trial", active: "Active", past_due: "Payment past due", canceled: "Canceled" };
const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

export default function BillingPage() {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const [data, setData] = useState<Billing | null>(null);
  const [message, setMessage] = useState("");
  const [card, setCard] = useState({ number: "", exp: "", cvc: "" });
  const [welcome, setWelcome] = useState(false);
  useEffect(() => {
    setWelcome(new URLSearchParams(window.location.search).get("welcome") === "1");
    api<Billing>("/billing").then(setData).catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't load billing."));
    const done = new URLSearchParams(window.location.search).get("checkout");
    if (done === "done") setMessage("Checkout finished. Your plan updates as soon as Stripe confirms it.");
  }, []);
  async function act(path: string, done: string) {
    setMessage("");
    try {
      const result = await api<Billing & { url?: string; mode?: string }>(path, { method: "POST" });
      if (result.url) {
        window.location.href = result.url;
        return;
      }
      setData(result);
      setMessage(done);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
    }
  }
  async function saveCard() {
    setMessage("");
    try {
      const result = await api<Billing>("/billing/card", { method: "POST", body: JSON.stringify(card) });
      setData(result);
      setCard({ number: "", exp: "", cvc: "" });
      setMessage("Card saved. You won't be charged until the day after your free month ends.");
      if (welcome) window.location.href = "/onboarding";
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That card didn't work.");
    }
  }
  const sub = data?.subscription;
  const partner = sub?.plan === "partner";
  const paid = sub?.status === "active" && !partner;
  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="max-w-3xl">
        <h1 className="text-2xl font-medium">ServiceProLink plan</h1>
        <p className="text-xs text-muted">{data?.providerNote}</p>
        {data ? (
          <>
            {data.trial ? (
              <section className="mt-3 rounded-lg border border-accent bg-tint p-4" data-testid="trial-panel">
                <p className="text-sm font-semibold">
                  {!data.trial.started
                    ? "Free month not started yet"
                    : data.trial.active
                      ? `Free trial: ${data.trial.daysLeft} day${data.trial.daysLeft === 1 ? "" : "s"} left`
                      : "Your free trial has ended"}
                  {data.trial.endsAt ? <span className="font-normal text-muted"> · ends {new Date(data.trial.endsAt).toLocaleDateString("en-US", { timeZone: companyTz() })}</span> : null}
                </p>
                <p className="mt-1 text-[12px]">
                  {welcome ? "Welcome. " : ""}Your first month is free, and ServiceProLink helps you load your price book, crew and first jobs so you&apos;re using the app in week one.{" "}
                  {!data.trial.started
                    ? "The free month starts when texting is turned on for your account. " + (data.trial.cancelScheduled ? "You cancelled: you keep full access until the free month ends and you won't be charged." : data.trial.cardOnFile ? `${data.trial.cardLabel} is on file. You won't be charged until the day after the free month ends.` : data.trial.cardRequired ? "Add a card now. You won't be charged until the day after the free month ends, and you can cancel before then." : "We'll set up billing with you before then. You won't be charged until the day after the free month ends, and you can cancel before then.")
                    : data.trial.cancelScheduled
                      ? "You cancelled: you keep full access until the trial ends and you won't be charged."
                      : data.trial.cardOnFile
                        ? `${data.trial.cardLabel} is on file. You'll be billed ${data.trial.firstChargeLabel} the day after the trial ends unless you cancel before then.`
                        : data.trial.cardRequired
                          ? "Add a card now. You won't be charged until the day after the trial ends, and you can cancel before then."
                          : "We'll set up billing with you before the trial ends. You won't be charged until the day after it ends, and you can cancel before then."}
                </p>
                {data.canManage && data.trial.cardRequired && !data.trial.cardOnFile ? (
                  data.cardCollection === "stripe" ? (
                    <Button className="mt-2" type="button" onClick={() => void act("/billing/checkout", "")}>Add card (Stripe)</Button>
                  ) : data.cardCollection === "demo" ? (
                    <div className="mt-2 grid max-w-md gap-2" data-testid="demo-card-form">
                      <p className="text-[11px] text-muted">Demo only: use the Stripe test card 4242 4242 4242 4242, any future expiry, any 3 digits. (4000 0000 0000 0002 saves, then declines at the first bill.) Nothing is charged.</p>
                      <input aria-label="Card number" className="rounded border border-line bg-white px-2 py-1 text-[13px]" placeholder="4242 4242 4242 4242" inputMode="numeric" autoComplete="off" value={card.number} onChange={(e) => setCard({ ...card, number: e.target.value })} />
                      <div className="grid grid-cols-2 gap-2">
                        <input aria-label="Expiry" className="rounded border border-line bg-white px-2 py-1 text-[13px]" placeholder="MM/YY" autoComplete="off" value={card.exp} onChange={(e) => setCard({ ...card, exp: e.target.value })} />
                        <input aria-label="Security code" className="rounded border border-line bg-white px-2 py-1 text-[13px]" placeholder="CVC" inputMode="numeric" autoComplete="off" value={card.cvc} onChange={(e) => setCard({ ...card, cvc: e.target.value })} />
                      </div>
                      <Button type="button" onClick={() => void saveCard()}>Save card</Button>
                    </div>
                  ) : <p className="mt-2 text-[12px] text-attention">Card collection isn&apos;t turned on yet. Please don&apos;t enter a card number anywhere. Call (844) 484-3800 and we&apos;ll finish setup with you.</p>
                ) : null}
                {data.canManage && data.trial.active ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {data.trial.cancelScheduled ? (
                      <Button type="button" variant="outline" size="sm" data-testid="trial-resume" onClick={() => void act("/billing/resume", "Kept. Billing starts when the trial ends.")}>Keep my plan</Button>
                    ) : (
                      <Button type="button" variant="outline" size="sm" data-testid="trial-cancel" onClick={() => { if (window.confirm("Cancel before the first bill? You keep full access until the trial ends and won't be charged.")) void act("/billing/cancel", "Cancelled. You keep full access until the trial ends and won't be charged."); }}>Cancel before the first bill</Button>
                    )}
                  </div>
                ) : null}
              </section>
            ) : null}

            <section className="mt-3 rounded-lg border border-line bg-white p-4" data-testid="billing-current">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold">{sub ? `${sub.planName} · ${STATUS[sub.status] ?? sub.status}` : "No plan yet"}</p>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${data.access.mode === "full" ? "bg-[#e8f3ec] text-[#2f6f4e]" : "bg-[#fdecee] text-attention"}`}>{data.access.mode === "full" ? "Full access" : "Read-only"}</span>
              </div>
              <p className="text-[12px] text-muted">
                {sub?.status === "trialing" && sub.trialEndsAt ? `Trial ends ${new Date(sub.trialEndsAt).toLocaleDateString()}. ` : ""}
                {paid && sub?.currentPeriodEnd ? `Renews ${new Date(sub.currentPeriodEnd).toLocaleDateString()}.` : ""}
              </p>
              {data.access.reason ? <p className="mt-2 text-[12px] text-attention">{data.access.reason}</p> : null}

              <table className="mt-3 w-full text-[13px]" data-testid="seat-math">
                <tbody>
                  {partner ? (
                    <tr><td className="py-1">Free access from ServiceProLink ({data.seats} active users, no limit){sub?.freeUntil ? ` until ${new Date(sub.freeUntil).toLocaleDateString("en-US", { timeZone: companyTz() })} — the company becomes read-only that day if the paid plan is not started` : ", no end date"}</td><td className="py-1 text-right font-semibold" data-testid="billing-total">No charge</td></tr>
                  ) : (
                    <>
                      <tr className="border-b border-line"><td className="py-1">Base plan, includes the first {data.pricing.includedSeats} users</td><td className="py-1 text-right">{money(data.quote.baseCents)}</td></tr>
                      <tr className="border-b border-line"><td className="py-1">Extra users: {data.quote.extraSeats} × {money(data.pricing.extraSeatCents)}</td><td className="py-1 text-right">{money(data.quote.extraCents)}</td></tr>
                      <tr><td className="py-1 font-semibold">Monthly total for {data.seats} active user{data.seats === 1 ? "" : "s"}</td><td className="py-1 text-right text-lg font-semibold" data-testid="billing-total">{money(data.quote.totalCents)}/mo</td></tr>
                    </>
                  )}
                </tbody>
              </table>
              {!partner ? <p className="mt-1 text-[11px] text-muted">No user limit. Adding or removing a user changes the next bill (prorated). Users are everyone with an active sign-in in Team.</p> : null}
            </section>

            {!partner && data.canManage ? (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button type="button" disabled={paid} onClick={() => void act("/billing/checkout", "Plan started (demo checkout: nothing charged).")}>
                  {paid ? "Plan active" : data.trial?.active ? (data.provider === "stripe_live" ? "Start plan (Stripe checkout, keeps your free days)" : data.provider === "stripe_test" ? "Start plan now (Stripe test checkout)" : "Start plan now, skip the rest of the trial (demo)") : data.provider === "stripe_live" ? "Start plan (Stripe checkout)" : data.provider === "stripe_test" ? "Start plan (Stripe test checkout)" : "Start plan (demo checkout)"}
                </Button>
                {data.provider === "stripe_test" || data.provider === "stripe_live" ? <Button type="button" variant="outline" onClick={() => void act("/billing/portal", "")}>Manage card and invoices</Button> : null}
                {data.provider === "mock" && !data.trial ? <Button type="button" variant="ghost" size="sm" disabled={!sub || sub.status === "canceled"} onClick={() => { if (window.confirm("Cancel the plan? The company becomes read-only for everyone until the plan is restarted.")) void act("/billing/cancel", "Plan canceled. The company is read-only until the plan is restarted."); }}>Cancel plan</Button> : null}
                {DEMO_MODE && data.provider === "mock" ? <Button type="button" variant="outline" size="sm" disabled={!sub} onClick={() => { if (window.confirm("Simulate a failed card past the grace period? The company becomes read-only until the plan is restarted.")) void act("/billing/simulate-failed-payment", "Demo: simulated a failed card past the grace period."); }}>Demo: simulate failed payment</Button> : null}
              </div>
            ) : null}
            {!data.canManage ? <p className="mt-3 text-[11px] text-muted">Only an owner can change the plan.</p> : null}
            {partner ? null : <p className="mt-2 text-[11px] text-muted">If a payment fails, the company has {data.graceDays} days before it turns read-only. Read-only keeps every record visible and customer pay links working; it blocks adding and changing records until billing is fixed.</p>}

            <section className="mt-4 rounded-lg border border-line bg-white p-4">
              <h2 className="text-sm font-semibold">{data.plans[0]?.name}</h2>
              <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[12px]">{data.plans[0]?.features.map((feature) => <li key={feature}>{feature}</li>)}</ul>
            </section>

            <h2 className="mt-5 text-sm font-medium">Billing history</h2>
            <ul className="mt-1 text-[12px]">
              {data.events.map((event) => <li key={event.id} className="border-b border-line py-1">{new Date(event.at).toLocaleString()} · {event.kind.replace(/_/g, " ")} · {event.detail}</li>)}
              {data.events.length === 0 ? <li className="text-muted">Nothing yet.</li> : null}
            </ul>
          </>
        ) : null}
        {message ? <p className="mt-3 text-xs" data-testid="billing-message">{message}</p> : null}
      </div>
    </div>
  );
}
