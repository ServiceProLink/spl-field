"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { AddressField } from "@/components/AddressField";
import { EmptyState, PageHeader, Panel, SkeletonRows } from "@/components/ui";
import { api, getToken } from "@/lib/api";
import { displayAddress, formatDay, formatMoney, listingStatusClass, listingStatusLabel } from "@/lib/format";

type Listing = {
  id: string;
  dealId: string | null;
  propertyAddress: string;
  status: string;
  listPrice: number | null;
  daysOnMarket: number;
  sellerName: string;
  agentName: string;
  showingCount: number;
  latestFeedback: { interestLevel: string | null; notes: string | null; recordedAt: string } | null;
  priceHistory: { price: number; changedAt: string; note: string | null }[];
  sellerUpdates: { body: string; createdAt: string }[];
};

const FILTERS = [
  { id: "all", label: "All" },
  { id: "coming_soon", label: "Coming Soon" },
  { id: "active", label: "Active" },
  { id: "pending", label: "Pending / Under Contract" },
  { id: "closed", label: "Closed" },
  { id: "expired", label: "Expired / Withdrawn" },
] as const;

export default function ListingsPage() {
  const router = useRouter();
  const [status, setStatus] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [listings, setListings] = useState<Listing[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [address, setAddress] = useState("");
  const [sellerName, setSellerName] = useState("");
  const [listPrice, setListPrice] = useState("");
  const [listingStatus, setListingStatus] = useState("coming_soon");
  const [busy, setBusy] = useState(false);

  function load(next = status) {
    return api<{ listings: Listing[]; counts: Record<string, number> }>(`/dealsteward/listings?status=${next}`).then((data) => {
      setListings(data.listings);
      setCounts(data.counts);
    });
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load(status).catch((err: Error) => setError(err.message));
  }, [router, status]);

  const shown = useMemo(() => listings ?? [], [listings]);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const created = await api<{ listing: Listing }>("/dealsteward/listings", {
        method: "POST",
        body: JSON.stringify({
          propertyAddress: address,
          sellerName,
          listPrice: listPrice ? Number(listPrice) : undefined,
          status: listingStatus,
        }),
      });
      setAdding(false);
      setAddress("");
      setSellerName("");
      setListPrice("");
      router.push(`/listings/${created.listing.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add that listing.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-testid="listings-screen">
      <div className="sticky top-0 z-[15] mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-line bg-paper pb-2 pt-5 md:pt-6">
        <PageHeader title="Listings" detail="Coming soon through closed. This tab is the listing workflow, separate from Deals." />
        <button type="button" className="rounded-lg bg-teal px-3 py-2 text-[13px] font-semibold text-white" data-testid="listings-add" onClick={() => setAdding((value) => !value)}>
          {adding ? "Cancel" : "Add listing"}
        </button>
      </div>
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      {adding ? (
        <form className="mb-4 grid gap-3 rounded-xl border border-line bg-panel p-4 md:grid-cols-2" onSubmit={create} data-testid="listings-add-form">
          <div className="md:col-span-2">
            <AddressField label="Property address" value={address} onChange={setAddress} required testId="listing-address" />
          </div>
          <label className="block text-sm">Seller name
            <input className="mt-1 h-10 w-full rounded-lg border border-line px-3" value={sellerName} onChange={(event) => setSellerName(event.target.value)} data-testid="listing-seller" />
          </label>
          <label className="block text-sm">List price
            <input className="mt-1 h-10 w-full rounded-lg border border-line px-3" inputMode="numeric" value={listPrice} onChange={(event) => setListPrice(event.target.value)} data-testid="listing-price" />
          </label>
          <label className="block text-sm">Status
            <select className="mt-1 h-10 w-full rounded-lg border border-line px-3" value={listingStatus} onChange={(event) => setListingStatus(event.target.value)}>
              <option value="coming_soon">Coming Soon</option>
              <option value="active">Active</option>
              <option value="pending">Pending / Under Contract</option>
            </select>
          </label>
          <div className="flex items-end">
            <button className="h-10 rounded-lg bg-ink px-4 text-sm font-semibold text-white" type="submit" disabled={busy}>{busy ? "Saving…" : "Save listing"}</button>
          </div>
        </form>
      ) : null}
      <div className="mb-4 flex gap-1 overflow-x-auto" data-testid="listings-filters">
        {FILTERS.map((filter) => (
          <button
            key={filter.id}
            type="button"
            data-testid={`listings-filter-${filter.id}`}
            className={`shrink-0 rounded-full px-3 py-1.5 text-[12px] font-medium ${status === filter.id ? "bg-ink text-white" : "bg-panel text-muted ring-1 ring-line"}`}
            onClick={() => setStatus(filter.id)}
          >
            {filter.label}{counts[filter.id] != null ? ` · ${counts[filter.id]}` : ""}
          </button>
        ))}
      </div>
      {!listings ? <SkeletonRows count={5} /> : shown.length === 0 ? (
        <Panel><EmptyState title="No listings in this filter" detail="Add a listing, or open All to see the rest of the inventory." /></Panel>
      ) : (
        <ul className="space-y-3">
          {shown.map((listing) => (
            <li key={listing.id}>
              <Link href={`/listings/${listing.id}`} className="block rounded-xl border border-line bg-panel p-4 transition-colors hover:bg-paper" data-testid={`listing-card-${listing.id}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-[15px] font-semibold">{displayAddress(listing.propertyAddress)}</p>
                    <p className="mt-1 text-[12px] text-muted">Seller {listing.sellerName} · Listing agent {listing.agentName} · {listing.daysOnMarket} DOM</p>
                  </div>
                  <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${listingStatusClass(listing.status)}`}>{listingStatusLabel(listing.status)}</span>
                </div>
                <p className="mt-2 text-[14px] font-medium">{formatMoney(listing.listPrice)}</p>
                {listing.priceHistory.length > 1 ? (
                  <p className="mt-1 text-[12px] text-muted">Price history: {listing.priceHistory.map((row) => formatMoney(row.price)).join(" → ")}</p>
                ) : null}
                <p className="mt-2 text-[12px] text-muted">
                  {listing.showingCount} showing{listing.showingCount === 1 ? "" : "s"}
                  {listing.latestFeedback ? ` · Latest feedback: ${listing.latestFeedback.interestLevel || "noted"}${listing.latestFeedback.notes ? ` — ${listing.latestFeedback.notes}` : ""}` : " · No showing feedback yet"}
                </p>
                {listing.sellerUpdates[0] ? <p className="mt-1 text-[12px] text-muted">Seller update {formatDay(listing.sellerUpdates[0].createdAt)}: {listing.sellerUpdates[0].body}</p> : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
