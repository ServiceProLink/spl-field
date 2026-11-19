"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { displayPhone } from "@serviceprolink/shared";
import { api } from "@/lib/api";

type Customer = { id: string; firstName: string; lastName: string; phone: string | null; email: string | null; address1: string | null; city: string | null; state: string | null; jobCount: number };

export default function CustomersPage() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [q, setQ] = useState("");

  useEffect(() => {
    const query = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : "";
    api<{ customers: Customer[] }>(`/customers${query}`).then((data) => setCustomers(data.customers)).catch(() => setCustomers([]));
  }, [q]);

  return (
    <div>
      <h1 className="text-2xl font-medium">Customers <span className="text-sm text-muted">{customers.length} records</span></h1>
      <input className="mt-3 h-8 rounded-full border border-line px-3 text-xs" placeholder="Search customers" value={q} onChange={(event) => setQ(event.target.value)} />
      <div className="mt-3 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="min-w-full text-left text-[12px]">
          <thead className="text-[10px] uppercase text-muted"><tr><th className="px-3 py-2">Name</th><th className="px-3 py-2">Address</th><th className="px-3 py-2">Phone</th><th className="px-3 py-2">Jobs</th></tr></thead>
          <tbody>
            {customers.map((customer) => (
              <tr key={customer.id} className="border-t border-line">
                <td className="px-3 py-2"><Link className="font-semibold text-accent" href={`/customers/${customer.id}`}>{customer.firstName} {customer.lastName}</Link></td>
                <td className="px-3 py-2">{[customer.address1, customer.city, customer.state].filter(Boolean).join(", ")}</td>
                <td className="px-3 py-2">{customer.phone ? displayPhone(customer.phone) : ""}</td>
                <td className="px-3 py-2">{customer.jobCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
