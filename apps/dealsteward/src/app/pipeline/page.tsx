"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, getToken, type Deal } from "@/lib/api";
import { duePhrase, formatDay, titleCase } from "@/lib/format";
import { EmptyState, PageHeader, SkeletonRows, StageChip } from "@/components/ui";

const STAGES = [
  ["lead", "Lead"],
  ["showing", "Showing"],
  ["offer", "Offer"],
  ["under_contract", "Under Contract"],
  ["inspection_financing", "Inspection"],
  ["clear_to_close", "Clear to close"],
  ["closed", "Closed"],
] as const;

export default function PipelinePage() {
  const router = useRouter();
  const [deals, setDeals] = useState<Deal[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    api<{ deals: Deal[] }>("/dealsteward/deals").then((data) => setDeals(data.deals)).catch((err: Error) => setError(err.message));
  }, [router]);

  return (
    <div data-testid="deals-screen">
      <PageHeader title="Deals" detail="Every file, by stage. Use + to add a lead, buyer, seller, or offer." />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      {deals === null && !error ? <SkeletonRows count={3} /> : (
        <div className="flex gap-3 overflow-x-auto pb-2">
          {STAGES.map(([id, label]) => {
            const column = (deals ?? []).filter((deal) => deal.stage === id);
            return (
              <section key={id} className="w-[240px] shrink-0">
                <header className="mb-2 flex items-center justify-between px-1">
                  <h2 className="text-[13px] font-semibold">{label}</h2>
                  <span className="text-[12px] text-faint">{column.length}</span>
                </header>
                <div className="space-y-2">
                  {column.map((deal) => {
                    const close = deal.closingDate ? duePhrase(deal.closingDate) : null;
                    return (
                      <Link key={deal.id} href={`/deals/${deal.id}`} className="block rounded-xl border border-line bg-panel p-3 shadow-[0_1px_2px_rgba(16,20,24,0.04)] transition-colors hover:border-[#cfd3dc]">
                        <p className="text-[13px] font-medium leading-5">{deal.propertyAddress}</p>
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <StageChip stage={deal.stage} label={titleCase(deal.side)} />
                          {deal.purchasePrice ? <span className="text-[12px] text-muted">${deal.purchasePrice.toLocaleString()}</span> : null}
                        </div>
                        {close ? <p className={`mt-2 text-[12px] ${close.overdue ? "text-coral" : "text-muted"}`}>{close.overdue ? close.text : `Closes ${formatDay(deal.closingDate || "")}`}</p> : null}
                      </Link>
                    );
                  })}
                  {column.length === 0 ? <div className="rounded-xl border border-dashed border-line"><EmptyState title="Empty" detail="Nothing in this stage." /></div> : null}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
