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
      className="mx-auto max-w-3xl rounded-lg border border-line bg-white p-4"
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
      <h1 className="text-2xl font-medium">New estimate</h1>
      <p className="mt-1 text-xs text-muted">Creating an estimate does not text or email the customer.</p>
      {params.get("start") ? <p className="mt-1 text-xs text-muted">Visit window {params.get("start")}</p> : null}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="firstName">First name</Label><Input id="firstName" name="firstName" required /></div>
        <div><Label htmlFor="lastName">Last name</Label><Input id="lastName" name="lastName" /></div>
        <div><Label htmlFor="phone">Phone</Label><Input id="phone" name="phone" /></div>
        <div><Label htmlFor="email">Email</Label><Input id="email" name="email" /></div>
        <AddressFields value={address} onChange={setAddress} />
        <div className="sm:col-span-2"><Label htmlFor="summary">Summary</Label><Input id="summary" name="summary" /></div>
        <div className="sm:col-span-2"><JobTypePicker types={jobTypes} other={jobOther} onChange={(types, other) => { setJobTypes(types); setJobOther(other); }} /></div>
        <div className="grid gap-1"><Label htmlFor="leadSource">Lead source</Label><SourceSelect value={leadSource} onChange={setLeadSource} emptyLabel="Office (default)" className="h-8 w-full rounded-full border border-line bg-white px-3 text-xs" /></div>
        <div className="grid gap-1"><Label htmlFor="estimator">Estimator</Label><MemberSelect label="Estimator" value={assignee} onChange={setAssignee} className="h-8 w-full rounded-full border border-line bg-white px-3 text-xs" /></div>
      </div>
      {error ? <p className="mt-2 text-xs text-attention" role="alert">{error}</p> : null}
      <Button className="mt-4" type="submit" disabled={saving}>{saving ? "Saving…" : "Save estimate"}</Button>
    </form>
  );
}

export default function NewEstimatePage() {
  return <Suspense fallback={<p className="text-xs text-muted">Loading…</p>}><Form /></Suspense>;
}
