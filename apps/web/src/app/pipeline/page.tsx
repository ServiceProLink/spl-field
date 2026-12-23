"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { MarkWonButton, MarkWonDialog, MoveBackDialog, WON_STAGE } from "@/components/mark-won";
import { api, ApiError, DEMO_MODE, type Job } from "@/lib/api";
import { BUILD_TAG } from "@/lib/build-tag";
import { DragTrace } from "@/lib/drag-trace";
import { initials, money, prettyDate } from "@/lib/palette";
import { pipelineMatches } from "@serviceprolink/shared";
import { useMyAccess } from "@/lib/my-access";
import { COMPLETENESS_STYLE, CompletenessPill, MissingInfoDraftDialog } from "@/components/lead-completeness";
import { LeadDetailDrawer, type LeadDetailRecord } from "@/components/lead-detail";
import type { LeadCompleteness, LeadMissingField } from "@serviceprolink/shared";

type Lead = LeadDetailRecord & { archived: boolean; archivedReason?: "manual" | "older_than_60_days" | null; lastActivityAt: string; completeness?: LeadCompleteness; missingFields?: LeadMissingField[] };
type Estimate = { id: string; number: string; status: string; total: number; jobId?: string | null; createdAt: string; pipelineStage?: string | null; customer: { firstName: string; lastName: string } | null; leadSource: string | null; scheduledStart: string | null; assignee: { name: string } | null; wonAt?: string | null; updatedAt?: string | null };
type Board = "leads" | "estimates" | "jobs";
type Card = { id: string; stage: string; number: string; customer: string; value: number; source: string | null; activity: string; created: string; href: string; description: string; assignee: string | null; ai?: string | null; jobId?: string | null; status?: string; completeness?: LeadCompleteness; missingFields?: LeadMissingField[]; phone?: string | null; email?: string | null };

const STAGES: Record<Board, string[]> = {
  leads: ["New Lead", "First Contact", "Second Contact", "Third Contact", "On Hold", "Won", "Lost"],
  estimates: ["Unscheduled", "Scheduled", "In Progress", "Completed", "Sent", "Awaiting approval", "Customer approved", "Pro approved", WON_STAGE, "Lost"],
  jobs: ["Unscheduled", "Scheduled", "On my way", "In Progress", "Completed", "Invoice Sent", "Paid", "On Hold", "Canceled"],
};

const CARD_MIME = "application/x-spl-card";
/** Won and Lost cards leave the board after this many days without a stage change (they stay in the archive). */
const ARCHIVE_DAYS = 60;
const CLOSED_STAGES = new Set(["Won", "Lost", WON_STAGE]);
const SCROLL_EDGE = 56;
const EDGE_DWELL_MS = 450;

function cardPayload(event: { dataTransfer: DataTransfer | null }) {
  const data = event.dataTransfer;
  if (!data) return "";
  return data.getData(CARD_MIME) || data.getData("text/plain");
}

export default function PipelinePage() {
  const [tab, setTab] = useState<Board>("leads");
  const [mode, setMode] = useState<"board" | "table">("board");
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState(false);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [estimates, setEstimates] = useState<Estimate[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [office, setOffice] = useState(true);
  const myAccess = useMyAccess();
  const canEditEstimates = myAccess?.canEditEstimates ?? true;
  const [winning, setWinning] = useState<{ id: string; number: string; customerName: string; total: number } | null>(null);
  const [movingBack, setMovingBack] = useState<{ id: string; number: string; target: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [active, setActive] = useState(0);
  const boardRef = useRef<HTMLDivElement>(null);
  const scrollDir = useRef(0);
  const scrollRaf = useRef(0);
  const edgeDir = useRef(0);
  const edgeSince = useRef(0);
  const didDrag = useRef(false);
  const savingRef = useRef(false);
  const [picking, setPicking] = useState<string | null>(null);
  // Leads only: All / Missing info (red + yellow) / Ready (green).
  const [leadFilter, setLeadFilter] = useState<"all" | "missing" | "ready">("all");
  const [drafting, setDrafting] = useState<Card | null>(null);
  const [info, setInfo] = useState("");
  const [viewingLead, setViewingLead] = useState<Lead | null>(null);

  function load() {
    return api<{ leads: Lead[]; estimates: Estimate[]; jobs: Job[] }>("/pipeline").then((data) => {
      setLeads(data.leads);
      setEstimates(data.estimates);
      setJobs(data.jobs);
    });
  }
  useEffect(() => {
    void load().catch(() => setNotice("The board didn't load. Refresh the page."));
  }, []);
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let tries = 0;
    const look = () => {
      api<{ features?: { office?: boolean }; user?: { role?: string } }>("/auth/me")
        .then((me) => {
          if (stopped) return;
          if (typeof me.features?.office === "boolean") setOffice(me.features.office);
          else setOffice(me.user?.role === "owner" || me.user?.role === "dispatcher");
        })
        .catch(() => {
          tries += 1;
          if (stopped || tries >= 4) return;
          timer = window.setTimeout(look, 2000);
        });
    };
    look();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const onWindowDragOver = (event: globalThis.DragEvent) => {
      if (!didDrag.current) return;
      event.preventDefault();
      autoScrollAt(event.clientX);
    };
    window.addEventListener("dragover", onWindowDragOver);
    return () => window.removeEventListener("dragover", onWindowDragOver);
  }, []);

  const stages = STAGES[tab];
  const onBoardScroll = useCallback(() => {
    if (didDrag.current) return;
    const board = boardRef.current;
    if (!board) return;
    const columns = Array.from(board.querySelectorAll<HTMLElement>("[data-stage]"));
    const left = board.scrollLeft;
    let best = 0;
    columns.forEach((column, index) => { if (Math.abs(column.offsetLeft - board.offsetLeft - left) < Math.abs(columns[best].offsetLeft - board.offsetLeft - left)) best = index; });
    setActive(best);
  }, []);
  useEffect(() => { boardRef.current?.scrollTo({ left: 0 }); setActive(0); }, [tab, mode]);

  function scrollToStage(index: number) {
    const board = boardRef.current;
    if (!board) return;
    const target = Math.max(0, Math.min(stages.length - 1, index));
    const column = board.querySelectorAll<HTMLElement>("[data-stage]")[target];
    if (column) board.scrollTo({ left: column.offsetLeft - board.offsetLeft, behavior: "smooth" });
    setActive(target);
  }

  function stopAutoScroll() {
    scrollDir.current = 0;
    edgeDir.current = 0;
    if (scrollRaf.current) cancelAnimationFrame(scrollRaf.current);
    scrollRaf.current = 0;
  }

  function autoScrollAt(clientX: number) {
    const board = boardRef.current;
    if (!board) return;
    const rect = board.getBoundingClientRect();
    const dir = clientX > rect.right - SCROLL_EDGE ? 1 : clientX < rect.left + SCROLL_EDGE ? -1 : 0;
    // Only scroll after the pointer rests near an edge for a moment, so a quick drop on a column
    // that sits at the edge of the screen lands there instead of scrolling the board away.
    if (dir !== edgeDir.current) {
      edgeDir.current = dir;
      edgeSince.current = performance.now();
    }
    scrollDir.current = dir && performance.now() - edgeSince.current > EDGE_DWELL_MS ? dir : 0;
    if (dir && !scrollDir.current && !scrollRaf.current) {
      // Re-check once the dwell time has passed even if the pointer holds still.
      window.setTimeout(() => { if (edgeDir.current === dir && didDrag.current) autoScrollAt(clientX); }, EDGE_DWELL_MS + 20);
    }
    if (!scrollDir.current || scrollRaf.current) return;
    const tick = () => {
      const element = boardRef.current;
      if (!element || !scrollDir.current) {
        scrollRaf.current = 0;
        return;
      }
      element.scrollLeft += scrollDir.current * 28;
      scrollRaf.current = requestAnimationFrame(tick);
    };
    scrollRaf.current = requestAnimationFrame(tick);
  }

  function autoScrollColumnAt(clientX: number, clientY: number) {
    const column = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>("[data-stage]");
    const scroller = column?.querySelector<HTMLElement>("[data-column-scroll]");
    if (!scroller) return;
    const rect = scroller.getBoundingClientRect();
    if (clientY < rect.top + 36) scroller.scrollTop -= 18;
    else if (clientY > rect.bottom - 36) scroller.scrollTop += 18;
  }

  function lockBoardScroll() {
    const board = boardRef.current;
    if (!board) return;
    board.classList.add("snap-none", "scroll-auto");
    board.classList.remove("snap-x", "snap-mandatory", "scroll-smooth");
  }

  function unlockBoardScroll() {
    const board = boardRef.current;
    if (!board) return;
    board.classList.remove("snap-none", "scroll-auto");
    board.classList.add("snap-x", "snap-mandatory", "scroll-smooth");
  }

  function startDrag() {
    didDrag.current = true;
    lockBoardScroll();
  }

  function endDrag() {
    stopAutoScroll();
    unlockBoardScroll();
    window.setTimeout(() => {
      didDrag.current = false;
    }, 0);
  }

  const cards = useMemo((): Card[] => {
    if (tab === "leads") {
      return leads
        .filter((lead) => (archived ? lead.archived : !lead.archived))
        .filter((lead) => leadFilter === "all" || (leadFilter === "ready" ? lead.completeness === "green" : lead.completeness === "red" || lead.completeness === "yellow"))
        .map((lead) => ({
          id: lead.id, stage: lead.status, number: lead.number, customer: `${lead.firstName} ${lead.lastName}`.trim(), value: lead.value, source: lead.source, activity: lead.lastActivityAt, created: lead.createdAt, href: lead.ai ? `/ai-rep?c=${lead.ai.conversationId}` : "/leads", description: lead.notes || "", assignee: lead.assigneeName ?? null, ai: lead.ai?.label ?? null,
          completeness: lead.completeness, missingFields: lead.missingFields ?? [], phone: lead.phone ?? null, email: lead.email ?? null,
        }));
    }
    if (tab === "estimates") {
      return estimates.filter((item) => (archived ? estimateArchived(item) : !estimateArchived(item))).map((item) => ({
        id: item.id, stage: item.jobId ? WON_STAGE : item.pipelineStage && STAGES.estimates.includes(item.pipelineStage) ? item.pipelineStage : estimateStage(item), jobId: item.jobId ?? null, status: item.status, number: item.number, customer: item.customer ? `${item.customer.firstName} ${item.customer.lastName}` : "", value: item.total, source: item.leadSource, activity: item.createdAt, created: item.createdAt, href: `/estimates/${item.id}`, description: "Sample coating", assignee: item.assignee?.name ?? null,
      }));
    }
    return jobs.map((job) => ({
      id: job.id, stage: job.pipelineStage && STAGES.jobs.includes(job.pipelineStage) ? job.pipelineStage : jobStage(job), number: job.number, customer: `${job.customer.firstName} ${job.customer.lastName}`, value: job.monetaryValue ?? 0, source: job.source, activity: job.scheduledStart || job.updatedAt, created: job.updatedAt, href: `/jobs/${job.id}`, description: job.title, assignee: job.assigneeName || job.crew?.name || null,
    }));
  }, [tab, leads, estimates, jobs, archived, leadFilter]);

  // Search across all three boards: name, phone, email, address, number, title. Shows which board and column each match is in.
  const results = useMemo(() => {
    if (query.trim().length < 2) return [];
    const any = (value: unknown) => value as Record<string, unknown>;
    const out: { board: Board; id: string; stage: string; number: string; name: string; detail: string; href: string }[] = [];
    for (const lead of leads) {
      if (pipelineMatches(query, [lead.number, lead.firstName, lead.lastName, any(lead).phone, any(lead).email, any(lead).address1, lead.city, lead.source, lead.notes])) out.push({ board: "leads", id: lead.id, stage: lead.status, number: lead.number, name: `${lead.firstName} ${lead.lastName}`.trim(), detail: [lead.city, lead.source].filter(Boolean).join(" · "), href: lead.ai ? `/ai-rep?c=${lead.ai.conversationId}` : "/leads" });
    }
    for (const item of estimates) {
      const c = any(item.customer ?? {});
      if (pipelineMatches(query, [item.number, any(item).summary, c.firstName, c.lastName, c.phone, c.email, c.address1, c.city, c.postalCode, item.assignee?.name])) out.push({ board: "estimates", id: item.id, stage: item.jobId ? WON_STAGE : item.pipelineStage && STAGES.estimates.includes(item.pipelineStage) ? item.pipelineStage : estimateStage(item), number: item.number, name: item.customer ? `${item.customer.firstName} ${item.customer.lastName}`.trim() : "No customer", detail: [String(c.address1 ?? ""), String(c.city ?? "")].filter(Boolean).join(", "), href: `/estimates/${item.id}` });
    }
    for (const job of jobs) {
      const c = any(job.customer);
      if (pipelineMatches(query, [job.number, job.title, c.firstName, c.lastName, c.phone, c.email, any(job).address1, any(job).city, any(job).postalCode, job.assigneeName, job.crew?.name])) out.push({ board: "jobs", id: job.id, stage: job.pipelineStage && STAGES.jobs.includes(job.pipelineStage) ? job.pipelineStage : jobStage(job), number: job.number, name: `${job.customer.firstName} ${job.customer.lastName}`.trim(), detail: job.title, href: `/jobs/${job.id}` });
    }
    return out;
  }, [query, leads, estimates, jobs]);
  function showInBoard(result: { board: Board; stage: string }) {
    setTab(result.board);
    setArchived(false);
    setQuery("");
    window.setTimeout(() => document.querySelector(`[data-stage="${CSS.escape(result.stage)}"]`)?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" }), 150);
  }

  // How many Won/Lost cards are in the archive, per column, for the "Showing last 60 days" note.
  const archivedCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    if (tab === "leads") leads.filter((lead) => lead.archived).forEach((lead) => { counts[lead.status] = (counts[lead.status] ?? 0) + 1; });
    if (tab === "estimates") estimates.filter(estimateArchived).forEach((item) => { const stage = currentEstimateStage(item); counts[stage] = (counts[stage] ?? 0) + 1; });
    return counts;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, leads, estimates]);

  function estimateArchived(item: Estimate): boolean {
    const stage = currentEstimateStage(item);
    if (stage !== WON_STAGE && stage !== "Lost") return false;
    const at = Date.parse(item.wonAt || item.updatedAt || item.createdAt);
    return Number.isFinite(at) && Date.now() - at > ARCHIVE_DAYS * 86_400_000;
  }

  async function setLeadArchived(id: string, value: boolean) {
    setNotice("");
    try {
      await api(`/leads/${id}`, { method: "PATCH", body: JSON.stringify({ archived: value }) });
      await load();
      setNotice("");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "That didn't save.");
    }
  }

  function currentEstimateStage(estimate: Estimate): string {
    if (estimate.jobId) return WON_STAGE;
    if (estimate.pipelineStage && STAGES.estimates.includes(estimate.pipelineStage)) return estimate.pipelineStage;
    return estimateStage(estimate);
  }

  function paint(kind: Board, id: string, stage: string) {
    if (kind === "leads") setLeads((rows) => rows.map((row) => (row.id === id ? { ...row, status: stage } : row)));
    if (kind === "estimates") setEstimates((rows) => rows.map((row) => (row.id === id ? { ...row, pipelineStage: stage } : row)));
    if (kind === "jobs") setJobs((rows) => rows.map((row) => (row.id === id ? { ...row, pipelineStage: stage } : row)));
  }

  async function moveCard(kind: Board, id: string, stage: string): Promise<string> {
    if (saving || savingRef.current) return "skipped:still-saving-previous-move";
    setNotice("");
    if (kind === "estimates") {
      const estimate = estimates.find((item) => item.id === id);
      const current = estimate ? currentEstimateStage(estimate) : "";
      if (stage === current) return "skipped:same-stage";
      if (stage === WON_STAGE && estimate) {
        setWinning({ id, number: estimate.number, customerName: estimate.customer ? `${estimate.customer.firstName} ${estimate.customer.lastName}` : "", total: estimate.total });
        return "dialog:mark-won";
      }
      if (current === WON_STAGE && estimate) {
        setMovingBack({ id, number: estimate.number, target: stage });
        return "dialog:move-back";
      }
    }
    if (kind === tab && cards.some((card) => card.id === id && card.stage === stage)) return "skipped:same-stage";
    const snapshot = { leads, estimates, jobs };
    paint(kind, id, stage);
    setSaving(true);
    savingRef.current = true;
    let outcome = "saved";
    try {
      if (kind === "leads") await api(`/leads/${id}`, { method: "PATCH", body: JSON.stringify({ status: stage }) });
      if (kind === "jobs") await api(`/jobs/${id}/stage`, { method: "PATCH", body: JSON.stringify({ pipelineStage: stage }) });
      if (kind === "estimates") await api(`/estimates/${id}`, { method: "PATCH", body: JSON.stringify({ pipelineStage: stage }) });
      try {
        await load();
      } catch {
        outcome = "saved:reload-failed";
        setNotice("Saved. Refresh the page if the board looks stale.");
      }
    } catch (err) {
      setLeads(snapshot.leads);
      setEstimates(snapshot.estimates);
      setJobs(snapshot.jobs);
      outcome = `error:${err instanceof ApiError ? err.status : 0}:${err instanceof Error ? err.message.slice(0, 120) : "unknown"}`;
      setNotice(err instanceof ApiError || err instanceof Error ? err.message : "That move didn't save.");
    } finally {
      setSaving(false);
      savingRef.current = false;
    }
    return outcome;
  }

  async function drop(raw: string, stage: string): Promise<string> {
    const [kind, id] = raw.includes(":") ? (raw.split(":") as [Board, string]) : [tab, raw];
    if (!id || (kind !== "leads" && kind !== "estimates" && kind !== "jobs")) return "skipped:no-card-id";
    return moveCard(kind, id, stage);
  }

  function stageFromPoint(clientX: number, clientY: number): string | null {
    const element = document.elementFromPoint(clientX, clientY);
    const column = element?.closest<HTMLElement>("[data-stage]");
    if (column?.dataset.stage) return column.dataset.stage;
    // Columns are only as tall as their cards, so a release below a short column's last card (or in
    // the gap between columns) used to find the board background and the card sprang back
    // (Michael's Edge traces, Nov 25). Fall back to the column whose left-right range holds the pointer.
    const board = boardRef.current;
    if (!board) return null;
    const area = board.getBoundingClientRect();
    if (clientY < area.top - 8 || clientX < area.left || clientX > area.right) return null;
    let best: { stage: string; distance: number } | null = null;
    board.querySelectorAll<HTMLElement>("section[data-stage]").forEach((section) => {
      const rect = section.getBoundingClientRect();
      const distance = clientX < rect.left ? rect.left - clientX : clientX > rect.right ? clientX - rect.right : 0;
      if (distance <= 12 && (!best || distance < best.distance)) best = { stage: section.dataset.stage ?? "", distance };
    });
    return (best as { stage: string; distance: number } | null)?.stage || null;
  }


  function onCardPointerDown(event: ReactPointerEvent<HTMLDivElement>, card: Card) {
    // Mouse, trackpad, touch and pen all use this pointer drag (no native HTML5 drag-and-drop:
    // real browsers cancelled drops released over a card in the target column).
    // The drop column is read where the pointer is released, or else the last column hovered,
    // so a release that arrives as pointercancel / lostpointercapture / mouseup (Windows precision
    // touchpads, pens, touch screens) or with odd coordinates still lands where the card was shown.
    if (!office || (tab === "estimates" && !canEditEstimates)) {
      // Moving an estimate card is PATCH /estimates/:id, which needs "Add and edit jobs" (Dec 10 2026).
      if (DEMO_MODE) new DragTrace({ board: tab, card: card.number, from: card.stage, pointerType: event.pointerType }).send({ result: "skipped:not-office-user" });
      return;
    }
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if ((event.target as HTMLElement).closest("select, button, input, textarea")) return;
    const trace = DEMO_MODE ? new DragTrace({ board: tab, card: card.number, from: card.stage, pointerType: event.pointerType, button: event.button, buttons: event.buttons }) : null;
    trace?.event(event.nativeEvent);
    // Stop text selection and native link/image drag from taking over the pointer.
    if (event.pointerType === "mouse") event.preventDefault();
    const pointerId = event.pointerId;
    const originX = event.clientX;
    const originY = event.clientY;
    const source = event.currentTarget;
    let started = false;
    let done = false;
    let ghost: HTMLDivElement | null = null;
    let lastStage: string | null = null;
    let lastX = originX;
    let lastY = originY;

    const mark = (stage: string | null) => {
      document.querySelectorAll<HTMLElement>("[data-drop-hover]").forEach((element) => {
        element.removeAttribute("data-drop-hover");
        element.style.outline = "";
      });
      if (!stage || stage === card.stage) return;
      document.querySelectorAll<HTMLElement>(`[data-testid=pipeline-board] section[data-stage="${CSS.escape(stage)}"]`).forEach((element) => {
        element.setAttribute("data-drop-hover", "1");
        element.style.outline = "2px dashed #1f6feb";
      });
    };

    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId || done) return;
      const distance = Math.hypot(next.clientX - originX, next.clientY - originY);
      if (!started && distance < 8) return;
      if (!started) {
        started = true;
        trace?.note("drag-started", { x: Math.round(next.clientX), y: Math.round(next.clientY) });
        startDrag();
        try { source.setPointerCapture(pointerId); } catch { /* already released */ }
        ghost = document.createElement("div");
        ghost.setAttribute("data-testid", "pipeline-drag-ghost");
        ghost.className = "rounded-md bg-white p-2 text-[12px] shadow-lg";
        ghost.style.cssText = "position:fixed;z-index:80;pointer-events:none;width:220px;opacity:0.95;";
        ghost.innerHTML = `<p class="font-semibold"></p><p class="text-accent"></p>`;
        ghost.children[0].textContent = card.customer || "Unnamed";
        ghost.children[1].textContent = card.number;
        document.body.appendChild(ghost);
      }
      if (next.cancelable) next.preventDefault();
      lastX = next.clientX;
      lastY = next.clientY;
      if (ghost) {
        ghost.style.left = `${lastX - 40}px`;
        ghost.style.top = `${lastY - 16}px`;
      }
      const hovered = stageFromPoint(lastX, lastY);
      if (hovered !== lastStage) {
        trace?.note("hover", { col: hovered });
        lastStage = hovered;
        mark(hovered);
      }
      autoScrollAt(lastX);
      autoScrollColumnAt(lastX, lastY);
    };
    const finish = (next: Event) => {
      if (done) return;
      const pointer = next as PointerEvent;
      if (typeof pointer.pointerId === "number" && next.type !== "mouseup" && pointer.pointerId !== pointerId) return;
      done = true;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("mouseup", finish);
      source.removeEventListener("lostpointercapture", finish);
      ghost?.remove();
      mark(null);
      const moved = started;
      endDrag();
      trace?.note("finish", { via: next.type, moved });
      if (!moved) {
        // A plain click doesn't need a trace, but an early cancel during a press does.
        if (next.type !== "pointerup" && next.type !== "mouseup") trace?.send({ result: `no-drag:${next.type}` });
        if (tab === "leads" && (next.type === "pointerup" || next.type === "mouseup")) {
          const full = leads.find((lead) => lead.id === card.id);
          if (full) setViewingLead(full);
        }
        return;
      }
      if (next.cancelable) next.preventDefault();
      const x = typeof pointer.clientX === "number" && (pointer.clientX || pointer.clientY) ? pointer.clientX : lastX;
      const y = typeof pointer.clientY === "number" && (pointer.clientX || pointer.clientY) ? pointer.clientY : lastY;
      const atRelease = next.type === "pointerup" || next.type === "mouseup" ? stageFromPoint(x, y) : null;
      const stage = atRelease ?? lastStage;
      const resolved = { via: next.type, releaseX: Math.round(x), releaseY: Math.round(y), atRelease, lastHovered: lastStage, target: stage };
      if (stage && stage !== card.stage) {
        void drop(`${tab}:${card.id}`, stage).then((result) => trace?.send({ ...resolved, result }), (err: unknown) => trace?.send({ ...resolved, result: `threw:${String(err).slice(0, 120)}` }));
      } else {
        trace?.send({ ...resolved, result: stage ? "skipped:released-over-own-column" : "skipped:no-column-under-pointer" });
      }
    };
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("mouseup", finish);
    source.addEventListener("lostpointercapture", finish);
  }


  return (
    <div className={mode === "board" ? "flex min-h-0 flex-1 flex-col" : undefined}>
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
        <input className="h-8 w-64 rounded-full border border-line px-3 text-[11px]" placeholder="Search name, phone, address or number" aria-label="Search the pipeline" data-testid="pipeline-search" value={query} onChange={(event) => setQuery(event.target.value)} />
        {tab === "leads" ? (
          <div className="flex items-center gap-1 rounded-full border border-line bg-white p-0.5 text-[11px]" role="radiogroup" aria-label="Filter leads by info" data-testid="lead-info-filter">
            {([["all", "All"], ["missing", "Missing info"], ["ready", "Ready"]] as const).map(([value, label]) => (
              <button key={value} type="button" role="radio" aria-checked={leadFilter === value} className={`rounded-full px-2.5 py-0.5 ${leadFilter === value ? "bg-accent text-white" : ""}`} onClick={() => setLeadFilter(value)}>
                {label}{value !== "all" ? ` ${leads.filter((lead) => !lead.archived && (value === "ready" ? lead.completeness === "green" : lead.completeness === "red" || lead.completeness === "yellow")).length}` : ""}
              </button>
            ))}
          </div>
        ) : null}
        <button className="text-[11px] text-accent" type="button" onClick={() => setArchived((value) => !value)}>{archived ? "Hide archived items" : `View archived items${Object.values(archivedCounts).reduce((sum, n) => sum + n, 0) ? ` (${Object.values(archivedCounts).reduce((sum, n) => sum + n, 0)})` : ""}`}</button>
      </div>
      {query.trim().length >= 2 ? (
        <div className="mt-2 rounded-lg border border-line bg-white p-2 text-xs" data-testid="pipeline-search-results">
          <p className="text-muted">{results.length} match{results.length === 1 ? "" : "es"} across leads, estimates and jobs</p>
          <ul className="mt-1 divide-y divide-line">
            {results.slice(0, 50).map((result) => (
              <li key={`${result.board}-${result.id}`} className="flex flex-wrap items-center justify-between gap-2 py-1.5" data-testid="pipeline-search-result">
                <span className="min-w-0 flex-1"><span className="font-semibold">{result.name}</span> <span className="text-muted">{result.number}{result.detail ? ` · ${result.detail}` : ""}</span></span>
                <span className="rounded-full bg-tint px-2 py-0.5 text-[11px] font-semibold">{result.board[0]!.toUpperCase() + result.board.slice(1)} · {result.stage}</span>
                <span className="flex gap-2"><button type="button" className="text-accent" onClick={() => showInBoard(result)}>Show in {result.stage}</button>{result.board === "leads" ? <button type="button" className="text-accent" onClick={() => { const full = leads.find((lead) => lead.id === result.id); if (full) setViewingLead(full); }}>Open</button> : <Link className="text-accent" href={result.href}>Open</Link>}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {info ? <p className="mt-2 rounded bg-tint px-3 py-2 text-xs" role="status" data-testid="pipeline-info">{info} <button type="button" className="ml-1 text-accent" onClick={() => setInfo("")}>Dismiss</button></p> : null}
      {notice ? <p className="mt-2 rounded bg-[#fdecec] px-3 py-2 text-xs text-attention" role="alert" data-testid="move-error">{notice}</p> : null}
      {saving ? <p className="mt-2 text-xs text-muted" role="status" data-testid="move-saving">Saving this move…</p> : null}
      {archived && tab !== "jobs" ? (
        <p className="mt-2 rounded bg-tint px-3 py-2 text-xs" data-testid="archive-banner">
          Archive: Won and Lost {tab === "leads" ? "leads" : "estimates"} with no stage change in the last {ARCHIVE_DAYS} days{tab === "leads" ? ", plus leads archived by hand" : ""}. Nothing is deleted{tab === "leads" ? "; Unarchive or move a card to bring it back" : ""}.{" "}
          <button type="button" className="font-semibold text-accent" onClick={() => setArchived(false)}>Back to the board</button>
        </p>
      ) : null}
      {mode === "board" ? (
        <div className="mt-3 flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" aria-label="Previous stage" className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line bg-white text-base disabled:opacity-40" disabled={active === 0} onClick={() => scrollToStage(active - 1)}>‹</button>
            <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto pb-1 [scrollbar-width:none]" role="tablist" aria-label="Pipeline stages" data-testid="stage-tabs">
              {stages.map((stage, index) => {
                const count = cards.filter((card) => card.stage === stage).length;
                return (
                  <button key={stage} type="button" role="tab" data-stage={stage} aria-selected={active === index} onClick={() => scrollToStage(index)}
                    onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; }}
                    onDrop={(event) => { event.preventDefault(); endDrag(); void drop(cardPayload(event), stage); }}
                    className={`shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] ${active === index ? "border-accent bg-accent text-white" : stage === WON_STAGE ? "border-[#2e7d32] bg-[#e8f5e9] text-[#1b5e20]" : "border-line bg-white"}`}>
                    {stage} <span className="opacity-80">{count}</span>
                  </button>
                );
              })}
            </div>
            <button type="button" aria-label="Next stage" className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line bg-white text-base disabled:opacity-40" disabled={active >= stages.length - 1} onClick={() => scrollToStage(active + 1)}>›</button>
          </div>
          {office ? <p className="mt-1 hidden shrink-0 text-[11px] text-muted sm:block" data-testid="move-hint">Drag a card to another column, or click <span className="font-semibold text-accent">Move</span> on a card and pick the column.</p> : null}
          <p className="mt-1 shrink-0 text-[10px] text-muted sm:hidden">Swipe sideways to see every stage, or drag a card onto a stage tab. Stage {active + 1} of {stages.length}.</p>
          <div ref={boardRef} onScroll={onBoardScroll} data-testid="pipeline-board"
            onDragOver={(event) => { event.preventDefault(); autoScrollAt(event.clientX); }}
            onDragLeave={(event) => { const related = event.relatedTarget as Node | null; if (related && event.currentTarget.contains(related)) return; stopAutoScroll(); }}
            onDrop={() => endDrag()}
            className="spl-pipeline-board mt-2 flex min-h-0 flex-1 items-stretch gap-3 overflow-x-auto overflow-y-hidden pb-4 [-webkit-overflow-scrolling:touch] snap-x snap-mandatory scroll-smooth">
          {stages.map((stage) => {
            const column = cards.filter((card) => card.stage === stage);
            const total = column.reduce((sum, card) => sum + card.value, 0);
            return (
              <section key={stage} data-stage={stage} aria-label={stage} className={`spl-pipeline-column flex max-h-full min-h-0 w-[84vw] max-w-[320px] shrink-0 snap-start flex-col rounded-lg p-2 sm:w-64 ${stage === WON_STAGE ? "bg-[#e8f5e9]" : "bg-[#eef1f8]"}`}
                onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; autoScrollAt(event.clientX); autoScrollColumnAt(event.clientX, event.clientY); }}
                onDrop={(event) => { event.preventDefault(); endDrag(); void drop(cardPayload(event), stage); }}>
                <div className={`spl-pipeline-column-head sticky top-0 z-[4] shrink-0 pb-1 ${stage === WON_STAGE ? "bg-[#e8f5e9]" : "bg-[#eef1f8]"}`} data-won={stage === WON_STAGE ? "1" : undefined}>
                  <p className="text-[12px] font-semibold">{stage}</p>
                  <p className="text-[10px] text-muted">{column.length} · {money(total)}</p>
                  {!archived && tab !== "jobs" && CLOSED_STAGES.has(stage) ? (
                    <p className="mt-0.5 text-[10px] text-muted" data-testid="archive-note">
                      Showing last {ARCHIVE_DAYS} days · {archivedCounts[stage] ?? 0} archived
                      {archivedCounts[stage] ? <> · <button type="button" className="font-semibold text-accent" onClick={() => setArchived(true)}>View archived ({archivedCounts[stage]})</button></> : null}
                    </p>
                  ) : null}
                </div>
                <div className="spl-pipeline-column-cards mt-2 min-h-0 flex-1 space-y-2 overflow-y-auto" data-column-scroll="">
                  {column.map((card) => {
                    const estimateCard = tab === "estimates" ? (card as { jobId?: string | null }) : null;
                    return (
                    <div key={card.id} draggable={false} onDragStart={(event) => event.preventDefault()} onPointerDown={(event) => onCardPointerDown(event, card)} className={`rounded-md bg-white p-2 text-[12px] shadow-sm ${tab === "leads" && card.completeness ? COMPLETENESS_STYLE[card.completeness].border : ""} ${office ? "cursor-grab select-none active:cursor-grabbing" : ""}`} data-testid="pipeline-card" data-card={card.number} data-completeness={tab === "leads" ? card.completeness : undefined}>
                      {tab === "leads" ? (
                        <div role="button" tabIndex={0} className="block w-full text-left" data-testid={`pipeline-lead-open-${card.id}`} onClick={() => { if (didDrag.current) return; const full = leads.find((lead) => lead.id === card.id); if (full) setViewingLead(full); }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); const full = leads.find((lead) => lead.id === card.id); if (full) setViewingLead(full); } }}>
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="font-semibold">{card.customer || "Unnamed"}</p>
                              <p className="text-accent">{card.number}</p>
                            </div>
                            <span className="grid h-6 w-6 place-items-center rounded-full bg-accent text-[9px] text-white" title={card.assignee || "Unassigned"}>{initials(card.assignee || "?")}</span>
                          </div>
                          <p className="mt-1">{money(card.value)}{(card as { ai?: string | null }).ai ? <span className="ml-1 rounded-full bg-tint px-1.5 py-0.5 text-[9px] font-semibold text-accent">AI · {(card as { ai?: string | null }).ai}</span> : null}</p>
                          <p className="text-[10px] text-muted">{card.source || "No source"} · {ageLabel(card.created)} · {card.assignee || "Unassigned"}</p>
                          <p className="mt-1"><CompletenessPill completeness={card.completeness} missingFields={card.missingFields} /></p>
                        </div>
                      ) : (
                      <Link href={card.href} className="block" draggable={false} onClick={(event) => { if (didDrag.current) event.preventDefault(); }}>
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
                      )}
                      {office && !(tab === "estimates" && !canEditEstimates) ? (
                        <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-line pt-2" onDragStart={(event) => { event.preventDefault(); event.stopPropagation(); }}>
                          <button type="button" className="h-7 rounded-full bg-accent px-3 text-[11px] font-semibold text-white" aria-expanded={picking === card.id} aria-label={`Move ${card.number}`} data-testid="move-button" onClick={() => setPicking(picking === card.id ? null : card.id)}>Move</button>
                          <select aria-label={`Move ${card.number} to stage`} className="h-7 min-w-0 flex-1 rounded-full border border-line bg-white px-2 text-[11px]" value={card.stage} onChange={(event) => void moveCard(tab, card.id, event.target.value)}>
                            {stages.map((option) => <option key={option} value={option}>{option === card.stage ? `In: ${option}` : `Move to ${option}`}</option>)}
                          </select>
                          {estimateCard && card.stage !== WON_STAGE ? (
                            <MarkWonButton estimate={{ id: card.id, number: card.number, customerName: card.customer, total: card.value }} label="Won job" variant="outline" onChanged={load} />
                          ) : null}
                          {tab === "leads" && (card.completeness === "red" || card.completeness === "yellow") && (card.email || card.phone) ? (
                            <button type="button" className="h-7 rounded-full border border-accent px-2.5 text-[11px] font-semibold text-accent" data-testid="draft-missing-info" onClick={() => setDrafting(card)}>Draft missing-info reply</button>
                          ) : null}
                          {estimateCard && card.stage === WON_STAGE && estimateCard.jobId ? <Link className="text-[11px] font-semibold text-[#1b5e20]" href={`/jobs/${estimateCard.jobId}`}>Open job</Link> : null}
                        </div>
                      ) : null}
                      {office && picking === card.id ? (
                        <div className="mt-2 grid gap-1" role="menu" aria-label={`Pick a column for ${card.number}`} data-testid="move-picker">
                          {stages.filter((option) => option !== card.stage).map((option) => (
                            <button key={option} type="button" role="menuitem" className="rounded-md border border-line bg-white px-2 py-1 text-left text-[11px] hover:border-accent hover:bg-tint"
                              onClick={() => { setPicking(null); void moveCard(tab, card.id, option); }}>
                              → {option}
                            </button>
                          ))}
                          {tab === "leads" ? (
                            <button type="button" role="menuitem" data-testid="archive-toggle" className="rounded-md border border-dashed border-line bg-white px-2 py-1 text-left text-[11px] text-muted hover:border-accent"
                              onClick={() => { setPicking(null); void setLeadArchived(card.id, !archived); }}>
                              {archived ? "↩ Unarchive (back to the board)" : "🗄 Archive this lead"}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                    );
                  })}
                  {column.length === 0 ? <p className="px-1 py-4 text-center text-[10px] text-muted">Empty</p> : null}
                </div>
              </section>
            );
          })}
          </div>
          <div className="flex shrink-0 justify-center gap-1.5 sm:hidden" aria-hidden="true">
            {stages.map((stage, index) => <span key={stage} className={`h-1.5 rounded-full transition-all ${index === active ? "w-4 bg-accent" : "w-1.5 bg-line"}`} />)}
          </div>
          <p className="mt-2 shrink-0 text-right text-[10px] text-muted" data-testid="build-tag">build {BUILD_TAG}</p>
        </div>
      ) : (
        <div className="spl-table-wrap mt-4 overflow-x-auto rounded-lg border border-line bg-white">
          <table className="min-w-full text-left text-[12px]">
            <thead className="text-[10px] uppercase text-muted"><tr>{["Number", "Customer", "Description", "Lead source", "Status", "Tags", "Last activity", "Created", "Assignee", "Value"].map((heading) => <th key={heading} className="px-3 py-2">{heading}</th>)}</tr></thead>
            <tbody>
              {cards.map((card) => (
                <tr key={card.id} className={`border-t border-line ${tab === "leads" ? "cursor-pointer hover:bg-paper" : ""}`} onClick={() => { if (tab !== "leads") return; const full = leads.find((lead) => lead.id === card.id); if (full) setViewingLead(full); }}>
                  <td className="px-3 py-2">{tab === "leads" ? <button type="button" className="text-accent" onClick={(event) => { event.stopPropagation(); const full = leads.find((lead) => lead.id === card.id); if (full) setViewingLead(full); }}>{card.number}</button> : <Link className="text-accent" href={card.href}>{card.number}</Link>}</td>
                  <td className="px-3 py-2">{card.customer}</td>
                  <td className="px-3 py-2">{card.description}</td>
                  <td className="px-3 py-2">{card.source}</td>
                  <td className="px-3 py-2">{card.stage}</td>
                  <td className="px-3 py-2">{tab === "leads" ? <CompletenessPill completeness={card.completeness} missingFields={card.missingFields} /> : null} {(card as { ai?: string | null }).ai ? <span className="rounded-full bg-tint px-2 py-0.5 text-[10px] font-semibold text-accent">AI · {(card as { ai?: string | null }).ai}</span> : null}</td>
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
      {viewingLead ? (
        <LeadDetailDrawer
          leadId={viewingLead.id}
          seed={viewingLead}
          canConvert={office}
          onClose={() => setViewingLead(null)}
          onChanged={(message) => { if (message) setInfo(message); void load(); }}
          onDeleted={() => { setViewingLead(null); void load(); }}
        />
      ) : null}
      {drafting ? (
        <MissingInfoDraftDialog
          lead={{ id: drafting.id, number: drafting.number, name: drafting.customer, email: drafting.email, phone: drafting.phone }}
          onClose={() => setDrafting(null)}
          onSent={(message) => { setInfo(message); void load(); }}
        />
      ) : null}
      {winning ? <MarkWonDialog estimate={winning} onClose={() => { setWinning(null); load(); }} /> : null}
      {movingBack ? (
        <MoveBackDialog estimate={movingBack} onClose={(changed) => {
          const target = movingBack.target;
          const estimateId = movingBack.id;
          setMovingBack(null);
          if (!changed) return load();
          void api(`/estimates/${estimateId}`, { method: "PATCH", body: JSON.stringify({ pipelineStage: target }) }).catch(() => undefined).finally(load);
        }} />
      ) : null}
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
  if (item.jobId) return WON_STAGE;
  if (item.status === "declined") return "Lost";
  if (item.status === "pro_approved") return "Pro approved";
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
