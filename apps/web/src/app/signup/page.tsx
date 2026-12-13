"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { TRADE_PRESETS, US_TIME_ZONES } from "@serviceprolink/shared";
import { API_URL, DEMO_MODE, DEMO_WEB_URL, SIGNUP_CLOSED_TEXT, SUPPORT_EMAIL, SUPPORT_PHONE, SUPPORT_PHONE_TEL } from "@/lib/api";

type Plan = { key: string; name: string; monthlyCents: number | null; placeholder: string; features: string[] };


export default function SignupPage() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [trialDays, setTrialDays] = useState(30);
  const [cardRequired, setCardRequired] = useState(false);
  const [form, setForm] = useState({ companyName: "", ownerName: "", email: "", password: "", phone: "", city: "", state: "", postalCode: "", timezone: "America/Chicago", trade: "concrete_coatings", plan: "standard", acceptTerms: false });
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState<boolean | null>(null);
  // Start on the browser's own zone when it's one of the US zones; the owner can change it here or later in Settings.
  useEffect(() => {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time default from the browser after hydration
    if (US_TIME_ZONES.some((zone) => zone.id === local)) setForm((previous) => ({ ...previous, timezone: local }));
  }, []);
  useEffect(() => {
    fetch(`${API_URL}/public/plans`)
      .then((response) => response.json())
      .then((data: { plans: Plan[]; trialDays: number; cardRequired?: boolean; signupOpen?: boolean }) => {
        setOpen(data.signupOpen !== false);
        setPlans(data.plans);
        setTrialDays(data.trialDays);
        setCardRequired(Boolean(data.cardRequired));
      })
      .catch(() => { setPlans([]); setOpen(DEMO_MODE); });
  }, []);
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      const response = await fetch(`${API_URL}/public/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(form) });
      const data = (await response.json()) as { token?: string; error?: { message?: string } };
      if (!response.ok || !data.token) throw new Error(data.error?.message || "Signup failed.");
      localStorage.setItem("spl.token", data.token);
      window.location.href = cardRequired ? "/settings/billing?welcome=1" : "/onboarding";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Signup failed.");
      setPending(false);
    }
  }

  if (open === null) return <div className="min-h-screen bg-paper" />;
  if (!open) {
    return (
      <div className="min-h-screen bg-paper px-4 py-10">
        <div className="mx-auto max-w-xl rounded-lg border border-line bg-white p-6" data-testid="signup-closed">
          <p className="display text-3xl text-accent">ServiceProLink</p>
          <h1 className="display mt-2 text-3xl">Thanks for your interest</h1>
          <p className="mt-3 text-sm">{SIGNUP_CLOSED_TEXT} <a className="font-semibold text-accent" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> or call <a className="font-semibold text-accent" href={`tel:${SUPPORT_PHONE_TEL}`}>{SUPPORT_PHONE}</a> and we&apos;ll set up your company. You can <a className="font-semibold text-accent" href={DEMO_MODE ? DEMO_WEB_URL : "/demo"}>try the demo</a> in the meantime.</p>
          <p className="mt-3 text-sm text-muted">Already have an account? <a className="font-semibold text-accent" href="/login">Sign in</a></p>
          <p className="mt-6 text-[11px] text-muted"><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-paper px-4 py-10">
      <div className="mx-auto max-w-4xl">
        <p className="display text-3xl text-accent">ServiceProLink</p>
        <h1 className="display mt-2 text-4xl">Start your company</h1>
        <p className="mt-2 text-sm text-muted">
          Your first month is free ({trialDays} days once texting is turned on for your account), and we&apos;ll help you set up your price book and crew so you&apos;re using it in week one.{" "}
          {cardRequired ? "Next you'll add a card. You won't be charged until the day after your free month ends, and you can cancel any time before then." : "No card needed to start. Billing starts the day after your free month ends unless you cancel."}{" "}
          Your company gets its own data, its own GoHighLevel connection and its own phone number.
        </p>
        {DEMO_MODE ? <p className="mt-2 rounded-md border border-accent bg-white px-3 py-2 text-xs">Demo: use made-up details only. Billing here is a mock: no card, no charge, no Stripe account. Sample companies reset when the demo restarts.</p> : null}
        <form onSubmit={submit} className="mt-6 grid gap-6 lg:grid-cols-[1fr_320px]">
          <section className="space-y-3 rounded-lg border border-line bg-white p-5">
            <h2 className="text-sm font-semibold">Company</h2>
            <div><Label htmlFor="companyName">Company name</Label><Input id="companyName" value={form.companyName} onChange={set("companyName")} required /></div>
            <div>
              <Label htmlFor="trade">Your trade</Label>
              <select id="trade" data-testid="signup-trade" className="h-10 w-full rounded-md border border-line bg-panel px-2 text-sm" value={form.trade} onChange={set("trade")}>{TRADE_PRESETS.map((preset) => <option key={preset.key} value={preset.key}>{preset.label}</option>)}</select>
              <p className="mt-1 text-[11px] text-muted">Sets your starter job checklist, estimate job types and report service types. You can change all of them later in Settings.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Label htmlFor="phone">Business phone</Label><Input id="phone" value={form.phone} onChange={set("phone")} placeholder="(850) 555-0100" /></div>
              <div>
                <Label htmlFor="timezone">Time zone</Label>
                <select id="timezone" className="h-10 w-full rounded-md border border-line bg-panel px-2 text-sm" value={form.timezone} onChange={set("timezone")}>{US_TIME_ZONES.map((zone) => <option key={zone.id} value={zone.id}>{zone.label}</option>)}</select>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-[1fr_80px_110px]">
              <div><Label htmlFor="city">City</Label><Input id="city" value={form.city} onChange={set("city")} /></div>
              <div><Label htmlFor="state">State</Label><Input id="state" value={form.state} onChange={set("state")} maxLength={2} /></div>
              <div><Label htmlFor="postalCode">ZIP</Label><Input id="postalCode" value={form.postalCode} onChange={set("postalCode")} /></div>
            </div>
            <h2 className="pt-2 text-sm font-semibold">Owner account</h2>
            <div><Label htmlFor="ownerName">Your name</Label><Input id="ownerName" value={form.ownerName} onChange={set("ownerName")} required /></div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Label htmlFor="email">Email</Label><Input id="email" type="email" value={form.email} onChange={set("email")} required /></div>
              <div><Label htmlFor="password">Password (10+ characters)</Label><Input id="password" type="password" autoComplete="new-password" value={form.password} onChange={set("password")} required /></div>
            </div>
            <label className="flex items-start gap-2 pt-2 text-xs">
              <input type="checkbox" checked={form.acceptTerms} onChange={(event) => setForm({ ...form, acceptTerms: event.target.checked })} />
              <span>I agree to the ServiceProLink <a className="text-accent" href="/terms" target="_blank">terms</a> and <a className="text-accent" href="/privacy" target="_blank">privacy policy</a>.</span>
            </label>
            {error ? <p className="text-sm text-attention">{error}</p> : null}
            <Button type="submit" size="lg" disabled={pending}>{pending ? "Creating your company…" : "Create company"}</Button>
            <p className="text-xs text-muted">Already have an account? <a className="text-accent" href="/login?manual=1">Sign in</a></p>
          </section>
          <aside className="space-y-3">
            {plans.map((plan) => (
              <label key={plan.key} className={`block cursor-pointer rounded-lg border bg-white p-4 ${form.plan === plan.key ? "border-accent ring-1 ring-accent" : "border-line"}`}>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold">{plan.name}</span>
                  <input type="radio" name="plan" checked={form.plan === plan.key} onChange={() => setForm({ ...form, plan: plan.key })} />
                </div>
                <p className="mt-1 text-xs text-muted">{plan.monthlyCents == null ? plan.placeholder : `$${(plan.monthlyCents / 100).toFixed(0)}/month for up to 5 users, then $20/month per extra user, after your free month`}</p>
                <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[11px]">{plan.features.map((feature) => <li key={feature}>{feature}</li>)}</ul>
              </label>
            ))}
          </aside>
        </form>
      </div>
    </div>
  );
}
