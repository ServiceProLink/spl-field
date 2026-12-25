"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AddressFieldsState } from "@/components/address-fields";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api";
import { ConsentFields, consentFromForm } from "@/components/consent-fields";

export default function NewCustomerPage() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [companyName, setCompanyName] = useState("this contractor");
  useEffect(() => {
    api<{ company: { name: string } }>("/settings/company").then((data) => setCompanyName(data.company.name)).catch(() => undefined);
  }, []);
  return (
    <form
      className="mx-auto max-w-xl rounded-lg border border-line bg-white p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const text = (key: string) => String(form.get(key) ?? "").trim() || null;
        setError("");
        setSaving(true);
        void api<{ job: { customer: { id: string } } }>("/jobs", {
          method: "POST",
          body: JSON.stringify({
            firstName: form.get("firstName"),
            lastName: form.get("lastName"),
            phone: form.get("phone"),
            address1: text("address1"),
            city: text("city"),
            state: text("state"),
            postalCode: text("postalCode"),
            areaType: "other",
            title: "Customer record",
            ...consentFromForm(form),
          }),
        })
          .then((result) => router.push(`/customers/${result.job.customer.id}`))
          .catch((err) => {
            setError(err instanceof ApiError ? err.message : "That didn't save. Try again.");
            setSaving(false);
          });
      }}
    >
      <h1 className="text-2xl font-medium">New customer</h1>
      <p className="mt-1 text-xs text-muted">A customer is saved with an unscheduled job so the office can estimate later. No message is sent.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="firstName">First name</Label><Input id="firstName" name="firstName" required /></div>
        <div><Label htmlFor="lastName">Last name</Label><Input id="lastName" name="lastName" /></div>
        <div><Label htmlFor="phone">Phone</Label><Input id="phone" name="phone" /></div>
        <AddressFieldsState required />
      </div>
      <div className="mt-3"><ConsentFields companyName={companyName} /></div>
      {error ? <p className="mt-2 text-xs text-attention" role="alert">{error}</p> : null}
      <Button className="mt-4" type="submit" disabled={saving}>{saving ? "Saving…" : "Save customer"}</Button>
    </form>
  );
}
