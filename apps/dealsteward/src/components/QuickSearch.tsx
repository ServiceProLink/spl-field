"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { displayAddress } from "@/lib/format";

type Hit = { id: string; kind: "Deal" | "Listing" | "Person" | "Message"; title: string; detail: string; href: string };

export function QuickSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [active, setActive] = useState(0);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    setReady(false);
    Promise.all([
      api<{ deals: { id: string; propertyAddress: string; stage: string; side: string }[] }>("/dealsteward/deals"),
      api<{ listings: { id: string; propertyAddress: string; status: string; sellerName: string }[] }>("/dealsteward/listings"),
      api<{ people: { id: string; name: string; propertyAddress: string; role: string }[] }>("/dealsteward/people"),
      api<{ conversations: { id: string; name: string; propertyAddress: string; lastBody: string | null }[] }>("/dealsteward/inbox"),
    ]).then(([deals, listings, people, inbox]) => {
      const next: Hit[] = [
        ...listings.listings.map((listing) => ({ id: listing.id, kind: "Listing" as const, title: displayAddress(listing.propertyAddress), detail: `${listing.status.replaceAll("_", " ")} · ${listing.sellerName}`, href: `/listings/${listing.id}` })),
        ...deals.deals.map((deal) => ({ id: deal.id, kind: "Deal" as const, title: displayAddress(deal.propertyAddress), detail: `${deal.side} · ${deal.stage.replaceAll("_", " ")}`, href: `/deals/${deal.id}` })),
        ...people.people.map((person) => ({ id: person.id, kind: "Person" as const, title: person.name, detail: displayAddress(person.propertyAddress), href: `/people/${person.id}` })),
        ...inbox.conversations.map((row) => ({ id: row.id, kind: "Message" as const, title: row.name, detail: row.lastBody || displayAddress(row.propertyAddress), href: `/messages/${row.id}` })),
      ];
      setHits(next);
      setReady(true);
    }).catch(() => setReady(true));
  }, [open]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return hits.slice(0, 8);
    return hits.filter((hit) => `${hit.title} ${hit.detail}`.toLowerCase().includes(needle)).slice(0, 8);
  }, [hits, query]);

  useEffect(() => { setActive(0); }, [query]);

  if (!open) return null;

  function go(hit: Hit) {
    onClose();
    router.push(hit.href);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-[#101418]/45 px-4 pt-[12vh]" data-testid="quick-search">
      <button className="absolute inset-0" aria-label="Close search" onClick={onClose} />
      <div className="sheet-rise relative w-full max-w-lg overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--shadow-pop)]" role="dialog" aria-modal="true" aria-label="Search">
        <input
          autoFocus
          className="h-12 w-full border-b border-line bg-transparent px-4 text-[15px] outline-none"
          placeholder="Search deals, people, messages"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onClose();
            if (event.key === "ArrowDown") { event.preventDefault(); setActive((index) => Math.min(shown.length - 1, index + 1)); }
            if (event.key === "ArrowUp") { event.preventDefault(); setActive((index) => Math.max(0, index - 1)); }
            if (event.key === "Enter" && shown[active]) go(shown[active]);
          }}
        />
        <ul className="max-h-80 overflow-auto py-1">
          {!ready ? <li className="px-4 py-3 text-[13px] text-muted">Searching your files…</li> : null}
          {ready && shown.length === 0 ? <li className="px-4 py-6 text-center text-[13px] text-muted">Nothing matches.</li> : null}
          {shown.map((hit, index) => (
            <li key={`${hit.kind}-${hit.id}`}>
              <button type="button" className={`flex w-full items-center gap-3 px-4 py-2.5 text-left ${index === active ? "bg-paper" : ""}`} onMouseEnter={() => setActive(index)} onClick={() => go(hit)}>
                <span className="w-16 shrink-0 text-[11px] font-semibold uppercase tracking-wide text-faint">{hit.kind}</span>
                <span className="min-w-0">
                  <span className="block truncate text-[14px] font-medium">{hit.title}</span>
                  <span className="block truncate text-[12px] text-muted">{hit.detail}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
