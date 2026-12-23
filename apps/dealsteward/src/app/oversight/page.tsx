"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, getToken } from "@/lib/api";
import { displayAddress } from "@/lib/format";
import { FileReviewQueue } from "@/components/OfficePanels";

type StageCount = { id: string; label: string; count: number };
type AgentRow = {
  id: string;
  name: string;
  email: string;
  roleLabel: string;
  activeDeals: number;
  closedDeals: number;
  byStage: { label: string; count: number }[];
  readinessPercent: number | null;
  readinessLabel: string;
  missingDocs: number;
  pendingSignOffs: number;
  overdueDeadlines: number;
  upcomingDeadlines: number;
  blockers?: string[];
};
type DealCard = {
  id: string;
  propertyAddress: string;
  agentName: string;
  sideLabel: string;
  stageLabel: string;
  priceLabel: string | null;
  mlsLabel: string | null;
  clientName: string | null;
  complianceLabel: string;
  missingDocuments: string[];
  attention: string[];
  tone: "danger" | "warn" | "good" | "neutral";
  readinessPercent: number | null;
  blockers?: string[];
};
type Board = {
  brokerage: string;
  asOfLabel: string;
  summary: {
    activeDeals: number;
    byStage: StageCount[];
    needsSignOff: number;
    missingRequiredDocs: number;
    overdueDeadlines: number;
    upcomingDeadlines: number;
  };
  agents: AgentRow[];
  deals: DealCard[];
};
type Packet = {
  deal: DealCard;
  packetRequired: boolean;
  notes: string | null;
  documents: { id: string; name: string; categoryLabel: string; version: number; reviewLabel: string; notes: string | null }[];
  requiredDocuments: { label: string; present: boolean }[];
  deadlines: { label: string; dueLabel: string; stateLabel: string; tone: DealCard["tone"] }[];
  blockers?: string[];
};

const FILTERS = [
  ["all", "All"],
  ["sign_off", "Needs sign-off"],
  ["missing_docs", "Missing documents"],
  ["overdue", "Overdue deadlines"],
] as const;

type Attention = (typeof FILTERS)[number][0];

function toneClass(tone: DealCard["tone"]): string {
  if (tone === "danger") return "border-coral";
  if (tone === "warn") return "border-brass";
  if (tone === "good") return "border-teal";
  return "border-line";
}

function ReadyBar({ percent }: { percent: number | null }) {
  if (percent == null) return null;
  const color = percent >= 90 ? "bg-teal" : percent >= 50 ? "bg-brass" : "bg-coral";
  return (
    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-sand" aria-hidden>
      <div className={`h-full ${color}`} style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} />
    </div>
  );
}

function dealWord(count: number): string {
  return count === 1 ? "1 active deal" : `${count} active deals`;
}

export default function OversightPage() {
  const router = useRouter();
  const [board, setBoard] = useState<Board | null>(null);
  const [packet, setPacket] = useState<Packet | null>(null);
  const [attention, setAttention] = useState<Attention>("all");
  const [agentId, setAgentId] = useState("");
  const [stage, setStage] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  async function loadBoard(next?: { attention?: Attention; agentId?: string; stage?: string }) {
    const params = new URLSearchParams();
    const attentionValue = next?.attention ?? attention;
    const agentValue = next?.agentId ?? agentId;
    const stageValue = next?.stage ?? stage;
    if (attentionValue !== "all") params.set("attention", attentionValue);
    if (agentValue) params.set("agentId", agentValue);
    if (stageValue) params.set("stage", stageValue);
    const query = params.toString();
    const data = await api<Board>(`/dealsteward/oversight${query ? `?${query}` : ""}`);
    setBoard(data);
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    const deal = new URLSearchParams(window.location.search).get("deal");
    loadBoard()
      .then(() => {
        if (deal) return openDeal(deal);
      })
      .catch((err: Error) => setError(err.message));
    // The first load uses the initial filters. Later changes call loadBoard directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  useEffect(() => {
    if (!packet) return;
    document.getElementById("oversight-packet")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [packet]);

  async function apply(next: { attention?: Attention; agentId?: string; stage?: string }) {
    if (next.attention) setAttention(next.attention);
    if (next.agentId !== undefined) setAgentId(next.agentId);
    if (next.stage !== undefined) setStage(next.stage);
    setError("");
    try {
      await loadBoard(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh the office view.");
    }
  }

  async function openDeal(id: string) {
    setError("");
    setStatus("");
    setNotes("");
    try {
      setPacket(await api<Packet>(`/dealsteward/oversight/deals/${id}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open that file.");
    }
  }

  async function act(path: string, success: string) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const next = await api<Packet>(path, { method: "POST", body: JSON.stringify({ notes }) });
      setPacket(next);
      setStatus(success);
      setNotes("");
      await loadBoard();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that.");
    } finally {
      setBusy(false);
    }
  }

  if (!board) {
    return (
      <div>
        <h1 className="ds-page-header text-3xl">Broker oversight</h1>
        <p className="mt-3 text-sm text-muted">{error || "Loading the office view…"}</p>
        {error.includes("managing broker") ? <p className="mt-2 text-sm text-muted">Your own deals stay on the pipeline.</p> : null}
      </div>
    );
  }

  const { summary } = board;
  const filtered = attention !== "all" || agentId || stage;

  return (
    <div>
      <div className="ds-page-header">
      <p className="text-xs uppercase tracking-[0.18em] text-brass">{board.brokerage}</p>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-3xl">Broker oversight</h1>
        <p className="text-sm text-muted">As of {board.asOfLabel}</p>
      </div>
      <p className="mt-2 max-w-2xl text-sm text-muted">Every agent, every file, and what still needs you.</p>
      </div>
      <FileReviewQueue />
      {error ? <p className="mt-3 text-sm text-coral">{error}</p> : null}
      {status ? <p className="mt-3 text-sm text-teal">{status}</p> : null}

      <section className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Office summary">
        <button type="button" className={`rounded-2xl border bg-panel p-4 text-left ${attention === "all" && !stage && !agentId ? "border-teal" : "border-line"}`} onClick={() => apply({ attention: "all", agentId: "", stage: "" })}>
          <p className="text-xs uppercase tracking-wide text-muted">Active deals</p>
          <p className="mt-1 text-3xl">{summary.activeDeals}</p>
          <p className="mt-1 text-xs text-muted">Still open, not yet closed</p>
        </button>
        <button type="button" className={`rounded-2xl border bg-panel p-4 text-left ${attention === "sign_off" ? "border-teal" : "border-line"}`} onClick={() => apply({ attention: attention === "sign_off" ? "all" : "sign_off" })}>
          <p className="text-xs uppercase tracking-wide text-muted">Awaiting sign-off</p>
          <p className="mt-1 text-3xl">{summary.needsSignOff}</p>
          <p className="mt-1 text-xs text-muted">Files waiting on you</p>
        </button>
        <button type="button" className={`rounded-2xl border bg-panel p-4 text-left ${attention === "missing_docs" ? "border-teal" : "border-line"}`} onClick={() => apply({ attention: attention === "missing_docs" ? "all" : "missing_docs" })}>
          <p className="text-xs uppercase tracking-wide text-muted">Files missing a document</p>
          <p className="mt-1 text-3xl">{summary.missingRequiredDocs}</p>
          <p className="mt-1 text-xs text-muted">Deals still missing a required document</p>
        </button>
        <button type="button" className={`rounded-2xl border bg-panel p-4 text-left ${attention === "overdue" ? "border-coral" : "border-line"}`} onClick={() => apply({ attention: attention === "overdue" ? "all" : "overdue" })}>
          <p className="text-xs uppercase tracking-wide text-muted">Overdue deadlines</p>
          <p className="mt-1 text-3xl">{summary.overdueDeadlines}</p>
          <p className="mt-1 text-xs text-muted">{summary.upcomingDeadlines} due in the next 7 days</p>
        </button>
      </section>

      <div className="mt-3 flex flex-wrap gap-2" aria-label="Deals by stage">
        {summary.byStage.map((item) => (
          <button
            key={item.label}
            type="button"
            className={`rounded-full border px-3 py-1 text-sm ${stage === item.id ? "border-teal bg-teal text-panel" : "border-line bg-panel"}`}
            onClick={() => apply({ stage: stage === item.id ? "" : item.id })}
          >
            {item.label} {item.count}
          </button>
        ))}
      </div>

      <section className="mt-8">
        <h2 className="text-2xl">By agent</h2>
        <p className="mt-1 text-sm text-muted">Choose an agent to see only their files.</p>
        <div className="mt-3 space-y-3 md:hidden">
          {board.agents.map((agent) => (
            <article key={agent.name} className="rounded-2xl border border-line bg-panel p-4">
              <button type="button" className="text-left" onClick={() => apply({ agentId: agent.id })}>
                <p className="font-medium">{agent.name}</p>
                <p className="text-xs text-muted">{agent.roleLabel}</p>
              </button>
              <ReadyBar percent={agent.readinessPercent} />
              <p className="mt-2 text-sm">{agent.readinessLabel}</p>
              <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
                <div><dt className="text-xs text-muted">Active</dt><dd>{agent.activeDeals}{agent.closedDeals ? ` · ${agent.closedDeals} closed` : ""}</dd></div>
                <div><dt className="text-xs text-muted">Docs still needed</dt><dd>{agent.missingDocs}</dd></div>
                <div><dt className="text-xs text-muted">Sign-offs</dt><dd>{agent.pendingSignOffs}</dd></div>
                <div><dt className="text-xs text-muted">Overdue</dt><dd>{agent.overdueDeadlines}</dd></div>
                <div><dt className="text-xs text-muted">Due this week</dt><dd>{agent.upcomingDeadlines}</dd></div>
              </dl>
              {agent.byStage.length > 0 ? <p className="mt-2 text-xs text-muted">{agent.byStage.map((item) => `${item.label} ${item.count}`).join(" · ")}</p> : null}
              {agent.blockers && agent.blockers.length > 0 ? <p className="mt-2 text-xs text-brass">{agent.blockers.join(" · ")}</p> : null}
            </article>
          ))}
        </div>
        <div className="ds-table-wrap mt-3 hidden overflow-x-auto md:block">
          <table className="w-full min-w-[44rem] border-collapse text-left text-sm">
            <caption className="sr-only">Agents at this brokerage</caption>
            <thead>
              <tr className="border-b border-line text-xs uppercase tracking-wide text-muted">
                <th className="py-2 pr-3 font-medium">Agent</th>
                <th className="py-2 pr-3 font-medium">Active</th>
                <th className="py-2 pr-3 font-medium">Readiness</th>
                <th className="py-2 pr-3 font-medium">Docs still needed</th>
                <th className="py-2 pr-3 font-medium">Sign-offs</th>
                <th className="py-2 pr-3 font-medium">Overdue</th>
                <th className="py-2 font-medium">Due this week</th>
              </tr>
            </thead>
            <tbody>
              {board.agents.map((agent) => (
                <tr key={agent.name} className="border-b border-line">
                  <td className="py-3 pr-3">
                    <button type="button" className="font-medium" onClick={() => apply({ agentId: agent.id })}>{agent.name}</button>
                    <p className="text-xs text-muted">{agent.roleLabel}{agent.byStage.length ? ` · ${agent.byStage.map((item) => `${item.label} ${item.count}`).join(", ")}` : ""}</p>
                    {agent.blockers && agent.blockers.length > 0 ? <p className="text-xs text-brass">{agent.blockers.join(" · ")}</p> : null}
                  </td>
                  <td className="py-3 pr-3">{agent.activeDeals}{agent.closedDeals ? ` + ${agent.closedDeals} closed` : ""}</td>
                  <td className="py-3 pr-3">
                    <span>{agent.readinessLabel}</span>
                    <ReadyBar percent={agent.readinessPercent} />
                  </td>
                  <td className="py-3 pr-3">{agent.missingDocs}</td>
                  <td className="py-3 pr-3">{agent.pendingSignOffs}</td>
                  <td className="py-3 pr-3">{agent.overdueDeadlines}</td>
                  <td className="py-3">{agent.upcomingDeadlines}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mt-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-2xl">Attention queue</h2>
            <p className="mt-1 text-sm text-muted">Open a file to sign off or send it back.</p>
          </div>
          {filtered ? (
            <button type="button" className="text-sm text-teal" onClick={() => apply({ attention: "all", agentId: "", stage: "" })}>
              Clear filters
            </button>
          ) : null}
        </div>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="flex flex-wrap gap-2">
            {FILTERS.map(([id, label]) => (
              <button key={id} type="button" className={`rounded-full border px-3 py-1 text-sm ${attention === id ? "border-teal bg-teal text-panel" : "border-line bg-panel"}`} onClick={() => apply({ attention: id })}>
                {label}
              </button>
            ))}
          </div>
          <label className="text-sm">
            <span className="sr-only">Agent</span>
            <select className="w-full rounded-lg border border-line bg-panel px-3 py-2 sm:w-auto" value={agentId} onChange={(event) => apply({ agentId: event.target.value })}>
              <option value="">All agents</option>
              {board.agents.map((agent) => (
                <option key={agent.name} value={agent.id}>{agent.name}</option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="sr-only">Stage</span>
            <select className="w-full rounded-lg border border-line bg-panel px-3 py-2 sm:w-auto" value={stage} onChange={(event) => apply({ stage: event.target.value })}>
              <option value="">All stages</option>
              {summary.byStage.map((item) => (
                <option key={item.label} value={item.id}>{item.label}</option>
              ))}
            </select>
          </label>
        </div>

        <div className={packet ? "mt-4 lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(18rem,0.85fr)] lg:items-start lg:gap-4" : "mt-4"}>
          {packet ? (
            <article id="oversight-packet" className="order-first mb-4 rounded-2xl border border-line bg-panel p-4 lg:sticky lg:top-4 lg:order-none lg:mb-0">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs uppercase tracking-wide text-brass">{packet.deal.sideLabel} · {packet.deal.stageLabel}</p>
                  <h3 className="text-2xl">{displayAddress(packet.deal.propertyAddress)}</h3>
                  <p className="mt-1 text-sm text-muted">
                    {packet.deal.agentName}
                    {packet.deal.clientName ? ` · ${packet.deal.clientName}` : ""}
                    {packet.deal.priceLabel ? ` · ${packet.deal.priceLabel}` : ""}
                  </p>
                  {packet.deal.mlsLabel ? <p className="text-xs text-muted">{packet.deal.mlsLabel}</p> : null}
                </div>
                <button type="button" className="text-sm text-muted" onClick={() => setPacket(null)}>Close</button>
              </div>
              {packet.blockers && packet.blockers.length > 0 ? (
                <ul className="mt-3 flex flex-wrap gap-1">
                  {packet.blockers.map((line) => <li key={line} className="rounded-full bg-sand px-2 py-1 text-xs">{line}</li>)}
                </ul>
              ) : null}
              <p className="mt-3 text-sm">{packet.deal.complianceLabel}</p>
              {packet.notes ? <p className="mt-1 text-sm text-muted">{packet.notes}</p> : null}
              {packet.packetRequired ? (
                <ul className="mt-4 space-y-1 text-sm">
                  {packet.requiredDocuments.map((item) => (
                    <li key={item.label} className={item.present ? "text-teal" : "text-coral"}>
                      {item.present ? "In the file" : "Missing"} · {item.label}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-4 text-sm text-muted">The office packet starts when the deal reaches offer. You can still review anything already uploaded.</p>
              )}
              {packet.documents.length > 0 ? (
                <ul className="mt-4 space-y-2 text-sm">
                  {packet.documents.map((doc) => (
                    <li key={`${doc.categoryLabel}-${doc.name}-${doc.version}`} className="rounded-xl bg-sand/70 px-3 py-2">
                      <p className="font-medium">{doc.name}</p>
                      <p className="text-xs text-muted">{doc.categoryLabel}, version {doc.version} · {doc.reviewLabel}{doc.notes ? ` — ${doc.notes}` : ""}</p>
                      <button
                        type="button"
                        className="mt-2 rounded-full border border-line bg-panel px-3 py-1 text-xs"
                        disabled={busy || notes.trim().length === 0}
                        onClick={() => act(`/dealsteward/oversight/documents/${doc.id}/flag`, "Asked for a new copy.")}
                      >
                        Ask for a new copy
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-4 text-sm text-muted">No documents uploaded yet.</p>
              )}
              {packet.deadlines.length > 0 ? (
                <ul className="mt-4 divide-y divide-line text-sm">
                  {packet.deadlines.map((deadline) => (
                    <li key={deadline.label + deadline.dueLabel} className="flex items-center justify-between gap-3 py-2">
                      <span>{deadline.label}</span>
                      <span className={deadline.tone === "danger" ? "text-coral" : deadline.tone === "warn" ? "text-brass" : "text-muted"}>
                        {deadline.dueLabel} · {deadline.stateLabel}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <label className="mt-4 block text-sm">
                Note to the agent
                <textarea className="mt-1 w-full rounded-lg border border-line px-3 py-2" rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Tell the agent what to fix." />
              </label>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="rounded-full bg-teal px-4 py-2 text-sm text-panel" disabled={busy} onClick={() => act(`/dealsteward/oversight/deals/${packet.deal.id}/sign-off`, "Signed off.")}>
                  Sign off
                </button>
                <button type="button" className="rounded-full border border-line px-4 py-2 text-sm" disabled={busy || notes.trim().length === 0} onClick={() => act(`/dealsteward/oversight/deals/${packet.deal.id}/request-revision`, "Revision requested.")}>
                  Request revision
                </button>
                <Link href={`/deals/${packet.deal.id}`} className="rounded-full px-3 py-2 text-sm text-teal">Open the full deal</Link>
              </div>
            </article>
          ) : null}

          <div className="space-y-3">
            {board.deals.map((deal) => (
              <article key={deal.id} className={`rounded-2xl border bg-panel p-4 ${toneClass(deal.tone)}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-xs uppercase tracking-wide text-muted">{deal.sideLabel} · {deal.stageLabel}</p>
                    <h3 className="text-xl">{displayAddress(deal.propertyAddress)}</h3>
                    <p className="mt-1 text-sm text-muted">
                      {deal.agentName}
                      {deal.clientName ? ` · ${deal.clientName}` : ""}
                      {deal.priceLabel ? ` · ${deal.priceLabel}` : ""}
                    </p>
                  </div>
                  <button type="button" className="rounded-full bg-ink px-3 py-1 text-sm text-panel" onClick={() => openDeal(deal.id)}>
                    Review file
                  </button>
                </div>
                <p className="mt-2 text-sm">{deal.complianceLabel}{deal.readinessPercent != null ? ` · ${deal.readinessPercent}% ready` : ""}</p>
                <div className="mt-2 flex flex-wrap gap-1">
                  {deal.attention.map((item) => (
                    <span key={item} className="rounded-full bg-sand px-2 py-0.5 text-xs">{item}</span>
                  ))}
                  {(deal.blockers ?? []).filter((item) => !deal.attention.includes(item)).map((item) => (
                    <span key={item} className="rounded-full bg-sand px-2 py-0.5 text-xs">{item}</span>
                  ))}
                </div>
              </article>
            ))}
            {board.deals.length === 0 ? <p className="text-sm text-muted">{filtered ? "Nothing in this view. Try another filter." : "No deals on the board yet."}</p> : null}
            <p className="text-xs text-muted">{dealWord(summary.activeDeals)} across the office. This list follows the filters above.</p>
          </div>
        </div>
      </section>
    </div>
  );
}
