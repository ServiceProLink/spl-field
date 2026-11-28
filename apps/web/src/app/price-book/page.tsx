"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { SettingsNav } from "@/components/settings-nav";
import { API_URL, api, getToken } from "@/lib/api";
import { DeleteButton } from "@/components/confirm-delete";
import { money } from "@/lib/palette";

type PriceBookItem = {
  id: string;
  kind: "service" | "material";
  category: string;
  categoryLabel: string;
  name: string;
  description: string | null;
  unit: string;
  unitPrice: number;
  unitCost?: number;
  unitSize: string | null;
  coverage: number | null;
  coverageUnit: string | null;
  costPerCoverage?: number | null;
  sourceUrl?: string | null;
  sourceNote?: string | null;
  options: string[];
  position: number;
  archived: boolean;
};
type PriceBook = {
  items: PriceBookItem[];
  services: PriceBookItem[];
  materials: PriceBookItem[];
  categories: { key: string; label: string }[];
  units: string[];
  canSeeCosts: boolean;
  canManage: boolean;
};

type Draft = { id?: string; kind: "service" | "material"; category: string; name: string; description: string; unit: string; unitPrice: string; unitCost: string; options: string; unitSize: string; coverage: string; coverageUnit: string; sourceUrl: string; sourceNote: string };

const EMPTY: Draft = { kind: "service", category: "flake", name: "", description: "", unit: "sq ft", unitPrice: "", unitCost: "", options: "", unitSize: "", coverage: "", coverageUnit: "sq ft", sourceUrl: "", sourceNote: "" };

function toDraft(item: PriceBookItem): Draft {
  return {
    id: item.id,
    kind: item.kind,
    category: item.category,
    name: item.name,
    description: item.description ?? "",
    unit: item.unit,
    unitPrice: String(item.unitPrice),
    unitCost: item.unitCost === undefined ? "" : String(item.unitCost),
    options: item.options.join(", "),
    unitSize: item.unitSize ?? "",
    coverage: item.coverage ? String(item.coverage) : "",
    coverageUnit: item.coverageUnit ?? "sq ft",
    sourceUrl: item.sourceUrl ?? "",
    sourceNote: item.sourceNote ?? "",
  };
}

function InlineMoney({ value, label, testId, onSave }: { value: number; label: string; testId: string; onSave: (raw: string) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <span className="inline-flex items-center">
      <span className="mr-0.5 text-muted">$</span>
      <input
        aria-label={label}
        data-testid={testId}
        inputMode="decimal"
        className="h-7 w-20 rounded border border-transparent bg-transparent px-1 text-[12px] hover:border-line focus:border-accent focus:bg-white"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => { if (text.trim() !== String(value)) onSave(text); }}
        onKeyDown={(event) => { if (event.key === "Enter") (event.target as HTMLInputElement).blur(); if (event.key === "Escape") { setText(String(value)); (event.target as HTMLInputElement).blur(); } }}
      />
    </span>
  );
}

export default function PriceBookPage() {
  const [book, setBook] = useState<PriceBook | null>(null);
  const [tab, setTab] = useState<"service" | "material" | "cost">("service");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<{ body: Record<string, string>; fileName: string; created: number; updated: number; costsUpdated: number; costIgnored: boolean } | null>(null);
  const [category, setCategory] = useState("all");
  const [showArchived, setShowArchived] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState("");

  function load() {
    api<PriceBook>("/price-book?archived=1").then(setBook).catch((err) => setMessage(err instanceof Error ? err.message : "Price book didn't load."));
  }
  useEffect(load, []);

  const rows = useMemo(() => {
    if (!book) return [];
    return book.items
      .filter((item) => tab === "cost" || item.kind === tab)
      .filter((item) => showArchived || !item.archived)
      .filter((item) => category === "all" || item.category === category)
      .sort((a, b) => (tab === "cost" ? a.name.localeCompare(b.name) : a.position - b.position));
  }, [book, tab, category, showArchived]);

  if (!book) return <p className="text-xs text-muted">{message || "Loading the price book…"}</p>;

  async function save() {
    if (!draft) return;
    setMessage("");
    const body = {
      kind: draft.kind,
      category: draft.category,
      name: draft.name,
      description: draft.description,
      unit: draft.unit,
      unitPrice: Number(draft.unitPrice || 0),
      ...(book!.canSeeCosts ? { unitCost: Number(draft.unitCost || 0) } : {}),
      options: draft.options.split(",").map((item) => item.trim()).filter(Boolean),
      unitSize: draft.unitSize,
      coverage: draft.coverage ? Number(draft.coverage) : 0,
      coverageUnit: draft.coverageUnit,
      ...(book!.canSeeCosts ? { sourceUrl: draft.sourceUrl, sourceNote: draft.sourceNote } : {}),
    };
    try {
      if (draft.id) await api(`/price-book/items/${draft.id}`, { method: "PATCH", body: JSON.stringify(body) });
      else await api(`/price-book/items`, { method: "POST", body: JSON.stringify(body) });
      setMessage(draft.id ? `Saved ${draft.name}.` : `Added ${draft.name}. It's now in the estimate pickers.`);
      if (tab !== "cost") setTab(draft.kind);
      setDraft(null);
      load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't save.");
    }
  }

  async function move(item: PriceBookItem, direction: -1 | 1) {
    const list = book!.items.filter((row) => row.kind === item.kind).sort((a, b) => a.position - b.position);
    const index = list.findIndex((row) => row.id === item.id);
    const swap = index + direction;
    if (swap < 0 || swap >= list.length) return;
    [list[index], list[swap]] = [list[swap], list[index]];
    const next = await api<PriceBook>("/price-book/reorder", { method: "POST", body: JSON.stringify({ ids: list.map((row) => row.id) }) });
    setBook(next);
  }

  async function saveField(item: PriceBookItem, field: "unitPrice" | "unitCost", raw: string) {
    const value = Number(raw.replace(/[$,]/g, ""));
    if (!Number.isFinite(value) || value < 0) { setMessage(`${field === "unitPrice" ? "Price" : "Cost"} must be a number, zero or more.`); load(); return; }
    if (value === (field === "unitPrice" ? item.unitPrice : item.unitCost ?? 0)) return;
    try {
      await api(`/price-book/items/${item.id}`, { method: "PATCH", body: JSON.stringify({ [field]: value }) });
      setMessage(`Saved ${field === "unitPrice" ? "price" : "cost"} for ${item.name}.`);
      load();
    } catch (err) { setMessage(err instanceof Error ? err.message : "Couldn't save."); load(); }
  }

  async function bulk(action: "archive" | "restore") {
    const ids = [...selected];
    if (!ids.length) return;
    try {
      await api("/price-book/bulk", { method: "POST", body: JSON.stringify({ ids, action }) });
      setMessage(`${action === "archive" ? "Archived" : "Restored"} ${ids.length} item${ids.length === 1 ? "" : "s"}.`);
      setSelected(new Set());
      load();
    } catch (err) { setMessage(err instanceof Error ? err.message : "Couldn't update those items."); }
  }

  async function exportCsv() {
    const response = await fetch(`${API_URL}/price-book/export.csv`, { headers: { authorization: `Bearer ${getToken() ?? ""}` } });
    if (!response.ok) { setMessage("Export didn't work."); return; }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "price-book.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  async function confirmImport() {
    if (!pending) return;
    try {
      const data = await api<{ imported: number; created: number; updated: number }>("/price-book/import", { method: "POST", body: JSON.stringify(pending.body) });
      setMessage(`Imported ${data.imported} item${data.imported === 1 ? "" : "s"}: ${data.created} added, ${data.updated} updated. They show up when you add a line.`);
      setPending(null);
      load();
    } catch (err) { setMessage(err instanceof Error ? err.message : "Import didn't work."); setPending(null); }
  }

  async function archive(item: PriceBookItem, archived: boolean) {
    await api(`/price-book/items/${item.id}`, { method: "PATCH", body: JSON.stringify({ archived }) });
    setMessage(archived ? `Archived ${item.name}. It no longer shows in estimate pickers.` : `Restored ${item.name}.`);
    load();
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-2xl font-medium">Price book and cost book</h1>
            <p className="text-xs text-muted">Services and materials for this company only. Edit prices and costs right in the table. Other companies keep their own price book and cost book.</p>
          </div>
          {book.canManage ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" data-testid="export-csv" onClick={() => void exportCsv()}>Export CSV</Button>
              <Button type="button" variant="outline" onClick={() => void fetch(`${API_URL}/price-book/sample.csv`, { headers: { authorization: `Bearer ${getToken() ?? ""}` } }).then(async (response) => {
                const blob = await response.blob();
                const url = URL.createObjectURL(blob);
                const link = document.createElement("a");
                link.href = url;
                link.download = "sample-price-book.csv";
                link.click();
                URL.revokeObjectURL(url);
              })}>Sample CSV</Button>
              <label className="inline-flex h-9 cursor-pointer items-center rounded-full border border-line bg-white px-3 text-xs font-semibold">
                Import CSV or XLSX
                <input className="sr-only" type="file" accept=".csv,.xlsx,text/csv" aria-label="Import price book" onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = () => {
                    const result = String(reader.result ?? "");
                    const body: Record<string, string> = file.name.toLowerCase().endsWith(".xlsx")
                      ? { filename: file.name, dataBase64: result.split(",")[1] ?? "" }
                      : { filename: file.name, csv: result };
                    void api<{ created: number; updated: number; costsUpdated: number; costIgnored: boolean }>("/price-book/import", { method: "POST", body: JSON.stringify({ ...body, dryRun: true }) })
                      .then((data) => setPending({ body, fileName: file.name, created: data.created, updated: data.updated, costsUpdated: data.costsUpdated, costIgnored: data.costIgnored }))
                      .catch((err) => setMessage(err instanceof Error ? err.message : "Import didn't work."));
                  };
                  if (file.name.toLowerCase().endsWith(".xlsx")) reader.readAsDataURL(file);
                  else reader.readAsText(file);
                }} />
              </label>
              <Button type="button" onClick={() => setDraft({ ...EMPTY, kind: tab === "material" ? "material" : "service", unit: tab === "material" ? "each" : "sq ft" })}>+ Add {tab === "material" ? "material" : "service"}</Button>
            </div>
          ) : null}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
          {(["service", "material"] as const).map((kind) => (
            <button key={kind} type="button" className={`rounded-full px-3 py-1 ${tab === kind ? "bg-accent font-semibold text-white" : "bg-tint"}`} onClick={() => setTab(kind)}>
              {kind === "service" ? "Services" : "Materials"} ({book.items.filter((item) => item.kind === kind && !item.archived).length})
            </button>
          ))}
          {book.canSeeCosts ? (
            <button type="button" data-testid="cost-book-tab" className={`rounded-full px-3 py-1 ${tab === "cost" ? "bg-accent font-semibold text-white" : "bg-tint"}`} onClick={() => setTab("cost")}>
              Cost book
            </button>
          ) : null}
          <select aria-label="Category" className="h-7 rounded-full border border-line bg-white px-2" value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="all">All categories</option>
            {book.categories.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
          </select>
          <label className="flex items-center gap-1"><input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} /> Show archived</label>
        </div>
        {pending ? (
          <div className="mt-3 rounded-lg border border-accent bg-white p-3 text-xs" data-testid="import-preview">
            <p className="font-medium">Import preview: {pending.fileName}</p>
            <p className="mt-1">{pending.created} new, {pending.updated} to update{pending.costsUpdated ? `, ${pending.costsUpdated} with unit costs` : ""}. Nothing is saved until you confirm.</p>
            {pending.costIgnored ? <p className="mt-1 text-muted">Your role can't see costs, so the cost column will be ignored.</p> : null}
            <div className="mt-2 flex gap-2">
              <Button type="button" data-testid="import-confirm" onClick={() => void confirmImport()}>Import</Button>
              <Button type="button" variant="ghost" onClick={() => setPending(null)}>Cancel</Button>
            </div>
          </div>
        ) : null}
        {book.canManage && selected.size > 0 ? (
          <div className="mt-3 flex items-center gap-2 text-xs" data-testid="bulk-bar">
            <span>{selected.size} selected</span>
            <Button type="button" variant="outline" onClick={() => void bulk("archive")}>Archive selected</Button>
            <Button type="button" variant="outline" onClick={() => void bulk("restore")}>Restore selected</Button>
            <Button type="button" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
          </div>
        ) : null}
        {!book.canSeeCosts ? <p className="mt-2 text-[11px] text-muted">Unit cost is owner-only and hidden for your role.</p> : null}
        {draft ? (
          <form className="mt-4 rounded-lg border border-accent bg-white p-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <h2 className="text-sm font-medium">{draft.id ? `Edit ${draft.name}` : `New ${draft.kind}`}</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="text-[11px] text-muted">Name<input required className="mt-1 h-9 w-full rounded border border-line px-2 text-[13px] text-ink" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="e.g. Metallic epoxy system" /></label>
              <label className="text-[11px] text-muted">Type
                <select className="mt-1 h-9 w-full rounded border border-line bg-white px-2 text-[13px] text-ink" value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as Draft["kind"] })}>
                  <option value="service">Service</option>
                  <option value="material">Material</option>
                </select>
              </label>
              <label className="text-[11px] text-muted sm:col-span-2">Description (shown to the customer on the estimate)<input className="mt-1 h-9 w-full rounded border border-line px-2 text-[13px] text-ink" value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label>
              <label className="text-[11px] text-muted">Category
                <select className="mt-1 h-9 w-full rounded border border-line bg-white px-2 text-[13px] text-ink" value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value })}>
                  {book.categories.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                </select>
              </label>
              <label className="text-[11px] text-muted">Unit
                <select className="mt-1 h-9 w-full rounded border border-line bg-white px-2 text-[13px] text-ink" value={draft.unit} onChange={(event) => setDraft({ ...draft, unit: event.target.value })}>
                  {book.units.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                </select>
              </label>
              <label className="text-[11px] text-muted">Customer price per {draft.unit}<input required inputMode="decimal" className="mt-1 h-9 w-full rounded border border-accent px-2 text-[13px] text-ink" value={draft.unitPrice} onChange={(event) => setDraft({ ...draft, unitPrice: event.target.value })} placeholder="0.00" /></label>
              {book.canSeeCosts ? (
                <label className="text-[11px] text-muted">Internal unit cost (owner-only, never shown to customers)<input inputMode="decimal" className="mt-1 h-9 w-full rounded border border-line bg-paper px-2 text-[13px] text-ink" value={draft.unitCost} onChange={(event) => setDraft({ ...draft, unitCost: event.target.value })} placeholder="0.00" /></label>
              ) : null}
              <label className="text-[11px] text-muted">How it is sold (unit size)<input className="mt-1 h-9 w-full rounded border border-line px-2 text-[13px] text-ink" data-testid="draft-unit-size" value={draft.unitSize} onChange={(event) => setDraft({ ...draft, unitSize: event.target.value })} placeholder="5 gal pail" /></label>
              <div className="grid grid-cols-[1fr_110px] gap-2">
                <label className="text-[11px] text-muted">Coverage per unit<input inputMode="decimal" className="mt-1 h-9 w-full rounded border border-line px-2 text-[13px] text-ink" data-testid="draft-coverage" value={draft.coverage} onChange={(event) => setDraft({ ...draft, coverage: event.target.value })} placeholder="1000" /></label>
                <label className="text-[11px] text-muted">per<select className="mt-1 h-9 w-full rounded border border-line bg-white px-1 text-[13px] text-ink" value={draft.coverageUnit} onChange={(event) => setDraft({ ...draft, coverageUnit: event.target.value })}><option value="sq ft">sq ft</option><option value="linear ft">linear ft</option></select></label>
              </div>
              {book.canSeeCosts ? (
                <>
                  <label className="text-[11px] text-muted">Source link (data sheet or product page)<input className="mt-1 h-9 w-full rounded border border-line bg-paper px-2 text-[13px] text-ink" value={draft.sourceUrl} onChange={(event) => setDraft({ ...draft, sourceUrl: event.target.value })} /></label>
                  <label className="text-[11px] text-muted">Cost notes (owner-only)<input className="mt-1 h-9 w-full rounded border border-line bg-paper px-2 text-[13px] text-ink" value={draft.sourceNote} onChange={(event) => setDraft({ ...draft, sourceNote: event.target.value })} /></label>
                </>
              ) : null}
              <label className="text-[11px] text-muted sm:col-span-2">Color / flake options (optional, comma separated)<input className="mt-1 h-9 w-full rounded border border-line px-2 text-[13px] text-ink" value={draft.options} onChange={(event) => setDraft({ ...draft, options: event.target.value })} placeholder="Domino, Gravel, Nightfall" /></label>
            </div>
            <div className="mt-3 flex gap-2">
              <Button type="submit">{draft.id ? "Save item" : "Add to price book"}</Button>
              <Button type="button" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
            </div>
          </form>
        ) : null}
        <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-white">
          <table className="min-w-full text-left text-[12px]">
            <thead className="text-[10px] uppercase text-muted">
              <tr>
                <th className="px-3 py-2">{book.canManage ? <input type="checkbox" aria-label="Select all shown" checked={rows.length > 0 && rows.every((row) => selected.has(row.id))} onChange={(event) => setSelected(event.target.checked ? new Set(rows.map((row) => row.id)) : new Set())} /> : null} {tab === "cost" ? "" : "Order"}</th>
                <th className="px-3 py-2">{tab === "cost" ? "Item" : tab === "service" ? "Service" : "Material"}</th>
                <th className="px-3 py-2">Category</th>
                <th className="px-3 py-2">Unit</th>
                <th className="px-3 py-2">Customer price</th>
                {book.canSeeCosts ? <th className="px-3 py-2">Unit cost (owner)</th> : null}
                {tab === "cost" ? <><th className="px-3 py-2">Sold as</th><th className="px-3 py-2">Coverage</th><th className="px-3 py-2">Cost per coverage</th><th className="px-3 py-2">Margin</th></> : null}
                <th className="px-3 py-2">Options</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.id} className={`border-t border-line ${item.archived ? "opacity-50" : ""}`}>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {book.canManage ? <input type="checkbox" aria-label={`Select ${item.name}`} className="mr-1" checked={selected.has(item.id)} onChange={(event) => setSelected((prev) => { const next = new Set(prev); if (event.target.checked) next.add(item.id); else next.delete(item.id); return next; })} /> : null}
                    {book.canManage && tab !== "cost" ? (
                      <>
                        <button type="button" aria-label={`Move ${item.name} up`} className="px-1 text-accent" onClick={() => void move(item, -1)}>▲</button>
                        <button type="button" aria-label={`Move ${item.name} down`} className="px-1 text-accent" onClick={() => void move(item, 1)}>▼</button>
                      </>
                    ) : null}
                  </td>
                  <td className="px-3 py-2"><span className="font-medium">{item.name}</span>{item.archived ? <span className="ml-1 rounded bg-tint px-1 text-[10px]">archived</span> : null}{item.description ? <span className="block text-[11px] text-muted">{item.description}</span> : null}</td>
                  <td className="px-3 py-2">{item.categoryLabel}</td>
                  <td className="px-3 py-2">{item.unit}</td>
                  <td className="px-3 py-2 font-medium">{book.canManage ? <InlineMoney label={`Price for ${item.name}`} testId="inline-price" value={item.unitPrice} onSave={(raw) => void saveField(item, "unitPrice", raw)} /> : money(item.unitPrice)}</td>
                  {book.canSeeCosts ? <td className="px-3 py-2 text-muted">{book.canManage ? <InlineMoney label={`Cost for ${item.name}`} testId="inline-cost" value={item.unitCost ?? 0} onSave={(raw) => void saveField(item, "unitCost", raw)} /> : money(item.unitCost ?? 0)}</td> : null}
                  {tab === "cost" ? (
                    <>
                      <td className="px-3 py-2 text-[11px]" data-testid="unit-size-cell">{item.unitSize || <span className="text-muted">—</span>}</td>
                      <td className="px-3 py-2 text-[11px] whitespace-nowrap" data-testid="coverage-cell">{item.coverage ? `${item.coverage.toLocaleString()} ${item.coverageUnit ?? "sq ft"}` : <span className="text-muted">{item.kind === "material" ? "needs data sheet" : "—"}</span>}</td>
                      <td className="px-3 py-2 text-[11px] whitespace-nowrap" data-testid="cost-per-coverage-cell">{item.costPerCoverage != null ? <>{`$${item.costPerCoverage.toFixed(4)} / ${item.coverageUnit === "linear ft" ? "lf" : "sq ft"}`}{item.sourceUrl ? <a className="ml-1 text-accent" href={item.sourceUrl} target="_blank" rel="noreferrer" title={item.sourceNote ?? "Source"}>source</a> : null}</> : <span className="text-muted">—</span>}</td>
                    </>
                  ) : null}
                  {tab === "cost" ? <td className="px-3 py-2 text-[11px] whitespace-nowrap" data-testid="margin-cell">{item.unitPrice > 0 ? `${money(item.unitPrice - (item.unitCost ?? 0))} (${Math.round(((item.unitPrice - (item.unitCost ?? 0)) / item.unitPrice) * 100)}%)` : <span className="text-muted">—</span>}</td> : null}
                  <td className="px-3 py-2 text-[11px]">{item.options.length ? item.options.join(", ") : <span className="text-muted">—</span>}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {book.canManage ? (
                      <>
                        <button type="button" className="text-accent" onClick={() => setDraft(toDraft(item))}>Edit</button>
                        <button type="button" className="ml-3 text-muted" onClick={() => void archive(item, !item.archived)}>{item.archived ? "Restore" : "Archive"}</button>
                        <DeleteButton kind="price_book_item" id={item.id} noun="price book item" variant="ghost" className="ml-1 h-6 px-2 text-[11px] text-attention" onDeleted={load} />
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length === 0 ? <p className="p-3 text-xs text-muted">Nothing here yet. Add one with the button above.</p> : null}
        </div>
        {message ? <p className="mt-3 text-xs">{message}</p> : null}
      </div>
    </div>
  );
}
