"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, getToken } from "@/lib/api";

type Doc = { id: string; name: string; dealId: string; category: string };
type Deal = { deal_id: string; property_address: string };

export default function CompliancePage() {
  const router = useRouter();
  const [docs, setDocs] = useState<Doc[]>([]);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [notes, setNotes] = useState("Looks complete.");
  const [error, setError] = useState("");

  async function load() {
    const data = await api<{ documents: Doc[]; deals: Deal[] }>("/dealsteward/compliance/queue");
    setDocs(data.documents);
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
    <div>
      <div className="ds-page-header">
      <h1 className="text-3xl">Broker compliance queue</h1>
      <p className="text-sm text-muted">Review documents and deals waiting on the managing broker.</p>
      </div>
      {error ? <p className="mt-3 text-sm text-coral">{error}</p> : (
        <>
      <input className="mt-3 w-full rounded-lg border border-line px-3 py-2" value={notes} onChange={(event) => setNotes(event.target.value)} />
      <section className="mt-4 space-y-2">
        {docs.map((doc) => (
          <div key={doc.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel px-3 py-2 text-sm">
            <span>{doc.name} · {doc.category.replaceAll("_", " ")}</span>
            <span className="flex gap-2">
              <button className="rounded-full bg-teal px-3 py-1 text-panel" onClick={() => api(`/dealsteward/documents/${doc.id}/review`, { method: "POST", body: JSON.stringify({ status: "approved", notes }) }).then(load)}>Approve</button>
              <button className="rounded-full border border-line px-3 py-1" onClick={() => api(`/dealsteward/documents/${doc.id}/review`, { method: "POST", body: JSON.stringify({ status: "needs_fix", notes }) }).then(load)}>Needs fix</button>
            </span>
          </div>
        ))}
        {docs.length === 0 ? <p className="text-sm text-muted">No documents waiting.</p> : null}
      </section>
      <section className="mt-6 space-y-2">
        {deals.map((deal) => (
          <div key={deal.deal_id} className="flex items-center justify-between rounded-xl border border-line bg-panel px-3 py-2 text-sm">
            <span>{deal.property_address || "Address TBD"}</span>
            <button className="rounded-full bg-ink px-3 py-1 text-panel" onClick={() => api(`/dealsteward/deals/${deal.deal_id}/compliance`, { method: "POST", body: JSON.stringify({ status: "approved", notes }) }).then(load)}>Approve deal</button>
          </div>
        ))}
      </section>
        </>
      )}
    </div>
  );
}
