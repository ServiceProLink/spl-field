"use client";

import { useEffect, useState } from "react";
import { FORM_LIBRARY_DISCLAIMER } from "@serviceprolink/shared";
import { PageHeader } from "@/components/ui";
import { api, fileToBase64, getToken } from "@/lib/api";
import { displayAddress, titleCase } from "@/lib/format";
import { useRouter } from "next/navigation";

type FormCard = {
  id: string;
  title: string;
  code: string;
  purpose: string;
  stage: string;
  category: string;
  kind: string;
  officialSampleUrl: string | null;
  sourceUrl: string;
  lines: string[];
};
type Deal = { id: string; propertyAddress: string };

type FillField = { key: string; label: string; value: string; source: string };
type Preview = { mode: string; title: string; canApply: boolean; notice: string; fields: FillField[]; formId?: string };

export default function FormsPage() {
  const router = useRouter();
  const [forms, setForms] = useState<FormCard[]>([]);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [dealId, setDealId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    Promise.all([
      api<{ forms: FormCard[] }>("/dealsteward/form-library"),
      api<{ deals: Deal[] }>("/dealsteward/deals"),
    ]).then(([library, files]) => {
      setForms(library.forms);
      setDeals(files.deals);
      setDealId(files.deals[0]?.id ?? "");
    }).catch((err: Error) => setError(err.message));
  }, [router]);

  async function attach(formId: string) {
    setError("");
    await api(`/dealsteward/deals/${dealId}/form-library/${formId}`, { method: "POST" });
    setNotice("Attached a sample sheet to the file. It is marked SAMPLE.");
  }

  async function fill(formId: string) {
    setError("");
    const data = await api<Preview>(`/dealsteward/deals/${dealId}/autofill/preview`, { method: "POST", body: JSON.stringify({ formId }) });
    setPreview(data);
    setValues(Object.fromEntries(data.fields.map((field) => [field.key, field.value])));
  }

  async function saveDraft() {
    if (!preview?.formId) return;
    const saved = await api<{ notice: string }>(`/dealsteward/deals/${dealId}/autofill`, { method: "POST", body: JSON.stringify({ formId: preview.formId, fields: values }) });
    setNotice(saved.notice);
  }

  return (
    <div data-testid="form-library" className="mx-auto max-w-5xl">
      <PageHeader title="Forms library" detail={FORM_LIBRARY_DISCLAIMER} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      {notice ? <p className="mb-3 text-sm text-teal">{notice}</p> : null}
      <label className="mb-4 block text-sm">Attach samples to
        <select className="ml-2 rounded-lg border border-line bg-panel px-2 py-1" value={dealId} onChange={(event) => setDealId(event.target.value)}>
          {deals.map((deal) => <option key={deal.id} value={deal.id}>{displayAddress(deal.propertyAddress)}</option>)}
        </select>
      </label>
      <div className="grid gap-3 md:grid-cols-2">
        {forms.map((form) => (
          <article key={form.id} className="relative overflow-hidden rounded-2xl border border-line bg-panel p-4" data-testid={`form-${form.id}`}>
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="rotate-[-28deg] text-4xl font-semibold tracking-[0.2em] text-coral/25">SAMPLE</span>
            </div>
            <p className="relative text-[11px] font-semibold uppercase tracking-wide text-brass">SAMPLE, for demo only</p>
            <h2 className="relative mt-1 text-[15px] font-semibold">{form.title}</h2>
            <p className="relative text-[12px] text-muted">{form.code} · {titleCase(form.stage.replaceAll("_", " "))}</p>
            <p className="relative mt-2 text-[13px]">{form.purpose}</p>
            {form.lines[0] ? <p className="relative mt-2 line-clamp-3 text-[12px] text-muted">{form.lines[0]}</p> : null}
            <div className="relative mt-3 flex flex-wrap gap-2">
              {form.officialSampleUrl ? <a className="rounded-full border border-line px-3 py-1 text-[12px] font-semibold" href={form.officialSampleUrl} target="_blank" rel="noopener noreferrer">View official sample</a> : null}
              <button type="button" className="rounded-full bg-teal px-3 py-1 text-[12px] font-semibold text-white" data-testid={`attach-${form.id}`} onClick={() => attach(form.id).catch((err: Error) => setError(err.message))}>Attach sample</button>
              <button type="button" className="rounded-full border border-line px-3 py-1 text-[12px] font-semibold" data-testid={`fill-${form.id}`} onClick={() => fill(form.id).catch((err: Error) => setError(err.message))}>Fill from this deal</button>
              {form.kind === "licensed_placeholder" ? (
                <label className="cursor-pointer rounded-full border border-line px-3 py-1 text-[12px] font-semibold">
                  Upload your brokerage's licensed copy
                  <input className="hidden" type="file" onChange={async (event) => {
                    const file = event.target.files?.[0];
                    if (!file || !dealId) return;
                    try {
                      await api(`/dealsteward/deals/${dealId}/documents`, { method: "POST", body: JSON.stringify({ name: file.name, category: form.category, contentType: file.type || "application/pdf", fileBase64: await fileToBase64(file) }) });
                      setNotice(`Uploaded ${file.name}. DealSteward did not supply that file.`);
                    } catch (err) {
                      setError(err instanceof Error ? err.message : "Upload failed.");
                    }
                  }} />
                </label>
              ) : null}
            </div>
          </article>
        ))}
      </div>
      {preview ? (
        <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="autofill-review">
          <h2 className="text-lg font-semibold">Review filled fields — {preview.title}</h2>
          <p className="mt-1 text-sm text-muted">{preview.notice}</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {preview.fields.map((field) => (
              <label key={field.key} className="text-sm">{field.label}
                <input className="mt-1 h-10 w-full rounded-lg border border-line px-3" data-testid={`fill-field-${field.key}`} value={values[field.key] ?? ""} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })} />
                <span className="text-[11px] text-muted">{field.source}</span>
              </label>
            ))}
          </div>
          {preview.canApply ? <button type="button" className="mt-3 rounded-full bg-ink px-4 py-2 text-sm text-white" data-testid="autofill-save" onClick={() => saveDraft().catch((err: Error) => setError(err.message))}>Save filled draft</button> : null}
        </section>
      ) : null}
    </div>
  );
}
