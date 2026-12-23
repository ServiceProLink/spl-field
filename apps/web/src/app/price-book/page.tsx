"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { SettingsNav } from "@/components/settings-nav";
import { MarkupRules } from "@/components/markup-rules";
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

/** Prices show cents (6.50); costs keep their full precision (2.3791). */
function moneyText(value: number, keepPrecision: boolean): string {
  if (keepPrecision) return String(value);
  return Number.isInteger(value * 100) ? value.toFixed(2) : String(value);
}

function InlineMoney({ value, label, testId, onSave, precise = false, unit }: { value: number; label: string; testId: string; onSave: (raw: string) => void; precise?: boolean; unit?: string }) {
  const [text, setText] = useState(moneyText(value, precise));
  useEffect(() => setText(moneyText(value, precise)), [value, precise]);
  return (
    <span className="inline-flex items-center rounded-lg border border-line bg-white pl-2 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/30" title="Click to change. Enter saves, Esc cancels.">
      <span className="text-muted">$</span>
      <input
        aria-label={label}
        data-testid={testId}
        inputMode="decimal"
        className="h-8 w-20 rounded-lg border-0 bg-transparent px-1 text-[13px] font-semibold text-ink outline-none"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onFocus={(event) => event.target.select()}
        onBlur={() => { if (!text.trim()) { setText(moneyText(value, precise)); return; } if (Number(text.replace(/[$,]/g, "")) !== value) onSave(text); }}
        onKeyDown={(event) => { if (event.key === "Enter") (event.target as HTMLInputElement).blur(); if (event.key === "Escape") { setText(moneyText(value, precise)); (event.target as HTMLInputElement).blur(); } }}
      />
      {unit ? <span className="pr-2 text-[11px] text-muted">/{unit}</span> : null}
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
  const [undo, setUndo] = useState<(() => void) | null>(null);
  const [search, setSearch] = useState("");
  const formRef = useRef<HTMLFormElement | null>(null);
  const closeToast = useCallback(() => { setMessage(""); setUndo(null); }, []);
  /** Show a result; pass an undo action to offer a one-tap Undo. */
  function notify(text: string, undoAction?: () => Promise<unknown>) {
    setMessage(text);
    setUndo(undoAction ? () => () => { void undoAction().then(() => { setMessage("Undone."); load(); }).catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't undo.")); } : null);
  }
  useEffect(() => { if (draft) formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [draft?.id, draft === null]);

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
      .filter((item) => !search.trim() || `${item.name} ${item.description ?? ""} ${item.categoryLabel} ${item.options.join(" ")}`.toLowerCase().includes(search.trim().toLowerCase()))
      .sort((a, b) => (tab === "cost" ? a.name.localeCompare(b.name) : a.position - b.position));
  }, [book, tab, category, showArchived, search]);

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
    const before = field === "unitPrice" ? item.unitPrice : item.unitCost ?? 0;
    try {
      await api(`/price-book/items/${item.id}`, { method: "PATCH", body: JSON.stringify({ [field]: value }) });
      notify(`Saved ${field === "unitPrice" ? "price" : "cost"} for ${item.name}: ${money(before)} → ${money(value)}.`, () => api(`/price-book/items/${item.id}`, { method: "PATCH", body: JSON.stringify({ [field]: before }) }));
      load();
    } catch (err) { setMessage(err instanceof Error ? err.message : "Couldn't save."); load(); }
  }

  async function bulk(action: "archive" | "restore") {
    const ids = [...selected];
    if (!ids.length) return;
    try {
      await api("/price-book/bulk", { method: "POST", body: JSON.stringify({ ids, action }) });
      notify(`${action === "archive" ? "Archived" : "Restored"} ${ids.length} item${ids.length === 1 ? "" : "s"}.`, () => api("/price-book/bulk", { method: "POST", body: JSON.stringify({ ids, action: action === "archive" ? "restore" : "archive" }) }));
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
    try {
      await api(`/price-book/items/${item.id}`, { method: "PATCH", body: JSON.stringify({ archived }) });
    } catch (err) { setMessage(err instanceof Error ? err.message : "Couldn't update that item."); return; }
    notify(archived ? `Archived ${item.name}. It no longer shows when you build an estimate.` : `Restored ${item.name}.`, () => api(`/price-book/items/${item.id}`, { method: "PATCH", body: JSON.stringify({ archived: !archived }) }));
    load();
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-3xl">Price book and cost book</h1>
            <p className="mt-1 max-w-2xl text-[13px] text-muted">Everything you sell, with the price your customers see. <b className="text-ink">To change a price, click it, type the new amount and press Enter.</b> You can undo right after. Changes apply to new estimates; estimates you already sent keep their prices.</p>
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
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
          <input type="search" aria-label="Search the price book" data-testid="price-book-search" className="h-9 w-full rounded-lg border border-line bg-white px-3 text-[13px] sm:w-56" placeholder="Search items, e.g. flake or stairs" value={search} onChange={(event) => setSearch(event.target.value)} />
          {(["service", "material"] as const).map((kind) => (
            <button key={kind} type="button" className={`rounded-lg px-3 py-1.5 font-semibold ${tab === kind ? "bg-accent" : "border border-line bg-white"}`} onClick={() => setTab(kind)}>
              {kind === "service" ? "Services" : "Materials"} ({book.items.filter((item) => item.kind === kind && !item.archived).length})
            </button>
          ))}
          {book.canSeeCosts ? (
            <button type="button" data-testid="cost-book-tab" className={`rounded-lg px-3 py-1.5 font-semibold ${tab === "cost" ? "bg-accent" : "border border-line bg-white"}`} onClick={() => setTab("cost")}>
              Cost book
            </button>
          ) : null}
          <select aria-label="Category" className="h-9 rounded-lg border border-line bg-white px-2" value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="all">All categories</option>
            {book.categories.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
          </select>
          <label className="flex items-center gap-1"><input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} /> Show archived</label>
        </div>
        {book.canSeeCosts && book.canManage && tab === "cost" ? <MarkupRules onApplied={load} /> : null}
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
          <form ref={formRef} data-testid="price-book-form" className="mt-4 scroll-mt-20 rounded-xl border-2 border-accent bg-white p-4 shadow-sm" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <h2 className="text-lg">{draft.id ? `Edit ${draft.name}` : `Add a new ${draft.kind}`}</h2>
            <p className="text-[12px] text-muted">Only the name and customer price are required. Everything else is optional.</p>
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
        <div className="spl-table-wrap mt-4 overflow-x-auto rounded-lg border border-line bg-white">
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
                  <td className="min-w-[13rem] px-3 py-2"><span className="font-semibold">{item.name}</span>{item.archived ? <span className="ml-1 rounded bg-tint px-1 text-[10px]">archived</span> : null}{item.description ? <span className="block text-[11px] text-muted">{item.description}</span> : null}</td>
                  <td className="px-3 py-2">{item.categoryLabel}</td>
                  <td className="px-3 py-2">{item.unit}</td>
                  <td className="px-3 py-2 font-medium">{book.canManage ? <InlineMoney label={`Price for ${item.name}`} testId="inline-price" value={item.unitPrice} unit={item.unit} onSave={(raw) => void saveField(item, "unitPrice", raw)} /> : money(item.unitPrice)}</td>
                  {book.canSeeCosts ? <td className="px-3 py-2 text-muted">{book.canManage ? <InlineMoney label={`Cost for ${item.name}`} testId="inline-cost" precise value={item.unitCost ?? 0} onSave={(raw) => void saveField(item, "unitCost", raw)} /> : money(item.unitCost ?? 0)}</td> : null}
                  {tab === "cost" ? (
                    <>
                      <td className="px-3 py-2 text-[11px]" data-testid="unit-size-cell">{item.unitSize || <span className="text-muted">—</span>}</td>
                      <td className="px-3 py-2 text-[11px] whitespace-nowrap" data-testid="coverage-cell">{item.coverage ? `${item.coverage.toLocaleString()} ${item.coverageUnit ?? "sq ft"}` : <span className="text-muted">{item.kind === "material" ? "needs data sheet" : "—"}</span>}</td>
                      <td className="px-3 py-2 text-[11px] whitespace-nowrap" data-testid="cost-per-coverage-cell">{item.costPerCoverage != null ? <>{`$${item.costPerCoverage.toFixed(4)} / ${item.coverageUnit === "linear ft" ? "lf" : "sq ft"}`}{item.sourceUrl ? <a className="ml-1 text-accent" href={item.sourceUrl} target="_blank" rel="noreferrer" title={item.sourceNote ?? "Source"}>source</a> : null}</> : <span className="text-muted">—</span>}</td>
                    </>
                  ) : null}
                  {tab === "cost" ? <td className="px-3 py-2 text-[11px] whitespace-nowrap" data-testid="margin-cell">{item.unitPrice > 0 ? `${money(item.unitPrice - (item.unitCost ?? 0))} (${Math.round(((item.unitPrice - (item.unitCost ?? 0)) / item.unitPrice) * 100)}%)` : <span className="text-muted">—</span>}</td> : null}
                  <td className="px-3 py-2 text-[11px]">{item.options.length > 4 ? <details><summary className="cursor-pointer font-semibold text-accent">{item.options.length} colors</summary><span className="mt-1 block max-w-xs">{item.options.join(", ")}</span></details> : item.options.length ? item.options.join(", ") : <span className="text-muted">—</span>}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {book.canManage ? (
                      <>
                        <button type="button" className="rounded-lg border border-line px-2.5 py-1 font-semibold text-ink hover:border-accent" onClick={() => setDraft(toDraft(item))}>Edit</button>
                        <button type="button" className="ml-2 rounded-lg px-2 py-1 font-semibold text-muted hover:bg-tint" title={item.archived ? "Show it again when building estimates" : "Hide it from new estimates (you can restore it)"} onClick={() => void archive(item, !item.archived)}>{item.archived ? "Restore" : "Archive"}</button>
                        <DeleteButton kind="price_book_item" id={item.id} noun="price book item" variant="ghost" className="ml-1 h-6 px-2 text-[11px] text-attention" onDeleted={load} />
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length === 0 ? <p className="p-6 text-center text-[13px] text-muted" data-testid="price-book-empty">{search.trim() ? `Nothing matches “${search.trim()}”. Clear the search or add it as a new item.` : "Nothing here yet. Use “+ Add” above to add your first item."}</p> : null}
        </div>
        <Toast message={message} onUndo={undo} onClose={closeToast} tone={/n't|must|error|fail/i.test(message) ? "error" : "ok"} />
      </div>
    </div>
  );
}
