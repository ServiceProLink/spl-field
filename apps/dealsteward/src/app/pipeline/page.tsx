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
  const [address, setAddress] = useState("");
  const [side, setSide] = useState("buyer");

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

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    try {
      const created = await api<{ deal: Deal }>("/dealsteward/deals", { method: "POST", body: JSON.stringify({ side, propertyAddress: address, stage: "lead" }) });
      setAddress("");
      router.push(`/deals/${created.deal.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the deal.");
    }
  }

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.18em] text-brass">Deals</p>
          <h1 className="text-3xl">Pipeline and deadlines</h1>
        </div>
        <form onSubmit={create} className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          <select className="rounded-lg border border-line bg-panel px-3 py-2" value={side} onChange={(event) => setSide(event.target.value)}>
            <option value="buyer">Buyer</option>
            <option value="seller">Seller</option>
            <option value="dual">Dual</option>
          </select>
          <input className="min-w-0 flex-1 rounded-lg border border-line bg-panel px-3 py-2 sm:w-72" placeholder="Property address" value={address} onChange={(event) => setAddress(event.target.value)} required />
          <button className="rounded-full bg-teal px-4 py-2 text-panel">New deal</button>
        </form>
      </div>
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <div className="flex gap-3 overflow-x-auto pb-4">
        {STAGES.map(([id, label]) => {
          const column = deals.filter((deal) => deal.stage === id);
          return (
            <section key={id} className="w-64 shrink-0 rounded-2xl bg-sand/70 p-3">
              <header className="mb-2 flex items-center justify-between text-sm">
                <h2 className="text-base">{label}</h2>
                <span className="text-muted">{column.length}</span>
              </header>
              <div className="space-y-2">
                {column.map((deal) => (
                  <Link key={deal.id} href={`/deals/${deal.id}`} className="block rounded-xl border border-line bg-panel p-3">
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
