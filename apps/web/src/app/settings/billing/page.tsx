"use client";

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { Button } from "@/components/ui/button";
import { DEMO_MODE, api, type Access } from "@/lib/api";

type Plan = { key: string; name: string; monthlyCents: number | null; placeholder: string; seatsIncluded: number; features: string[] };
type Billing = {
  providerNote: string;
  plans: Plan[];
  subscription: { plan: string; planName: string; status: string; trialEndsAt: string | null; currentPeriodEnd: string | null; priceLabel: string } | null;
  seats: number;
  seatsIncluded: number | null;
  access: Access;
  canManage: boolean;
  events: { id: string; kind: string; detail: string | null; at: string }[];
  graceDays: number;
};

const STATUS: Record<string, string> = { trialing: "Free trial", active: "Active", past_due: "Payment past due", canceled: "Canceled" };

export default function BillingPage() {
  const [data, setData] = useState<Billing | null>(null);
  const [message, setMessage] = useState("");
  function load() {
    api<Billing>("/billing").then(setData).catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't load billing."));
  }
  useEffect(load, []);
  async function act(path: string, body?: unknown, done?: string) {
    setMessage("");
    try {
      setData(await api<Billing>(path, { method: "POST", body: body ? JSON.stringify(body) : undefined }));
      setMessage(done ?? "Saved.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
    }
  }
  const sub = data?.subscription;
  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="max-w-4xl">
        <h1 className="text-2xl font-medium">ServiceProLink plan</h1>
        <p className="text-xs text-muted">{data?.providerNote}</p>
        {data ? (
          <>
            <section className="mt-3 rounded-lg border border-line bg-white p-4" data-testid="billing-current">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold">{sub ? `${sub.planName} · ${STATUS[sub.status] ?? sub.status}` : "No plan (legacy install)"}</p>
                  <p className="text-[12px] text-muted">
                    {sub?.status === "trialing" && sub.trialEndsAt ? `Trial ends ${new Date(sub.trialEndsAt).toLocaleDateString()}. ` : ""}
                    {sub?.status === "active" && sub.currentPeriodEnd ? `Renews ${new Date(sub.currentPeriodEnd).toLocaleDateString()}. ` : ""}
                    {sub?.priceLabel} · {data.seats} active user{data.seats === 1 ? "" : "s"}{data.seatsIncluded && data.seatsIncluded < 999 ? ` of ${data.seatsIncluded} included` : ""}
                  </p>
                </div>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${data.access.mode === "full" ? "bg-[#e8f3ec] text-[#2f6f4e]" : "bg-[#fdecee] text-attention"}`}>{data.access.mode === "full" ? "Full access" : "Read-only"}</span>
              </div>
              {data.access.reason ? <p className="mt-2 text-[12px] text-attention">{data.access.reason}</p> : null}
              <p className="mt-2 text-[11px] text-muted">If a payment fails, the company has {data.graceDays} days before it turns read-only. Read-only keeps every record visible and keeps customer pay links working; it blocks adding and changing records until billing is fixed.</p>
            </section>
            <div className="mt-4 grid gap-3 md:grid-cols-2">
              {data.plans.map((plan) => (
                <section key={plan.key} className={`rounded-lg border bg-white p-4 ${sub?.plan === plan.key ? "border-accent" : "border-line"}`}>
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold">{plan.name}</h2>
                    <span className="rounded-full bg-[#fff4d6] px-2 py-0.5 text-[10px] font-semibold">{plan.monthlyCents == null ? "Price TBD (placeholder)" : `$${(plan.monthlyCents / 100).toFixed(0)}/mo`}</span>
                  </div>
                  <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[12px]">{plan.features.map((feature) => <li key={feature}>{feature}</li>)}</ul>
                  <Button className="mt-3" size="sm" type="button" disabled={!data.canManage || (sub?.plan === plan.key && sub.status === "active")} onClick={() => void act("/billing/subscribe", { plan: plan.key }, `Subscribed to ${plan.name} (mock checkout, nothing charged).`)}>
                    {sub?.plan === plan.key && sub.status === "active" ? "Current plan" : `Choose ${plan.name}`}
                  </Button>
                </section>
              ))}
            </div>
            {data.canManage ? (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button type="button" variant="ghost" size="sm" disabled={!sub || sub.status === "canceled" || sub.plan === "partner"} onClick={() => void act("/billing/cancel", undefined, "Plan canceled. The company is read-only until a plan is chosen.")}>Cancel plan</Button>
                {DEMO_MODE ? <Button type="button" variant="outline" size="sm" disabled={!sub || sub.plan === "partner"} onClick={() => void act("/billing/simulate-failed-payment", undefined, "Demo: simulated a failed card past the grace period.")}>Demo: simulate failed payment</Button> : null}
              </div>
            ) : <p className="mt-3 text-[11px] text-muted">Only an owner can change the plan.</p>}
            <h2 className="mt-5 text-sm font-medium">Billing history</h2>
            <ul className="mt-1 text-[12px]">
              {data.events.map((event) => <li key={event.id} className="border-b border-line py-1">{new Date(event.at).toLocaleString()} · {event.kind.replace("_", " ")} · {event.detail}</li>)}
              {data.events.length === 0 ? <li className="text-muted">Nothing yet.</li> : null}
            </ul>
          </>
        ) : null}
        {message ? <p className="mt-3 text-xs" data-testid="billing-message">{message}</p> : null}
      </div>
    </div>
  );
}
