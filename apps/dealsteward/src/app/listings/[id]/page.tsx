"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PageHeader, Panel, SectionLabel } from "@/components/ui";
import { api, getToken } from "@/lib/api";
import { displayAddress, formatDay, formatMoney, formatWhen, listingStatusClass, listingStatusLabel } from "@/lib/format";

type Listing = {
  id: string;
  dealId: string | null;
  propertyAddress: string;
  status: string;
  listPrice: number | null;
  daysOnMarket: number;
  sellerName: string;
  agentName: string;
  listedAt: string | null;
  showingCount: number;
  latestFeedback: { interestLevel: string | null; notes: string | null; recordedAt: string } | null;
  priceHistory: { id: string; price: number; changedAt: string; note: string | null }[];
  sellerUpdates: { id: string; body: string; createdByName: string; createdAt: string }[];
};

export default function ListingDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [price, setPrice] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  function load() {
    return api<{ listing: Listing }>(`/dealsteward/listings/${params.id}`).then((data) => {
      setListing(data.listing);
      setStatus(data.listing.status);
      setPrice(data.listing.listPrice != null ? String(data.listing.listPrice) : "");
    });
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load().catch((err: Error) => setError(err.message));
  }, [params.id, router]);

  async function saveUpdate(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const saved = await api<{ listing: Listing }>(`/dealsteward/listings/${params.id}/seller-updates`, { method: "POST", body: JSON.stringify({ body: note }) });
      setListing(saved.listing);
      setNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that seller update.");
    } finally {
      setBusy(false);
    }
  }

  async function saveStatus() {
    setBusy(true);
    setError("");
    try {
      const saved = await api<{ listing: Listing }>(`/dealsteward/listings/${params.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status, listPrice: price ? Number(price) : undefined }),
      });
      setListing(saved.listing);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update that listing.");
    } finally {
      setBusy(false);
    }
  }

  if (!listing) return <p className="text-muted">{error || "Loading the listing…"}</p>;

  return (
    <div data-testid="listing-detail">
      <p className="mb-2 text-[12px]"><Link href="/listings" className="font-medium text-teal">Listings</Link></p>
      <div className="sticky top-0 z-[15] mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-line bg-paper pb-2 pt-5 md:pt-6">
        <PageHeader title={displayAddress(listing.propertyAddress)} detail={`Seller ${listing.sellerName} · Listing agent ${listing.agentName} · ${listing.daysOnMarket} days on market`} />
        <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${listingStatusClass(listing.status)}`}>{listingStatusLabel(listing.status)}</span>
      </div>
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel className="p-4">
          <SectionLabel>Price and status</SectionLabel>
          <p className="text-[20px] font-semibold">{formatMoney(listing.listPrice)}</p>
          <p className="mt-1 text-[12px] text-muted">{listing.listedAt ? `Listed ${formatDay(listing.listedAt)}` : "List date not set"}</p>
          <ul className="mt-3 space-y-1 text-[13px]">
            {listing.priceHistory.map((row) => (
              <li key={row.id}>{formatMoney(row.price)} · {formatDay(row.changedAt)}{row.note ? ` · ${row.note}` : ""}</li>
            ))}
          </ul>
          <div className="mt-4 grid gap-2 sm:grid-cols-2">
            <label className="block text-sm">Status
              <select className="mt-1 h-10 w-full rounded-lg border border-line px-3" value={status} onChange={(event) => setStatus(event.target.value)} data-testid="listing-status">
                <option value="coming_soon">Coming Soon</option>
                <option value="active">Active</option>
                <option value="pending">Pending / Under Contract</option>
                <option value="closed">Closed</option>
                <option value="expired">Expired</option>
                <option value="withdrawn">Withdrawn</option>
              </select>
            </label>
            <label className="block text-sm">List price
              <input className="mt-1 h-10 w-full rounded-lg border border-line px-3" value={price} onChange={(event) => setPrice(event.target.value)} />
            </label>
          </div>
          <button type="button" className="mt-3 rounded-lg bg-ink px-3 py-2 text-[13px] font-semibold text-white" disabled={busy} onClick={saveStatus}>Save listing</button>
        </Panel>
        <Panel className="p-4">
          <SectionLabel>Showing activity</SectionLabel>
          <p className="text-[14px]">{listing.showingCount} showing{listing.showingCount === 1 ? "" : "s"}</p>
          <p className="mt-2 text-[13px] text-muted">
            {listing.latestFeedback
              ? `Latest feedback ${formatWhen(listing.latestFeedback.recordedAt)}: ${listing.latestFeedback.interestLevel || "noted"}${listing.latestFeedback.notes ? ` — ${listing.latestFeedback.notes}` : ""}`
              : "No showing feedback yet."}
          </p>
          {listing.dealId ? (
            <Link href={`/deals/${listing.dealId}`} className="mt-4 inline-flex rounded-lg bg-teal px-3 py-2 text-[13px] font-semibold text-white" data-testid="listing-open-deal">Open deal</Link>
          ) : <p className="mt-3 text-[13px] text-muted">This listing is not linked to a deal yet.</p>}
        </Panel>
      </div>
      <Panel className="mt-4 p-4">
        <SectionLabel>Seller update log</SectionLabel>
        <form className="mb-4" onSubmit={saveUpdate}>
          <textarea className="min-h-20 w-full rounded-lg border border-line px-3 py-2" placeholder="What did you tell the seller?" value={note} onChange={(event) => setNote(event.target.value)} data-testid="seller-update-body" required />
          <button className="mt-2 rounded-lg bg-teal px-3 py-2 text-[13px] font-semibold text-white" type="submit" disabled={busy} data-testid="seller-update-save">Log seller update</button>
        </form>
        {listing.sellerUpdates.length === 0 ? <p className="text-[13px] text-muted">No seller updates yet.</p> : (
          <ul className="space-y-3">
            {listing.sellerUpdates.map((row) => (
              <li key={row.id} className="border-t border-line pt-3 text-[13px]">
                <p>{row.body}</p>
                <p className="mt-1 text-[12px] text-muted">{row.createdByName} · {formatWhen(row.createdAt)}</p>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
