"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { AddressFields } from "@/components/address-fields";
import { MemberSelect, SourceSelect } from "@/components/pickers";
import { JobTypePicker } from "@/components/job-type-picker";
import { api } from "@/lib/api";
import { HousePhoto } from "@/components/house-photo";
import { WalkAndTalkButton } from "@/components/walk-and-talk";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";
import { ConsentFields, consentFromForm } from "@/components/consent-fields";

type Found = { id: string; firstName: string; lastName: string; phone: string | null; email: string | null; address1: string | null; city: string | null; state: string | null; postalCode: string | null };
const fullName = (c: Found) => `${c.firstName} ${c.lastName}`.trim();
const norm = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();

function Form() {
  const router = useRouter();
  const params = useSearchParams();
  const companyFeatures = useCompanyFeatures();
  const [leadSource, setLeadSource] = useState("");
  const [assignee, setAssignee] = useState(params.get("assignee") ?? "");
  const [address, setAddress] = useState({ address1: "", city: "", state: "", postalCode: "" });
  const [jobTypes, setJobTypes] = useState<string[]>([]);
  const [jobOther, setJobOther] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  // Existing customer: live search, pick one (or exact full-name match picks itself). Fixes duplicate customers on every estimate.
  const presetCustomer = params.get("customer");
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [q, setQ] = useState("");
  const [matches, setMatches] = useState<Found[]>([]);
  const [searched, setSearched] = useState("");
  const [picked, setPicked] = useState<Found | null>(null);
  const [names, setNames] = useState({ firstName: "", lastName: "" });
  function pick(customer: Found) {
    setPicked(customer);
    setMatches([]);
    setAddress({ address1: customer.address1 ?? "", city: customer.city ?? "", state: customer.state ?? "", postalCode: customer.postalCode ?? "" });
  }
  useEffect(() => {
    if (!presetCustomer) return;
    void api<{ customer: Found }>(`/customers/${presetCustomer}`).then((data) => pick(data.customer)).catch(() => setMode("new"));
  }, [presetCustomer]);
  useEffect(() => {
    const text = q.trim();
    if (mode !== "existing" || picked || text.length < 2) { setMatches([]); setSearched(""); return; }
    const timer = setTimeout(() => {
      void api<{ customers: Found[] }>(`/customers?q=${encodeURIComponent(text)}`).then((data) => {
        const list = data.customers.slice(0, 12);
        setMatches(list);
        setSearched(text);
        const exact = list.filter((customer) => norm(fullName(customer)) === norm(text));
        if (exact.length === 1) pick(exact[0]!);
      }).catch(() => { setMatches([]); setSearched(text); });
    }, 250);
    return () => clearTimeout(timer);
  }, [q, mode, picked]);
  const addressChanged = Boolean(picked) && (address.address1 !== (picked?.address1 ?? "") || address.city !== (picked?.city ?? "") || address.state !== (picked?.state ?? "") || address.postalCode !== (picked?.postalCode ?? ""));
  const ready = mode === "new" || Boolean(picked);
  return (
    <form
      className="mx-auto max-w-3xl rounded-xl border border-line bg-white p-4 sm:p-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (saving) return;
        const form = new FormData(event.currentTarget);
        if (!ready) { setError("Pick a customer from the list, or switch to New customer."); return; }
        setError("");
        setSaving(true);
        const save = async () => {
          if (mode === "existing" && picked && addressChanged) await api(`/customers/${picked.id}`, { method: "PATCH", body: JSON.stringify(address) });
        };
        void save().then(() => api<{ estimate: { id: string } }>("/estimates", {
          method: "POST",
          body: JSON.stringify({
            ...(mode === "existing" && picked ? { customerId: picked.id, firstName: picked.firstName, lastName: picked.lastName } : { firstName: form.get("firstName"), lastName: form.get("lastName"), phone: form.get("phone"), email: form.get("email"), ...consentFromForm(form) }),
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
        }))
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
      <p className="mt-2 text-[13px] text-muted">Pick an existing customer or add a new one. Saving does not text or email the customer.</p>
      {picked && companyFeatureOn(companyFeatures, "voiceToEstimate") ? (
        <div className="mt-3">
          <WalkAndTalkButton
            customerId={picked.id}
            firstName={picked.firstName}
            onApplied={(estimateId) => router.push(`/estimates/${estimateId}`)}
          />
        </div>
      ) : null}
      {params.get("start") ? <p className="mt-1 text-xs text-muted">Visit window {params.get("start")}</p> : null}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className="flex gap-2 sm:col-span-2" role="tablist">
          {(["existing", "new"] as const).map((key) => (
            <button key={key} type="button" role="tab" aria-selected={mode === key} data-testid={`customer-mode-${key}`} onClick={() => { setMode(key); if (key === "new") { setPicked(null); } }} className={`rounded-full border px-3 py-1 text-[12px] font-semibold ${mode === key ? "border-accent bg-tint" : "border-line"}`}>{key === "existing" ? "Existing customer" : "New customer"}</button>
          ))}
        </div>
        {mode === "existing" ? (
          picked ? (
            <div className="sm:col-span-2" data-testid="picked-customer">
              <span className="inline-flex items-center gap-2 rounded-full border border-accent bg-tint px-3 py-1 text-sm font-semibold">
                ✓ {fullName(picked)}
                {!presetCustomer ? <button type="button" aria-label="Change customer" className="px-1" data-testid="picked-customer-clear" onClick={() => { setPicked(null); setQ(""); setAddress({ address1: "", city: "", state: "", postalCode: "" }); }}>✕</button> : null}
              </span>
              <p className="mt-1 text-xs text-muted">{[picked.phone, picked.email].filter(Boolean).join(" · ")}</p>
            </div>
          ) : (
            <div className="relative sm:col-span-2">
              <Label htmlFor="customerSearch">Customer</Label>
              <Input id="customerSearch" autoComplete="off" autoFocus value={q} onChange={(event) => setQ(event.target.value)} placeholder="Type a name, phone or address" data-testid="customer-search" />
              {matches.length ? (
                <ul className="mt-1 max-h-64 overflow-auto rounded-lg border border-line bg-white text-sm shadow" role="listbox">
                  {matches.map((customer) => (
                    <li key={customer.id}><button type="button" className="block w-full px-3 py-2 text-left hover:bg-tint" onClick={() => pick(customer)} data-testid={`customer-match-${customer.id}`}><span className="font-semibold">{fullName(customer)}</span> <span className="text-muted">{[customer.address1, customer.city].filter(Boolean).join(", ")}</span></button></li>
                  ))}
                </ul>
              ) : null}
              {searched && searched === q.trim() && !matches.length ? <p className="mt-1 text-xs text-muted" data-testid="customer-no-match">No customer matches "{searched}".</p> : null}
              {q.trim().length >= 2 ? <button type="button" className="mt-1 text-xs font-semibold text-accent" data-testid="customer-create-new" onClick={() => { const [first, ...rest] = q.trim().split(/\s+/); setNames({ firstName: first ?? "", lastName: rest.join(" ") }); setMode("new"); }}>+ Create new customer named "{q.trim()}"</button> : null}
            </div>
          )
        ) : (
          <>
            <div><Label htmlFor="firstName">First name</Label><Input id="firstName" name="firstName" required defaultValue={names.firstName} key={`f-${names.firstName}`} /></div>
            <div><Label htmlFor="lastName">Last name</Label><Input id="lastName" name="lastName" defaultValue={names.lastName} key={`l-${names.lastName}`} /></div>
            <div><Label htmlFor="phone">Phone</Label><Input id="phone" name="phone" type="tel" inputMode="tel" autoComplete="off" placeholder="(850) 555-0123" /></div>
            <div><Label htmlFor="email">Email</Label><Input id="email" name="email" type="email" inputMode="email" autoComplete="off" placeholder="customer@example.com" /></div>
            <div className="sm:col-span-2"><ConsentFields /></div>
          </>
        )}
        {mode === "new" || picked ? <AddressFields value={address} onChange={setAddress} /> : null}
        {picked && addressChanged ? <p className="text-xs text-muted sm:col-span-2">The new address is saved on the customer when you save.</p> : null}
        {picked && address.address1 ? <div className="sm:col-span-2"><HousePhoto address={[address.address1, address.city, address.state, address.postalCode].filter(Boolean).join(", ")} /></div> : null}
        <div className="sm:col-span-2"><Label htmlFor="summary">Short description of the job (optional)</Label><Input id="summary" name="summary" placeholder="e.g. 2-car garage, flake floor" /></div>
        <div className="sm:col-span-2"><JobTypePicker types={jobTypes} other={jobOther} onChange={(types, other) => { setJobTypes(types); setJobOther(other); }} /></div>
        <div className="grid gap-1"><Label htmlFor="leadSource">Where did the lead come from?</Label><SourceSelect value={leadSource} onChange={setLeadSource} emptyLabel="Office (default)" className="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm" /></div>
        <div className="grid gap-1"><Label htmlFor="estimator">Who is giving the estimate?</Label><MemberSelect label="Estimator" value={assignee} onChange={setAssignee} className="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm" /></div>
      </div>
      {error ? <p className="mt-2 text-xs text-attention" role="alert">{error}</p> : null}
      {!ready ? <p className="mt-3 text-xs text-muted" data-testid="create-estimate-hint">Pick a customer from the list, or create a new one.</p> : null}
      <Button className="mt-5 w-full sm:w-auto" size="lg" type="submit" disabled={saving}>{saving ? "Saving…" : "Save and add prices →"}</Button>
    </form>
  );
}

export default function NewEstimatePage() {
  return <Suspense fallback={<p className="text-xs text-muted">Loading…</p>}><Form /></Suspense>;
}
