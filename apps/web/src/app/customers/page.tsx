"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { displayPhone } from "@serviceprolink/shared";
import { api } from "@/lib/api";
import { ListSearchBox, useListSearch } from "@/components/list-search";

type Customer = { id: string; firstName: string; lastName: string; phone: string | null; email: string | null; address1: string | null; city: string | null; state: string | null; postalCode?: string | null; jobCount: number };

export default function CustomersPage() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loaded, setLoaded] = useState(false);
  const search = useListSearch();

  useEffect(() => {
    let live = true;
    // Server-side search: name, address (street/city/zip), phone (any formatting) or email.
    const query = search.query ? `?q=${encodeURIComponent(search.query)}` : "";
    api<{ customers: Customer[] }>(`/customers${query}`)
      .then((data) => { if (live) { setCustomers(data.customers); setLoaded(true); } })
      .catch(() => { if (live) setCustomers([]); });
    return () => { live = false; };
  }, [search.query]);

  return (
    <div>
      <h1 className="text-2xl font-medium">Customers <span className="text-sm text-muted" data-testid="customer-count">{customers.length} {search.query ? (customers.length === 1 ? "match" : "matches") : "records"}</span></h1>
      <ListSearchBox value={search.text} onChange={search.setText} label="Search customers" placeholder="Search by name, address, zip or phone" testId="customer-search" />
      <div className="spl-table-wrap mt-3 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="w-full text-left text-[12px]">
          <thead className="text-[10px] uppercase text-muted"><tr><th className="px-3 py-2">Name</th><th className="px-3 py-2">Address</th><th className="px-3 py-2">Phone</th><th className="px-3 py-2">Jobs</th></tr></thead>
          <tbody>
            {customers.map((customer) => (
              <tr key={customer.id} className="border-t border-line">
                <td className="px-3 py-2"><Link className="font-semibold text-accent" href={`/customers/${customer.id}`}>{customer.firstName} {customer.lastName}</Link></td>
                <td className="px-3 py-2">{[customer.address1, customer.city, [customer.state, customer.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ")}</td>
                <td className="px-3 py-2">{customer.phone ? displayPhone(customer.phone) : ""}</td>
                <td className="px-3 py-2">{customer.jobCount}</td>
              </tr>
            ))}
            {loaded && customers.length === 0 ? <tr><td className="px-3 py-8 text-center text-muted" colSpan={4} data-testid="customer-empty">{search.query ? `No customers match “${search.query}”.` : "No customers yet."}</td></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
