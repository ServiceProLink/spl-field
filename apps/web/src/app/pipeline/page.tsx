"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api, type Job } from "@/lib/api";
import { initials, money, prettyDate } from "@/lib/palette";

type Lead = { id: string; number: string; firstName: string; lastName: string; status: string; value: number; source: string | null; city: string | null; createdAt: string; lastActivityAt: string; assigneeName: string | null; archived: boolean; notes: string | null; ai?: { conversationId: string; status: string; label: string } | null };
type Estimate = { id: string; number: string; status: string; total: number; createdAt: string; pipelineStage?: string | null; customer: { firstName: string; lastName: string } | null; leadSource: string | null; scheduledStart: string | null; assignee: { name: string } | null };
type Board = "leads" | "estimates" | "jobs";

const STAGES: Record<Board, string[]> = {
  leads: ["New Lead", "First Contact", "Second Contact", "Third Contact", "On Hold", "Won", "Lost"],
  estimates: ["Unscheduled", "Scheduled", "In Progress", "Completed", "Sent", "Awaiting approval", "Customer approved", "Pro approved", "Lost", "Created on Job"],
  jobs: ["Unscheduled", "Scheduled", "On my way", "In Progress", "Completed", "Invoice Sent", "Paid", "On Hold", "Canceled"],
};

export default function PipelinePage() {
  const [tab, setTab] = useState<Board>("leads");
  const [mode, setMode] = useState<"board" | "table">("board");
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState(false);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [estimates, setEstimates] = useState<Estimate[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);

  function load() {
    api<{ leads: Lead[]; estimates: Estimate[]; jobs: Job[] }>("/pipeline").then((data) => {
      setLeads(data.leads);
      setEstimates(data.estimates);
      setJobs(data.jobs);
    }).catch(() => undefined);
  }
  useEffect(() => { load(); }, []);

  const cards = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (tab === "leads") {
      return leads.filter((lead) => (archived ? lead.archived : !lead.archived) && (!needle || `${lead.number} ${lead.firstName} ${lead.lastName}`.toLowerCase().includes(needle))).map((lead) => ({
        id: lead.id, stage: lead.status, number: lead.number, customer: `${lead.firstName} ${lead.lastName}`.trim(), value: lead.value, source: lead.source, activity: lead.lastActivityAt, created: lead.createdAt, href: lead.ai ? `/ai-rep?c=${lead.ai.conversationId}` : "/leads", description: lead.notes || "", assignee: lead.assigneeName, ai: lead.ai?.label ?? null,
      }));
    }
    if (tab === "estimates") {
      return estimates.filter((item) => !needle || `${item.number} ${item.customer?.firstName ?? ""}`.toLowerCase().includes(needle)).map((item) => ({
        id: item.id, stage: item.pipelineStage || estimateStage(item), number: item.number, customer: item.customer ? `${item.customer.firstName} ${item.customer.lastName}` : "", value: item.total, source: item.leadSource, activity: item.createdAt, created: item.createdAt, href: `/estimates/${item.id}`, description: "Sample coating", assignee: item.assignee?.name ?? null,
      }));
    }
    return jobs.filter((job) => !needle || `${job.number} ${job.customer.firstName}`.toLowerCase().includes(needle)).map((job) => ({
      id: job.id, stage: job.pipelineStage || jobStage(job), number: job.number, customer: `${job.customer.firstName} ${job.customer.lastName}`, value: job.monetaryValue ?? 0, source: job.source, activity: job.scheduledStart || job.updatedAt, created: job.updatedAt, href: `/jobs/${job.id}`, description: job.title, assignee: job.assigneeName || job.crew?.name || null,
    }));
  }, [tab, leads, estimates, jobs, query, archived]);

  async function drop(raw: string, stage: string) {
    const [kind, id] = raw.includes(":") ? raw.split(":") : [tab, raw];
    if (kind === "leads") await api(`/leads/${id}`, { method: "PATCH", body: JSON.stringify({ status: stage }) });
    if (kind === "estimates") await api(`/estimates/${id}`, { method: "PATCH", body: JSON.stringify({ pipelineStage: stage }) });
    if (kind === "jobs") await api(`/jobs/${id}/stage`, { method: "PATCH", body: JSON.stringify({ pipelineStage: stage }) });
    load();
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-medium">Pipeline</h1>
        <div className="flex items-center gap-2 text-[11px]">
          <Link href="/settings/automations" className="rounded-full border border-line bg-white px-3 py-1" title="Automations">Automations</Link>
          <Link href="/settings/integrations" className="rounded-full border border-line bg-white px-3 py-1" title="Settings">Settings</Link>
          <button className={`rounded-full px-3 py-1 ${mode === "board" ? "bg-accent text-white" : "bg-white"}`} type="button" onClick={() => setMode("board")}>Board</button>
          <button className={`rounded-full px-3 py-1 ${mode === "table" ? "bg-accent text-white" : "bg-white"}`} type="button" onClick={() => setMode("table")}>Table</button>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {(["leads", "estimates", "jobs"] as const).map((item) => (
          <button key={item} className={`rounded-full px-3 py-1 text-[12px] ${tab === item ? "bg-tint font-semibold" : ""}`} type="button" onClick={() => setTab(item)}>{item[0].toUpperCase() + item.slice(1)}</button>
        ))}
        <select className="h-8 rounded-full border border-line bg-white px-3 text-[11px]" aria-label="Search field" defaultValue="number"><option value="number">{tab === "leads" ? "Lead # (exact match)" : "Number"}</option></select>
        <input className="h-8 rounded-full border border-line px-3 text-[11px]" placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} />
        <button className="rounded-full border border-line bg-white px-3 py-1 text-[11px]" type="button">Filter</button>
        <button className="text-[11px] text-accent" type="button" onClick={() => setArchived((value) => !value)}>{archived ? "Hide archived items" : "View archived items"}</button>
      </div>
      {mode === "board" ? (
        <div className="mt-4 flex gap-3 overflow-x-auto pb-4">
          {STAGES[tab].map((stage) => {
            const column = cards.filter((card) => card.stage === stage);
            const total = column.reduce((sum, card) => sum + card.value, 0);
            return (
              <section key={stage} className="w-60 shrink-0 rounded-lg bg-[#eef1f8] p-2" onDragOver={(event) => event.preventDefault()} onDrop={(event) => void drop(event.dataTransfer.getData("text/plain"), stage)}>
                <p className="text-[12px] font-semibold">{stage}</p>
                <p className="text-[10px] text-muted">{column.length} · {money(total)}</p>
                <div className="mt-2 space-y-2">
                  {column.map((card) => (
                    <Link key={card.id} href={card.href} draggable onDragStart={(event) => event.dataTransfer.setData("text/plain", `${tab}:${card.id}`)} className="block rounded-md bg-white p-2 text-[12px] shadow-sm">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-semibold">{card.customer || "Unnamed"}</p>
                          <p className="text-accent">{card.number}</p>
                        </div>
                        <span className="grid h-6 w-6 place-items-center rounded-full bg-accent text-[9px] text-white" title={card.assignee || "Unassigned"}>{initials(card.assignee || "?")}</span>
                      </div>
                      <p className="mt-1">{money(card.value)}{(card as { ai?: string | null }).ai ? <span className="ml-1 rounded-full bg-tint px-1.5 py-0.5 text-[9px] font-semibold text-accent">AI · {(card as { ai?: string | null }).ai}</span> : null}</p>
                      <p className="text-[10px] text-muted">{card.source || "No source"} · {ageLabel(card.created)} · {card.assignee || "Unassigned"}</p>
                    </Link>
                  ))}
                  {column.length === 0 ? <p className="px-1 py-4 text-center text-[10px] text-muted">Empty</p> : null}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-white">
          <table className="min-w-full text-left text-[12px]">
            <thead className="text-[10px] uppercase text-muted"><tr>{["Number", "Customer", "Description", "Lead source", "Status", "Tags", "Last activity", "Created", "Assignee", "Value"].map((heading) => <th key={heading} className="px-3 py-2">{heading}</th>)}</tr></thead>
            <tbody>
              {cards.map((card) => (
                <tr key={card.id} className="border-t border-line">
                  <td className="px-3 py-2"><Link className="text-accent" href={card.href}>{card.number}</Link></td>
                  <td className="px-3 py-2">{card.customer}</td>
                  <td className="px-3 py-2">{card.description}</td>
                  <td className="px-3 py-2">{card.source}</td>
                  <td className="px-3 py-2">{card.stage}</td>
                  <td className="px-3 py-2">{(card as { ai?: string | null }).ai ? <span className="rounded-full bg-tint px-2 py-0.5 text-[10px] font-semibold text-accent">AI · {(card as { ai?: string | null }).ai}</span> : null}</td>
                  <td className="px-3 py-2">{prettyDate(card.activity)}</td>
                  <td className="px-3 py-2">{prettyDate(card.created)}</td>
                  <td className="px-3 py-2">{card.assignee ? initials(card.assignee) : ""}</td>
                  <td className="px-3 py-2">{money(card.value)}</td>
                </tr>
              ))}
              {cards.length === 0 ? <tr><td className="px-3 py-6 text-center text-muted" colSpan={10}>No cards in this view.</td></tr> : null}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ageLabel(value: string | null | undefined): string {
  if (!value) return "New";
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return "New";
  const days = Math.max(0, Math.floor((Date.now() - then) / 86400000));
  return days === 0 ? "Today" : `${days}d`;
}

function estimateStage(item: Estimate): string {
  if (item.status === "awaiting_approval") return "Awaiting approval";
  if (item.status === "customer_approved") return "Customer approved";
  if (item.status === "unscheduled") return "Unscheduled";
  if (item.scheduledStart) return "Scheduled";
  return "Unscheduled";
}

function jobStage(job: Job): string {
  if (!job.scheduledStart && job.status !== "complete") return "Unscheduled";
  if (job.status === "en_route") return "On my way";
  if (job.status === "in_progress") return "In Progress";
  if (job.status === "complete") return "Completed";
  return "Scheduled";
}
