"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { displayPhone } from "@serviceprolink/shared";
import { DeleteButton } from "@/components/confirm-delete";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { ApiError, api, type Job } from "@/lib/api";

type Customer = { id: string; firstName: string; lastName: string; phone: string | null; phoneType?: string; email: string | null; address1: string | null; city: string | null; state: string | null; postalCode: string | null; smsOptedOut: boolean };

export default function CustomerPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [office, setOffice] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [missing, setMissing] = useState(false);

  function load() {
    api<{ customer: Customer; jobs: Job[] }>(`/customers/${params.id}`).then((data) => {
      setCustomer(data.customer);
      setJobs(data.jobs);
    }).catch(() => { setCustomer(null); setMissing(true); });
  }
  useEffect(() => {
    load();
    api<{ user: { role: string } }>("/auth/me").then((me) => setOffice(me.user.role === "owner" || me.user.role === "dispatcher")).catch(() => setOffice(false));
  }, [params.id]);

  if (!customer) return <p className="text-xs text-muted">{missing ? <>This customer isn&apos;t available. It may have been deleted. <Link className="text-accent" href="/customers">Back to customers</Link></> : "Loading customer…"}</p>;
  return (
    <div>
      <p className="text-xs text-muted">Customers &gt; {customer.firstName} {customer.lastName}</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-medium">{customer.firstName} {customer.lastName}</h1>
        {office ? (
          <div className="flex gap-2">
            {!editing ? <Button type="button" size="sm" variant="outline" onClick={() => { setEditing(true); setSaved(""); }}>Edit customer</Button> : null}
            <DeleteButton kind="customer" id={customer.id} noun="customer" onDeleted={() => router.push("/customers")} />
          </div>
        ) : null}
      </div>
      {saved ? <p className="mt-2 text-xs text-accent" role="status">{saved}</p> : null}
      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        {editing ? (
          <form
            className="rounded-lg border border-line bg-white p-4 text-xs"
            onSubmit={(event) => {
              event.preventDefault();
              setError("");
              const form = new FormData(event.currentTarget);
              const body = Object.fromEntries(["firstName", "lastName", "phone", "email", "address1", "city", "state", "postalCode"].map((key) => [key, String(form.get(key) ?? "")]));
              void api(`/customers/${customer.id}`, { method: "PATCH", body: JSON.stringify(body) })
                .then(() => { setEditing(false); setSaved("Customer saved. Nothing was sent to the customer."); load(); })
                .catch((err) => setError(err instanceof ApiError ? err.message : "That didn't save."));
            }}
          >
            <h2 className="text-sm font-medium">Edit customer</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div><Label htmlFor="firstName">First name</Label><Input id="firstName" name="firstName" defaultValue={customer.firstName} required maxLength={80} /></div>
              <div><Label htmlFor="lastName">Last name</Label><Input id="lastName" name="lastName" defaultValue={customer.lastName} maxLength={80} /></div>
              <div><Label htmlFor="phone">Phone</Label><Input id="phone" name="phone" type="tel" defaultValue={customer.phone ? displayPhone(customer.phone) : ""} maxLength={40} /></div>
              <div><Label htmlFor="email">Email</Label><Input id="email" name="email" type="email" defaultValue={customer.email ?? ""} maxLength={200} /></div>
              <div className="sm:col-span-2"><Label htmlFor="address1">Street address</Label><Input id="address1" name="address1" defaultValue={customer.address1 ?? ""} maxLength={200} /></div>
              <div><Label htmlFor="city">City</Label><Input id="city" name="city" defaultValue={customer.city ?? ""} maxLength={80} /></div>
              <div className="grid grid-cols-2 gap-2">
                <div><Label htmlFor="state">State</Label><Input id="state" name="state" defaultValue={customer.state ?? ""} maxLength={40} /></div>
                <div><Label htmlFor="postalCode">ZIP</Label><Input id="postalCode" name="postalCode" defaultValue={customer.postalCode ?? ""} maxLength={20} /></div>
              </div>
            </div>
            {error ? <p className="mt-2 text-attention" role="alert">{error}</p> : null}
            <div className="mt-3 flex gap-2">
              <Button type="submit">Save customer</Button>
              <Button type="button" variant="outline" onClick={() => { setEditing(false); setError(""); }}>Cancel</Button>
            </div>
          </form>
        ) : (
          <section className="rounded-lg border border-line bg-white p-4 text-xs">
            <h2 className="text-sm font-medium">Contact</h2>
            <p className="mt-2">{customer.phone ? displayPhone(customer.phone) : "No phone"}</p>
            <p>{customer.email || "No email"}</p>
            <p>{[customer.address1, customer.city, customer.state, customer.postalCode].filter(Boolean).join(", ")}</p>
            <p className="mt-2">Phone type {customer.phoneType || "mobile"}</p>
            <p>{customer.smsOptedOut ? "Text consent: opted out" : "Text consent: can be texted"}</p>
            {office ? <button className="mt-2 rounded-full border border-line px-3 py-1" type="button" onClick={() => void api(`/customers/${customer.id}`, { method: "PATCH", body: JSON.stringify({ smsOptedOut: !customer.smsOptedOut }) }).then(() => setCustomer({ ...customer, smsOptedOut: !customer.smsOptedOut }))}>{customer.smsOptedOut ? "Clear opt-out" : "Mark opted out"}</button> : null}
          </section>
        )}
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
