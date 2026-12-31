"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { API_URL } from "@/lib/api";

type Branding = { displayName: string; agentName: string; brandColor: string; headline: string; contactPhone: string; contactEmail: string };
type Installation = { key: string; label: string };
type TimelineStep = { key: string; label: string; date: string | null; detail: string; passed: boolean };
type Plan = {
  today: string;
  moveDate: string;
  daysUntilMove: number;
  housingStatus: "own" | "rent";
  intent: string;
  timeline: TimelineStep[];
  timelineUsesEnteredWindows: boolean;
  warnings: string[];
  sell: null | { estimatedPrice: number; estimatedNet: number | null; netUnavailableReason: string | null; lines: { label: string; amount: number; kind: string }[]; notIncluded: string[]; label: string };
  rent: null | { estimatedMonthlyRent: number; managementFee: number | null; monthlyOwnershipCost: number | null; estimatedMonthlyCashFlow: number | null; estimatedTwelveMonthCashFlow: number | null; notIncluded: string[]; label: string };
  notes: { key: string; title: string; body: string; sourceUrl?: string }[];
  checklists: { title: string; items: string[] }[];
  sources: { label: string; url: string; note: string }[];
  disclaimers: string[];
};

/** Picks dark text on light brand colors so button labels stay readable. */
function textOn(hex: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#ffffff";
  const n = parseInt(m[1], 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.7 ? "#121417" : "#ffffff";
}

const field = "mt-1 h-11 w-full rounded-lg border border-line bg-white px-3 text-[15px]";
const money = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const showDate = (value: string | null) => (value ? new Date(`${value}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }) : "Date set with your agent");

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!response.ok) throw new Error(data?.error?.message || "Something went wrong.");
  return data as T;
}

export default function MilitaryMovePublicPage() {
  const params = useParams<{ code: string }>();
  const code = params.code;
  const base = `/dealsteward/military-move/public/${encodeURIComponent(code)}`;
  const [branding, setBranding] = useState<Branding | null>(null);
  const [installations, setInstallations] = useState<Installation[]>([]);
  const [consentText, setConsentText] = useState("");
  const [loadError, setLoadError] = useState("");
  const [step, setStep] = useState<"questions" | "result" | "sent">("questions");

  const [propertyAddress, setPropertyAddress] = useState("");
  const [moveDate, setMoveDate] = useState("");
  const [ordersDate, setOrdersDate] = useState("");
  const [installation, setInstallation] = useState("");
  const [housingStatus, setHousingStatus] = useState<"own" | "rent">("own");
  const [intent, setIntent] = useState("unsure");
  const [loanType, setLoanType] = useState("unsure");
  const [propertyState, setPropertyState] = useState("");
  const [miamiDade, setMiamiDade] = useState(false);
  const [commissionPercent, setCommissionPercent] = useState("");
  const [estimatedPrice, setEstimatedPrice] = useState("");
  const [mortgagePayoff, setMortgagePayoff] = useState("");
  const [sellingCosts, setSellingCosts] = useState("");
  const [estimatedMonthlyRent, setEstimatedMonthlyRent] = useState("");
  const [monthlyOwnershipCost, setMonthlyOwnershipCost] = useState("");
  const [managementFeePercent, setManagementFeePercent] = useState("");
  const [prepDays, setPrepDays] = useState("");
  const [marketDays, setMarketDays] = useState("");
  const [closingDays, setClosingDays] = useState("");
  const [daysBeforeMoveToClose, setDaysBeforeMoveToClose] = useState("");

  const [plan, setPlan] = useState<Plan | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [smsConsent, setSmsConsent] = useState(false);
  const [website, setWebsite] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentToAgent, setSentToAgent] = useState(false);

  useEffect(() => {
    call<{ branding: Branding; installations: Installation[]; smsConsentText: string }>(base)
      .then((data) => {
        setBranding(data.branding);
        setInstallations(data.installations);
        setConsentText(data.smsConsentText);
      })
      .catch((err: Error) => setLoadError(err.message));
  }, [base]);

  const accent = branding?.brandColor || "#0f6e62";
  const owns = housingStatus === "own";

  function payload() {
    return {
      propertyAddress, moveDate, ordersDate, installation, housingStatus, intent, loanType,
      estimatedPrice, mortgagePayoff, sellingCosts, commissionPercent, propertyState, miamiDade: propertyState === "FL" && miamiDade,
      estimatedMonthlyRent, monthlyOwnershipCost, managementFeePercent,
      prepDays, marketDays, closingDays, daysBeforeMoveToClose,
    };
  }

  async function seePlan(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await call<{ plan: Plan }>(`${base}/preview`, payload());
      setPlan(data.plan);
      setStep("result");
      window.scrollTo({ top: 0 });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (!email.trim() && !phone.trim()) {
      setError("Add an email or phone number so your agent can reach you.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const data = await call<{ sentToAgent: boolean; plan: Plan }>(`${base}/submit`, { ...payload(), name, email, phone, smsConsent, website });
      setPlan(data.plan);
      setSentToAgent(data.sentToAgent);
      setStep("sent");
      window.scrollTo({ top: 0 });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-center" data-testid="military-move-unavailable">
        <h1 className="text-xl font-semibold">This planner link is not available</h1>
        <p className="mt-2 text-sm text-muted">{loadError}</p>
      </main>
    );
  }
  if (!branding) return <main className="mx-auto max-w-xl px-4 py-16 text-center text-sm text-muted">Loading…</main>;

  return (
    <main className="min-h-screen bg-paper pb-16" data-testid="military-move-public">
      <header className="px-4 py-6" style={{ backgroundColor: accent, color: textOn(accent) }}>
        <div className="mx-auto max-w-2xl">
          <p className="text-sm font-semibold opacity-90">{branding.displayName}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-[-0.02em]">Military &amp; Relocation Move Planner</h1>
          <p className="mt-2 text-[15px] opacity-95">{branding.headline}</p>
        </div>
      </header>

      <div className="mx-auto mt-6 grid max-w-2xl gap-4 px-4">
        {step === "questions" ? (
          <form className="grid gap-4 rounded-xl border border-line bg-panel p-4" onSubmit={seePlan} data-testid="military-move-form">
            <label className="block text-sm font-medium">Current home address
              <input className={field} value={propertyAddress} onChange={(e) => setPropertyAddress(e.target.value)} required autoComplete="street-address" />
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm font-medium">Move or report date
                <input className={field} type="date" value={moveDate} onChange={(e) => setMoveDate(e.target.value)} required />
              </label>
              <label className="block text-sm font-medium">Date orders received (optional)
                <input className={field} type="date" value={ordersDate} onChange={(e) => setOrdersDate(e.target.value)} />
              </label>
            </div>
            <label className="block text-sm font-medium">Current installation (optional)
              <select className={field} value={installation} onChange={(e) => setInstallation(e.target.value)}>
                <option value="">Prefer not to say</option>
                {installations.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
              </select>
            </label>
            <fieldset>
              <legend className="text-sm font-medium">Do you own or rent your current home?</legend>
              <div className="mt-2 flex gap-2">
                {([["own", "Own"], ["rent", "Rent"]] as const).map(([key, label]) => (
                  <button key={key} type="button" onClick={() => setHousingStatus(key)} aria-pressed={housingStatus === key}
                    className={`rounded-full border px-4 py-2 text-sm ${housingStatus === key ? "border-transparent text-white" : "border-line bg-white"}`}
                    style={housingStatus === key ? { backgroundColor: accent, color: textOn(accent) } : undefined}>{label}</button>
                ))}
              </div>
            </fieldset>
            {owns ? (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block text-sm font-medium">What are you considering?
                    <select className={field} value={intent} onChange={(e) => setIntent(e.target.value)}>
                      <option value="unsure">Not sure yet</option>
                      <option value="sell">Selling</option>
                      <option value="rent_out">Renting it out</option>
                    </select>
                  </label>
                  <label className="block text-sm font-medium">Mortgage type
                    <select className={field} value={loanType} onChange={(e) => setLoanType(e.target.value)}>
                      <option value="unsure">Not sure</option>
                      <option value="va">VA loan</option>
                      <option value="other">Other loan</option>
                      <option value="none">No mortgage</option>
                    </select>
                  </label>
                </div>
                <details className="rounded-lg border border-line p-3">
                  <summary className="cursor-pointer text-sm font-medium">Add estimates to compare selling and renting (optional)</summary>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm">Where is the home?
                      <select className={field} value={propertyState} onChange={(e) => setPropertyState(e.target.value)}>
                        <option value="">Prefer not to say</option>
                        <option value="FL">Florida</option>
                        <option value="other">Another state</option>
                      </select>
                    </label>
                    {propertyState === "FL" ? (
                      <label className="flex items-center gap-2 self-end pb-3 text-sm"><input type="checkbox" checked={miamiDade} onChange={(e) => setMiamiDade(e.target.checked)} /> In Miami-Dade County</label>
                    ) : <span />}
                    <label className="block text-sm">Estimated sale price<input className={field} inputMode="decimal" value={estimatedPrice} onChange={(e) => setEstimatedPrice(e.target.value)} /></label>
                    <label className="block text-sm">Mortgage payoff<input className={field} inputMode="decimal" value={mortgagePayoff} onChange={(e) => setMortgagePayoff(e.target.value)} /></label>
                    <label className="block text-sm">Total real estate commission (%)<input className={field} inputMode="decimal" value={commissionPercent} onChange={(e) => setCommissionPercent(e.target.value)} /></label>
                    <label className="block text-sm">Other selling costs<input className={field} inputMode="decimal" value={sellingCosts} onChange={(e) => setSellingCosts(e.target.value)} /></label>
                    <label className="block text-sm">Estimated monthly rent<input className={field} inputMode="decimal" value={estimatedMonthlyRent} onChange={(e) => setEstimatedMonthlyRent(e.target.value)} /></label>
                    <label className="block text-sm">Monthly ownership costs (mortgage, taxes, insurance, HOA)<input className={field} inputMode="decimal" value={monthlyOwnershipCost} onChange={(e) => setMonthlyOwnershipCost(e.target.value)} /></label>
                    <label className="block text-sm">Property management fee (%)<input className={field} inputMode="decimal" value={managementFeePercent} onChange={(e) => setManagementFeePercent(e.target.value)} /></label>
                  </div>
                </details>
                {intent !== "rent_out" ? (
                  <details className="rounded-lg border border-line p-3">
                    <summary className="cursor-pointer text-sm font-medium">Add your own planning windows for a dated timeline (optional)</summary>
                    <p className="mt-2 text-xs text-muted">Enter the days you want to allow. Your agent can help with local timing. Leave blank to see the steps without dates.</p>
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <label className="block text-sm">Days for listing prep<input className={field} inputMode="numeric" value={prepDays} onChange={(e) => setPrepDays(e.target.value)} /></label>
                      <label className="block text-sm">Expected days on market<input className={field} inputMode="numeric" value={marketDays} onChange={(e) => setMarketDays(e.target.value)} /></label>
                      <label className="block text-sm">Days from contract to closing<input className={field} inputMode="numeric" value={closingDays} onChange={(e) => setClosingDays(e.target.value)} /></label>
                      <label className="block text-sm">Days between closing and moving<input className={field} inputMode="numeric" value={daysBeforeMoveToClose} onChange={(e) => setDaysBeforeMoveToClose(e.target.value)} /></label>
                    </div>
                  </details>
                ) : null}
              </>
            ) : null}
            {error ? <p className="text-sm text-coral" role="alert">{error}</p> : null}
            <button className="h-11 rounded-full px-5 font-semibold disabled:opacity-60" style={{ backgroundColor: accent, color: textOn(accent) }} disabled={busy} type="submit">
              {busy ? "Building your plan…" : "See my move plan"}
            </button>
            <p className="text-xs text-muted">You can see your plan without giving your name, phone or email.</p>
          </form>
        ) : null}

        {plan && step !== "questions" ? (
          <section className="grid gap-4" data-testid="military-move-plan">
            {step === "sent" ? (
              <p className="rounded-xl border border-line bg-sand p-4 text-sm" data-testid="military-move-thanks">
                Thanks. Your plan was sent to your agent for review.
              </p>
            ) : null}
            <div className="rounded-xl border border-line bg-panel p-4">
              <p className="text-xs uppercase tracking-[0.16em] text-brass">Your move plan</p>
              <h2 className="mt-1 text-xl">{plan.daysUntilMove >= 0 ? `${plan.daysUntilMove} days until your move` : "Your move date has passed"}</h2>
              <p className="text-sm text-muted">Move / report date: {showDate(plan.moveDate)}</p>
              {plan.warnings.map((warning) => <p key={warning} className="mt-2 rounded-lg bg-sand px-3 py-2 text-sm" data-testid="military-move-warning">{warning}</p>)}
              <ol className="mt-4 grid gap-3">
                {plan.timeline.map((item) => (
                  <li key={item.key} className="flex gap-3">
                    <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: item.passed ? "#b42318" : accent }} />
                    <div>
                      <p className="font-medium">{item.label}</p>
                      <p className={`text-sm ${item.passed ? "text-coral" : "text-muted"}`}>{item.key === "today" ? showDate(item.date) : showDate(item.date)}{item.passed ? " · before today" : ""}</p>
                      {item.detail ? <p className="text-sm text-muted">{item.detail}</p> : null}
                    </div>
                  </li>
                ))}
              </ol>
              {plan.housingStatus === "own" && plan.intent !== "rent_out" && !plan.timelineUsesEnteredWindows ? (
                <p className="mt-3 text-xs text-muted">Add your own planning windows to put dates on each step.</p>
              ) : null}
            </div>

            {plan.sell || plan.rent ? (
              <div className="grid gap-4 sm:grid-cols-2" data-testid="military-move-compare">
                {plan.sell ? (
                  <div className="rounded-xl border border-line bg-panel p-4">
                    <h3 className="font-semibold">If you sell</h3>
                    <ul className="mt-2 grid gap-1 text-sm">
                      {plan.sell.lines.map((line) => <li key={line.label} className="flex justify-between gap-2"><span>{line.label}</span><span>{line.kind === "debit" ? "−" : ""}{money(line.amount)}</span></li>)}
                    </ul>
                    {plan.sell.estimatedNet !== null ? (
                      <p className="mt-2 flex justify-between border-t border-line pt-2 font-semibold"><span>Estimated net proceeds</span><span>{money(plan.sell.estimatedNet)}</span></p>
                    ) : (
                      <p className="mt-2 border-t border-line pt-2 text-sm">{plan.sell.netUnavailableReason}</p>
                    )}
                    <p className="mt-1 text-xs text-muted">{plan.sell.label}. Not included: {plan.sell.notIncluded.join(", ")}.</p>
                  </div>
                ) : null}
                {plan.rent ? (
                  <div className="rounded-xl border border-line bg-panel p-4">
                    <h3 className="font-semibold">If you rent it out</h3>
                    <ul className="mt-2 grid gap-1 text-sm">
                      <li className="flex justify-between gap-2"><span>Estimated monthly rent</span><span>{money(plan.rent.estimatedMonthlyRent)}</span></li>
                      {plan.rent.managementFee !== null ? <li className="flex justify-between gap-2"><span>Management fee</span><span>−{money(plan.rent.managementFee)}</span></li> : null}
                      {plan.rent.monthlyOwnershipCost !== null ? <li className="flex justify-between gap-2"><span>Monthly ownership costs</span><span>−{money(plan.rent.monthlyOwnershipCost)}</span></li> : null}
                    </ul>
                    {plan.rent.estimatedMonthlyCashFlow !== null ? (
                      <>
                        <p className="mt-2 flex justify-between border-t border-line pt-2 font-semibold"><span>Estimated monthly cash flow</span><span>{money(plan.rent.estimatedMonthlyCashFlow)}</span></p>
                        <p className="text-sm text-muted">About {money(plan.rent.estimatedTwelveMonthCashFlow ?? 0)} over 12 months (estimate)</p>
                      </>
                    ) : null}
                    <p className="mt-1 text-xs text-muted">{plan.rent.label}. Not included: {plan.rent.notIncluded.join(", ")}.</p>
                  </div>
                ) : null}
              </div>
            ) : null}

            {plan.notes.map((note) => (
              <div key={note.key} className="rounded-xl border border-line bg-panel p-4">
                <h3 className="font-semibold">{note.title}</h3>
                <p className="mt-1 text-sm">{note.body}</p>
                {note.sourceUrl ? <a className="mt-1 inline-block text-xs underline" href={note.sourceUrl} target="_blank" rel="noreferrer">Source</a> : null}
              </div>
            ))}

            {plan.checklists.map((list) => (
              <div key={list.title} className="rounded-xl border border-line bg-panel p-4">
                <h3 className="font-semibold">{list.title}</h3>
                <ul className="mt-2 grid gap-1 text-sm">{list.items.map((item) => <li key={item}>☐ {item}</li>)}</ul>
              </div>
            ))}

            {step === "result" ? (
              <form className="grid gap-3 rounded-xl border border-line bg-panel p-4" onSubmit={send} data-testid="military-move-contact">
                <h3 className="font-semibold">Want {branding.agentName || "your agent"} to review your plan?</h3>
                <p className="text-sm text-muted">Optional. If you send it, {branding.displayName} receives your answers and contact details. Your plan is shown here either way.</p>
                <input className={field} placeholder="Name" aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
                <input className={field} placeholder="Email" aria-label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
                <input className={field} placeholder="Phone" aria-label="Phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />
                <input className="hidden" tabIndex={-1} autoComplete="off" aria-hidden="true" value={website} onChange={(e) => setWebsite(e.target.value)} name="website" />
                <label className="flex items-start gap-2 text-xs text-muted">
                  <input type="checkbox" className="mt-0.5" checked={smsConsent} onChange={(e) => setSmsConsent(e.target.checked)} data-testid="military-move-consent" />
                  <span>{consentText} See <a className="underline" href="/sms-terms" target="_blank" rel="noreferrer">SMS terms</a> and <a className="underline" href="/privacy" target="_blank" rel="noreferrer">privacy</a>.</span>
                </label>
                {error ? <p className="text-sm text-coral" role="alert">{error}</p> : null}
                <div className="flex flex-wrap gap-2">
                  <button className="h-11 rounded-full px-5 font-semibold disabled:opacity-60" style={{ backgroundColor: accent, color: textOn(accent) }} disabled={busy} type="submit">{busy ? "Sending…" : "Send my plan to my agent"}</button>
                  <button className="h-11 rounded-full border border-line px-5 text-sm" type="button" onClick={() => { setStep("questions"); setError(""); }}>Change my answers</button>
                </div>
              </form>
            ) : null}

            <div className="rounded-xl border border-line bg-panel p-4 text-xs text-muted">
              {plan.sources.length ? (
                <p className="mb-2">Sources: {plan.sources.map((source, index) => <span key={source.url}>{index ? " · " : ""}<a className="underline" href={source.url} target="_blank" rel="noreferrer">{source.label}</a></span>)}</p>
              ) : null}
              {plan.disclaimers.map((line) => <p key={line} className="mt-1">{line}</p>)}
              {branding.contactPhone || branding.contactEmail ? <p className="mt-2">Questions? {branding.agentName} {branding.contactPhone} {branding.contactEmail}</p> : null}
            </div>
          </section>
        ) : null}
      </div>
    </main>
  );
}
