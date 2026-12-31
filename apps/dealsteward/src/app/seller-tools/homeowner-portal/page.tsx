"use client";

import { useEffect, useState } from "react";
import { PageHeader, Panel } from "@/components/ui";
import { api } from "@/lib/api";

type Enrollment = {
  id: string;
  homeownerName: string;
  propertyAddress: string;
  estimatedValueLow: number | null;
  estimatedValueHigh: number | null;
  estimatedEquityLow: number;
  estimatedEquityHigh: number;
  optedOut: boolean;
};

type Alert = {
  id: string;
  signalType: string;
  summary: string;
  status: string;
  leadDealId: string | null;
  createdAt: string;
};

export default function HomeownerPortalAgentPage() {
  const [enrollments, setEnrollments] = useState<Enrollment[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [error, setError] = useState("");
  const [createdLink, setCreatedLink] = useState("");

  const [homeownerName, setHomeownerName] = useState("");
  const [homeownerEmail, setHomeownerEmail] = useState("");
  const [homeownerPhone, setHomeownerPhone] = useState("");
  const [propertyAddress, setPropertyAddress] = useState("");
  const [purchasePrice, setPurchasePrice] = useState("350000");
  const [estimatedMortgageBalance, setEstimatedMortgageBalance] = useState("260000");
  const [emailOptIn, setEmailOptIn] = useState(false);
  const [smsOptIn, setSmsOptIn] = useState(false);

  async function load() {
    try {
      const data = await api<{ enrollments: Enrollment[]; alerts: Alert[] }>("/dealsteward/seller-modules/homeowner-portal");
      setEnrollments(data.enrollments);
      setAlerts(data.alerts);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Enable DEALSTEWARD_SELLER_MODULES=1 on the API.");
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function enroll() {
    setError("");
    setCreatedLink("");
    try {
      const res = await api<{ portalPath: string }>("/dealsteward/seller-modules/homeowner-portal/enroll", {
        method: "POST",
        body: JSON.stringify({
          homeownerName,
          homeownerEmail,
          homeownerPhone,
          propertyAddress,
          purchasePrice: Number(purchasePrice) || undefined,
          estimatedMortgageBalance: Number(estimatedMortgageBalance) || undefined,
          emailOptIn,
          smsOptIn,
          consentSource: "Post-closing opt-in recorded by agent",
        }),
      });
      setCreatedLink(res.portalPath);
      setHomeownerName("");
      setPropertyAddress("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not enroll homeowner.");
    }
  }

  async function convertAlert(alertId: string) {
    setError("");
    try {
      await api(`/dealsteward/seller-modules/homeowner-portal/alerts/${alertId}/convert`, { method: "POST" });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not convert alert.");
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Post-Closing Homeowner Portal" detail="Enroll opted-in past clients for periodic equity estimates and receive sell-signal alerts." />
      {error && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {createdLink && (
        <div className="rounded-lg border border-green-300 bg-green-50 p-3 text-sm text-green-800">
          Portal created: <a href={createdLink} className="font-mono underline">{createdLink}</a>
        </div>
      )}

      <Panel>
        <h2 className="mb-3 text-base font-semibold">Enroll Opted-In Past Client</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <input className="rounded border px-3 py-2 text-sm" placeholder="Homeowner name" value={homeownerName} onChange={(e) => setHomeownerName(e.target.value)} />
          <input className="rounded border px-3 py-2 text-sm" placeholder="Property address" value={propertyAddress} onChange={(e) => setPropertyAddress(e.target.value)} />
          <input className="rounded border px-3 py-2 text-sm" placeholder="Email" value={homeownerEmail} onChange={(e) => setHomeownerEmail(e.target.value)} />
          <input className="rounded border px-3 py-2 text-sm" placeholder="Phone (optional)" value={homeownerPhone} onChange={(e) => setHomeownerPhone(e.target.value)} />
          <input type="number" className="rounded border px-3 py-2 text-sm" placeholder="Purchase price ($)" value={purchasePrice} onChange={(e) => setPurchasePrice(e.target.value)} />
          <input type="number" className="rounded border px-3 py-2 text-sm" placeholder="Est. mortgage balance ($)" value={estimatedMortgageBalance} onChange={(e) => setEstimatedMortgageBalance(e.target.value)} />
        </div>
        <div className="mt-3 flex flex-wrap gap-4 text-xs">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={emailOptIn} onChange={(e) => setEmailOptIn(e.target.checked)} />
            <span>Homeowner explicitly opted in to email updates</span>
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={smsOptIn} onChange={(e) => setSmsOptIn(e.target.checked)} />
            <span>Homeowner explicitly gave TCPA/FTSA written SMS consent</span>
          </label>
        </div>
        <button type="button" onClick={enroll} className="mt-3 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white">
          Create Private Homeowner Portal
        </button>
      </Panel>

      <Panel>
        <h2 className="mb-3 text-base font-semibold">Sell-Signal Alerts ({alerts.length})</h2>
        {alerts.length === 0 ? (
          <p className="text-sm opacity-70">No alerts yet.</p>
        ) : (
          <div className="space-y-2">
            {alerts.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
                <div>
                  <p className="font-medium">{a.summary}</p>
                  <p className="text-xs opacity-70">Signal: {a.signalType} • Status: {a.status}</p>
                </div>
                {a.status === "open" && (
                  <button type="button" onClick={() => convertAlert(a.id)} className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white">
                    Convert to Seller Lead
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </Panel>

      <Panel>
        <h2 className="mb-3 text-base font-semibold">Enrolled Homeowners ({enrollments.length})</h2>
        {enrollments.length === 0 ? (
          <p className="text-sm opacity-70">No enrolled homeowners yet.</p>
        ) : (
          <div className="space-y-2">
            {enrollments.map((e) => (
              <div key={e.id} className="rounded-lg border p-3 text-sm">
                <p className="font-medium">{e.homeownerName} — {e.propertyAddress} {e.optedOut ? "(Opted Out)" : ""}</p>
                <p className="text-xs opacity-75">Est. equity: ${e.estimatedEquityLow.toLocaleString()} – ${e.estimatedEquityHigh.toLocaleString()}</p>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
