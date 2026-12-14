"use client";

import { useEffect, useRef, useState } from "react";
import { FORM_LIBRARY_DISCLAIMER } from "@serviceprolink/shared";
import { PageHeader } from "@/components/ui";
import { api, fetchPdfBlob, fileToBase64, getToken } from "@/lib/api";
import { displayAddress, titleCase } from "@/lib/format";
import { useRouter } from "next/navigation";

type LicensedCopy = { name: string; fillable: boolean };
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
  licensedCopy: LicensedCopy | null;
};
type Deal = { id: string; propertyAddress: string };
type VaultDoc = { id: string; name: string; fileUrl: string };

type FillField = { key: string; label: string; value: string; source: string };
type Preview = { mode: string; title: string; canApply: boolean; notice: string; fields: FillField[]; formId?: string; forDealId: string };
type Viewer = { title: string; url: string; note: string };

export default function FormsPage() {
  const router = useRouter();
  const [forms, setForms] = useState<FormCard[]>([]);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [docs, setDocs] = useState<VaultDoc[]>([]);
  const [dealId, setDealId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [activeFormId, setActiveFormId] = useState("");
  const [fillNonce, setFillNonce] = useState(0);
  const [filling, setFilling] = useState(false);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const ticket = useRef(0);
  const seenDeal = useRef("");
  const dealIdRef = useRef("");
  dealIdRef.current = dealId;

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

  useEffect(() => {
    if (!dealId) return;
    api<{ documents: VaultDoc[] }>(`/dealsteward/deals/${dealId}/documents`)
      .then((data) => setDocs(data.documents))
      .catch(() => setDocs([]));
  }, [dealId]);

  useEffect(() => {
    if (seenDeal.current && seenDeal.current !== dealId) {
      setNotice("");
      setViewer((current) => {
        if (current?.url.startsWith("blob:")) URL.revokeObjectURL(current.url);
        return null;
      });
    }
    seenDeal.current = dealId;
  }, [dealId]);

  useEffect(() => {
    if (!activeFormId || !dealId || fillNonce === 0) return;
    const current = ++ticket.current;
    const formId = activeFormId;
    const forDeal = dealId;
    setFilling(true);
    setValues({});
    api<Omit<Preview, "forDealId">>(`/dealsteward/deals/${forDeal}/autofill/preview`, { method: "POST", body: JSON.stringify({ formId }) })
      .then((data) => {
        if (current !== ticket.current) return;
        setPreview({ ...data, forDealId: forDeal });
        setValues(Object.fromEntries(data.fields.map((field) => [field.key, field.value])));
      })
      .catch((err: Error) => {
        if (current !== ticket.current) return;
        setError(err.message);
      })
      .finally(() => {
        if (current === ticket.current) setFilling(false);
      });
  }, [activeFormId, dealId, fillNonce]);

  function selectDeal(next: string) {
    setDealId(next);
    if (activeFormId) setValues({});
  }

  async function showPdf(path: string, title: string, note: string, forDeal = dealIdRef.current) {
    const url = await fetchPdfBlob(path);
    if (forDeal !== dealIdRef.current) {
      URL.revokeObjectURL(url);
      return;
    }
    setViewer((current) => {
      if (current?.url.startsWith("blob:")) URL.revokeObjectURL(current.url);
      return { title, url, note };
    });
  }

  async function refreshDocs(forDeal: string) {
    const data = await api<{ documents: VaultDoc[] }>(`/dealsteward/deals/${forDeal}/documents`);
    if (forDeal === dealId) setDocs(data.documents);
  }

  async function attach(formId: string) {
    setError("");
    const saved = await api<{ document: { fileUrl: string; name: string } }>(`/dealsteward/deals/${dealId}/form-library/${formId}`, { method: "POST" });
    setNotice("Attached a sample sheet to the file. It is marked SAMPLE.");
    await refreshDocs(dealId);
    await showPdf(saved.document.fileUrl, saved.document.name, "Sample sheet on this file. It is not the official form.");
  }

  function fill(formId: string) {
    setError("");
    setNotice("");
    setActiveFormId(formId);
    setFillNonce((nonce) => nonce + 1);
  }

  async function saveDraft() {
    if (!preview?.formId || preview.forDealId !== dealId || filling) return;
    const saved = await api<{ document: { fileUrl: string; name: string }; notice: string }>(`/dealsteward/deals/${dealId}/autofill`, { method: "POST", body: JSON.stringify({ formId: preview.formId, fields: values }) });
    setNotice(saved.notice);
    await refreshDocs(dealId);
    await showPdf(saved.document.fileUrl, saved.document.name, saved.notice);
  }

  const selected = deals.find((deal) => deal.id === dealId);

  return (
    <div data-testid="form-library" className="mx-auto max-w-5xl">
      <PageHeader title="Forms library" detail={FORM_LIBRARY_DISCLAIMER} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      {notice ? <p className="mb-3 text-sm text-teal">{notice}</p> : null}
      <label className="mb-4 block text-sm">Attach samples to
        <select className="ml-2 rounded-lg border border-line bg-panel px-2 py-1" data-testid="attach-deal" value={dealId} onChange={(event) => selectDeal(event.target.value)}>
          {deals.map((deal) => <option key={deal.id} value={deal.id}>{displayAddress(deal.propertyAddress)}</option>)}
        </select>
      </label>
      <div className="grid gap-3 md:grid-cols-2">
        {forms.map((form) => {
          const sample = docs.find((doc) => doc.name === form.title);
          const draft = docs.find((doc) => doc.name === `${form.title} (filled draft)`);
          const licensed = docs.find((doc) => doc.name === `${form.title} (licensed copy)`);
          return (
            <article key={form.id} className="relative overflow-hidden rounded-2xl border border-line bg-panel p-4" data-testid={`form-${form.id}`}>
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <span className="rotate-[-28deg] text-4xl font-semibold tracking-[0.2em] text-coral/25">SAMPLE</span>
              </div>
              <p className="relative text-[11px] font-semibold uppercase tracking-wide text-brass">SAMPLE, for demo only</p>
              <h2 className="relative mt-1 text-[15px] font-semibold">{form.title}</h2>
              <p className="relative text-[12px] text-muted">{form.code} · {titleCase(form.stage.replaceAll("_", " "))}</p>
              <p className="relative mt-2 text-[13px]">{form.purpose}</p>
              {form.lines[0] ? <p className="relative mt-2 line-clamp-3 text-[12px] text-muted">{form.lines[0]}</p> : null}
              {form.licensedCopy ? (
                <p className="relative mt-2 text-[12px] text-teal">
                  {form.licensedCopy.fillable
                    ? `Licensed copy on file (${form.licensedCopy.name}). Fill from this deal writes into its form fields.`
                    : `Licensed copy on file (${form.licensedCopy.name}). It has no fillable fields, so Fill from this deal saves a field summary.`}
                </p>
              ) : null}
              <div className="relative mt-3 flex flex-wrap gap-2">
                {form.officialSampleUrl ? <a className="rounded-full border border-line px-3 py-1 text-[12px] font-semibold" data-testid={`view-sample-${form.id}`} href={form.officialSampleUrl} target="_blank" rel="noopener noreferrer">View official sample</a> : null}
                <button type="button" className="rounded-full bg-teal px-3 py-1 text-[12px] font-semibold text-white" data-testid={`attach-${form.id}`} onClick={() => attach(form.id).catch((err: Error) => setError(err.message))}>Attach sample</button>
                <button type="button" className="rounded-full border border-line px-3 py-1 text-[12px] font-semibold" data-testid={`fill-${form.id}`} onClick={() => fill(form.id)}>Fill from this deal</button>
                {sample ? <button type="button" className="rounded-full border border-line px-3 py-1 text-[12px] font-semibold" data-testid={`open-sample-${form.id}`} onClick={() => showPdf(sample.fileUrl, sample.name, "Sample sheet on this file. It is not the official form.").catch((err: Error) => setError(err.message))}>Open attached sample</button> : null}
                {draft ? <button type="button" className="rounded-full border border-line px-3 py-1 text-[12px] font-semibold" data-testid={`open-draft-${form.id}`} onClick={() => showPdf(draft.fileUrl, draft.name, "Filled draft. Review it before sending for signature.").catch((err: Error) => setError(err.message))}>Open filled draft</button> : null}
                {licensed ? <button type="button" className="rounded-full border border-line px-3 py-1 text-[12px] font-semibold" data-testid={`open-licensed-${form.id}`} onClick={() => showPdf(licensed.fileUrl, licensed.name, "The brokerage's uploaded PDF. DealSteward did not supply this file.").catch((err: Error) => setError(err.message))}>Open licensed copy</button> : null}
                {form.kind === "licensed_placeholder" ? (
                  <label className="cursor-pointer rounded-full border border-line px-3 py-1 text-[12px] font-semibold">
                    Upload your brokerage's licensed copy
                    <input className="hidden" type="file" accept="application/pdf,.pdf" onChange={async (event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (!file || !dealId) return;
                      try {
                        const saved = await api<{ name: string; fillable: boolean; notice: string; document: { fileUrl: string; name: string } | null }>(`/dealsteward/form-library/${form.id}/licensed-copy`, { method: "POST", body: JSON.stringify({ name: file.name, contentType: file.type || "application/pdf", fileBase64: await fileToBase64(file), dealId }) });
                        setForms((current) => current.map((item) => item.id === form.id ? { ...item, licensedCopy: { name: saved.name, fillable: saved.fillable } } : item));
                        setNotice(saved.notice);
                        await refreshDocs(dealId);
                        if (saved.document) await showPdf(saved.document.fileUrl, saved.document.name, "The brokerage's uploaded PDF. DealSteward did not supply this file.");
                      } catch (err) {
                        setError(err instanceof Error ? err.message : "Upload failed.");
                      }
                    }} />
                  </label>
                ) : null}
              </div>
            </article>
          );
        })}
      </div>
      {preview ? (
        <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="autofill-review">
          <h2 className="text-lg font-semibold">Review filled fields — {preview.title}</h2>
          <p className="mt-1 text-sm font-medium" data-testid="fill-deal-label">{selected ? displayAddress(selected.propertyAddress) : ""}</p>
          <p className="mt-1 text-sm text-muted">{filling ? "Loading this deal…" : preview.forDealId === dealId ? preview.notice : "Loading this deal…"}</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2" data-testid="field-summary">
            {preview.fields.map((field) => (
              <label key={`${dealId}-${field.key}`} className="text-sm">{field.label}
                <input className="mt-1 h-10 w-full rounded-lg border border-line px-3" data-testid={`fill-field-${field.key}`} value={preview.forDealId === dealId ? (values[field.key] ?? "") : ""} readOnly={filling || preview.forDealId !== dealId} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })} />
                <span className="text-[11px] text-muted">{field.source}</span>
              </label>
            ))}
          </div>
          {preview.canApply && preview.forDealId === dealId && !filling ? <button type="button" className="mt-3 rounded-full bg-ink px-4 py-2 text-sm text-white" data-testid="autofill-save" onClick={() => saveDraft().catch((err: Error) => setError(err.message))}>Save filled draft</button> : null}
        </section>
      ) : null}
      {viewer ? (
        <section className="mt-4 rounded-2xl border border-line bg-panel p-4" data-testid="form-viewer">
          <h2 className="text-lg font-semibold">{viewer.title}</h2>
          <p className="mt-1 text-sm text-muted">{viewer.note}</p>
          <iframe title={viewer.title} src={viewer.url} className="mt-3 h-[70vh] w-full rounded-lg border border-line bg-white" />
        </section>
      ) : null}
    </div>
  );
}
