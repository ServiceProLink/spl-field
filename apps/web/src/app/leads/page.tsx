"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { SourceSelect, useLeadSources } from "@/components/pickers";
import { displayPhone } from "@serviceprolink/shared";
import { api } from "@/lib/api";
import { DeleteButton } from "@/components/confirm-delete";
import { money, prettyDate } from "@/lib/palette";
import { CompletenessPill, MissingInfoDraftDialog } from "@/components/lead-completeness";
import { LeadDetailDrawer, type LeadDetailRecord } from "@/components/lead-detail";
import type { LeadCompleteness, LeadMissingField } from "@serviceprolink/shared";

type Lead = LeadDetailRecord & { completeness?: LeadCompleteness; missingFields?: LeadMissingField[] };

const AI_TONE: Record<string, string> = { active: "bg-tint text-accent", booked: "bg-[#e8f5e9] text-[#1b5e20]", handed_off: "bg-[#fff3e0] text-[#8a4b00]", taken_over: "bg-[#ede7f6] text-[#4527a0]", closed: "bg-search text-muted" };

export default function LeadsPage() {
  const router = useRouter();
  async function convertLead(leadId: string, target: "estimate" | "job") {
    try {
      const result = await api<{ estimateId?: string; jobId?: string }>(`/leads/${leadId}/convert`, { method: "POST", body: JSON.stringify({ target }) });
      if (target === "estimate" && result.estimateId) router.push(`/estimates/${result.estimateId}`);
      else if (target === "job" && result.jobId) router.push(`/jobs/${result.jobId}`);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "The lead didn't convert.");
    }
  }

  const [leads, setLeads] = useState<Lead[]>([]);
  const [filter, setFilter] = useState("");
  const [note, setNote] = useState("");
  const [viewing, setViewing] = useState<Lead | null>(null);
  const [editOnOpen, setEditOnOpen] = useState(false);
  const [drafting, setDrafting] = useState<Lead | null>(null);
  const { sources } = useLeadSources();
  // Lead convert, edit and delete are office-only in the API ("Only the office can ..."), even though crew have add/edit jobs
  // turned on for their own jobs. Hide those buttons for field crew (QA R20).
  const [canConvert, setCanConvert] = useState(true);
  useEffect(() => { api<{ features?: { office?: boolean } }>("/auth/me").then((me) => setCanConvert(me.features?.office !== false)).catch(() => undefined); }, []);
  function load() { api<{ leads: Lead[] }>("/leads").then((data) => setLeads(data.leads)).catch(() => setLeads([])); }
  useEffect(load, []);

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

  function openLead(lead: Lead, edit = false) {
    setEditOnOpen(edit);
    setViewing(lead);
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
      {drafting ? <MissingInfoDraftDialog lead={{ id: drafting.id, number: drafting.number, name: `${drafting.firstName} ${drafting.lastName}`.trim(), email: drafting.email, phone: drafting.phone }} onClose={() => setDrafting(null)} onSent={(message) => { setNote(message); load(); }} /> : null}
      {viewing ? (
        <LeadDetailDrawer
          leadId={viewing.id}
          seed={viewing}
          canConvert={canConvert}
          startInEdit={editOnOpen}
          onClose={() => { setViewing(null); setEditOnOpen(false); }}
          onChanged={(message) => { if (message) setNote(message); load(); }}
          onDeleted={() => { setViewing(null); load(); }}
        />
      ) : null}
      <div className="spl-table-wrap mt-3 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="w-full table-fixed text-left text-[12px]">
          <colgroup>
            <col className="w-[4.25rem]" />
            <col className="w-[7.75rem]" />
            <col className="w-[7.25rem]" />
            <col className="w-[5.75rem]" />
            <col className="w-[7.75rem]" />
            <col className="w-[4.75rem]" />
            <col className="w-[8.75rem]" />
            <col className="w-[6.25rem]" />
            <col className="w-[4.75rem]" />
            <col className="w-[8.75rem]" />
          </colgroup>
          <thead className="text-[10px] uppercase text-muted"><tr><th className="px-2 py-2">Lead #</th><th className="px-2 py-2">Customer</th><th className="px-2 py-2">Phone</th><th className="px-2 py-2">Status</th><th className="px-2 py-2">Info</th><th className="px-2 py-2">AI rep</th><th className="px-2 py-2">Source</th><th className="whitespace-nowrap px-2 py-2">Created</th><th className="whitespace-nowrap px-2 py-2">Value</th><th className="whitespace-nowrap px-2 py-2 text-right">Actions</th></tr></thead>
          <tbody>
            {shown.map((lead) => (
              <tr key={lead.id} className="cursor-pointer border-t border-line hover:bg-paper" data-testid={`lead-row-${lead.id}`} onClick={() => openLead(lead)}>
                <td className="px-2 py-2">
                  <button type="button" className="font-semibold text-accent" data-testid={`lead-open-${lead.id}`} onClick={(event) => { event.stopPropagation(); openLead(lead); }}>{lead.number}</button>
                </td>
                <td className="px-2 py-2">
                  <button type="button" className="text-left font-medium" onClick={(event) => { event.stopPropagation(); openLead(lead); }}>{lead.firstName} {lead.lastName}</button>
                </td>
                <td className="whitespace-nowrap px-2 py-2">{lead.phone ? displayPhone(lead.phone) : ""}</td>
                <td className="px-2 py-2">{lead.status}</td>
                <td className="px-2 py-2" onClick={(event) => event.stopPropagation()}>
                  <div className="flex flex-col items-start gap-1">
                    <CompletenessPill completeness={lead.completeness} missingFields={lead.missingFields} />
                    {canConvert && (lead.completeness === "red" || lead.completeness === "yellow") && (lead.email || lead.phone) ? <button type="button" className="text-[10px] font-semibold text-accent" data-testid={`lead-draft-missing-${lead.id}`} onClick={() => setDrafting(lead)}>Draft missing-info reply</button> : null}
                  </div>
                </td>
                <td className="px-2 py-2" onClick={(event) => event.stopPropagation()}>
                  {lead.ai ? (
                    <span className="flex flex-col items-start gap-1">
                      <Link href={`/ai-rep?c=${lead.ai.conversationId}`} className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${AI_TONE[lead.ai.status] ?? ""}`}>{lead.ai.label}</Link>
                      {lead.ai.status === "active" || lead.ai.status === "handed_off" ? <Link href={`/ai-rep?c=${lead.ai.conversationId}`} className="text-[10px] font-semibold text-attention">Take over</Link> : null}
                    </span>
                  ) : <span className="text-muted">–</span>}
                </td>
                <td className="px-2 py-1" onClick={(event) => event.stopPropagation()}>
                  <SourceSelect value={lead.source} onChange={(value) => void setSource(lead, value)} label={`Lead source for ${lead.number}`} className="h-7 w-full max-w-[9.25rem] truncate rounded border border-line bg-white px-1 text-[12px]" />
                </td>
                <td className="whitespace-nowrap px-2 py-2">{prettyDate(lead.createdAt)}</td>
                <td className="whitespace-nowrap px-2 py-2">{money(lead.value)}</td>
                <td className="px-2 py-2 text-right" data-testid={`lead-actions-${lead.id}`} onClick={(event) => event.stopPropagation()}>
                  {/* max-content tracks so To estimate / To job / Edit / Delete keep their own width instead of shrinking into each other. */}
                  <div className="ml-auto grid w-max max-w-full grid-cols-[max-content] justify-items-end gap-y-1 sm:grid-cols-[max-content_max-content] sm:gap-x-2">
                    {canConvert ? <><button type="button" className="rounded-full px-1.5 py-0.5 text-accent hover:bg-tint" title="Convert to estimate" data-testid={`lead-convert-estimate-${lead.id}`} onClick={() => void convertLead(lead.id, "estimate")}>To estimate</button>
                    <button type="button" className="rounded-full px-1.5 py-0.5 text-accent hover:bg-tint" title="Convert to job" data-testid={`lead-convert-job-${lead.id}`} onClick={() => void convertLead(lead.id, "job")}>To job</button></> : null}
                    {canConvert ? <>
                    <button type="button" className="rounded-full px-1.5 py-0.5 text-accent hover:bg-tint" data-testid={`lead-edit-${lead.id}`} onClick={() => openLead(lead, true)}>Edit</button>
                    <DeleteButton kind="lead" id={lead.id} noun="lead" variant="ghost" className="h-6 px-2 text-[11px] text-attention" onDeleted={() => { setViewing(null); load(); }} />
                    </> : null}
                  </div>
                </td>
              </tr>
            ))}
            {leads.length === 0 ? <tr><td className="px-3 py-6 text-center text-muted" colSpan={10}>No leads yet. Connectors are off until the office turns one on.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
