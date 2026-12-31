"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowLeft, Check, Mail, MessageSquare, Phone } from "lucide-react";
import { api } from "@/lib/api";
import { displayAddress } from "@/lib/format";
import { formatDuration, watchPwaStatus, type MobileLead } from "@/lib/pwa";

export default function MobileLeadDetailPage() {
  const params = useParams<{ dealId: string }>();
  const dealId = params.dealId;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [statusUnknown, setStatusUnknown] = useState(false);
  const [lead, setLead] = useState<MobileLead | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [, setTick] = useState(0);

  const [statusWatch, setStatusWatch] = useState<{ retry: () => void } | null>(null);
  const retryStatus = () => statusWatch?.retry();

  useEffect(() => {
    const watch = watchPwaStatus((s) => {
      setEnabled(s.enabled);
      setStatusUnknown(s.enabled === null);
    });
    setStatusWatch(watch);
    const clock = window.setInterval(() => setTick((t) => t + 1), 15_000);
    return () => {
      watch.stop();
      window.clearInterval(clock);
    };
  }, []);

  useEffect(() => {
    if (!enabled || !dealId) return;
    api<{ lead: MobileLead }>(`/dealsteward/pwa/leads/${dealId}`).then((d) => setLead(d.lead)).catch((err: Error) => setError(err.message));
  }, [enabled, dealId]);

  async function mark(method: "call" | "text" | "email" | "manual") {
    if (!lead || lead.contacted) return;
    try {
      const d = await api<{ lead: MobileLead }>(`/dealsteward/pwa/leads/${dealId}/contacted`, { method: "POST", body: JSON.stringify({ method }) });
      setLead(d.lead);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    }
  }

  async function undo() {
    setBusy(true);
    try {
      const d = await api<{ lead: MobileLead }>(`/dealsteward/pwa/leads/${dealId}/contacted`, { method: "DELETE" });
      setLead(d.lead);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  if (statusUnknown) return <div className="mx-auto mt-8 max-w-md text-center" data-testid="pwa-unknown">
        <p className="text-sm text-muted">Could not reach DealSteward. Check your connection and try again.</p>
        <button type="button" onClick={retryStatus} className="mt-3 rounded-xl bg-teal px-5 py-2.5 text-[14px] font-semibold text-white" data-testid="pwa-retry">Try again</button>
      </div>;
  if (enabled === false) return <p className="mx-auto mt-8 max-w-md text-center text-sm text-muted" data-testid="pwa-off">The DealSteward phone app is not turned on yet.</p>;

  const waiting = lead && !lead.contacted ? Math.max(0, Math.round((Date.now() - Date.parse(lead.createdAt)) / 1000)) : null;

  return (
    <div className="mx-auto w-full min-w-0 max-w-xl pb-6" data-testid="mobile-lead-detail">
      <div className="flex items-center gap-2 pt-4">
        <Link href="/m/leads" className="flex h-9 w-9 items-center justify-center rounded-full border border-line bg-panel" aria-label="Back to leads"><ArrowLeft size={18} /></Link>
        <span className="text-[14px] font-medium text-muted">Leads</span>
      </div>
      {error ? <p className="mt-3 text-sm text-coral">{error}</p> : null}
      {lead ? (
        <>
          <header className="mt-4">
            <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-ink" data-testid="lead-name">{lead.name}</h1>
            <p className="mt-1 text-[14px] text-muted">{lead.source ? `From the ${lead.source}` : "Lead"}</p>
            {lead.address ? <p className="text-[14px] text-muted">{displayAddress(lead.address)}</p> : null}
          </header>

          <div className={`mt-4 rounded-2xl border p-4 ${lead.contacted ? "border-line bg-sand" : waiting !== null && waiting > 300 ? "border-coral/40 bg-panel" : "border-line bg-panel"}`} data-testid="speed-to-lead">
            <p className="text-[11px] uppercase tracking-wide text-faint">Speed to lead</p>
            {lead.contacted ? (
              <p className="text-[20px] font-semibold text-ink">First contact in {formatDuration(lead.speedToLeadSeconds)}</p>
            ) : (
              <p className="text-[20px] font-semibold text-ink">Waiting {formatDuration(waiting)}</p>
            )}
            <p className="mt-0.5 text-[12px] text-muted">
              Came in {new Date(lead.createdAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
              {lead.contacted && lead.contactedAt ? ` · contacted ${new Date(lead.contactedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}${lead.contactMethod && lead.contactMethod !== "manual" ? ` by ${lead.contactMethod}` : ""}` : ""}
            </p>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3">
            {lead.callHref ? (
              <a href={lead.callHref} onClick={() => void mark("call")} className="flex items-center justify-center gap-2 rounded-2xl bg-teal px-4 py-4 text-[16px] font-semibold text-white" data-testid="lead-call">
                <Phone size={20} /> Call
              </a>
            ) : (
              <span className="flex items-center justify-center gap-2 rounded-2xl border border-line px-4 py-4 text-[15px] text-faint" data-testid="lead-call-missing"><Phone size={20} /> No phone</span>
            )}
            {lead.textHref ? (
              <a href={lead.textHref} onClick={() => void mark("text")} className="flex items-center justify-center gap-2 rounded-2xl border-2 border-teal px-4 py-4 text-[16px] font-semibold text-teal" data-testid="lead-text">
                <MessageSquare size={20} /> Text
              </a>
            ) : lead.smsOptedOut ? (
              <span className="flex items-center justify-center rounded-2xl border border-line px-3 py-4 text-center text-[13px] text-muted" data-testid="lead-text-opted-out">Opted out of texts (STOP)</span>
            ) : (
              <span className="flex items-center justify-center rounded-2xl border border-line px-3 py-4 text-[13px] text-faint">No phone</span>
            )}
          </div>
          {lead.phone ? <p className="mt-2 text-center text-[13px] text-muted">{lead.phone}</p> : null}
          {lead.email ? (
            <a href={`mailto:${lead.email}`} onClick={() => void mark("email")} className="mt-3 flex items-center justify-center gap-2 rounded-2xl border border-line bg-panel px-4 py-3 text-[14px] font-medium text-ink" data-testid="lead-email">
              <Mail size={18} /> {lead.email}
            </a>
          ) : null}
          {lead.textHref && lead.smsConsent !== "granted" ? (
            <p className="mt-2 text-[12px] text-muted">No text consent on file. Keep the first text personal and honor STOP.</p>
          ) : null}

          <div className="mt-5">
            {lead.contacted ? (
              <div className="flex items-center justify-between rounded-2xl border border-line bg-panel px-4 py-3" data-testid="lead-contacted">
                <span className="flex items-center gap-2 text-[15px] font-semibold text-teal"><Check size={18} /> Contacted</span>
                <button type="button" onClick={() => void undo()} disabled={busy} className="text-[13px] font-medium text-muted underline" data-testid="lead-undo-contacted">Undo</button>
              </div>
            ) : (
              <button type="button" onClick={() => void mark("manual")} className="flex w-full items-center justify-center gap-2 rounded-2xl bg-ink px-4 py-3.5 text-[15px] font-semibold text-white" data-testid="lead-mark-contacted">
                <Check size={18} /> Mark contacted
              </button>
            )}
          </div>

          <Link href={`/deals/${lead.dealId}`} className="mt-4 block text-center text-[13px] font-medium text-teal" data-testid="lead-open-deal">Open the full deal file</Link>
        </>
      ) : !error ? (
        <p className="mt-6 text-sm text-muted">Loading…</p>
      ) : null}
    </div>
  );
}
