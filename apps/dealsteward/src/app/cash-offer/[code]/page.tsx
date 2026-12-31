"use client";

import { use, useEffect, useState } from "react";
import { API_URL, fileToBase64 } from "@/lib/api";

type Branding = {
  displayName: string;
  brokerageName: string | null;
  brandColor: string;
  headline: string;
  phone: string | null;
  email: string | null;
  smsConsentText: string;
};

type DecodeResult = {
  propertyAddress: string;
  sourceMode: string;
  offer: {
    buyerName: string;
    offerPrice: number;
    serviceFeePercent: number;
    serviceFeeAmount: number;
    repairCredit: number;
    sellerClosingCosts: number;
    earnestMoney: number;
    inspectionDays: number;
    closingDays: number;
    hasAssignmentClause: boolean;
    assignmentQuote: string | null;
  };
  comparison: {
    cashOfferNet: number;
    listingNet: number;
    listingGrossSalePrice: number;
    estimatedNetDifference: number;
    betterNetOption: string;
    extraDaysToClose: number;
    redFlags: string[];
    disclaimers: string[];
    uploadPurged: boolean;
  };
  dealId: string | null;
};

export default function PublicCashOfferPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  const [branding, setBranding] = useState<Branding | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [propertyAddress, setPropertyAddress] = useState("");
  const [offerText, setOfferText] = useState("");
  const [offerPdfBase64, setOfferPdfBase64] = useState("");
  const [pdfName, setPdfName] = useState("");
  const [offerPrice, setOfferPrice] = useState("");
  const [serviceFeePercent, setServiceFeePercent] = useState("");
  const [repairCredit, setRepairCredit] = useState("");
  const [sellerClosingCosts, setSellerClosingCosts] = useState("");
  const [estimatedRetailPrice, setEstimatedRetailPrice] = useState("");
  const [mortgagePayoffs, setMortgagePayoffs] = useState("");
  const [estimatedPrepRepairs, setEstimatedPrepRepairs] = useState("");
  const [monthlyCarryingCost, setMonthlyCarryingCost] = useState("");
  const [miamiDade, setMiamiDade] = useState(false);
  const [representedByAgent, setRepresentedByAgent] = useState("no");

  const [result, setResult] = useState<DecodeResult | null>(null);
  const [homeownerName, setHomeownerName] = useState("");
  const [homeownerEmail, setHomeownerEmail] = useState("");
  const [homeownerPhone, setHomeownerPhone] = useState("");
  const [smsConsentGranted, setSmsConsentGranted] = useState(false);
  const [sentToAgent, setSentToAgent] = useState(false);

  useEffect(() => {
    fetch(`${API_URL}/dealsteward/public/cash-offer/${encodeURIComponent(code)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error("This Cash Offer Decoder link is unavailable.");
        const data = await r.json();
        setBranding(data.branding);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load page."))
      .finally(() => setLoading(false));
  }, [code]);

  async function runDecode(submitToAgent: boolean) {
    setError("");
    setSubmitting(true);
    try {
      const res = await fetch(`${API_URL}/dealsteward/public/cash-offer/${encodeURIComponent(code)}/decode`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          propertyAddress,
          offerText,
          offerPdfBase64: offerPdfBase64 || undefined,
          offerPrice: offerPrice.trim() ? Number(offerPrice) : undefined,
          serviceFeePercent: serviceFeePercent.trim() ? Number(serviceFeePercent) : undefined,
          repairCredit: repairCredit.trim() ? Number(repairCredit) : undefined,
          sellerClosingCosts: sellerClosingCosts.trim() ? Number(sellerClosingCosts) : undefined,
          estimatedRetailPrice: estimatedRetailPrice.trim() ? Number(estimatedRetailPrice) : undefined,
          miamiDade,
          mortgagePayoffs: Number(mortgagePayoffs) || 0,
          estimatedPrepRepairs: Number(estimatedPrepRepairs) || 0,
          monthlyCarryingCost: Number(monthlyCarryingCost) || 0,
          representedByAgent,
          submitToAgent,
          homeownerName: submitToAgent ? homeownerName : undefined,
          homeownerEmail: submitToAgent ? homeownerEmail : undefined,
          homeownerPhone: submitToAgent ? homeownerPhone : undefined,
          smsConsentGranted: submitToAgent ? smsConsentGranted : false,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || "Could not decode offer.");
      setResult(data);
      if (submitToAgent && data.dealId) setSentToAgent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not decode offer.");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) return <div className="mx-auto max-w-3xl p-8 text-sm">Loading Cash Offer Decoder…</div>;
  if (error && !branding) return <div className="mx-auto max-w-3xl p-8 text-sm text-red-600">{error}</div>;

  const accent = branding?.brandColor || "#0f4c81";

  return (
    <main className="mx-auto max-w-4xl px-4 py-8 space-y-6">
      <header className="rounded-xl border p-6" style={{ borderTop: `4px solid ${accent}` }}>
        <p className="text-xs font-semibold uppercase tracking-wide opacity-70">
          {branding?.brokerageName || branding?.displayName} • Cash Offer Decoder
        </p>
        <h1 className="mt-1 text-2xl font-bold">{branding?.headline}</h1>
        <p className="mt-2 text-sm opacity-80">
          Upload or enter a cash/iBuyer offer to compare your estimated net proceeds side-by-side against a traditional Florida listing.
          Uploaded files are parsed in memory and immediately purged.
        </p>
      </header>

      {error && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <section className="rounded-xl border p-6 space-y-4">
        <h2 className="text-lg font-semibold">1. Offer & Property Details</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm space-y-1 sm:col-span-2">
            <span className="font-medium">Property Address</span>
            <input className="w-full rounded border px-3 py-2" value={propertyAddress} onChange={(e) => setPropertyAddress(e.target.value)} placeholder="123 Bayview Dr, Pensacola, FL 32501" />
          </label>
          <label className="text-sm space-y-1 sm:col-span-2">
            <span className="font-medium">Upload Offer PDF (optional — parsed in memory & purged)</span>
            <input
              type="file"
              accept="application/pdf"
              className="block w-full text-sm"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setPdfName(f.name);
                setOfferPdfBase64(await fileToBase64(f));
              }}
            />
            {pdfName && <span className="text-xs opacity-70">Selected: {pdfName}</span>}
          </label>
          <label className="text-sm space-y-1 sm:col-span-2">
            <span className="font-medium">Or Paste Offer Summary / Terms (optional)</span>
            <textarea className="w-full rounded border px-3 py-2" rows={3} value={offerText} onChange={(e) => setOfferText(e.target.value)} placeholder="Paste key clauses (purchase price, service fee, repair credit, inspection period, assignment language)..." />
          </label>
          <label className="text-sm space-y-1">
            <span className="font-medium">Cash Offer Price ($)</span>
            <input type="number" className="w-full rounded border px-3 py-2" value={offerPrice} onChange={(e) => setOfferPrice(e.target.value)} />
          </label>
          <label className="text-sm space-y-1">
            <span className="font-medium">Estimated Retail Listing Price ($)</span>
            <input type="number" className="w-full rounded border px-3 py-2" value={estimatedRetailPrice} onChange={(e) => setEstimatedRetailPrice(e.target.value)} />
          </label>
          <label className="text-sm space-y-1">
            <span className="font-medium">iBuyer Service / Convenience Fee (%)</span>
            <input type="number" step="0.1" className="w-full rounded border px-3 py-2" value={serviceFeePercent} onChange={(e) => setServiceFeePercent(e.target.value)} />
          </label>
          <label className="text-sm space-y-1">
            <span className="font-medium">Cash Offer Repair Credit ($)</span>
            <input type="number" className="w-full rounded border px-3 py-2" value={repairCredit} onChange={(e) => setRepairCredit(e.target.value)} />
          </label>
          <label className="text-sm space-y-1">
            <span className="font-medium">Mortgage Payoff Balance ($)</span>
            <input type="number" className="w-full rounded border px-3 py-2" value={mortgagePayoffs} onChange={(e) => setMortgagePayoffs(e.target.value)} />
          </label>
          <label className="text-sm space-y-1">
            <span className="font-medium">Estimated Listing Prep / Repairs ($)</span>
            <input type="number" className="w-full rounded border px-3 py-2" value={estimatedPrepRepairs} onChange={(e) => setEstimatedPrepRepairs(e.target.value)} />
          </label>
          <label className="text-sm space-y-1">
            <span className="font-medium">Monthly Carrying Cost (PITI/HOA, $)</span>
            <input type="number" className="w-full rounded border px-3 py-2" value={monthlyCarryingCost} onChange={(e) => setMonthlyCarryingCost(e.target.value)} />
          </label>
          <label className="text-sm space-y-1">
            <span className="font-medium">Are you currently represented by another real estate agent?</span>
            <select className="w-full rounded border px-3 py-2" value={representedByAgent} onChange={(e) => setRepresentedByAgent(e.target.value)}>
              <option value="no">No</option>
              <option value="yes">Yes</option>
              <option value="unsure">Not sure</option>
            </select>
          </label>
        </div>

        <button
          type="button"
          disabled={submitting}
          onClick={() => runDecode(false)}
          className="rounded-lg px-5 py-2.5 text-sm font-semibold text-white"
          style={{ backgroundColor: accent }}
        >
          {submitting ? "Calculating…" : "Compare Cash Offer vs. Listing Estimate"}
        </button>
      </section>

      {result && (
        <section className="rounded-xl border p-6 space-y-4">
          <h2 className="text-lg font-semibold">2. Side-by-Side Estimate (Not an Appraisal)</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-lg border p-4">
              <p className="text-xs uppercase opacity-70">Cash / iBuyer Offer Estimated Net</p>
              <p className="mt-1 text-2xl font-bold">${result.comparison.cashOfferNet.toLocaleString()}</p>
              <p className="mt-1 text-xs opacity-70">Offer price: ${result.offer.offerPrice.toLocaleString()}</p>
            </div>
            <div className="rounded-lg border p-4">
              <p className="text-xs uppercase opacity-70">Traditional Listing Estimated Net</p>
              <p className="mt-1 text-2xl font-bold">${result.comparison.listingNet.toLocaleString()}</p>
              <p className="mt-1 text-xs opacity-70">Est. retail price: ${result.comparison.listingGrossSalePrice.toLocaleString()}</p>
            </div>
          </div>

          <p className="text-sm font-medium">
            Estimated Net Difference (Listing minus Cash Offer):{" "}
            <span className={result.comparison.estimatedNetDifference >= 0 ? "text-green-700" : "text-amber-700"}>
              ${result.comparison.estimatedNetDifference.toLocaleString()}
            </span>
          </p>

          {result.comparison.redFlags.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 space-y-1">
              <p className="text-sm font-semibold text-amber-900">Items to Review Carefully</p>
              <ul className="list-disc pl-5 text-sm text-amber-900">
                {result.comparison.redFlags.map((f, i) => <li key={i}>{f}</li>)}
              </ul>
            </div>
          )}

          <div className="rounded-lg border p-4 space-y-3">
            <h3 className="text-sm font-semibold">Optional: Request an Agent Review</h3>
            {sentToAgent ? (
              <p className="text-sm text-green-700">Sent to {branding?.displayName}. Your comparison has been logged for review.</p>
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
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => runDecode(true)}
                  className="rounded-lg px-4 py-2 text-sm font-semibold text-white"
                  style={{ backgroundColor: accent }}
                >
                  Send Comparison to {branding?.displayName}
                </button>
              </>
            )}
          </div>

          <footer className="space-y-1 border-t pt-3 text-xs opacity-70">
            {result.comparison.disclaimers.map((d, i) => <p key={i}>• {d}</p>)}
          </footer>
        </section>
      )}
    </main>
  );
}
