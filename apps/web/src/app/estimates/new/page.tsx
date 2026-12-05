"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { AddressFields } from "@/components/address-fields";
import { MemberSelect, SourceSelect } from "@/components/pickers";
import { JobTypePicker } from "@/components/job-type-picker";
import { api } from "@/lib/api";

function Form() {
  const router = useRouter();
  const params = useSearchParams();
  const [leadSource, setLeadSource] = useState("");
  const [assignee, setAssignee] = useState(params.get("assignee") ?? "");
  const [address, setAddress] = useState({ address1: "", city: "", state: "", postalCode: "" });
  const [jobTypes, setJobTypes] = useState<string[]>([]);
  const [jobOther, setJobOther] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  return (
    <form
      className="mx-auto max-w-3xl rounded-xl border border-line bg-white p-4 sm:p-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (saving) return;
        const form = new FormData(event.currentTarget);
        setError("");
        setSaving(true);
        void api<{ estimate: { id: string } }>("/estimates", {
          method: "POST",
          body: JSON.stringify({
            firstName: form.get("firstName"),
            lastName: form.get("lastName"),
            phone: form.get("phone"),
            email: form.get("email"),
            address1: address.address1,
            city: address.city,
            state: address.state,
            postalCode: address.postalCode,
            summary: form.get("summary"),
            jobTypes,
            jobTypeOther: jobOther,
            scheduledStart: params.get("start"),
            scheduledEnd: params.get("end"),
            assigneeUserId: assignee || null,
            leadSource: leadSource || undefined,
          }),
        })
          .then((result) => router.push(`/estimates/${result.estimate.id}`))
          .catch((err) => {
            setError(err instanceof Error ? err.message : "Couldn't save the estimate.");
            setSaving(false);
          });
      }}
    >
      <h1 className="text-3xl">New estimate</h1>
      <ol className="mt-2 flex flex-wrap gap-2 text-[12px] font-semibold" aria-label="Steps">
        <li className="rounded-lg bg-accent px-2.5 py-1">1. Customer and job</li>
        <li className="rounded-lg bg-search px-2.5 py-1 text-muted">2. Add prices from your price book</li>
        <li className="rounded-lg bg-search px-2.5 py-1 text-muted">3. Review and send</li>
      </ol>
      <p className="mt-2 text-[13px] text-muted">Only the first name is required. Saving does not text or email the customer.</p>
      {params.get("start") ? <p className="mt-1 text-xs text-muted">Visit window {params.get("start")}</p> : null}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="firstName">First name</Label><Input id="firstName" name="firstName" required /></div>
        <div><Label htmlFor="lastName">Last name</Label><Input id="lastName" name="lastName" /></div>
        <div><Label htmlFor="phone">Phone</Label><Input id="phone" name="phone" type="tel" inputMode="tel" autoComplete="off" placeholder="(850) 555-0123" /></div>
        <div><Label htmlFor="email">Email</Label><Input id="email" name="email" type="email" inputMode="email" autoComplete="off" placeholder="customer@example.com" /></div>
        <AddressFields value={address} onChange={setAddress} />
        <div className="sm:col-span-2"><Label htmlFor="summary">Short description of the job (optional)</Label><Input id="summary" name="summary" placeholder="e.g. 2-car garage, flake floor" /></div>
        <div className="sm:col-span-2"><JobTypePicker types={jobTypes} other={jobOther} onChange={(types, other) => { setJobTypes(types); setJobOther(other); }} /></div>
        <div className="grid gap-1"><Label htmlFor="leadSource">Where did the lead come from?</Label><SourceSelect value={leadSource} onChange={setLeadSource} emptyLabel="Office (default)" className="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm" /></div>
        <div className="grid gap-1"><Label htmlFor="estimator">Who is giving the estimate?</Label><MemberSelect label="Estimator" value={assignee} onChange={setAssignee} className="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm" /></div>
      </div>
      {error ? <p className="mt-2 text-xs text-attention" role="alert">{error}</p> : null}
      <Button className="mt-5 w-full sm:w-auto" size="lg" type="submit" disabled={saving}>{saving ? "Saving…" : "Save and add prices →"}</Button>
    </form>
  );
}

export default function NewEstimatePage() {
  return <Suspense fallback={<p className="text-xs text-muted">Loading…</p>}><Form /></Suspense>;
}
