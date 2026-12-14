"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import { displayAddress } from "@/lib/format";

type Alert = { id: string; dealId: string; address: string; type: string; humanDue: string; reason: string; partyId: string | null; partyName: string | null };
type Brief = {
  digest: string;
  sourceLabel: string;
  dueToday: { dealId: string; address: string; type: string; humanDue: string }[];
  atRisk: Alert[];
  missingDocuments: { dealId: string; address: string; missing: string[] }[];
  quietClients: { dealId: string; address: string; name: string; partyId: string }[];
  sending: boolean;
};

export default function BriefingPage() {
  const [brief, setBrief] = useState<Brief | null>(null);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    api<Brief>("/dealsteward/briefing").then(setBrief).catch((err: Error) => setError(err.message));
    api<{ alerts: Alert[] }>("/dealsteward/risk-alerts").then((data) => setAlerts(data.alerts)).catch(() => setAlerts([]));
  }, []);

  async function draft(alert: Alert, channel: "sms" | "email") {
    setError("");
    const saved = await api<{ status: string; sent: boolean }>(`/dealsteward/risk-alerts/draft`, { method: "POST", body: JSON.stringify({ dealId: alert.dealId, type: alert.type, channel, partyId: alert.partyId }) });
    setNote(saved.sent ? "Sent." : `Draft saved for ${alert.partyName || "that person"}. It is not sent until you approve it.`);
  }

  return (
    <div className="mx-auto max-w-3xl" data-testid="briefing-screen">
      <PageHeader title="Morning briefing" detail="Due today, the next 7 days, missing documents, and clients you have not contacted. Email stays off unless you save a draft." />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      {!brief ? <p className="text-sm text-muted">Loading the briefing…</p> : (
        <div className="space-y-4">
          <section className="rounded-xl border border-line bg-panel p-4">
            <p className="text-xs uppercase tracking-wide text-brass" data-testid="briefing-source">{brief.sourceLabel}</p>
            <p className="mt-2 text-sm" data-testid="briefing-digest">{brief.digest}</p>
            <p className="mt-2 text-xs text-muted">{brief.sending ? "Sending is on." : "Sending is off. A draft is not delivered."}</p>
            <button className="mt-3 rounded-full bg-ink px-4 py-2 text-sm text-white" type="button" data-testid="briefing-email" onClick={() => api<{ status: string; note: string }>("/dealsteward/briefing/email-draft", { method: "POST" }).then((saved) => setNote(saved.note)).catch((err: Error) => setError(err.message))}>Save email draft</button>
            {note ? <p className="mt-2 text-sm" data-testid="briefing-note">{note}</p> : null}
          </section>
          <section className="rounded-xl border border-line bg-panel p-4" data-testid="risk-alerts">
            <h2 className="text-lg font-semibold">Deadline risks</h2>
            {alerts.length === 0 ? <p className="mt-2 text-sm text-muted">No missing-document risks in the next 7 days.</p> : alerts.map((alert) => (
              <div key={alert.id} className="mt-3 border-t border-line pt-3 text-sm">
                <Link href={`/deals/${alert.dealId}`} className="font-medium">{displayAddress(alert.address)}</Link>
                <p>{alert.type.replaceAll("_", " ")} · {alert.humanDue}</p>
                <p className="text-muted">{alert.reason}</p>
                <div className="mt-2 flex gap-2">
                  <button className="rounded-full bg-teal px-3 py-1 text-xs font-semibold text-white" type="button" onClick={() => draft(alert, "sms").catch((err: Error) => setError(err.message))}>Draft a text to {alert.partyName || "the client"}</button>
                  <button className="rounded-full border border-line px-3 py-1 text-xs" type="button" onClick={() => draft(alert, "email").catch((err: Error) => setError(err.message))}>Draft an email</button>
                </div>
              </div>
            ))}
          </section>
          <section className="rounded-xl border border-line bg-panel p-4">
            <h2 className="text-lg font-semibold">Missing documents</h2>
            {brief.missingDocuments.length === 0 ? <p className="mt-2 text-sm text-muted">Nothing missing on the files you can see.</p> : brief.missingDocuments.map((row) => (
              <p key={row.dealId} className="mt-2 text-sm"><Link href={`/deals/${row.dealId}`}>{displayAddress(row.address)}</Link> · {row.missing.join(", ")}</p>
            ))}
          </section>
          <section className="rounded-xl border border-line bg-panel p-4">
            <h2 className="text-lg font-semibold">Not contacted in 7 days</h2>
            {brief.quietClients.length === 0 ? <p className="mt-2 text-sm text-muted">Recent messages cover your clients.</p> : brief.quietClients.map((row) => (
              <p key={row.partyId} className="mt-2 text-sm"><Link href={`/messages/${row.partyId}`}>{row.name}</Link> · {displayAddress(row.address)}</p>
            ))}
          </section>
        </div>
      )}
    </div>
  );
}
