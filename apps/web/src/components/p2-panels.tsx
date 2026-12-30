"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { OptionPicker } from "@/components/option-picker";

/** HCP P2 gaps on the web (Dec 8, 2026): templates (11), add-on estimate (12), job tags (16), more addresses per customer (17). Office only; nothing messages a customer. */
const msg = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);
const box = "rounded-lg border border-line bg-white p-3 text-xs";
const btn = "rounded-full border border-line bg-white px-3 py-1 text-[11px] font-semibold disabled:opacity-50";

type Template = { id: string; name: string; optionCount: number; lineCount: number };

export function EstimateTemplatesPanel({ estimateId, locked, onApplied }: { estimateId: string; locked?: boolean; onApplied: () => void }) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = useCallback(() => api<{ templates: Template[] }>("/estimate-templates").then((d) => setTemplates(d.templates)).catch(() => setTemplates([])), []);
  useEffect(() => { void load(); }, [load]);
  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true); setError(""); setNotice("");
    try { await action(); setNotice(done); await load(); } catch (err) { setError(msg(err, "That didn't work.")); } finally { setBusy(false); }
  }
  return (
    <section className={box} data-testid="templates-panel">
      <h2 className="text-sm font-medium">Estimate templates</h2>
      <p className="mt-1 text-muted">Save this estimate's options and lines, or start from a saved one. Using a template replaces the lines here.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <input className="h-8 w-64 rounded border border-line px-2" placeholder='Name, e.g. "Garage: good / better / best"' value={name} maxLength={80} onChange={(e) => setName(e.target.value)} data-testid="template-name" />
        <button type="button" className={btn} disabled={busy || !name.trim()} data-testid="template-save" onClick={() => void run(async () => { await api(`/estimates/${estimateId}/save-template`, { method: "POST", body: JSON.stringify({ name }) }); setName(""); }, "Template saved.")}>Save as template</button>
      </div>
      <ul className="mt-2 divide-y divide-line">
        {templates.map((t) => (
          <li key={t.id} className="flex items-center justify-between gap-2 py-1.5">
            <span><span className="font-semibold">{t.name}</span> <span className="text-muted">{t.optionCount} option{t.optionCount === 1 ? "" : "s"} · {t.lineCount} line{t.lineCount === 1 ? "" : "s"}</span></span>
            <span className="flex gap-3">
              {!locked ? <button type="button" className="text-accent" disabled={busy} data-testid={`template-use-${t.id}`} onClick={() => void run(async () => { await api(`/estimates/${estimateId}/apply-template`, { method: "POST", body: JSON.stringify({ templateId: t.id }) }); onApplied(); }, `Used "${t.name}".`)}>Use</button> : null}
              <button type="button" className="text-attention" disabled={busy} onClick={() => void run(() => api(`/estimate-templates/${t.id}`, { method: "DELETE" }), "Template deleted.")}>Delete</button>
            </span>
          </li>
        ))}
        {!templates.length ? <li className="py-1.5 text-muted">No templates yet.</li> : null}
      </ul>
      {error ? <p className="mt-1 text-attention" role="alert">{error}</p> : null}
      {notice ? <p className="mt-1 text-[#1b5e20]" role="status">{notice}</p> : null}
    </section>
  );
}

export function JobExtrasPanel({ jobId, customerId, tags, onChanged }: { jobId: string; customerId?: string; tags: string[]; onChanged: () => void }) {
  const router = useRouter();
  const [list, setList] = useState<string[]>(tags);
  const [known, setKnown] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setList(tags), [tags]);
  useEffect(() => { void api<{ tags: string[] }>("/job-tags").then((d) => setKnown(d.tags)).catch(() => undefined); }, []);
  async function save(next: string[]) {
    setError("");
    try {
      const data = await api<{ tags: string[] }>(`/jobs/${jobId}/tags`, { method: "PUT", body: JSON.stringify({ tags: next }) });
      setList(data.tags); setText(""); onChanged();
    } catch (err) { setError(msg(err, "Tags didn't save.")); }
  }
  async function addon() {
    setBusy(true); setError("");
    try {
      const data = await api<{ estimateId: string }>(`/jobs/${jobId}/addon-estimate`, { method: "POST", body: JSON.stringify({}) });
      router.push(`/estimates/${data.estimateId}`);
    } catch (err) { setError(msg(err, "The add-on estimate didn't start.")); setBusy(false); }
  }
  const suggestions = known.filter((t) => !list.some((v) => v.toLowerCase() === t.toLowerCase())).slice(0, 8);
  return (
    <section className={box} data-testid="job-extras">
      <h2 className="text-sm font-medium">Tags and add-ons</h2>
      <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="job-tags">
        {list.map((t) => <button key={t} type="button" className="rounded-full bg-tint px-2 py-0.5 font-semibold" onClick={() => void save(list.filter((v) => v !== t))} title="Remove tag" data-testid={`job-tag-${t}`}>{t} ✕</button>)}
        {suggestions.length > 4 ? (
          <OptionPicker options={suggestions.map((tag) => ({ id: tag, label: tag }))} value={null} onChange={(tag) => { if (tag) void save([...list, tag]); }} emptyLabel="Add a saved tag" allowEmpty={false} searchable testId="job-tag-pick" className="w-44" />
        ) : suggestions.map((t) => <button key={`s-${t}`} type="button" className="rounded-full border border-line px-2 py-0.5 text-muted" onClick={() => void save([...list, t])}>+ {t}</button>)}
        <input className="h-7 w-40 rounded border border-line px-2" placeholder="New tag" maxLength={30} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && text.trim()) void save([...list, text.trim()]); }} data-testid="job-tag-input" />
        <button type="button" className={btn} disabled={!text.trim()} onClick={() => void save([...list, text.trim()])}>Add tag</button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className={btn} disabled={busy} onClick={() => void addon()} data-testid="addon-estimate">Add-on estimate for this job</button>
        <span className="text-muted">When approved (or marked won), its lines are added to this job. No new job.</span>
      </div>
      {customerId ? <JobAddressPicker jobId={jobId} customerId={customerId} onUsed={onChanged} /> : null}
      {error ? <p className="mt-1 text-attention" role="alert">{error}</p> : null}
    </section>
  );
}

type Addr = { id: string; label: string | null; address1: string; city: string | null; state: string | null; postalCode: string | null; billing: boolean };
const oneLine = (a: Addr) => [a.address1, a.city, [a.state, a.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");

function JobAddressPicker({ jobId, customerId, onUsed }: { jobId: string; customerId: string; onUsed: () => void }) {
  const [addresses, setAddresses] = useState<Addr[]>([]);
  const [notice, setNotice] = useState("");
  useEffect(() => { void api<{ addresses: Addr[] }>(`/customers/${customerId}/addresses`).then((d) => setAddresses(d.addresses)).catch(() => undefined); }, [customerId]);
  if (addresses.length < 2) return null;
  return (
    <div className="mt-3" data-testid="job-address-picker">
      <p className="font-semibold">Use another address for this job</p>
      <ul>{addresses.map((a) => (
        <li key={a.id} className="flex items-center justify-between gap-2 py-1">
          <span>{a.label || (a.id === "main" ? "Main" : "Address")}{a.billing ? " · billing" : ""}: <span className="text-muted">{oneLine(a)}</span></span>
          <button type="button" className="text-accent" onClick={() => void api(`/jobs/${jobId}/use-address`, { method: "POST", body: JSON.stringify({ addressId: a.id }) }).then(() => { setNotice("Job address changed."); onUsed(); })}>Use</button>
        </li>
      ))}</ul>
      {notice ? <p className="text-[#1b5e20]" role="status">{notice}</p> : null}
    </div>
  );
}

export function CustomerAddressesPanel({ customerId }: { customerId: string }) {
  const [addresses, setAddresses] = useState<Addr[]>([]);
  const [form, setForm] = useState({ label: "", address1: "", city: "", state: "FL", postalCode: "", billing: false });
  const [error, setError] = useState("");
  useEffect(() => { void api<{ addresses: Addr[] }>(`/customers/${customerId}/addresses`).then((d) => setAddresses(d.addresses)).catch(() => undefined); }, [customerId]);
  async function add() {
    setError("");
    try {
      const data = await api<{ addresses: Addr[] }>(`/customers/${customerId}/addresses`, { method: "POST", body: JSON.stringify(form) });
      setAddresses(data.addresses);
      setForm({ label: "", address1: "", city: "", state: "FL", postalCode: "", billing: false });
    } catch (err) { setError(msg(err, "The address didn't save.")); }
  }
  const input = "h-8 rounded border border-line px-2";
  return (
    <section className={box} data-testid="customer-addresses">
      <h2 className="text-sm font-medium">Service addresses</h2>
      <ul className="mt-1 divide-y divide-line">
        {addresses.map((a) => (
          <li key={a.id} className="flex items-center justify-between gap-2 py-1.5">
            <span><span className="font-semibold">{a.label || (a.id === "main" ? "Main" : "Address")}{a.billing ? " · billing" : ""}</span> <span className="text-muted">{oneLine(a)}</span></span>
            {a.id !== "main" ? <button type="button" className="text-attention" onClick={() => void api<{ addresses: Addr[] }>(`/customers/${customerId}/addresses/${a.id}`, { method: "DELETE" }).then((d) => setAddresses(d.addresses))}>Remove</button> : null}
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap gap-2">
        <input className={`${input} w-28`} placeholder="Label" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} data-testid="address-label" />
        <input className={`${input} w-56`} placeholder="Street address" value={form.address1} onChange={(e) => setForm({ ...form, address1: e.target.value })} data-testid="address-street" />
        <input className={`${input} w-32`} placeholder="City" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
        <input className={`${input} w-14`} placeholder="ST" maxLength={2} value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value.toUpperCase() })} />
        <input className={`${input} w-20`} placeholder="ZIP" maxLength={5} value={form.postalCode} onChange={(e) => setForm({ ...form, postalCode: e.target.value })} />
        <label className="flex items-center gap-1"><input type="checkbox" checked={form.billing} onChange={(e) => setForm({ ...form, billing: e.target.checked })} /> Billing</label>
        <button type="button" className={btn} disabled={!form.address1.trim()} onClick={() => void add()} data-testid="address-save">Add address</button>
      </div>
      {error ? <p className="mt-1 text-attention" role="alert">{error}</p> : null}
    </section>
  );
}
