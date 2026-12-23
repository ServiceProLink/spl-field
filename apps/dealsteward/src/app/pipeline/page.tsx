"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { DEAL_STAGES } from "@serviceprolink/shared";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { api, getToken, type Deal } from "@/lib/api";
import { duePhrase, displayAddress, formatDay, titleCase } from "@/lib/format";
import { HouseThumb } from "@/components/PropertyMedia";
import { EmptyState, PageHeader, SkeletonRows, StageChip } from "@/components/ui";
import { pushToast } from "@/components/brand";

export default function PipelinePage() {
  const router = useRouter();
  const [deals, setDeals] = useState<Deal[] | null>(null);
  const [error, setError] = useState("");
  const [source, setSource] = useState("all");
  const [dragging, setDragging] = useState("");
  const boardRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  function measure() {
    const el = boardRef.current;
    if (!el) return;
    setEdges({
      left: el.scrollLeft > 8,
      right: el.scrollWidth - el.clientWidth - el.scrollLeft > 8,
    });
  }

  function scrollBoard(direction: -1 | 1) {
    const el = boardRef.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Two stage columns (250px) plus the gap between them.
    el.scrollBy({ left: direction * (250 + 12) * 2, behavior: reduce ? "auto" : "smooth" });
  }

  function load() {
    return api<{ deals: Deal[] }>("/dealsteward/deals").then((data) => setDeals(data.deals));
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load().catch((err: Error) => setError(err.message));
  }, [router]);

  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [deals]);

  async function move(id: string, stage: string) {
    const current = deals?.find((deal) => deal.id === id);
    if (!current || current.stage === stage) return;
    setDeals((rows) => rows?.map((deal) => deal.id === id ? { ...deal, stage } : deal) ?? null);
    try {
      await api(`/dealsteward/deals/${id}`, { method: "PATCH", body: JSON.stringify({ stage }) });
      pushToast(`Moved to ${titleCase(stage)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not move that file.");
      load().catch(() => undefined);
    }
  }

  return (
    <div data-testid="deals-screen" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageHeader title="Deals" detail="Drag a card to another stage, or use Move on the card. Scroll sideways for the rest of the board." />
      {error ? <p className="mb-3 shrink-0 text-sm text-coral">{error}</p> : null}
      {deals && [...new Set(deals.map((deal) => deal.leadSource).filter(Boolean))].length > 0 ? (
        <label className="mb-3 block shrink-0 text-sm">Source
          <select className="ml-2 rounded-lg border border-line bg-panel px-2 py-1" data-testid="pipeline-source" value={source} onChange={(event) => setSource(event.target.value)}>
            <option value="all">All sources</option>
            {[...new Set(deals.map((deal) => deal.leadSource).filter((item): item is string => Boolean(item)))].map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
      ) : null}
      {deals === null && !error ? <SkeletonRows count={3} /> : (
        <div className="relative min-h-0 min-w-0 flex-1">
        <div className="ds-pipeline-board flex h-full gap-3 overflow-x-auto overflow-y-hidden pb-3 pr-4" data-testid="deal-board" ref={boardRef} onScroll={measure}>
          {DEAL_STAGES.map((stage) => {
            const column = (deals ?? []).filter((deal) => deal.stage === stage.id && (source === "all" || deal.leadSource === source));
            const volume = column.reduce((sum, deal) => sum + (deal.purchasePrice || 0), 0);
            return (
              <section
                key={stage.id}
                className="ds-pipeline-column flex max-h-full min-h-0 w-[250px] shrink-0 flex-col"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  const id = event.dataTransfer.getData("text/plain") || dragging;
                  if (id) void move(id, stage.id);
                }}
              >
                <header className="ds-pipeline-column-head sticky top-0 z-[4] mb-2 shrink-0 bg-paper pb-2">
                  <div className="flex items-center justify-between">
                    <h2 className="text-[13px] font-semibold">{stage.label}</h2>
                    <span className="text-[12px] text-faint">{column.length}</span>
                  </div>
                  <p className="text-[11px] text-muted">{volume ? `$${volume.toLocaleString()}` : "No price yet"}</p>
                </header>
                <div className="ds-pipeline-column-cards min-h-0 flex-1 space-y-2 overflow-y-auto rounded-xl border border-dashed border-line p-1.5">
                  {column.map((deal) => {
                    const close = deal.closingDate ? duePhrase(deal.closingDate) : null;
                    return (
                      <article key={deal.id} className="card-lift overflow-hidden rounded-xl border border-line bg-panel shadow-[0_1px_2px_rgba(16,20,24,0.04)]" draggable onDragStart={(event) => { setDragging(deal.id); event.dataTransfer.setData("text/plain", deal.id); event.dataTransfer.effectAllowed = "move"; }}>
                        <Link href={`/deals/${deal.id}`} className="block">
                          <HouseThumb address={deal.propertyAddress} className="h-16 w-full" />
                          <div className="p-3">
                            <p className="text-[13px] font-medium leading-5" data-testid={`deal-address-${deal.id}`}>{displayAddress(deal.propertyAddress)}</p>
                            <div className="mt-2 flex items-center justify-between gap-2">
                              <StageChip stage={deal.stage} label={titleCase(deal.side)} />
                              {deal.leadSource ? <span className="rounded-full bg-sand px-2 py-0.5 text-[11px] font-medium text-ink" data-testid={`lead-source-${deal.id}`}>{deal.leadSource}</span> : null}
                              {deal.purchasePrice ? <span className="text-[12px] text-muted">${deal.purchasePrice.toLocaleString()}</span> : null}
                            </div>
                            {close ? <p className={`mt-2 text-[12px] ${close.overdue ? "text-coral" : "text-muted"}`}>{close.overdue ? close.text : `Closes ${formatDay(deal.closingDate || "")}`}</p> : null}
                            {deal.fileReview && deal.fileReview !== "not_submitted" ? <p className="mt-1 text-[11px] text-muted" data-testid={`file-review-${deal.id}`}>File {deal.fileReview.replaceAll("_", " ")}</p> : null}
                          </div>
                        </Link>
                        <label className="block border-t border-line px-3 py-2 text-[11px] text-muted">
                          Move
                          <select className="ml-2 rounded border border-line bg-transparent text-[12px]" aria-label={`Move ${displayAddress(deal.propertyAddress)}`} value={deal.stage} onChange={(event) => void move(deal.id, event.target.value)}>
                            {DEAL_STAGES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                          </select>
                        </label>
                      </article>
                    );
                  })}
                  {column.length === 0 ? <EmptyState title="Empty" detail="Drop a file here." /> : null}
                </div>
              </section>
            );
          })}
        </div>
        {edges.left ? (
          <>
            <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-16 bg-gradient-to-r from-paper to-transparent" aria-hidden />
            <button type="button" data-testid="board-scroll-left" aria-label="Show earlier stages" className="absolute left-2 top-8 z-20 flex h-8 w-8 items-center justify-center rounded-full border border-line bg-panel text-muted shadow-sm" onClick={() => scrollBoard(-1)}>
              <ChevronLeft size={16} />
            </button>
          </>
        ) : null}
        {edges.right ? (
          <>
            <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-16 bg-gradient-to-l from-paper to-transparent" aria-hidden />
            <button type="button" data-testid="board-scroll-right" aria-label="Show later stages" className="absolute right-2 top-8 z-20 flex h-8 w-8 items-center justify-center rounded-full border border-line bg-panel text-muted shadow-sm" onClick={() => scrollBoard(1)}>
              <ChevronRight size={16} />
            </button>
          </>
        ) : null}
        </div>
      )}
    </div>
  );
}
