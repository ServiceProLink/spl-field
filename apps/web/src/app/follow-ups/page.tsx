"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";

/** HCP gaps 6 and 9: estimate follow-ups and invoice reminders wait here for the office. Nothing goes out until approved. */
type Draft = {
  id: string;
  kind: "estimate_followup" | "invoice_reminder" | "review_request";
  refId: string;
  refNumber: string;
  customerName: string;
  step: number;
  channel: "text" | "email";
  to: string | null;
  subject: string | null;
  body: string;
  status: string;
  dueAt: string;
  resultStatus: string | null;
};
type Settings = { estimateFollowups: boolean; invoiceReminders: boolean; reminderEveryDays: number; reminderMax: number; reviewRequests?: boolean; reviewDelayHours?: number };
const KIND: Record<Draft["kind"], string> = { estimate_followup: "Estimate follow-up", invoice_reminder: "Invoice reminder", review_request: "Review request" };
const RESULT: Record<string, string> = { sent: "Sent.", draft: "Saved as a draft in GoHighLevel.", blocked: "Recorded. Outbound texting is off, so nothing was delivered." };

export default function FollowUpsPage() {
  const companyFeatures = useCompanyFeatures();
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [history, setHistory] = useState<Draft[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [unopened, setUnopened] = useState<{ settings: { enabled: boolean; autoFollowUp: boolean }; estimates: { id: string; number: string; customerName: string; sentAt: string; followUpAt: string | null }[] } | null>(null);

  function load() {
    api<{ drafts: Draft[] }>("/approval-drafts").then((data) => setDrafts(data.drafts)).catch((err) => setError(err instanceof Error ? err.message : "Didn't load."));
    api<{ drafts: Draft[] }>("/approval-drafts?status=all").then((data) => setHistory(data.drafts.filter((item) => item.status !== "pending").slice(0, 30))).catch(() => undefined);
    api<{ settings: Settings }>("/approval-drafts/settings").then((data) => setSettings(data.settings)).catch(() => undefined);
    if (companyFeatureOn(companyFeatures, "unopenedEstimateFollowUp")) {
      api<{ settings: { enabled: boolean; autoFollowUp: boolean }; estimates: { id: string; number: string; customerName: string; sentAt: string; followUpAt: string | null }[] }>("/estimates/unopened").then(setUnopened).catch(() => undefined);
    } else {
      setUnopened(null);
    }
  }
  useEffect(load, [companyFeatures]);

  async function save(change: Partial<Settings>) {
    try {
      setSettings((await api<{ settings: Settings }>("/approval-drafts/settings", { method: "PATCH", body: JSON.stringify(change) })).settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't save.");
    }
  }

  async function decide(draft: Draft, action: "approve" | "skip") {
    setError("");
    if (action === "approve" && !window.confirm(`Send this ${draft.channel} to ${draft.customerName}${draft.to ? ` (${draft.to})` : ""}?`)) return;
    try {
      const body = action === "approve" && edits[draft.id] !== undefined ? { body: edits[draft.id] } : {};
      const result = await api<{ delivery?: string }>(`/approval-drafts/${draft.id}/${action}`, { method: "POST", body: JSON.stringify(body) });
      setMessage(action === "skip" ? "Skipped. Nothing was sent." : RESULT[result.delivery ?? ""] ?? "Done.");
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work.");
    }
  }

  return (
    <div className="max-w-4xl">
      <h1 className="text-2xl font-medium">Follow-ups</h1>
      <p className="mt-1 text-xs text-muted">Estimate follow-ups, invoice reminders and review requests are queued as drafts. Nothing goes to a customer until you approve it.</p>
      {companyFeatureOn(companyFeatures, "unopenedEstimateFollowUp") && unopened ? (
        <div className="mt-4 grid gap-3 rounded border border-line bg-white p-4 text-sm">
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={unopened.settings.enabled} onChange={(event) => void api("/settings/unopened-estimates", { method: "PATCH", body: JSON.stringify({ enabled: event.target.checked }) }).then(load)} data-testid="fu-unopened" />
            <span>
              <b>Unopened estimate follow-up</b>
              <span className="block text-xs text-muted">Off until you turn it on. Shows estimates sent more than 24 hours ago that the customer has not opened.</span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={unopened.settings.autoFollowUp} disabled={!unopened.settings.enabled} onChange={(event) => void api("/settings/unopened-estimates", { method: "PATCH", body: JSON.stringify({ autoFollowUp: event.target.checked }) }).then(load)} data-testid="fu-unopened-auto" />
            <span>
              <b>Automated unopened follow-up</b>
              <span className="block text-xs text-muted">When on, SPL Field sends one reminder after 24 hours with no views. Outbound still follows this company's texting rules.</span>
            </span>
          </label>
        </div>
      ) : null}
      {companyFeatureOn(companyFeatures, "unopenedEstimateFollowUp") && unopened?.settings.enabled ? (
        <div className="mt-4" data-testid="unopened-followups">
          <h2 className="text-sm font-semibold">Unopened estimates (24h+)</h2>
          {!unopened.estimates.length ? <p className="mt-2 text-xs text-muted">None waiting.</p> : null}
          <ul className="mt-2 grid gap-2">
            {unopened.estimates.map((estimate) => (
              <li key={estimate.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-line bg-white p-3 text-sm">
                <span>{estimate.customerName} · {estimate.number}{estimate.followUpAt ? " · reminder sent" : ""}</span>
                <Button type="button" size="sm" onClick={() => void api(`/estimates/${estimate.id}/unopened-follow-up`, { method: "POST", body: "{}" }).then(() => { setMessage("Follow-up reminder queued."); load(); }).catch((err) => setError(err instanceof Error ? err.message : "Didn't send."))}>Send reminder</Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {settings ? (
        <div className="mt-4 grid gap-3 rounded border border-line bg-white p-4 text-sm sm:grid-cols-2">
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={settings.estimateFollowups} onChange={(event) => void save({ estimateFollowups: event.target.checked })} data-testid="fu-estimates" />
            <span>
              <b>Estimate follow-ups</b>
              <span className="block text-xs text-muted">Drafts 1, 3 and 5 days after an estimate is sent, while it waits on the customer.</span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={settings.invoiceReminders} onChange={(event) => void save({ invoiceReminders: event.target.checked })} data-testid="fu-invoices" />
            <span>
              <b>Invoice reminders</b>
              <span className="block text-xs text-muted">
                Drafts the day after an invoice is past due, then every{" "}
                <select className="rounded border border-line px-1" value={settings.reminderEveryDays} onChange={(event) => void save({ reminderEveryDays: Number(event.target.value) })}>
                  {[3, 7, 14].map((days) => (
                    <option key={days} value={days}>{days}</option>
                  ))}
                </select>{" "}
                days, up to {settings.reminderMax}.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={Boolean(settings.reviewRequests)} onChange={(event) => void save({ reviewRequests: event.target.checked })} data-testid="fu-reviews" />
            <span>
              <b>Review requests</b>
              <span className="block text-xs text-muted">
                A draft asking for a review when a job is finished, after{" "}
                <select className="rounded border border-line px-1" value={settings.reviewDelayHours ?? 0} onChange={(event) => void save({ reviewDelayHours: Number(event.target.value) })} data-testid="fu-review-delay">
                  {[0, 2, 24, 48].map((hours) => (
                    <option key={hours} value={hours}>{hours === 0 ? "no wait" : hours < 24 ? `${hours} hours` : `${hours / 24} day${hours > 24 ? "s" : ""}`}</option>
                  ))}
                </select>
                . Only jobs finished after you turn this on.
              </span>
            </span>
          </label>
        </div>
      ) : null}
      {message ? <p className="mt-3 text-xs text-emerald-700">{message}</p> : null}
      {error ? <p className="mt-3 text-xs text-red-700">{error}</p> : null}
      <h2 className="mt-6 text-sm font-semibold">Waiting for approval ({drafts.length})</h2>
      {!drafts.length ? <p className="mt-2 text-xs text-muted">Nothing waiting.</p> : null}
      <div className="mt-2 grid gap-3">
        {drafts.map((draft) => (
          <div key={draft.id} className="rounded border border-line bg-white p-4" data-testid={`fu-${draft.id}`}>
            <div className="text-[11px] uppercase tracking-wide text-orange-700">
              {KIND[draft.kind]} · #{draft.step} · {draft.channel === "text" ? "Text" : "Email"} · due {new Date(draft.dueAt).toLocaleDateString()}
            </div>
            <a className="mt-1 block text-sm font-medium" href={draft.kind === "estimate_followup" ? `/estimates/${draft.refId}` : draft.kind === "review_request" ? `/jobs/${draft.refId}` : `/invoices/${draft.refId}`}>
              {draft.customerName} · {draft.refNumber}
            </a>
            <div className="text-xs text-muted">To {draft.to ?? "no contact on file"}{draft.subject ? ` · ${draft.subject}` : ""}</div>
            <textarea className="mt-2 w-full rounded border border-line p-2 text-sm" rows={3} value={edits[draft.id] ?? draft.body} onChange={(event) => setEdits({ ...edits, [draft.id]: event.target.value })} />
            <div className="mt-2 flex gap-2">
              <Button onClick={() => void decide(draft, "approve")}>Approve & send</Button>
              <Button variant="outline" onClick={() => void decide(draft, "skip")}>Skip</Button>
            </div>
          </div>
        ))}
      </div>
      {history.length ? (
        <>
          <h2 className="mt-6 text-sm font-semibold">Recently handled</h2>
          <table className="mt-2 w-full text-left text-xs">
            <tbody>
              {history.map((item) => (
                <tr key={item.id} className="border-t border-line">
                  <td className="py-1.5">{KIND[item.kind]} #{item.step}</td>
                  <td>{item.customerName} · {item.refNumber}</td>
                  <td className="capitalize">{item.status}{item.resultStatus ? ` (${item.resultStatus})` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </div>
  );
}
