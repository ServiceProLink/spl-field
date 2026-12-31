"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PageHeader, Panel } from "@/components/ui";
import { API_URL, api, getToken } from "@/lib/api";

type LinkInfo = {
  code: string;
  enabled: boolean;
  path: string;
  displayName: string;
  brandColor: string;
  headline: string;
  contactPhone: string;
  contactEmail: string;
  agentName: string;
  brokerageName: string;
};
type ChecklistItem = { key: string; title: string; detail: string; severity: string };
type Submission = {
  id: string;
  dealId: string | null;
  listingId: string | null;
  propertyAddress: string;
  propertyType: string;
  result: { score: number; levelLabel: string; checklist: ChecklistItem[]; netSheet: { estimatedNet: number } | null };
  score: number;
  contact: { name: string | null; email: string | null; phone: string | null } | null;
  smsConsent: boolean;
  smsConsentAt: string | null;
  source: string;
  createdAt: string;
};

const field = "mt-1 h-10 w-full rounded-lg border border-line bg-white px-3 text-sm";
const money = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export default function SellerReadinessAgentPage() {
  const [link, setLink] = useState<LinkInfo | null>(null);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [qr, setQr] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  const shareUrl = link && typeof window !== "undefined" ? `${window.location.origin}${link.path}` : "";

  async function loadQr() {
    const response = await fetch(`${API_URL}/dealsteward/seller-readiness/qr.svg?origin=${encodeURIComponent(window.location.origin)}`, { headers: { authorization: `Bearer ${getToken()}` } });
    if (response.ok) setQr(await response.text());
  }

  useEffect(() => {
    Promise.all([
      api<{ link: LinkInfo }>("/dealsteward/seller-readiness/link"),
      api<{ submissions: Submission[] }>("/dealsteward/seller-readiness/submissions"),
    ])
      .then(([a, b]) => {
        setLink(a.link);
        setSubmissions(b.submissions);
        return loadQr();
      })
      .catch((err: Error & { status?: number }) => {
        if (err.status === 404) setUnavailable(true);
        else setError(err.message);
      });
  }, []);

  async function save(patch: Partial<LinkInfo>) {
    if (!link) return;
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const data = await api<{ link: LinkInfo }>("/dealsteward/seller-readiness/link", { method: "PATCH", body: JSON.stringify(patch) });
      setLink(data.link);
      setSaved("Saved.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (unavailable) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader title="Seller Readiness Report" detail="This module is not turned on for this install yet." />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl" data-testid="seller-readiness-agent">
      <PageHeader title="Seller Readiness Report" detail="A branded Florida report homeowners can open from your link or QR code. Reports sent with contact details arrive as seller leads." />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      {link ? (
        <div className="grid gap-4 md:grid-cols-[1fr_260px]">
          <Panel className="p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="font-semibold">Your share link</p>
                <p className="text-xs text-muted">{link.enabled ? "On. Homeowners can open it." : "Off. Turn it on to share it."}</p>
              </div>
              <button type="button" disabled={busy} onClick={() => save({ enabled: !link.enabled })} className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${link.enabled ? "bg-sand text-teal" : "bg-teal text-white"}`} data-testid="readiness-toggle">
                {link.enabled ? "Turn off" : "Turn on"}
              </button>
            </div>
            <div className="mt-3 flex gap-2">
              <input readOnly className={field} value={shareUrl} data-testid="readiness-share-url" />
              <button type="button" className="mt-1 rounded-lg border border-line px-3 text-sm" onClick={() => navigator.clipboard?.writeText(shareUrl).then(() => setSaved("Link copied."))}>Copy</button>
              <a className="mt-1 rounded-lg border border-line px-3 py-2 text-sm" href={link.path} target="_blank" rel="noreferrer">Open</a>
            </div>
            <form
              className="mt-4 grid gap-3 sm:grid-cols-2"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                save({
                  displayName: String(form.get("displayName") ?? ""),
                  brandColor: String(form.get("brandColor") ?? ""),
                  headline: String(form.get("headline") ?? ""),
                  contactPhone: String(form.get("contactPhone") ?? ""),
                  contactEmail: String(form.get("contactEmail") ?? ""),
                });
              }}
            >
              <label className="text-sm font-medium">Display name<input name="displayName" className={field} defaultValue={link.displayName} placeholder={link.brokerageName} /></label>
              <label className="text-sm font-medium">Brand color<input name="brandColor" type="color" className="mt-1 h-10 w-full rounded-lg border border-line bg-white px-1" defaultValue={link.brandColor} /></label>
              <label className="text-sm font-medium sm:col-span-2">Headline<input name="headline" className={field} defaultValue={link.headline} placeholder="What could hold up your sale, and what might you walk away with?" /></label>
              <label className="text-sm font-medium">Phone shown to homeowners<input name="contactPhone" className={field} defaultValue={link.contactPhone} /></label>
              <label className="text-sm font-medium">Email shown to homeowners<input name="contactEmail" className={field} defaultValue={link.contactEmail} /></label>
              <div className="sm:col-span-2 flex items-center gap-3">
                <button type="submit" disabled={busy} className="rounded-lg bg-teal px-4 py-2 text-sm font-semibold text-white">Save branding</button>
                {saved ? <span className="text-sm text-muted">{saved}</span> : null}
              </div>
            </form>
          </Panel>
          <Panel className="flex flex-col items-center p-4">
            <p className="self-start font-semibold">QR code</p>
            {qr ? <img className="mt-2 h-[200px] w-[200px]" data-testid="readiness-qr" alt="QR code for your Seller Readiness Report link" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qr)}`} /> : <p className="mt-4 text-sm text-muted">QR code unavailable.</p>}
            {qr ? (
              <a className="mt-2 text-sm text-teal underline" download="seller-readiness-qr.svg" href={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qr)}`}>Download SVG</a>
            ) : null}
            <p className="mt-2 text-center text-xs text-muted">Put it on postcards, signs, or open-house flyers.</p>
          </Panel>
        </div>
      ) : null}

      <h2 className="mb-2 mt-6 text-[11px] font-semibold uppercase tracking-[0.14em] text-faint">Reports ({submissions.length})</h2>
      <Panel>
        {submissions.length === 0 ? <p className="px-4 py-6 text-sm text-muted">No reports yet.</p> : null}
        <ul data-testid="readiness-submissions">
          {submissions.map((s) => (
            <li key={s.id} className="border-b border-line last:border-b-0">
              <button type="button" className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left" onClick={() => setOpen(open === s.id ? null : s.id)}>
                <span>
                  <span className="block text-sm font-medium">{s.contact?.name || "Anonymous homeowner"} · {s.propertyAddress}</span>
                  <span className="block text-xs text-muted">{s.source} · {new Date(s.createdAt).toLocaleString()} · {s.contact ? (s.smsConsent ? "Text consent given" : "No text consent") : "No contact shared"}</span>
                </span>
                <span className="rounded-full bg-sand px-2 py-0.5 text-xs font-semibold text-teal">{s.result.levelLabel} · {s.score}</span>
              </button>
              {open === s.id ? (
                <div className="space-y-3 bg-paper px-4 py-3 text-sm" data-testid="readiness-submission-detail">
                  {s.contact ? <p>{[s.contact.email, s.contact.phone].filter(Boolean).join(" · ")}</p> : null}
                  <div className="flex flex-wrap gap-3">
                    {s.dealId ? <Link className="text-teal underline" href={`/deals/${s.dealId}`}>Open seller lead</Link> : null}
                    {s.listingId ? <Link className="text-teal underline" href={`/listings/${s.listingId}`}>Open draft listing</Link> : null}
                  </div>
                  <div>
                    <p className="font-medium">What could hold up the sale</p>
                    <ul className="mt-1 list-disc pl-5">
                      {s.result.checklist.map((item) => <li key={item.key}><span className="font-medium">{item.title}</span> <span className="text-muted">({item.severity})</span></li>)}
                    </ul>
                  </div>
                  {s.result.netSheet ? <p>Estimated net at the price entered: <span className="font-medium">{money(s.result.netSheet.estimatedNet)}</span> <span className="text-xs text-muted">(estimate, not an appraisal; excludes commissions and some closing costs)</span></p> : null}
                  {s.smsConsent && s.smsConsentAt ? <p className="text-xs text-muted">Text consent recorded {new Date(s.smsConsentAt).toLocaleString()}.</p> : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
