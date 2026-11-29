"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { api } from "@/lib/api";
import { SettingsNav } from "@/components/settings-nav";

type Company = {
  name: string;
  phone: string | null;
  email: string | null;
  website: string | null;
  licenseNumber: string | null;
  legalName: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  description: string | null;
  footerMessage: string | null;
  estimatePaymentTerms: string | null;
  estimateCareNote: string | null;
  estimateDepositPercent: number | null;
  estimateDiscount: { enabled: boolean; label: string; percent: number | null; cap: number | null };
  terms: string | null;
  logoDataUrl: string | null;
  slug: string;
  termsUrl: string;
};

export default function CompanySettingsPage() {
  const [company, setCompany] = useState<Company | null>(null);
  const [versions, setVersions] = useState<{ version: number; savedAt: string; savedBy: string | null; body: string }[]>([]);
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<{ company: Company }>("/settings/company").then((data) => setCompany(data.company)).catch(() => setCompany(null));
    api<{ versions: { version: number; savedAt: string; savedBy: string | null; body: string }[] }>("/settings/terms").then((data) => setVersions(data.versions)).catch(() => setVersions([]));
  }, []);

  if (!company) return <p className="text-xs text-muted">Loading company settings…</p>;

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <form
        className="rounded-lg border border-line bg-white p-4"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const { discountEnabled, discountLabel, discountPercent, discountCap, ...body } = Object.fromEntries(form.entries());
          const estimateDiscount = { enabled: discountEnabled === "on", label: discountLabel ?? "", percent: discountPercent ?? "", cap: discountCap ?? "" };
          void api("/settings/company", { method: "PATCH", body: JSON.stringify({ ...body, estimateDiscount, logoDataUrl: company.logoDataUrl, terms: company.terms, footerMessage: company.footerMessage }) })
            .then(() => setMessage("Saved for this company only."))
            .catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't save."));
        }}
      >
        <h1 className="text-2xl font-medium">Company</h1>
        <p className="text-xs text-muted">Profile for this login. Another contractor company keeps its own logo, terms, and phone.</p>
        <div className="mt-4 flex items-center gap-3">
          {company.logoDataUrl ? <img alt="" src={company.logoDataUrl} className="h-14 w-14 rounded-md" /> : <div className="h-14 w-14 rounded-md bg-tint" />}
          <label className="text-[11px] text-accent">
            Replace logo
            <input
              className="sr-only"
              type="file"
              accept="image/*"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => setCompany({ ...company, logoDataUrl: String(reader.result) });
                reader.readAsDataURL(file);
              }}
            />
          </label>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field name="name" label="Business name" value={company.name} />
          <Field name="phone" label="Phone" value={company.phone} />
          <Field name="email" label="Email" value={company.email} />
          <Field name="website" label="Website" value={company.website} />
          <Field name="licenseNumber" label="License #" value={company.licenseNumber} />
          <Field name="legalName" label="Legal name" value={company.legalName} />
          <Field name="address1" label="Address" value={company.address1} />
          <Field name="city" label="City" value={company.city} />
          <Field name="state" label="State" value={company.state} />
          <Field name="postalCode" label="Postal code" value={company.postalCode} />
        </div>
        <label className="mt-3 block text-[11px] font-medium">Description<textarea name="description" className="mt-1 w-full rounded-md border border-line p-2 text-xs" defaultValue={company.description ?? ""} /></label>
        <label className="mt-3 block text-[11px] font-medium">Message on invoice, receipt, and estimate<textarea name="footerMessage" className="mt-1 w-full rounded-md border border-line p-2 text-xs" value={company.footerMessage ?? ""} onChange={(event) => setCompany({ ...company, footerMessage: event.target.value })} /></label>
        <fieldset className="mt-4 rounded-lg border border-line p-3" data-testid="estimate-money-settings">
          <legend className="px-1 text-sm font-medium">Estimate deposit and discount</legend>
          <p className="text-[11px] text-muted">New estimates use these. An estimate keeps the numbers it was created or discounted with, so changing them here doesn&apos;t change estimates customers already have.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <label className="block text-[11px] font-medium">Deposit due at approval (%)
              <Input name="estimateDepositPercent" inputMode="decimal" placeholder="Blank = no deposit" defaultValue={company.estimateDepositPercent ?? ""} />
              <span className="mt-1 block font-normal text-muted">Percent of the option total the customer picks, after any discount.</span>
            </label>
          </div>
          <label className="mt-4 flex items-center gap-2 text-[12px] font-medium">
            <input type="checkbox" name="discountEnabled" defaultChecked={company.estimateDiscount?.enabled} /> Offer a military and first responders discount
          </label>
          <div className="mt-2 grid gap-3 sm:grid-cols-3">
            <label className="block text-[11px] font-medium">Label on the estimate<Input name="discountLabel" defaultValue={company.estimateDiscount?.label ?? "Military / First responder discount"} /></label>
            <label className="block text-[11px] font-medium">Discount (%)<Input name="discountPercent" inputMode="decimal" defaultValue={company.estimateDiscount?.percent ?? ""} /></label>
            <label className="block text-[11px] font-medium">Maximum discount ($)<Input name="discountCap" inputMode="decimal" placeholder="Blank = no maximum" defaultValue={company.estimateDiscount?.cap ?? ""} /></label>
          </div>
          <p className="mt-1 text-[11px] text-muted">Taken off each option&apos;s subtotal, up to the maximum. Turn it on for an eligible customer on the estimate screen.</p>
        </fieldset>
        <label className="mt-3 block text-[11px] font-medium">More payment terms on the customer estimate<textarea name="estimatePaymentTerms" className="mt-1 w-full rounded-md border border-line p-2 text-xs" placeholder="Example: when the remaining balance is due and which payment methods you accept. The deposit line is added for you. Leave blank to show only the deposit." defaultValue={company.estimatePaymentTerms ?? ""} /></label>
        <label className="mt-3 block text-[11px] font-medium">&quot;After your install&quot; note on the customer estimate (cure times)<textarea name="estimateCareNote" className="mt-1 w-full rounded-md border border-line p-2 text-xs" placeholder="Light foot traffic: 12 hours&#10;Lightweight items: 24 hours&#10;Full use: 48–72 hours" defaultValue={company.estimateCareNote ?? ""} /></label>
        <p className="mt-1 text-[11px] text-muted">Shown on the online estimate, the estimate email and the PDF. Leave blank to hide.</p>
        <label className="mt-3 block text-[11px] font-medium">Terms and conditions<textarea className="mt-1 min-h-40 w-full rounded-md border border-line p-2 text-xs" value={company.terms ?? ""} onChange={(event) => setCompany({ ...company, terms: event.target.value })} /></label>
        <p className="mt-2 text-[11px] text-muted">Public page <Link className="text-accent" href={`/terms/${company.slug}`}>{company.termsUrl}</Link>. Saving creates a new version. Older versions stay as they were.</p>
        <h2 className="mt-4 text-sm font-medium">Version history</h2>
        <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
          {versions.map((item) => <li key={item.version} className="px-3 py-2 text-[12px]">Version {item.version} · {item.savedAt} · {item.savedBy || "System"}<span className="mt-1 block truncate text-muted">{item.body}</span></li>)}
          {versions.length === 0 ? <li className="px-3 py-3 text-[12px] text-muted">No saved versions yet.</li> : null}
        </ul>
        {message ? <p className="mt-2 text-xs">{message}</p> : null}
        <Button className="mt-3" type="submit">Save</Button>
      </form>
    </div>
  );
}

function Field({ name, label, value }: { name: string; label: string; value: string | null }) {
  return (
    <div>
      <Label htmlFor={name}>{label}</Label>
      <Input id={name} name={name} defaultValue={value ?? ""} />
    </div>
  );
}

