"use client";

import { CustomerAddressesPanel } from "@/components/p2-panels";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { displayPhone } from "@serviceprolink/shared";
import { DeleteButton } from "@/components/confirm-delete";
import { MarkWonButton, MoveBackDialog, WON_STAGE } from "@/components/mark-won";
import { money, prettyDate } from "@/lib/palette";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { ApiError, api, type Job } from "@/lib/api";
import { AddressFieldsState } from "@/components/address-fields";
import { AddressMap } from "@/components/address-map";
import { HousePhoto } from "@/components/house-photo";

type CustomerEstimate = { id: string; number: string; status: string; pipelineStage: string | null; jobId: string | null; total: number; scheduledStart: string | null; summary: string | null; createdAt: string };
type Customer = { id: string; firstName: string; lastName: string; phone: string | null; phoneType?: string; email: string | null; address1: string | null; city: string | null; state: string | null; postalCode: string | null; smsOptedOut: boolean; emailOptedOut?: boolean; doNotCall?: boolean; sendUpdates?: boolean; updatesSetAt?: string | null };

export default function CustomerPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [estimates, setEstimates] = useState<CustomerEstimate[]>([]);
  const [movingBack, setMovingBack] = useState<{ id: string; number: string } | null>(null);
  const [office, setOffice] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [missing, setMissing] = useState(false);

  function load() {
    api<{ customer: Customer; jobs: Job[]; estimates?: CustomerEstimate[] }>(`/customers/${params.id}`).then((data) => {
      setCustomer(data.customer);
      setJobs(data.jobs);
      setEstimates(data.estimates ?? []);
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
            <Link href={`/estimates/new?customer=${customer.id}`} className="rounded-full bg-accent px-3 py-1.5 text-[12px] font-semibold text-white" data-testid="customer-new-estimate">New estimate</Link>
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
              const body = { ...Object.fromEntries(["firstName", "lastName", "phone", "email", "address1", "city", "state", "postalCode"].map((key) => [key, String(form.get(key) ?? "")])), sendUpdates: form.get("sendUpdates") === "true" };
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
              <AddressFieldsState initial={{ address1: customer.address1 ?? "", city: customer.city ?? "", state: customer.state ?? "", postalCode: customer.postalCode ?? "" }} />
            </div>
            <div className="mt-3">
              <label className="flex items-center justify-between gap-3 rounded-lg border border-line p-3">
                <span>Send updates by text and email</span>
                <input type="checkbox" name="sendUpdates" value="true" defaultChecked={customer.sendUpdates !== false && !customer.smsOptedOut} data-testid="send-updates" />
              </label>
              {customer.smsOptedOut ? <p className="mt-2 text-attention">This customer replied STOP. Texts stay off until they reply START.</p> : null}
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
            {error && !editing ? <p className="mt-2 text-attention" role="alert">{error}</p> : null}
            <p className="mt-2">{customer.phone ? displayPhone(customer.phone) : "No phone"}{customer.phone ? <Link href={`/inbox?customer=${customer.id}`} className="ml-2 font-semibold text-accent" data-testid="customer-message-link">Message</Link> : null}</p>
            <p>{customer.email || "No email"}</p>
            <p>{[customer.address1, customer.city, customer.state, customer.postalCode].filter(Boolean).join(", ")}</p>
            <p className="mt-2">Phone type {customer.phoneType || "mobile"}</p>
            <p>{customer.smsOptedOut ? "Texts: opted out · STOP" : customer.sendUpdates === false ? "Updates by text and email: off" : "Updates by text and email: on"}</p>
            <p>{customer.emailOptedOut ? "Email: unsubscribed" : "Email: can be emailed"}</p>
            <p>{customer.doNotCall ? "Calls: do not call" : "Calls: allowed unless the customer asks otherwise"}</p>
            {office ? <button className="mt-2 rounded-full border border-line px-3 py-1" type="button" onClick={() => void api<{ smsOptedOut?: boolean }>(`/customers/${customer.id}`, { method: "PATCH", body: JSON.stringify({ smsOptedOut: !customer.smsOptedOut }) }).then((result) => { setError(""); setCustomer({ ...customer, smsOptedOut: result.smsOptedOut ?? !customer.smsOptedOut }); }).catch((err) => setError(err instanceof Error ? err.message : "That didn't save."))}>{customer.smsOptedOut ? "Clear opt-out" : "Mark opted out"}</button> : null}
            {office ? <button className="mt-2 ml-2 rounded-full border border-line px-3 py-1" type="button" onClick={() => void api(`/customers/${customer.id}`, { method: "PATCH", body: JSON.stringify({ doNotCall: !customer.doNotCall }) }).then(() => setCustomer({ ...customer, doNotCall: !customer.doNotCall }))}>{customer.doNotCall ? "Clear do-not-call" : "Mark do not call"}</button> : null}
          </section>
        )}
        {editing ? null : (
          <div><AddressMap address={customer} label="Home / job site" />{customer.address1 ? <HousePhoto className="mt-2" address={[customer.address1, customer.city, customer.state, customer.postalCode].filter(Boolean).join(", ")} /> : null}</div>
        )}
        <CustomerAddressesPanel customerId={customer.id} />
        <section className="rounded-lg border border-line bg-white p-4 text-xs">
          <h2 className="text-sm font-medium">Jobs</h2>
          <ul className="mt-2 space-y-1">
            {jobs.map((job) => (
              <li key={job.id}><Link className="text-accent" href={`/jobs/${job.id}`}>{job.number}</Link> · {job.status} · {job.title}</li>
            ))}
            {jobs.length === 0 ? <li>No jobs for this customer in your view.</li> : null}
          </ul>
        </section>
        {office ? (
          <section className="rounded-lg border border-line bg-white p-4 text-xs lg:col-span-2" data-testid="customer-estimates">
            <h2 className="text-sm font-medium">Estimates</h2>
            <ul className="mt-2 divide-y divide-line">
              {estimates.map((estimate) => {
                const won = Boolean(estimate.jobId) || estimate.pipelineStage === WON_STAGE;
                const closed = ["lost", "declined", "canceled"].includes(estimate.status) || estimate.pipelineStage === "Lost";
                return (
                  <li key={estimate.id} className="flex flex-wrap items-center gap-2 py-2" data-estimate={estimate.number}>
                    <Link className="font-semibold text-accent" href={`/estimates/${estimate.id}`}>{estimate.number}</Link>
                    <span>{money(estimate.total)}</span>
                    <span className="text-muted">{estimate.status.replaceAll("_", " ")}{estimate.scheduledStart ? ` · visit ${prettyDate(estimate.scheduledStart)}` : ""}</span>
                    <span className="ml-auto flex items-center gap-2">
                      {won ? (
                        <>
                          <span className="rounded-full bg-[#e8f5e9] px-2 py-0.5 text-[10px] font-semibold text-[#1b5e20]">Won job</span>
                          {estimate.jobId ? <Link className="text-accent" href={`/jobs/${estimate.jobId}`}>Open job</Link> : null}
                          <button type="button" className="text-muted underline" onClick={() => setMovingBack({ id: estimate.id, number: estimate.number })}>Move back</button>
                        </>
                      ) : closed ? <span className="text-muted">Closed</span> : (
                        <MarkWonButton estimate={{ id: estimate.id, number: estimate.number, customerName: `${customer.firstName} ${customer.lastName}`, total: estimate.total }} onChanged={load} />
                      )}
                    </span>
                  </li>
                );
              })}
              {estimates.length === 0 ? <li className="py-2 text-muted">No estimates for this customer yet.</li> : null}
            </ul>
          </section>
        ) : null}
        {movingBack ? <MoveBackDialog estimate={movingBack} onClose={(changed) => { setMovingBack(null); if (changed) load(); }} /> : null}
      </div>
    </div>
  );
}
