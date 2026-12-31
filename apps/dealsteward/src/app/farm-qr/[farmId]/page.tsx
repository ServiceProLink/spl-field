"use client";

import { use, useState } from "react";
import { useSearchParams } from "next/navigation";
import { API_URL } from "@/lib/api";

export default function PublicFarmQrPage({ params }: { params: Promise<{ farmId: string }> }) {
  const { farmId } = use(params);
  const search = useSearchParams();
  const parcelId = search.get("parcel") || "";
  const [propertyAddress, setPropertyAddress] = useState("");
  const [homeownerName, setHomeownerName] = useState("");
  const [homeownerEmail, setHomeownerEmail] = useState("");
  const [homeownerPhone, setHomeownerPhone] = useState("");
  const [smsConsentGranted, setSmsConsentGranted] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    setError("");
    const res = await fetch(`${API_URL}/dealsteward/public/farm-qr/${encodeURIComponent(farmId)}/lead`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ propertyAddress, homeownerName, homeownerEmail, homeownerPhone, parcelId, smsConsentGranted }),
    });
    const d = await res.json();
    if (!res.ok) {
      setError(d?.error?.message || "Could not submit request.");
      return;
    }
    setSubmitted(true);
  }

  return (
    <main className="mx-auto max-w-2xl px-4 py-8 space-y-6">
      <header className="rounded-xl border p-6 border-t-4 border-t-slate-800">
        <p className="text-xs font-semibold uppercase tracking-wide opacity-70">Local Homeowner Review Request</p>
        <h1 className="mt-1 text-2xl font-bold">Request Your Free Florida Homeowner Review</h1>
        <p className="mt-2 text-sm opacity-80">Estimates are planning guides, not appraisals. Submitting this form is completely voluntary.</p>
      </header>
      {error && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {submitted ? (
        <div className="rounded-xl border border-green-300 bg-green-50 p-6 text-sm text-green-800">
          Thank you! Your request has been sent to the brokerage.
        </div>
      ) : (
        <section className="rounded-xl border p-6 space-y-3">
          <input className="w-full rounded border px-3 py-2 text-sm" placeholder="Property address" value={propertyAddress} onChange={(e) => setPropertyAddress(e.target.value)} />
          <input className="w-full rounded border px-3 py-2 text-sm" placeholder="Your name" value={homeownerName} onChange={(e) => setHomeownerName(e.target.value)} />
          <input className="w-full rounded border px-3 py-2 text-sm" placeholder="Email (optional)" value={homeownerEmail} onChange={(e) => setHomeownerEmail(e.target.value)} />
          <input className="w-full rounded border px-3 py-2 text-sm" placeholder="Phone (optional)" value={homeownerPhone} onChange={(e) => setHomeownerPhone(e.target.value)} />
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" checked={smsConsentGranted} onChange={(e) => setSmsConsentGranted(e.target.checked)} className="mt-0.5" />
            <span>By checking this box, I provide prior express written consent to receive texts/calls at the phone number provided. Consent is not required. Message &amp; data rates may apply. Reply STOP to opt out.</span>
          </label>
          <button type="button" onClick={submit} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Request Review</button>
        </section>
      )}
    </main>
  );
}
