"use client";

import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { API_URL } from "@/lib/api";

type Branding = { displayName: string; brokerageName: string; demo: boolean; agentName: string; brandColor: string; headline: string; contactPhone: string; contactEmail: string };
type ChecklistItem = { key: string; title: string; detail: string; severity: "high" | "medium" | "low" };
type NetLine = { label: string; amount: number; kind: "credit" | "debit" };
type Result = {
  score: number;
  level: string;
  levelLabel: string;
  checklist: ChecklistItem[];
  positives: string[];
  netSheet: { lines: NetLine[]; estimatedNet: number } | null;
  netSheetNotes: string[];
  disclaimers: string[];
};

const field = "mt-1 h-11 w-full rounded-lg border border-line bg-white px-3 text-[15px]";
const money = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

const QUESTIONS: { key: string; label: string; options: [string, string][]; condoOnly?: boolean; condoTallOnly?: boolean }[] = [
  { key: "floodZone", label: "Do you know your flood zone?", options: [["unknown", "Not sure"], ["x", "Zone X (lower risk)"], ["a_ae", "Zone A or AE"], ["v_ve", "Zone V or VE (coastal)"]] },
  { key: "floodInsurance", label: "Do you carry flood insurance?", options: [["unknown", "Not sure"], ["yes", "Yes"], ["no", "No"]] },
  { key: "floodHistory", label: "Has the home had flood damage, a flood claim, or flood assistance while you owned it?", options: [["unknown", "Not sure"], ["no", "No"], ["yes", "Yes"]] },
  { key: "roofAge", label: "How old is the roof?", options: [["unknown", "Not sure"], ["under_10", "Under 10 years"], ["10_to_14", "10 to 14 years"], ["15_plus", "15 years or older"]] },
  { key: "roofPermit", label: "Was roof or major renovation work permitted?", options: [["unknown", "Not sure"], ["yes", "Yes"], ["no", "No"], ["not_applicable", "No work done"]] },
  { key: "windMitigation", label: "Do you have a wind mitigation report?", options: [["unknown", "Not sure"], ["yes", "Yes"], ["no", "No"]] },
  { key: "fourPoint", label: "Do you have a 4-point inspection report?", options: [["unknown", "Not sure"], ["yes", "Yes"], ["no", "No"]] },
  { key: "openClaims", label: "Any open insurance claims, including storm claims?", options: [["unknown", "Not sure"], ["no", "No"], ["yes", "Yes"]] },
  { key: "condoStories", label: "How many stories is the condo building?", options: [["unknown", "Not sure"], ["under_3", "Fewer than 3"], ["3_plus", "3 or more"]], condoOnly: true },
  { key: "milestoneSummary", label: "Do you have the milestone inspection summary?", options: [["unknown", "Not sure"], ["yes", "Yes"], ["no", "No"], ["not_required", "Not required for this building"]], condoOnly: true },
  { key: "sirs", label: "Do you have the structural integrity reserve study (SIRS)?", options: [["unknown", "Not sure"], ["yes", "Yes"], ["no", "No"], ["not_required", "Not required for this building"]], condoOnly: true },
  { key: "specialAssessment", label: "Any condo special assessments?", options: [["unknown", "Not sure"], ["none", "None"], ["pending", "Pending"], ["levied", "Levied"]], condoOnly: true },
  { key: "hoa", label: "Is the home in an HOA?", options: [["unknown", "Not sure"], ["yes", "Yes"], ["no", "No"]] },
  { key: "homestead", label: "Do you have a homestead exemption on this home?", options: [["unknown", "Not sure"], ["yes", "Yes"], ["no", "No"]] },
  { key: "timeline", label: "When might you sell?", options: [["unknown", "Not sure"], ["0_3_months", "Within 3 months"], ["3_6_months", "3 to 6 months"], ["6_12_months", "6 to 12 months"], ["just_curious", "Just curious"]] },
];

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

export default function SellerReadinessPublicPage() {
  const params = useParams<{ code: string }>();
  const code = params.code;
  const [branding, setBranding] = useState<Branding | null>(null);
  const [consentText, setConsentText] = useState("");
  const [loadError, setLoadError] = useState("");
  const [step, setStep] = useState<"questions" | "result" | "sent">("questions");
  const [propertyAddress, setPropertyAddress] = useState("");
  const [county, setCounty] = useState("");
  const [propertyType, setPropertyType] = useState("single_family");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [estimatedPrice, setEstimatedPrice] = useState("");
  const [mortgagePayoff, setMortgagePayoff] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [smsConsent, setSmsConsent] = useState(false);
  const [website, setWebsite] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentToAgent, setSentToAgent] = useState(false);

  useEffect(() => {
    call<{ branding: Branding; smsConsentText: string }>(`/dealsteward/seller-readiness/public/${encodeURIComponent(code)}`)
      .then((data) => {
        setBranding(data.branding);
        setConsentText(data.smsConsentText);
      })
      .catch((err: Error) => setLoadError(err.message));
  }, [code]);

  const accent = branding?.brandColor || "#0f6e62";
  const visibleQuestions = useMemo(() => QUESTIONS.filter((q) => !q.condoOnly || propertyType === "condo"), [propertyType]);

  function payload() {
    return { ...answers, propertyAddress, county, propertyType, estimatedPrice, mortgagePayoff };
  }

  async function seeResult(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await call<{ result: Result }>(`/dealsteward/seller-readiness/public/${encodeURIComponent(code)}/preview`, payload());
      setResult(data.result);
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
    setBusy(true);
    setError("");
    try {
      const data = await call<{ sentToAgent: boolean; result: Result }>(`/dealsteward/seller-readiness/public/${encodeURIComponent(code)}/submit`, {
        ...payload(),
        name,
        email,
        phone,
        smsConsent,
        website,
      });
      setResult(data.result);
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
      <main className="mx-auto max-w-xl px-4 py-16 text-center" data-testid="seller-readiness-unavailable">
        <h1 className="text-xl font-semibold">This report link is not available</h1>
        <p className="mt-2 text-sm text-muted">{loadError}</p>
      </main>
    );
  }
  if (!branding) return <main className="mx-auto max-w-xl px-4 py-16 text-center text-sm text-muted">Loading…</main>;

  return (
    <main className="min-h-screen bg-paper pb-16" data-testid="seller-readiness-public">
      <header className="px-4 py-6 text-white" style={{ backgroundColor: accent }}>
        <div className="mx-auto max-w-2xl">
          <p className="text-sm font-semibold opacity-90">{branding.displayName}</p>
          {branding.displayName !== branding.brokerageName ? <p className="text-xs opacity-80">{branding.brokerageName}</p> : null}
          {branding.demo ? <p className="mt-2 inline-block rounded bg-white/20 px-2 py-0.5 text-xs" data-testid="readiness-demo-note">Demo: please use sample details. Contact details entered here are not saved.</p> : null}
          <h1 className="mt-1 text-2xl font-semibold tracking-[-0.02em]">Florida Seller Readiness Report</h1>
          <p className="mt-2 text-[15px] opacity-95">{branding.headline}</p>
        </div>
      </header>

      <div className="mx-auto max-w-2xl px-4">
        {step === "questions" ? (
          <form onSubmit={seeResult} className="mt-5 space-y-4 rounded-xl border border-line bg-panel p-4" data-testid="readiness-questions">
            <label className="block text-sm font-medium">Property address
              <input className={field} value={propertyAddress} onChange={(e) => setPropertyAddress(e.target.value)} required minLength={5} autoComplete="street-address" data-testid="readiness-address" />
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm font-medium">County (optional)
                <input className={field} value={county} onChange={(e) => setCounty(e.target.value)} placeholder="Escambia" />
              </label>
              <label className="block text-sm font-medium">Property type
                <select className={field} value={propertyType} onChange={(e) => setPropertyType(e.target.value)} data-testid="readiness-type">
                  <option value="single_family">Single-family home</option>
                  <option value="townhome">Townhome</option>
                  <option value="condo">Condo</option>
                  <option value="other">Other</option>
                </select>
              </label>
            </div>
            {visibleQuestions.map((q) => (
              <fieldset key={q.key}>
                <legend className="text-sm font-medium">{q.label}</legend>
                <div className="mt-2 flex flex-wrap gap-2">
                  {q.options.map(([value, label]) => {
                    const on = (answers[q.key] ?? "unknown") === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setAnswers((current) => ({ ...current, [q.key]: value }))}
                        className={`rounded-full border px-3 py-1.5 text-sm ${on ? "border-transparent text-white" : "border-line bg-white text-ink"}`}
                        style={on ? { backgroundColor: accent } : undefined}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            ))}
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm font-medium">Estimated sale price (optional)
                <input className={field} inputMode="decimal" value={estimatedPrice} onChange={(e) => setEstimatedPrice(e.target.value)} placeholder="$400,000" />
              </label>
              <label className="block text-sm font-medium">Mortgage payoff (optional)
                <input className={field} inputMode="decimal" value={mortgagePayoff} onChange={(e) => setMortgagePayoff(e.target.value)} placeholder="$180,000" />
              </label>
            </div>
            <p className="text-xs text-muted">
              Flood zone: check the{" "}
              <a className="underline" href="https://msc.fema.gov/portal/search" target="_blank" rel="noreferrer">FEMA flood map</a>. You will see your report before deciding whether to share contact details.
            </p>
            {error ? <p className="text-sm text-coral">{error}</p> : null}
            <button type="submit" disabled={busy} className="h-11 w-full rounded-lg text-[15px] font-semibold text-white disabled:opacity-60" style={{ backgroundColor: accent }} data-testid="readiness-see-result">
              {busy ? "Checking…" : "See my readiness report"}
            </button>
          </form>
        ) : null}

        {result && step !== "questions" ? (
          <section className="mt-5 space-y-4" data-testid="readiness-result">
            <div className="rounded-xl border border-line bg-panel p-4">
              <p className="text-sm text-muted">{propertyAddress}</p>
              <div className="mt-1 flex items-end justify-between gap-3">
                <h2 className="text-xl font-semibold">{result.levelLabel}</h2>
                <p className="text-3xl font-semibold" style={{ color: accent }} data-testid="readiness-score">{result.score}<span className="text-base text-muted">/100</span></p>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-line"><div className="h-full" style={{ width: `${result.score}%`, backgroundColor: accent }} /></div>
            </div>

            <div className="rounded-xl border border-line bg-panel p-4">
              <h3 className="font-semibold">What could hold up your sale</h3>
              {result.checklist.length === 0 ? <p className="mt-2 text-sm text-muted">Nothing stood out from your answers.</p> : null}
              <ul className="mt-2 space-y-3">
                {result.checklist.map((item) => (
                  <li key={item.key} className="border-l-4 pl-3" style={{ borderColor: item.severity === "high" ? "#b42318" : item.severity === "medium" ? "#8a6a32" : "#8b939e" }}>
                    <p className="text-sm font-medium">{item.title}</p>
                    <p className="text-sm text-muted">{item.detail}</p>
                  </li>
                ))}
              </ul>
              {result.positives.length ? <p className="mt-3 text-sm text-muted">Good news: {result.positives.join(" ")}</p> : null}
            </div>

            {result.netSheet ? (
              <div className="rounded-xl border border-line bg-panel p-4" data-testid="readiness-net">
                <h3 className="font-semibold">Estimated net sheet</h3>
                <ul className="mt-2 divide-y divide-line text-sm">
                  {result.netSheet.lines.filter((line) => line.amount !== 0 || line.kind === "credit").map((line) => (
                    <li key={line.label} className="flex justify-between py-1.5"><span>{line.label}</span><span>{line.kind === "debit" ? "−" : ""}{money(line.amount)}</span></li>
                  ))}
                  <li className="flex justify-between py-2 font-semibold"><span>Estimated net</span><span>{money(result.netSheet.estimatedNet)}</span></li>
                </ul>
                <p className="mt-2 text-xs text-muted">Includes Florida documentary stamp tax on the deed. {(result.netSheetNotes ?? []).join(" ")}</p>
              </div>
            ) : null}

            <div className="rounded-xl bg-sand p-4 text-xs leading-5 text-muted" data-testid="readiness-disclaimers">
              {result.disclaimers.map((line) => <p key={line}>{line}</p>)}
              <p>Equal Housing Opportunity.</p>
            </div>
          </section>
        ) : null}

        {step === "result" ? (
          <form onSubmit={send} className="mt-4 space-y-3 rounded-xl border border-line bg-panel p-4" data-testid="readiness-contact">
            <h3 className="font-semibold">Want {branding.agentName || branding.displayName} to review this with you?</h3>
            <p className="text-sm text-muted">Optional. If you send it, {branding.agentName || branding.brokerageName} receives your report, including the property address and your answers.</p>
            <label className="block text-sm font-medium">Name<input className={field} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm font-medium">Email<input className={field} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></label>
              <label className="block text-sm font-medium">Phone<input className={field} type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" /></label>
            </div>
            <label className="flex items-start gap-2 text-xs leading-5 text-muted">
              <input type="checkbox" className="mt-1" checked={smsConsent && Boolean(phone.trim())} disabled={!phone.trim()} onChange={(e) => setSmsConsent(e.target.checked)} data-testid="readiness-sms-consent" />
              <span>{consentText}{!phone.trim() ? " (Enter a phone number to choose this.)" : ""} <a className="underline" href="/sms-terms" target="_blank" rel="noreferrer">SMS terms</a> · <a className="underline" href="/privacy" target="_blank" rel="noreferrer">Privacy</a></span>
            </label>
            <div className="hidden" aria-hidden><input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} /></div>
            {error ? <p className="text-sm text-coral">{error}</p> : null}
            <button type="submit" disabled={busy} className="h-11 w-full rounded-lg text-[15px] font-semibold text-white disabled:opacity-60" style={{ backgroundColor: accent }} data-testid="readiness-send">
              {busy ? "Sending…" : "Send my report to the agent"}
            </button>
            <button type="button" className="w-full text-sm text-muted underline" onClick={() => setStep("questions")}>Change my answers</button>
          </form>
        ) : null}

        {step === "sent" ? (
          <div className="mt-4 rounded-xl border border-line bg-panel p-4" data-testid="readiness-sent">
            <h3 className="font-semibold">{sentToAgent ? "Your report was sent." : "Thanks for using the report."}</h3>
            <p className="mt-1 text-sm text-muted">
              {sentToAgent ? `${branding.agentName || branding.displayName} will follow up with you.` : "Your contact details were not sent. The property address and your answers are saved for the agent to review."}
              {branding.contactPhone ? ` Questions? Call ${branding.contactPhone}.` : ""}
            </p>
          </div>
        ) : null}
      </div>
    </main>
  );
}
