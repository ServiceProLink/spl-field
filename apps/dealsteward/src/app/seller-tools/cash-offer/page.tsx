"use client";

import { useEffect, useState } from "react";
import { PageHeader, Panel } from "@/components/ui";
import { api } from "@/lib/api";

type LinkData = {
  code: string;
  enabled: boolean;
  displayName: string;
  brandColor: string;
  headline: string;
  phone: string | null;
  email: string | null;
  shareUrl: string;
  publicPath: string;
  qrSvg: string;
};

type Submission = {
  id: string;
  propertyAddress: string;
  sourceMode: string;
  representedByAgent: string;
  homeownerName: string | null;
  homeownerEmail: string | null;
  homeownerPhone: string | null;
  smsConsentGranted: boolean;
  dealId: string | null;
  comparison: { cashOfferNet: number; listingNet: number; estimatedNetDifference: number };
  createdAt: string;
};

export default function CashOfferAgentPage() {
  const [link, setLink] = useState<LinkData | null>(null);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function load() {
    try {
      const data = await api<{ link: LinkData; submissions: Submission[] }>("/dealsteward/seller-modules/cash-offer");
      setLink(data.link);
      setSubmissions(data.submissions);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Enable DEALSTEWARD_SELLER_MODULES=1 on the API to use this module.");
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function saveLink() {
    if (!link) return;
    setSaving(true);
    setError("");
    try {
      const res = await api<{ link: LinkData }>("/dealsteward/seller-modules/cash-offer/link", {
        method: "PATCH",
        body: JSON.stringify({
          enabled: link.enabled,
          displayName: link.displayName,
          brandColor: link.brandColor,
          headline: link.headline,
          phone: link.phone,
          email: link.email,
        }),
      });
      setLink(res.link);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save settings.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Cash Offer Decoder" detail="Share your branded Cash Offer Decoder link so homeowners can compare iBuyer/cash offers against a traditional listing." />
      {error && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {link && (
        <Panel>
          <h2 className="mb-3 text-base font-semibold">Branded Share Link & QR Code</h2>
          <div className="grid gap-4 md:grid-cols-3">
            <div className="md:col-span-2 space-y-3">
              <p className="text-sm">
                Public link: <a href={link.publicPath} className="font-mono underline">{link.shareUrl}</a>
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <input className="rounded border px-3 py-2 text-sm" value={link.displayName} onChange={(e) => setLink({ ...link, displayName: e.target.value })} placeholder="Display name" />
                <input className="rounded border px-3 py-2 text-sm" value={link.brandColor} onChange={(e) => setLink({ ...link, brandColor: e.target.value })} placeholder="#0f4c81" />
                <input className="rounded border px-3 py-2 text-sm sm:col-span-2" value={link.headline} onChange={(e) => setLink({ ...link, headline: e.target.value })} placeholder="Headline" />
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={link.enabled} onChange={(e) => setLink({ ...link, enabled: e.target.checked })} />
                <span>Public link enabled</span>
              </label>
              <button type="button" disabled={saving} onClick={saveLink} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white">
                {saving ? "Saving…" : "Save Branding"}
              </button>
            </div>
            <div className="flex items-center justify-center rounded-lg border p-3">
              {link.qrSvg ? <div dangerouslySetInnerHTML={{ __html: link.qrSvg }} /> : <span className="text-xs opacity-60">QR unavailable</span>}
            </div>
          </div>
        </Panel>
      )}
      <Panel>
        <h2 className="mb-3 text-base font-semibold">Recent Cash Offer Submissions ({submissions.length})</h2>
        {submissions.length === 0 ? (
          <p className="text-sm opacity-70">No submissions yet.</p>
        ) : (
          <div className="space-y-3">
            {submissions.map((s) => (
              <div key={s.id} className="rounded-lg border p-3 text-sm">
                <div className="flex flex-wrap justify-between gap-2 font-medium">
                  <span>{s.propertyAddress}</span>
                  <span>Cash Net: ${s.comparison.cashOfferNet.toLocaleString()} vs Listing Net: ${s.comparison.listingNet.toLocaleString()}</span>
                </div>
                <p className="mt-1 text-xs opacity-75">
                  {s.homeownerName || "Anonymous"} • {s.homeownerEmail || "no email"} • SMS consent: {s.smsConsentGranted ? "Granted" : "Not granted"} • Other agent: {s.representedByAgent}
                </p>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
