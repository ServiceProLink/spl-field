"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DealNav } from "@/components/Shell";
import { AutopilotPanel, ContractReader } from "@/components/OfficePanels";
import { API_URL, api, getToken, type Contract, type Deal, type Template, type Warning } from "@/lib/api";
import { displayAddress } from "@/lib/format";

export default function ContractPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [deal, setDeal] = useState<Deal | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [intakeText, setIntakeText] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [warnings, setWarnings] = useState<Warning[]>([]);
  const [contractId, setContractId] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [buyer, setBuyer] = useState("");
  const [seller, setSeller] = useState("");
  const [price, setPrice] = useState("");
  const [effective, setEffective] = useState("");
  const [closing, setClosing] = useState("");
  const [yearBuilt, setYearBuilt] = useState("");
  const [propertyType, setPropertyType] = useState("");
  const [hoa, setHoa] = useState(false);

  async function load() {
    const [detail, library] = await Promise.all([
      api<{ deal: Deal; contracts: Contract[] }>(`/dealsteward/deals/${params.id}`),
      api<{ templates: Template[] }>("/dealsteward/templates"),
    ]);
    setDeal(detail.deal);
    setContracts(detail.contracts);
    const active = library.templates.filter((item) => item.active);
    setTemplates(active);
    const latest = detail.contracts[0];
    if (latest) {
      setContractId(latest.id);
      setFields(latest.extractedFields);
      setWarnings(latest.warnings);
      setStatus(latest.approvalStatus);
      setTemplateId(latest.id ? templateId || active[0]?.id || "" : "");
    } else if (active[0]) setTemplateId(active[0].id);
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load().catch((err: Error) => setError(err.message));
  }, [params.id, router]);

  async function extract(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    try {
      const result = await api<{ contract: Contract }>(`/dealsteward/deals/${params.id}/contracts`, {
        method: "POST",
        body: JSON.stringify({
          templateId,
          intakeText,
          intake: { buyerName: buyer, sellerName: seller, purchasePrice: price, effectiveDate: effective, closingDate: closing, yearBuilt, propertyType, hoa: hoa ? "yes" : "no" },
        }),
      });
      setContractId(result.contract.id);
      setFields(result.contract.extractedFields);
      setWarnings(result.contract.warnings);
      setStatus(result.contract.approvalStatus);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not draft the contract.");
    }
  }

  async function saveFields() {
    const result = await api<{ contract: Contract }>(`/dealsteward/contracts/${contractId}`, { method: "PATCH", body: JSON.stringify({ fields }) });
    setStatus(result.contract.approvalStatus);
    setContractId(result.contract.id);
    setFields(result.contract.extractedFields);
  }

  async function approveAndGenerate() {
    setError("");
    try {
      await saveFields();
      const approved = await api<{ contract: Contract }>(`/dealsteward/contracts/${contractId}/approve`, { method: "POST", body: JSON.stringify({ confirm: true }) });
      const generated = await api<{ contract: Contract }>(`/dealsteward/contracts/${approved.contract.id}/pdf`, { method: "POST" });
      setStatus(generated.contract.approvalStatus);
      setContractId(generated.contract.id);
      const file = await fetch(`${API_URL}/dealsteward/contracts/${generated.contract.id}/pdf`, { headers: { authorization: `Bearer ${getToken()}` } });
      if (!file.ok) throw new Error("The PDF was approved but could not be downloaded.");
      const blob = await file.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "approved-contract.pdf";
      anchor.click();
      URL.revokeObjectURL(url);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "PDF generation is blocked until you approve.");
    }
  }

  if (!deal) return <p className="text-muted">{error || "Loading contract studio…"}</p>;

  return (
    <div>
      <h1 className="text-3xl">Contract studio</h1>
      <p className="text-sm text-muted">{displayAddress(deal.propertyAddress)}. Upload licensed forms from Brokerage settings. DealSteward does not supply FAR/BAR forms.</p>
      <DealNav id={deal.id} />
      <AutopilotPanel dealId={deal.id} />
      <ContractReader dealId={deal.id} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <form onSubmit={extract} className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-3 rounded-2xl border border-line bg-panel p-4">
          <h2 className="text-xl">Intake</h2>
          <label className="block text-sm">Template
            <select className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={templateId} onChange={(event) => setTemplateId(event.target.value)} required>
              <option value="">Choose an attested template</option>
              {templates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          {templates.length === 0 ? <p className="text-sm text-coral">No active template. Attest a form you are licensed to use under Brokerage.</p> : null}
          <div className="grid gap-2 sm:grid-cols-2">
            <input className="rounded-lg border border-line px-3 py-2" placeholder="Buyer" value={buyer} onChange={(event) => setBuyer(event.target.value)} />
            <input className="rounded-lg border border-line px-3 py-2" placeholder="Seller" value={seller} onChange={(event) => setSeller(event.target.value)} />
            <input className="rounded-lg border border-line px-3 py-2" placeholder="Purchase price" value={price} onChange={(event) => setPrice(event.target.value)} />
            <input className="rounded-lg border border-line px-3 py-2" placeholder="Property type" value={propertyType} onChange={(event) => setPropertyType(event.target.value)} />
            <label className="text-sm">Effective date<input className="mt-1 w-full rounded-lg border border-line px-3 py-2" type="date" value={effective} onChange={(event) => setEffective(event.target.value)} /></label>
            <label className="text-sm">Closing date<input className="mt-1 w-full rounded-lg border border-line px-3 py-2" type="date" value={closing} onChange={(event) => setClosing(event.target.value)} /></label>
            <input className="rounded-lg border border-line px-3 py-2" placeholder="Year built" value={yearBuilt} onChange={(event) => setYearBuilt(event.target.value)} />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={hoa} onChange={(event) => setHoa(event.target.checked)} /> HOA</label>
          </div>
          <textarea className="min-h-28 w-full rounded-lg border border-line px-3 py-2" placeholder="Or paste intake notes. Buyer: …" value={intakeText} onChange={(event) => setIntakeText(event.target.value)} />
          <button className="rounded-full bg-teal px-4 py-2 text-panel">Extract fields</button>
        </section>
        <section className="rounded-2xl border border-line bg-panel p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-xl">Agent review</h2>
            <span className="text-xs uppercase tracking-wide text-brass">{status || "no draft"}</span>
          </div>
          <div className="mt-3 space-y-2">
            {Object.entries(fields).map(([key, value]) => (
              <label key={key} className="block text-sm">{key}
                <input className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={value} onChange={(event) => setFields({ ...fields, [key]: event.target.value })} />
              </label>
            ))}
            {Object.keys(fields).length === 0 ? <p className="text-sm text-muted">Extracted fields show up here for you to correct before a PDF exists.</p> : null}
          </div>
          <ul className="mt-3 space-y-1 text-sm">
            {warnings.map((warning) => <li key={warning.message} className="text-coral">{warning.message}</li>)}
          </ul>
          <button type="button" className="mt-4 rounded-full bg-ink px-4 py-2 text-panel" disabled={!contractId} onClick={() => approveAndGenerate()}>
            Approve & generate PDF
          </button>
          <p className="mt-2 text-xs text-muted">The PDF stays blocked until this explicit approval. Versions already exported stay on file.</p>
          {contracts[0]?.renderedPdfUrl ? <p className="mt-2 text-sm">Latest export: version {contracts[0].version}</p> : null}
        </section>
      </form>
    </div>
  );
}
