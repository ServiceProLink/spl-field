"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { SourceSelect, useLeadSources } from "@/components/pickers";
import { api } from "@/lib/api";
import { money, prettyDate } from "@/lib/palette";

type Lead = { id: string; number: string; firstName: string; lastName: string; phone: string | null; status: string; source: string | null; value: number; createdAt: string; ai?: { conversationId: string; status: string; label: string } | null };

const AI_TONE: Record<string, string> = { active: "bg-tint text-accent", booked: "bg-[#e8f5e9] text-[#1b5e20]", handed_off: "bg-[#fff3e0] text-[#8a4b00]", taken_over: "bg-[#ede7f6] text-[#4527a0]", closed: "bg-search text-muted" };

export default function LeadsPage() {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [filter, setFilter] = useState("");
  const [note, setNote] = useState("");
  const { sources } = useLeadSources();
  useEffect(() => { api<{ leads: Lead[] }>("/leads").then((data) => setLeads(data.leads)).catch(() => setLeads([])); }, []);
  const shown = filter ? leads.filter((lead) => (lead.source ?? "") === filter) : leads;

  async function setSource(lead: Lead, source: string) {
    try {
      await api(`/leads/${lead.id}`, { method: "PATCH", body: JSON.stringify({ source: source || null }) });
      setLeads((list) => list.map((item) => (item.id === lead.id ? { ...item, source: source || null } : item)));
      setNote(`${lead.number} source set to ${source || "none"}.`);
    } catch (err) {
      setNote(err instanceof Error ? err.message : "That didn't save.");
    }
  }
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h1 className="text-2xl font-medium">Leads <span className="text-sm text-muted">{shown.length} records</span></h1>
        <select aria-label="Filter by source" className="h-8 rounded-full border border-line bg-white px-3 text-[12px]" value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="">All sources</option>
          {sources.map((source) => <option key={source.id} value={source.name}>{source.name}</option>)}
        </select>
        {leads.some((lead) => lead.ai) ? <Link className="rounded-full bg-accent px-3 py-1.5 text-[11px] font-semibold text-white" href="/ai-rep">AI rep inbox ({leads.filter((lead) => lead.ai && (lead.ai.status === "handed_off" || lead.ai.status === "active")).length} live)</Link> : null}
      </div>
      {note ? <p className="mt-2 rounded bg-tint px-3 py-2 text-xs">{note}</p> : null}
      <div className="mt-3 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="min-w-full text-left text-[12px]">
          <thead className="text-[10px] uppercase text-muted"><tr><th className="px-3 py-2">Lead #</th><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Phone</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">AI rep</th><th className="px-3 py-2">Source</th><th className="px-3 py-2">Created</th><th className="px-3 py-2">Value</th></tr></thead>
          <tbody>
            {shown.map((lead) => (
              <tr key={lead.id} className="border-t border-line">
                <td className="px-3 py-2">{lead.number}</td>
                <td className="px-3 py-2">{lead.firstName} {lead.lastName}</td>
                <td className="px-3 py-2">{lead.phone}</td>
                <td className="px-3 py-2">{lead.status}</td>
                <td className="px-3 py-2">
                  {lead.ai ? (
                    <span className="flex items-center gap-2">
                      <Link href={`/ai-rep?c=${lead.ai.conversationId}`} className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${AI_TONE[lead.ai.status] ?? ""}`}>{lead.ai.label}</Link>
                      {lead.ai.status === "active" || lead.ai.status === "handed_off" ? <Link href={`/ai-rep?c=${lead.ai.conversationId}`} className="text-[10px] font-semibold text-attention">Take over</Link> : null}
                    </span>
                  ) : <span className="text-muted">–</span>}
                </td>
                <td className="px-3 py-1"><SourceSelect value={lead.source} onChange={(value) => void setSource(lead, value)} label={`Lead source for ${lead.number}`} className="h-7 rounded border border-line bg-white px-1 text-[12px]" /></td>
                <td className="px-3 py-2">{prettyDate(lead.createdAt)}</td>
                <td className="px-3 py-2">{money(lead.value)}</td>
              </tr>
            ))}
            {leads.length === 0 ? <tr><td className="px-3 py-6 text-center text-muted" colSpan={8}>No leads yet. Connectors are off until the office turns one on.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
