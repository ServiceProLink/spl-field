"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { ApiError, api } from "@/lib/api";

type Request = { id: string; customerId: string; customerName: string; message: string; preferred: string | null; createdAt: string; handled: boolean };

/** Service requests customers sent from their portal page. */
export default function PortalRequestsPage() {
  const [requests, setRequests] = useState<Request[] | null>(null);
  const [error, setError] = useState("");
  function load() {
    api<{ requests: Request[] }>("/portal-requests").then((d) => setRequests(d.requests)).catch((err) => setError(err instanceof ApiError ? err.message : "Requests didn't load."));
  }
  useEffect(load, []);
  async function handled(id: string) {
    await api(`/portal-requests/${id}/handled`, { method: "POST" }).catch((err) => setError(err instanceof ApiError ? err.message : "That didn't save."));
    load();
  }
  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-bold">Portal requests</h1>
        <p className="mb-3 text-sm text-muted">Customers can ask for service from their private portal link. Share a portal link from the customer&apos;s page in the phone app.</p>
        {error ? <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p> : null}
        {requests && requests.length === 0 ? <p className="text-sm text-muted">No requests yet.</p> : null}
        <div className="grid gap-2">
          {requests?.map((r) => (
            <div key={r.id} className={`rounded-xl border border-line bg-white p-3 ${r.handled ? "opacity-60" : ""}`}>
              <div className="flex items-center justify-between gap-2">
                <Link href={`/customers/${r.customerId}`} className="font-semibold hover:underline">{r.customerName}</Link>
                <span className="text-xs text-muted">{new Date(r.createdAt).toLocaleString()}</span>
              </div>
              <p className="mt-1 text-sm">{r.message}</p>
              {r.preferred ? <p className="text-xs text-muted">Best time: {r.preferred}</p> : null}
              {!r.handled ? <button type="button" className="mt-2 text-sm font-semibold text-accent hover:underline" onClick={() => void handled(r.id)}>Mark handled</button> : <p className="mt-1 text-xs text-muted">Handled</p>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
