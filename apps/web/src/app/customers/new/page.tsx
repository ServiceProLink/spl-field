"use client";

import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { api } from "@/lib/api";

export default function NewCustomerPage() {
  const router = useRouter();
  return (
    <form
      className="mx-auto max-w-xl rounded-lg border border-line bg-white p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void api<{ job: { customer: { id: string } } }>("/jobs", {
          method: "POST",
          body: JSON.stringify({
            firstName: form.get("firstName"),
            lastName: form.get("lastName"),
            phone: form.get("phone"),
            address1: form.get("address1"),
            city: "Gulf Breeze",
            state: "FL",
            areaType: "other",
            title: "Customer record",
          }),
        }).then((result) => router.push(`/customers/${result.job.customer.id}`));
      }}
    >
      <h1 className="text-2xl font-medium">New customer</h1>
      <p className="mt-1 text-xs text-muted">A customer is saved with an unscheduled job so the office can estimate later. No message is sent.</p>
      <div className="mt-4 space-y-3">
        <div><Label htmlFor="firstName">First name</Label><Input id="firstName" name="firstName" required /></div>
        <div><Label htmlFor="lastName">Last name</Label><Input id="lastName" name="lastName" /></div>
        <div><Label htmlFor="phone">Phone</Label><Input id="phone" name="phone" /></div>
        <div><Label htmlFor="address1">Address</Label><Input id="address1" name="address1" required /></div>
      </div>
      <Button className="mt-4" type="submit">Save customer</Button>
    </form>
  );
}
