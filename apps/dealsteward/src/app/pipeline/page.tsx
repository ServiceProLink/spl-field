"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, getToken, type Deal } from "@/lib/api";

const STAGES = [
  ["lead", "Lead"],
  ["showing", "Showing"],
  ["offer", "Offer"],
  ["under_contract", "Under Contract"],
  ["inspection_financing", "Inspection/Financing"],
  ["clear_to_close", "Clear to Close"],
  ["closed", "Closed"],
] as const;

export default function PipelinePage() {
  const router = useRouter();
  const [deals, setDeals] = useState<Deal[]>([]);
  const [error, setError] = useState("");

  async function load() {
    const data = await api<{ deals: Deal[] }>("/dealsteward/deals");
    setDeals(data.deals);
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load().catch((err: Error) => setError(err.message));
  }, [router]);

  return (
    <div data-testid="deals-screen">
      <h1 className="text-2xl">Deals</h1>
      <p className="mt-1 text-sm text-muted">Every file, by stage. Use + to add a lead, buyer, seller, or offer.</p>
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <div className="flex gap-3 overflow-x-auto pb-4">
        {STAGES.map(([id, label]) => {
          const column = deals.filter((deal) => deal.stage === id);
          return (
            <section key={id} className="w-60 shrink-0">
              <header className="mb-2 flex items-center justify-between text-sm">
                <h2 className="text-base">{label}</h2>
                <span className="text-muted">{column.length}</span>
              </header>
              <div className="space-y-2">
                {column.map((deal) => (
                  <Link key={deal.id} href={`/deals/${deal.id}`} className="block rounded-lg border border-line bg-white p-3">
                    <p className="text-sm font-medium">{deal.propertyAddress}</p>
                    <p className="mt-1 text-xs capitalize text-muted">{deal.side}{deal.purchasePrice ? ` · $${deal.purchasePrice.toLocaleString()}` : ""}</p>
                    {deal.closingDate ? <p className="mt-1 text-xs text-brass">Close {deal.closingDate}</p> : null}
                  </Link>
                ))}
                {column.length === 0 ? <p className="px-1 text-xs text-muted">No deals in this stage yet.</p> : null}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
