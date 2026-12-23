"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type ListPage } from "@/lib/api";
import { money, prettyDate } from "@/lib/palette";
import { displayPhone } from "@serviceprolink/shared";
import { ListSearchBox, useListSearch } from "@/components/list-search";

const PAGE_SIZE = 200;

type Estimate = { id: string; number: string; status: string; customer: { firstName: string; lastName: string; phone?: string | null; address1?: string | null; city?: string | null; state?: string | null; postalCode?: string | null } | null; total: number; options: unknown[]; createdAt: string };

export default function EstimatesPage() {
  const [rows, setRows] = useState<Estimate[]>([]);
  const [tab, setTab] = useState("all");
  const [page, setPage] = useState<ListPage | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const search = useListSearch();
  useEffect(() => {
    let live = true;
    // Server-side search on the estimate's customer (name, address, phone, email) or estimate number; tabs still apply.
    const query = search.query ? `?q=${encodeURIComponent(search.query)}` : "";
    const sep = query ? "&" : "?";
    api<{ estimates: Estimate[]; page?: ListPage }>(`/estimates${query}${sep}limit=${PAGE_SIZE}`).then((data) => { if (live) { setRows(data.estimates); setPage(data.page ?? null); } }).catch(() => { if (live) { setRows([]); setPage(null); } });
    return () => { live = false; };
  }, [search.query]);
  async function loadMore() {
    if (!page?.nextOffset) return;
    setLoadingMore(true);
    try {
      const query = search.query ? `?q=${encodeURIComponent(search.query)}&` : "?";
      const data = await api<{ estimates: Estimate[]; page?: ListPage }>(`/estimates${query}limit=${PAGE_SIZE}&offset=${page.nextOffset}`);
      setRows((previous) => [...previous, ...data.estimates.filter((row) => !previous.some((item) => item.id === row.id))]);
      setPage(data.page ?? null);
    } finally {
      setLoadingMore(false);
    }
  }
  const shown = rows.filter((row) => {
    if (tab === "open") return !["customer_approved", "declined"].includes(row.status);
    if (tab === "won") return row.status === "customer_approved";
    if (tab === "lost") return row.status === "declined";
    return true;
  });
  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-medium">Estimates <span className="text-sm text-muted" data-testid="estimate-count">{shown.length} {search.query ? (shown.length === 1 ? "match" : "matches") : "records"}</span></h1>
        <Link href="/estimates/new" className="rounded-full bg-accent px-3 py-1 text-[11px] font-semibold text-white">Create estimate</Link>
      </div>
      <ListSearchBox value={search.text} onChange={search.setText} label="Search estimates" placeholder="Search by customer name, address, zip, phone or estimate #" testId="estimate-search" />
      <div className="mt-3 flex gap-2">
        {["all", "open", "won", "lost"].map((item) => (
          <button key={item} className={`rounded-full px-3 py-1 text-[11px] ${tab === item ? "bg-tint font-semibold" : "bg-white"}`} type="button" onClick={() => setTab(item)}>{item}</button>
        ))}
      </div>
      <div className="spl-table-wrap mt-3 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="w-full text-left text-[12px]">
          <thead className="text-[10px] uppercase text-muted">
            <tr>
              <th className="px-3 py-2">Estimate #</th>
              <th className="px-3 py-2">Customer</th>
              <th className="px-3 py-2">Address</th>
              <th className="px-3 py-2">Phone</th>
              <th className="px-3 py-2">Options</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Created</th>
              <th className="px-3 py-2">Total</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={row.id} className="border-t border-line">
                <td className="px-3 py-2"><Link className="font-medium text-accent" href={`/estimates/${row.id}`}>{row.number}</Link></td>
                <td className="px-3 py-2">{row.customer ? `${row.customer.firstName} ${row.customer.lastName}` : ""}</td>
                <td className="px-3 py-2">{row.customer ? [row.customer.address1, row.customer.city, [row.customer.state, row.customer.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ") : ""}</td>
                <td className="whitespace-nowrap px-3 py-2">{row.customer?.phone ? displayPhone(row.customer.phone) : ""}</td>
                <td className="px-3 py-2">{row.options.length}</td>
                <td className="px-3 py-2"><span className="rounded-full bg-tint px-2 py-0.5 text-[10px]">{row.status.replaceAll("_", " ")}</span></td>
                <td className="px-3 py-2">{prettyDate(row.createdAt)}</td>
                <td className="px-3 py-2">{money(row.total)}</td>
              </tr>
            ))}
            {shown.length === 0 ? <tr><td className="px-3 py-8 text-center text-muted" colSpan={8} data-testid="estimate-empty">{search.query ? `No estimates match “${search.query}” in this view.` : "No estimates in this view."}</td></tr> : null}
          </tbody>
        </table>
      </div>
      {page?.nextOffset ? (
        <div className="mt-3 flex items-center gap-3 text-[12px] text-muted" data-testid="estimates-load-more">
          <span>Showing {rows.length} of {page.total}. Tabs cover the loaded estimates.</span>
          <button type="button" className="rounded-full border border-line bg-white px-3 py-1 text-[11px] font-semibold text-accent" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Loading…" : `Load ${Math.min(PAGE_SIZE, page.total - rows.length)} more`}</button>
        </div>
      ) : null}
    </div>
  );
}
