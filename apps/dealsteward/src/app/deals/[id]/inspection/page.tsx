"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { DealNav } from "@/components/Shell";
import { api } from "@/lib/api";

type Issue = { title: string; severity: string; costRange: string | null; quote: string };
type Summary = { id: string; issues: Issue[]; repairRequest: string; sourceLabel: string; address?: string };

export default function InspectionPage() {
  const params = useParams<{ id: string }>();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [text, setText] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  function load() {
    return api<{ summary: Summary | null }>(`/dealsteward/deals/${params.id}/inspection-summary`).then((data) => setSummary(data.summary));
  }

  useEffect(() => { load().catch((err: Error) => setError(err.message)); }, [params.id]);

  return (
    <div className="mx-auto max-w-3xl" data-testid="inspection-screen">
      <h1 className="text-3xl">Inspection summary</h1>
      <p className="text-sm text-muted">Our own notes from the report. Cost stays unknown unless the report states it. This is not a licensed form.</p>
      <DealNav id={params.id} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <textarea className="min-h-24 w-full rounded-lg border border-line px-3 py-2 text-sm" placeholder="Paste the inspection report text" value={text} onChange={(event) => setText(event.target.value)} />
      <button className="mt-2 rounded-full bg-teal px-4 py-2 text-sm text-white" type="button" onClick={() => api<{ id: string; issues: Issue[]; repairRequest: string; sourceLabel: string }>(`/dealsteward/deals/${params.id}/inspection-summary`, { method: "POST", body: JSON.stringify({ text }) }).then((saved) => { setSummary(saved); setNotice("Saved on the deal for you to edit."); }).catch((err: Error) => setError(err.message))}>Summarize report</button>
      {summary ? (
        <section className="mt-4 rounded-xl border border-line bg-panel p-4">
          <p className="text-xs uppercase tracking-wide text-brass" data-testid="inspection-source">{summary.sourceLabel}</p>
          <ul className="mt-3 space-y-2 text-sm" data-testid="inspection-issues">
            {summary.issues.map((issue) => (
              <li key={issue.quote}>
                <span className="font-medium uppercase">{issue.severity}</span> · {issue.title}
                <span className="block text-muted">{issue.costRange || "Cost range unknown — not stated in the report"}</span>
                <span className="block text-muted">“{issue.quote}”</span>
              </li>
            ))}
          </ul>
          <label className="mt-4 block text-sm font-medium">Repair request draft
            <textarea className="mt-1 min-h-32 w-full rounded-lg border border-line px-3 py-2" data-testid="repair-request" value={summary.repairRequest} onChange={(event) => setSummary({ ...summary, repairRequest: event.target.value })} />
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className="rounded-full border border-line px-3 py-1 text-sm" type="button" onClick={() => api(`/dealsteward/deals/${params.id}/inspection-summary/${summary.id}`, { method: "PUT", body: JSON.stringify({ repairRequest: summary.repairRequest }) }).then(() => setNotice("Edits saved on the deal.")).catch((err: Error) => setError(err.message))}>Save edits</button>
            <button className="rounded-full bg-ink px-3 py-1 text-sm text-white" type="button" data-testid="repair-draft" onClick={() => api<{ status: string; sent: boolean }>(`/dealsteward/deals/${params.id}/inspection-summary/${summary.id}/repair-draft`, { method: "POST" }).then((saved) => setNotice(saved.sent ? "Sent." : "Repair request saved as a draft. It is not sent.")).catch((err: Error) => setError(err.message))}>Draft the repair request</button>
          </div>
        </section>
      ) : null}
      {notice ? <p className="mt-3 text-sm" data-testid="inspection-note">{notice}</p> : null}
    </div>
  );
}
