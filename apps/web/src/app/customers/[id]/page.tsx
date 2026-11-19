"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { displayPhone } from "@serviceprolink/shared";
import { api, type Job } from "@/lib/api";

type Customer = { id: string; firstName: string; lastName: string; phone: string | null; phoneType?: string; email: string | null; address1: string | null; city: string | null; state: string | null; postalCode: string | null; smsOptedOut: boolean };

export default function CustomerPage() {
  const params = useParams<{ id: string }>();
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);

  useEffect(() => {
    api<{ customer: Customer; jobs: Job[] }>(`/customers/${params.id}`).then((data) => {
      setCustomer(data.customer);
      setJobs(data.jobs);
    }).catch(() => setCustomer(null));
  }, [params.id]);

  if (!customer) return <p className="text-xs text-muted">Loading customer…</p>;
  return (
    <div>
      <p className="text-xs text-muted">Customers &gt; {customer.firstName} {customer.lastName}</p>
      <h1 className="text-2xl font-medium">{customer.firstName} {customer.lastName}</h1>
      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        <section className="rounded-lg border border-line bg-white p-4 text-xs">
          <h2 className="text-sm font-medium">Contact</h2>
          <p className="mt-2">{customer.phone ? displayPhone(customer.phone) : "No phone"}</p>
          <p>{customer.email || "No email"}</p>
          <p>{[customer.address1, customer.city, customer.state, customer.postalCode].filter(Boolean).join(", ")}</p>
          <p className="mt-2">Phone type {customer.phoneType || "mobile"}</p>
          <p>{customer.smsOptedOut ? "Text consent: opted out" : "Text consent: can be texted"}</p>
          <button className="mt-2 rounded-full border border-line px-3 py-1" type="button" onClick={() => void api(`/customers/${customer.id}`, { method: "PATCH", body: JSON.stringify({ smsOptedOut: !customer.smsOptedOut }) }).then(() => setCustomer({ ...customer, smsOptedOut: !customer.smsOptedOut }))}>{customer.smsOptedOut ? "Clear opt-out" : "Mark opted out"}</button>
        </section>
        <section className="rounded-lg border border-line bg-white p-4 text-xs">
          <h2 className="text-sm font-medium">Jobs</h2>
          <ul className="mt-2 space-y-1">
            {jobs.map((job) => (
              <li key={job.id}><Link className="text-accent" href={`/jobs/${job.id}`}>{job.number}</Link> · {job.status} · {job.title}</li>
            ))}
            {jobs.length === 0 ? <li>No jobs for this customer in your view.</li> : null}
          </ul>
        </section>
      </div>
    </div>
  );
}
