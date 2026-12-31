"use client";

import { use, useEffect, useState } from "react";
import { API_URL } from "@/lib/api";

type PrepItem = { category: string; label: string; priority: string; effortBand: string; guidance: string; affiliatedVendorAvailable?: boolean };

export default function PublicPrepPlannerPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  const [branding, setBranding] = useState<{ displayName: string; brokerageName: string | null; brandColor: string; headline: string; smsConsentText: string } | null>(null);
  const [propertyAddress, setPropertyAddress] = useState("");
  const [survey, setSurvey] = useState({
    roof: "good",
    hvac: "good",
    plumbing_electrical: "good",
    interior_paint: "dated",
    flooring_interior: "good",
    garage_concrete_floor: "good",
    exterior_curb_appeal: "dated",
    landscaping: "good",
    declutter_staging: "needs_declutter",
  });
  const [plan, setPlan] = useState<{ items: PrepItem[]; includesConcreteCoating: boolean; affiliatedDisclosure: string | null; disclaimers: string[]; dealId: string | null } | null>(null);
  const [quoteCategories, setQuoteCategories] = useState<string[]>([]);
  const [routeToAffiliatedCoatings, setRouteToAffiliatedCoatings] = useState(false);
  const [affiliatedDisclosureAck, setAffiliatedDisclosureAck] = useState(false);
  const [homeownerName, setHomeownerName] = useState("");
  const [homeownerEmail, setHomeownerEmail] = useState("");
  const [homeownerPhone, setHomeownerPhone] = useState("");
  const [smsConsentGranted, setSmsConsentGranted] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch(`${API_URL}/dealsteward/public/prep-planner/${encodeURIComponent(code)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error("Prep Planner link unavailable.");
        const d = await r.json();
        setBranding(d.branding);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load page."));
  }, [code]);

  async function runPlan(submitToAgent: boolean) {
    setError("");
    const r = await fetch(`${API_URL}/dealsteward/public/prep-planner/${encodeURIComponent(code)}/plan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        propertyAddress,
        survey,
        quoteCategories: submitToAgent ? quoteCategories : [],
        routeToAffiliatedCoatings: submitToAgent ? routeToAffiliatedCoatings : false,
        affiliatedDisclosureAck: submitToAgent ? affiliatedDisclosureAck : false,
        submitToAgent,
        homeownerName: submitToAgent ? homeownerName : undefined,
        homeownerEmail: submitToAgent ? homeownerEmail : undefined,
        homeownerPhone: submitToAgent ? homeownerPhone : undefined,
        smsConsentGranted: submitToAgent ? smsConsentGranted : false,
      }),
    });
    const d = await r.json();
    if (!r.ok) {
      setError(d?.error?.message || "Could not build prep plan.");
      return;
    }
    setPlan(d);
  }

  return (
    <main className="mx-auto max-w-4xl px-4 py-8 space-y-6">
      <header className="rounded-xl border p-6" style={{ borderTop: `4px solid ${branding?.brandColor || "#0f4c81"}` }}>
        <p className="text-xs font-semibold uppercase tracking-wide opacity-70">{branding?.brokerageName || branding?.displayName} • Pre-Listing Prep Planner</p>
        <h1 className="mt-1 text-2xl font-bold">{branding?.headline || "Prioritize Pre-Listing Prep Before You Spend"}</h1>
      </header>
      {error && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      <section className="rounded-xl border p-6 space-y-4">
        <input className="w-full rounded border px-3 py-2 text-sm" placeholder="Property address" value={propertyAddress} onChange={(e) => setPropertyAddress(e.target.value)} />
        <div className="grid gap-3 sm:grid-cols-3 text-sm">
          {([
            ["roof", "Roof", ["good", "aging", "repair_needed"]],
            ["hvac", "HVAC", ["good", "aging", "repair_needed"]],
            ["plumbing_electrical", "Plumbing / Electrical", ["good", "aging", "repair_needed"]],
            ["interior_paint", "Interior Paint", ["good", "dated", "needs_paint"]],
            ["flooring_interior", "Interior Flooring", ["good", "worn", "needs_replacement"]],
            ["garage_concrete_floor", "Garage / Patio Concrete", ["good", "cracked_stained", "needs_coating"]],
            ["exterior_curb_appeal", "Exterior / Curb Appeal", ["good", "dated", "needs_work"]],
            ["landscaping", "Landscaping", ["good", "overgrown"]],
            ["declutter_staging", "Declutter / Staging", ["ready", "needs_declutter"]],
          ] as const).map(([key, label, opts]) => (
            <label key={key} className="space-y-1">
              <span className="font-medium">{label}</span>
              <select
                className="w-full rounded border px-2 py-1.5"
                value={survey[key]}
                onChange={(e) => { setSurvey({ ...survey, [key]: e.target.value }); setQuoteCategories([]); setRouteToAffiliatedCoatings(false); setAffiliatedDisclosureAck(false); }}
              >
                {opts.map((o) => <option key={o} value={o}>{o.replace(/_/g, " ")}</option>)}
              </select>
            </label>
          ))}
        </div>
        <button type="button" onClick={() => runPlan(false)} className="rounded-lg px-5 py-2 text-sm font-semibold text-white" style={{ backgroundColor: branding?.brandColor || "#0f4c81" }}>
          Build Prioritized Prep Plan
        </button>
      </section>

      {plan && (
        <section className="rounded-xl border p-6 space-y-4">
          <h2 className="text-lg font-semibold">Your Prioritized Prep Checklist</h2>
          <div className="space-y-2">
            {plan.items.map((item) => (
              <label key={item.category} className="flex items-start gap-3 rounded-lg border p-3 text-sm">
                <input
                  type="checkbox"
                  checked={quoteCategories.includes(item.category)}
                  onChange={(e) =>
                    setQuoteCategories(
                      e.target.checked ? [...quoteCategories, item.category] : quoteCategories.filter((c) => c !== item.category),
                    )
                  }
                  className="mt-1"
                />
                <div>
                  <p className="font-medium">{item.label} <span className="text-xs opacity-70">({item.priority.replace(/_/g, " ")} • {item.effortBand} effort)</span></p>
                  <p className="text-xs opacity-80">{item.guidance}</p>
                </div>
              </label>
            ))}
          </div>

          {plan.affiliatedDisclosure && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 space-y-2">
              <p className="font-semibold">Mandatory Ownership Disclosure (Concrete Floor Coatings)</p>
              <p>{plan.affiliatedDisclosure}</p>
              {quoteCategories.includes("garage_concrete_floor") && (
                <div className="space-y-1 pt-1">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={routeToAffiliatedCoatings} onChange={(e) => setRouteToAffiliatedCoatings(e.target.checked)} />
                    <span>Optional: also request a quote from Fortress Floor Coatings of NWFL / ArmorCoat (alongside independent local alternatives)</span>
                  </label>
                  {routeToAffiliatedCoatings && (
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={affiliatedDisclosureAck} onChange={(e) => setAffiliatedDisclosureAck(e.target.checked)} />
                      <span>I acknowledge Michael Menke's ownership disclosure and understand I am not required to use these companies.</span>
                    </label>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="rounded-lg border p-4 space-y-3">
            <h3 className="text-sm font-semibold">Optional: Request Local Contractor Quotes & Agent Review</h3>
            {plan.dealId ? (
              <p className="text-sm text-green-700">Your prep plan and quote requests have been sent to {branding?.displayName}.</p>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-3">
                  <input className="rounded border px-3 py-2 text-sm" placeholder="Your name" value={homeownerName} onChange={(e) => setHomeownerName(e.target.value)} />
                  <input className="rounded border px-3 py-2 text-sm" placeholder="Email" value={homeownerEmail} onChange={(e) => setHomeownerEmail(e.target.value)} />
                  <input className="rounded border px-3 py-2 text-sm" placeholder="Phone (optional)" value={homeownerPhone} onChange={(e) => setHomeownerPhone(e.target.value)} />
                </div>
                <label className="flex items-start gap-2 text-xs">
                  <input type="checkbox" checked={smsConsentGranted} onChange={(e) => setSmsConsentGranted(e.target.checked)} className="mt-0.5" />
                  <span>{branding?.smsConsentText}</span>
                </label>
                <button type="button" onClick={() => runPlan(true)} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">
                  Submit Prep Plan & Quote Requests
                </button>
              </>
            )}
          </div>
          <footer className="space-y-1 border-t pt-3 text-xs opacity-70">{plan.disclaimers.map((d, i) => <p key={i}>• {d}</p>)}</footer>
        </section>
      )}
    </main>
  );
}
