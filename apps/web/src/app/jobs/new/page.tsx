"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { AddressFields } from "@/components/address-fields";
import { ServiceTypeSelect, SourceSelect } from "@/components/pickers";
import { api } from "@/lib/api";
import { AreaTypeSelect } from "@/components/trade-settings";
import { ConsentFields, consentFromForm } from "@/components/consent-fields";

function Form() {
  const router = useRouter();
  const params = useSearchParams();
  const [error, setError] = useState("");
  const [leadSource, setLeadSource] = useState("");
  const [serviceType, setServiceType] = useState("");
  const [address, setAddress] = useState({ address1: "", city: "", state: "", postalCode: "" });
  const [companyName, setCompanyName] = useState("this contractor");
  useEffect(() => {
    api<{ company: { name: string } }>("/settings/company").then((data) => setCompanyName(data.company.name)).catch(() => undefined);
  }, []);

  return (
    <form
      className="mx-auto max-w-3xl rounded-lg border border-line bg-white p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void api<{ job: { id: string } }>("/jobs", {
          method: "POST",
          body: JSON.stringify({
            firstName: form.get("firstName"),
            lastName: form.get("lastName"),
            phone: form.get("phone"),
            address1: address.address1,
            city: address.city || null,
            state: address.state || null,
            postalCode: address.postalCode || null,
            areaType: form.get("areaType"),
            scheduledStart: params.get("start"),
            scheduledEnd: params.get("end"),
            salesNotes: params.get("recurring") ? "Repeats weekly." : undefined,
            recurrence: params.get("recurring"),
            assigneeUserId: params.get("assignee"),
            leadSource: leadSource || null,
            serviceType: serviceType || null,
            ...consentFromForm(form),
          }),
        })
          .then((result) => router.push(`/jobs/${result.job.id}`))
          .catch((err) => setError(err instanceof Error ? err.message : "Couldn't save the job."));
      }}
    >
      <h1 className="text-2xl font-medium">New job</h1>
      {params.get("start") ? <p className="mt-1 text-xs text-muted">Starts {params.get("start")}{params.get("recurring") ? " · repeats weekly" : ""}</p> : null}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="firstName">First name</Label><Input id="firstName" name="firstName" required /></div>
        <div><Label htmlFor="lastName">Last name</Label><Input id="lastName" name="lastName" /></div>
        <div><Label htmlFor="phone">Phone</Label><Input id="phone" name="phone" /></div>
        <AddressFields value={address} onChange={setAddress} required />
        <div>
          <Label htmlFor="areaType">Area</Label>
          <AreaTypeSelect className="h-8 w-full rounded-full border border-line px-3 text-xs" />
        </div>
        <div className="grid gap-1"><Label htmlFor="leadSource">Lead source</Label><SourceSelect value={leadSource} onChange={setLeadSource} className="h-8 w-full rounded-full border border-line bg-white px-3 text-xs" /></div>
        <div className="grid gap-1"><Label htmlFor="serviceType">Service type</Label><ServiceTypeSelect value={serviceType} onChange={setServiceType} className="h-8 w-full rounded-full border border-line bg-white px-3 text-xs" /></div>
        <div className="sm:col-span-2"><ConsentFields companyName={companyName} /></div>
      </div>
      {error ? <p className="mt-2 text-xs text-attention">{error}</p> : null}
      <Button className="mt-4" type="submit">Save job</Button>
    </form>
  );
}

export default function NewJobPage() {
  return <Suspense fallback={<p className="text-xs text-muted">Loading…</p>}><Form /></Suspense>;
}
