"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { US_TIME_ZONES } from "@serviceprolink/shared";
import { companyTz, setCompanyTimeZone } from "@/lib/company-tz";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { api } from "@/lib/api";
import { SettingsNav } from "@/components/settings-nav";
import { Toast } from "@/components/toast";
import { TradeSettingsCard } from "@/components/trade-settings";
import { MeasureSettingsCard } from "@/components/measure-settings";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";

type DiscountType = {
  id?: string;
  name: string;
  kind: "percent" | "amount";
  value: number | string;
  cap: number | string | null;
  enabled: boolean;
};

type Company = {
  name: string;
  timezone?: string;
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
  defaultTaxRate?: number | null;
  autoJobOnApproval?: boolean;
  estimateDiscount: { enabled: boolean; label: string; percent: number | null; cap: number | null };
  discountTypes: DiscountType[];
  terms: string | null;
  logoDataUrl: string | null;
  slug: string;
  termsUrl: string;
  reviewUrl: string | null;
  estimatePhotoRelease?: boolean;
  financingEnabled?: boolean;
  financingProvider?: string;
  financingUrl?: string | null;
  financingMinAmount?: number;
  financingNote?: string | null;
};

const blankType = (): DiscountType => ({ name: "", kind: "percent", value: "", cap: "", enabled: true });

export default function CompanySettingsPage() {
  const companyFeatures = useCompanyFeatures();
  const [company, setCompany] = useState<Company | null>(null);
  const [discountTypes, setDiscountTypes] = useState<DiscountType[]>([]);
  const [versions, setVersions] = useState<{ version: number; savedAt: string; savedBy: string | null; body: string }[]>([]);
  const [message, setMessage] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  // Crew can see company info but the API refuses the save ("update company settings"), so show it read-only (QA R20).
  const [canEdit, setCanEdit] = useState(true);
  useEffect(() => {
    api<{ permissions?: { update_company?: boolean } }>("/auth/me").then((me) => setCanEdit(me.permissions?.update_company !== false)).catch(() => undefined);
  }, []);

  useEffect(() => {
    api<{ company: Company }>("/settings/company").then((data) => {
      setCompany(data.company);
      setDiscountTypes(data.company.discountTypes ?? []);
    }).catch(() => setCompany(null));
    api<{ versions: { version: number; savedAt: string; savedBy: string | null; body: string }[] }>("/settings/terms").then((data) => setVersions(data.versions)).catch(() => setVersions([]));
  }, []);

  if (!company) return <p className="text-xs text-muted">Loading company settings…</p>;

  function updateType(index: number, patch: Partial<DiscountType>) {
    setDiscountTypes((current) => current.map((type, i) => (i === index ? { ...type, ...patch } : type)));
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="grid content-start gap-4">
      <form
        className="rounded-xl border border-line bg-white p-4 pb-0"
        onChange={() => setDirty(true)}
        onSubmit={(event) => {
          event.preventDefault();
          if (saving) return;
          setSaving(true);
          const form = new FormData(event.currentTarget);
          const body = Object.fromEntries(form.entries());
          const types = discountTypes
            .filter((type) => type.name.trim())
            .map((type) => ({
              id: type.id,
              name: type.name.trim(),
              kind: type.kind,
              value: type.value === "" ? 0 : type.value,
              cap: type.kind === "percent" && type.cap !== "" ? type.cap : null,
              enabled: type.enabled,
            }));
          void api("/settings/company", { method: "PATCH", body: JSON.stringify({ ...body, discountTypes: types, autoJobOnApproval: form.get("autoJobOnApproval") === "true", logoDataUrl: company.logoDataUrl, terms: company.terms, footerMessage: company.footerMessage, reviewUrl: String(form.get("reviewUrl") ?? ""), estimatePhotoRelease: form.get("estimatePhotoRelease") === "true", financingEnabled: form.get("financingEnabled") === "true", financingProvider: String(form.get("financingProvider") ?? "wisetack"), financingUrl: String(form.get("financingUrl") ?? ""), financingMinAmount: String(form.get("financingMinAmount") ?? "500"), financingNote: String(form.get("financingNote") ?? "") }) })
            .then(async () => {
              const data = await api<{ company: Company }>("/settings/company");
              setCompany(data.company);
              if (data.company.timezone) setCompanyTimeZone(data.company.timezone);
              setDiscountTypes(data.company.discountTypes ?? types);
              setMessage("Saved. New estimates and invoices use these settings.");
              setDirty(false);
            })
            .catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't save."))
            .finally(() => setSaving(false));
        }}
      >
        {!canEdit ? <p className="mt-3 rounded border border-line bg-paper px-3 py-2 text-[12px]" role="note">View only. Ask the office to change company settings.</p> : null}
        <fieldset disabled={!canEdit} className="contents">
        <h1 className="text-3xl">Company</h1>
        <p className="mt-1 text-[13px] text-muted">Your business details, what customers see on estimates, your deposit and discounts, and your terms. Make your changes, then press <b className="text-ink">Save changes</b> at the bottom.</p>
        <h2 className="mt-5 text-lg">Logo</h2>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {company.logoDataUrl ? <img alt="Company logo" src={company.logoDataUrl} className="h-16 w-16 rounded-lg border border-line object-contain" /> : <div className="grid h-16 w-16 place-items-center rounded-lg border border-dashed border-line bg-paper text-[10px] text-muted">No logo</div>}
          <label className="inline-flex h-9 cursor-pointer items-center rounded-lg border border-line bg-white px-4 text-[13px] font-bold hover:border-accent" data-testid="logo-upload">
            {company.logoDataUrl ? "Change logo" : "Upload logo"}
            <input
              className="sr-only"
              type="file"
              accept="image/*"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                if (file.size > 1_500_000) { setMessage("That image is too big. Use a logo under 1.5 MB."); return; }
                const reader = new FileReader();
                reader.onload = () => { setCompany({ ...company, logoDataUrl: String(reader.result) }); setDirty(true); };
                reader.readAsDataURL(file);
              }}
            />
          </label>
          {company.logoDataUrl ? <button type="button" className="text-[13px] font-semibold text-attention" onClick={() => { setCompany({ ...company, logoDataUrl: "" }); setDirty(true); }}>Remove</button> : null}
          <p className="w-full text-[12px] text-muted">Shown on your estimates, the estimate PDF and payment pages. A square PNG works best.</p>
        </div>
        <h2 className="mt-6 text-lg">Business info</h2>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <Field name="name" label="Business name" value={company.name} />
          <Field name="phone" label="Phone" value={company.phone} />
          <Field name="email" label="Email" value={company.email} />
          <Field name="website" label="Website" value={company.website} />
          {companyFeatureOn(companyFeatures, "beforeAfterMarketing") ? (
          <>
          <div className="sm:col-span-2">
            <Label htmlFor="reviewUrl">Google Review URL</Label>
            <Input id="reviewUrl" name="reviewUrl" data-testid="google-review-url" defaultValue={company.reviewUrl ?? ""} placeholder="https://g.page/r/..." />
            <p className="mt-1 text-[10px] text-muted">Used on review requests after a job is finished. Must start with https://.</p>
          </div>
          <label className="flex items-start gap-2 text-[12px] sm:col-span-2" data-testid="estimate-photo-release">
            <input type="checkbox" name="estimatePhotoRelease" value="true" defaultChecked={Boolean(company.estimatePhotoRelease)} className="mt-0.5" />
            <span><span className="font-semibold">Estimate photo release</span><br /><span className="text-muted">New jobs start with permission to use finished-floor photos in review requests and marketing. Each job can turn this off.</span></span>
          </label>
          </>
          ) : null}
          <Field name="licenseNumber" label="License number (optional)" value={company.licenseNumber} />
          <Field name="legalName" label="Legal business name (if different)" value={company.legalName} />
          <Field name="address1" label="Address" value={company.address1} />
          <Field name="city" label="City" value={company.city} />
          <Field name="state" label="State" value={company.state} />
          <Field name="postalCode" label="ZIP code" value={company.postalCode} />
          <div>
            <label htmlFor="timezone" className="text-[11px] font-medium">Time zone</label>
            <select id="timezone" name="timezone" data-testid="company-timezone" className="mt-1 h-9 w-full rounded-md border border-line bg-white px-2 text-xs" defaultValue={company.timezone ?? "America/Chicago"}>
              {US_TIME_ZONES.map((zone) => <option key={zone.id} value={zone.id}>{zone.label}</option>)}
              {company.timezone && !US_TIME_ZONES.some((zone) => zone.id === company.timezone) ? <option value={company.timezone}>{company.timezone}</option> : null}
            </select>
            <p className="mt-1 text-[10px] text-muted">Schedule times, reminder send times and every time on screen use this zone.</p>
          </div>
        </div>
        <label className="mt-3 block text-[12px] font-semibold">About your business (optional)<textarea name="description" className="mt-1 w-full rounded-lg border border-line p-2 text-[13px]" defaultValue={company.description ?? ""} /></label>
        <h2 className="mt-6 text-lg">What customers see</h2>
        <label className="mt-2 block text-[12px] font-semibold">Thank-you message at the bottom of estimates, invoices and receipts<textarea name="footerMessage" className="mt-1 w-full rounded-lg border border-line p-2 text-[13px]" value={company.footerMessage ?? ""} onChange={(event) => setCompany({ ...company, footerMessage: event.target.value })} /></label>
        <fieldset className="mt-4 rounded-lg border border-line p-3" data-testid="estimate-money-settings">
          <legend className="px-1 font-display text-lg font-bold">Deposit and discounts</legend>
          <p className="text-[11px] text-muted">New estimates use the deposit. Discount types are a starting point the office can apply or change on each estimate. Changing them here doesn&apos;t change estimates customers already have.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <label className="block text-[12px] font-semibold">Deposit due at approval (%)
              <Input name="estimateDepositPercent" inputMode="decimal" placeholder="Blank = no deposit" defaultValue={company.estimateDepositPercent ?? ""} />
              <span className="mt-1 block font-normal text-muted">Percent of the option total the customer picks, after any discount.</span>
            </label>
            <label className="block text-[12px] font-semibold">Default tax rate (%)
              <Input name="defaultTaxRate" data-testid="default-tax-rate" inputMode="decimal" placeholder="0" defaultValue={company.defaultTaxRate ?? 0} />
              <span className="mt-1 block font-normal text-muted">Copied onto new estimates and invoices. Leave 0 for Florida service work that is not taxed. Maximum 25.</span>
            </label>
          </div>
          <label className="mt-4 flex items-start gap-2 text-[12px]" data-testid="settings-auto-job">
            <input type="checkbox" name="autoJobOnApproval" value="true" defaultChecked={Boolean(company.autoJobOnApproval)} className="mt-0.5" />
            <span><span className="font-semibold">Create the job automatically when a customer approves an estimate or pays the deposit</span><br /><span className="text-muted">Off by default. The job is created the same way as &quot;Mark as won job&quot; and lands in Needs scheduling. The customer isn&apos;t texted.</span></span>
          </label>
          <div className="mt-4" data-testid="settings-discount-types">
            <p className="text-[12px] font-medium">Discount types</p>
            <p className="mt-1 text-[11px] text-muted">Each type has a name (shown to the customer), a percent or a dollar amount, and an optional cap on percent discounts. Turn a type off to hide it on new estimates without deleting it.</p>
            <ul className="mt-2 space-y-2">
              {discountTypes.map((type, index) => (
                <li key={type.id ?? `new-${index}`} className="rounded-md border border-line bg-paper p-2" data-testid="discount-type-row">
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,1.3fr)_10rem_5.5rem_6.5rem_auto_auto] sm:items-end">
                    <label className="block text-[12px] font-semibold">Name
                      <Input data-testid="discount-type-name" value={type.name} onChange={(event) => updateType(index, { name: event.target.value })} placeholder="Military / First responder" />
                    </label>
                    <label className="block text-[12px] font-semibold">Type
                      <select
                        data-testid="discount-type-kind"
                        className="mt-1 block h-10 w-full rounded-md border border-line bg-panel px-2 text-sm"
                        value={type.kind}
                        onChange={(event) => updateType(index, { kind: event.target.value as "percent" | "amount", cap: event.target.value === "amount" ? "" : type.cap })}
                      >
                        <option value="percent">Percent (%)</option>
                        <option value="amount">Dollars ($)</option>
                      </select>
                    </label>
                    <label className="block text-[12px] font-semibold">{type.kind === "percent" ? "Value (%)" : "Amount ($)"}
                      <Input data-testid="discount-type-value" inputMode="decimal" value={type.value ?? ""} onChange={(event) => updateType(index, { value: event.target.value })} />
                    </label>
                    {type.kind === "percent" ? (
                      <label className="block text-[12px] font-semibold">Cap ($)
                        <Input data-testid="discount-type-cap" inputMode="decimal" placeholder="No max" value={type.cap ?? ""} onChange={(event) => updateType(index, { cap: event.target.value })} />
                      </label>
                    ) : <div />}
                    <label className="flex h-10 items-center gap-2 text-[11px] font-medium">
                      <input data-testid="discount-type-enabled" type="checkbox" checked={type.enabled} onChange={(event) => updateType(index, { enabled: event.target.checked })} /> On
                    </label>
                    <Button type="button" size="sm" variant="outline" data-testid="remove-discount-type" onClick={() => setDiscountTypes((current) => current.filter((_, i) => i !== index))}>Remove</Button>
                  </div>
                </li>
              ))}
            </ul>
            <Button type="button" size="sm" variant="outline" className="mt-2" data-testid="add-discount-type" onClick={() => setDiscountTypes((current) => [...current, blankType()])}>Add discount type</Button>
          </div>
        </fieldset>
        <fieldset className="mt-4 rounded-lg border border-line p-3" data-testid="financing-settings">
          <legend className="px-1 font-display text-lg font-bold">Customer financing</legend>
          <p className="text-[11px] text-muted">Paste your Wisetack (or other) prequalification link. Customers only see financing when this is on and a link is saved. Estimates under the minimum hide it unless you turn it on for that estimate.</p>
          <label className="mt-3 flex items-start gap-2 text-[12px]" data-testid="financing-enabled">
            <input type="checkbox" name="financingEnabled" value="true" defaultChecked={company.financingEnabled !== false} className="mt-0.5" />
            <span><span className="font-semibold">Offer financing on estimates</span><br /><span className="text-muted">Turn this off to hide financing everywhere for this company.</span></span>
          </label>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block text-[12px] font-semibold">Provider
              <Input name="financingProvider" data-testid="financing-provider" defaultValue={company.financingProvider ?? "wisetack"} />
            </label>
            <label className="block text-[12px] font-semibold">Minimum estimate amount ($)
              <Input name="financingMinAmount" data-testid="financing-min-amount" inputMode="decimal" defaultValue={company.financingMinAmount ?? 500} />
            </label>
            <div className="sm:col-span-2">
              <Label htmlFor="financingUrl">Prequalification link</Label>
              <Input id="financingUrl" name="financingUrl" data-testid="financing-url" defaultValue={company.financingUrl ?? ""} placeholder="https://" />
              <p className="mt-1 text-[10px] text-muted">Must start with https://. Leave blank to hide financing.</p>
            </div>
            <label className="block text-[12px] font-semibold sm:col-span-2">Optional note on the estimate
              <textarea name="financingNote" data-testid="financing-note" className="mt-1 w-full rounded-lg border border-line p-2 text-[13px]" defaultValue={company.financingNote ?? ""} placeholder="Shown under the financing message when filled in." />
            </label>
          </div>
        </fieldset>
        <label className="mt-3 block text-[12px] font-semibold">More payment terms on the customer estimate<textarea name="estimatePaymentTerms" className="mt-1 w-full rounded-lg border border-line p-2 text-[13px]" placeholder="Example: when the remaining balance is due and which payment methods you accept. The deposit line is added for you. Leave blank to show only the deposit." defaultValue={company.estimatePaymentTerms ?? ""} /></label>
        <label className="mt-3 block text-[12px] font-semibold">&quot;After your install&quot; note on the customer estimate (cure times)<textarea name="estimateCareNote" className="mt-1 w-full rounded-lg border border-line p-2 text-[13px]" placeholder="Light foot traffic: 24 hours&#10;Lightweight items: 24 hours&#10;Full use: 48–72 hours" defaultValue={company.estimateCareNote ?? ""} /></label>
        <p className="mt-1 text-[11px] text-muted">Shown on the online estimate, the estimate email and the PDF. Leave blank to hide.</p>
        <h2 className="mt-6 text-lg">Terms and conditions</h2>
        <p className="text-[12px] text-muted">Customers agree to these when they approve an estimate.</p>
        <label className="mt-2 block text-[12px] font-semibold">Your terms<textarea className="mt-1 min-h-40 w-full rounded-lg border border-line p-2 text-[13px]" value={company.terms ?? ""} onChange={(event) => setCompany({ ...company, terms: event.target.value })} /></label>
        <p className="mt-2 text-[11px] text-muted">Public page <Link className="text-accent" href={`/terms/${company.slug}`}>{company.termsUrl}</Link>. Saving creates a new version. Older versions stay as they were.</p>
        <h2 className="mt-4 text-sm font-medium">Version history</h2>
        <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
          {versions.map((item) => <li key={item.version} className="px-3 py-2 text-[12px]">Version {item.version} · {formatSaved(item.savedAt)} · {item.savedBy || "System"}<span className="mt-1 block truncate text-muted">{item.body}</span></li>)}
          {versions.length === 0 ? <li className="px-3 py-3 text-[12px] text-muted">No saved versions yet.</li> : null}
        </ul>
        <div className="sticky bottom-0 z-10 -mx-4 mt-4 flex flex-wrap items-center justify-between gap-2 rounded-b-xl border-t border-line bg-white/95 px-4 py-3 backdrop-blur" data-testid="company-save-bar">
          <span className={`text-[13px] font-semibold ${dirty ? "text-progress" : "text-muted"}`}>{dirty ? "You have unsaved changes." : "All changes saved."}</span>
          {canEdit ? <Button type="submit" size="lg" disabled={saving}>{saving ? "Saving…" : "Save changes"}</Button> : null}
        </div>
        <Toast message={message} onClose={() => setMessage("")} tone={/n't|too big|error/i.test(message) ? "error" : "ok"} />
        </fieldset>
      </form>
      <TradeSettingsCard canEdit={canEdit} />
      {companyFeatureOn(companyFeatures, "satelliteArMeasuring") ? <MeasureSettingsCard canEdit={canEdit} /> : null}
      </div>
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

function formatSaved(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: companyTz(), timeZoneName: "short" }).format(date);
}
