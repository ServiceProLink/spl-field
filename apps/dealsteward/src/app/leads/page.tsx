"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import { displayAddress } from "@/lib/format";

type Lead = { dealId: string; address: string; name: string; source: string | null; score: string; reasons: string[]; reply: string | null; draftId: string | null; sourceLabel: string; sent: boolean };

export default function LeadsPage() {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ leads: Lead[] }>("/dealsteward/leads").then((data) => setLeads(data.leads)).catch((err: Error) => setError(err.message));
  }, []);

  return (
    <div className="mx-auto max-w-3xl" data-testid="lead-inbox">
      <PageHeader title="Lead inbox" detail="A first reply is saved as a draft. Nothing is texted until you approve it." />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <ul className="space-y-3">
        {leads.map((lead) => (
          <li key={lead.dealId} className="rounded-xl border border-line bg-panel p-4" data-testid={`lead-${lead.score}`}>
            <div className="flex items-center justify-between gap-2">
              <Link href={`/deals/${lead.dealId}`} className="font-semibold">{lead.name}</Link>
              <span className="rounded-full bg-sand px-2 py-0.5 text-xs uppercase">{lead.score}</span>
            </div>
            <p className="text-sm text-muted">{displayAddress(lead.address)}{lead.source ? ` · ${lead.source}` : ""}</p>
            <p className="mt-2 text-sm">{lead.reasons.join(" ")}</p>
            {lead.reply ? <p className="mt-2 rounded-lg bg-white px-3 py-2 text-sm" data-testid="lead-reply">{lead.reply}</p> : null}
            <p className="mt-2 text-xs text-muted">{lead.sourceLabel} · {lead.sent ? "Sent" : "Draft only"}</p>
          </li>
        ))}
      </ul>
      {leads.length === 0 && !error ? <p className="text-sm text-muted">No leads on your files.</p> : null}
    </div>
  );
}
