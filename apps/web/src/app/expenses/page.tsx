"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { API_URL, api, getToken } from "@/lib/api";
import { DeleteButton } from "@/components/confirm-delete";
import { money, prettyDate } from "@/lib/palette";
import { companyTz, useCompanyTimeZone } from "@/lib/company-tz";

type Expense = { id: string; jobId: string | null; jobNumber: string | null; spentOn: string; vendor: string; category: string; amount: number; description: string | null; paymentMethod: string | null; hasReceipt: boolean; createdBy: string | null; syncedTo: string[] };
type Data = { expenses: Expense[]; total: number; categories: string[]; canSeeAll: boolean; jobs: { id: string; number: string; title: string }[] };

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: companyTz() }).format(new Date());

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Couldn't read the photo."));
    reader.readAsDataURL(file);
  });
}

export default function ExpensesPage() {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const [data, setData] = useState<Data | null>(null);
  const [category, setCategory] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ spentOn: today(), vendor: "", category: "Materials", amount: "", jobId: "", description: "", paymentMethod: "Card" });
  const [file, setFile] = useState<File | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Data>(`/expenses${category ? `?category=${encodeURIComponent(category)}` : ""}`).then(setData).catch((err) => setMessage(err instanceof Error ? err.message : "Didn't load."));
  }, [category]);

  useEffect(() => {
    load();
  }, [load]);

  async function save() {
    setBusy(true);
    setMessage("");
    try {
      const receipt = file ? { contentType: file.type || "image/jpeg", dataBase64: await readFile(file) } : undefined;
      await api(editingId ? `/expenses/${editingId}` : "/expenses", { method: editingId ? "PATCH" : "POST", body: JSON.stringify({ ...form, amount: Number(form.amount), jobId: form.jobId || null, receipt }) });
      setForm({ ...form, spentOn: today(), vendor: "", amount: "", description: "" });
      setFile(null);
      setMessage(editingId ? "Expense updated." : "Expense saved.");
      setEditingId(null);
      load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-medium">Expenses</h1>
      <p className="mt-1 text-xs text-muted">
        Log what you spend with a photo of the receipt. Expenses on a job count against that job&apos;s profit; the rest count as overhead. {data && !data.canSeeAll ? "You see the expenses you logged." : "Owners see every expense."}
      </p>

      <section className={`mt-3 grid gap-2 rounded-lg border bg-white p-3 text-[12px] sm:grid-cols-4 ${editingId ? "border-accent" : "border-line"}`}>
        {editingId ? <p className="font-medium text-accent sm:col-span-4">Editing an expense. Add a new receipt photo only if you want to replace the old one.</p> : null}
        <label className="grid gap-1">Date<input className="h-8 rounded border border-line px-2" type="date" value={form.spentOn} onChange={(event) => setForm({ ...form, spentOn: event.target.value })} /></label>
        <label className="grid gap-1">Vendor or store<input className="h-8 rounded border border-line px-2" value={form.vendor} placeholder="Coatings Supply Co" onChange={(event) => setForm({ ...form, vendor: event.target.value })} /></label>
        <label className="grid gap-1">Category
          <select className="h-8 rounded border border-line px-2" value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}>
            {(data?.categories ?? ["Materials"]).map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
        <label className="grid gap-1">Amount ($)<input className="h-8 rounded border border-line px-2" inputMode="decimal" value={form.amount} placeholder="0.00" onChange={(event) => setForm({ ...form, amount: event.target.value })} /></label>
        <label className="grid gap-1">Job (optional)
          <select className="h-8 rounded border border-line px-2" value={form.jobId} onChange={(event) => setForm({ ...form, jobId: event.target.value })}>
            <option value="">Overhead (no job)</option>
            {(data?.jobs ?? []).map((job) => <option key={job.id} value={job.id}>{job.number} · {job.title}</option>)}
          </select>
        </label>
        <label className="grid gap-1">Paid with
          <select className="h-8 rounded border border-line px-2" value={form.paymentMethod} onChange={(event) => setForm({ ...form, paymentMethod: event.target.value })}>
            {["Card", "Cash", "Check", "ACH", "Other"].map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
        <label className="grid gap-1">Note<input className="h-8 rounded border border-line px-2" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></label>
        <label className="grid gap-1">Receipt photo
          <input className="text-[11px]" type="file" accept="image/*,application/pdf" capture="environment" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        </label>
        <div className="flex items-center gap-3 sm:col-span-4">
          <Button type="button" disabled={busy || !form.vendor || !form.amount} onClick={() => void save()}>{editingId ? "Save changes" : "Save expense"}</Button>
          {editingId ? <Button type="button" variant="outline" onClick={() => { setEditingId(null); setForm({ spentOn: today(), vendor: "", category: "Materials", amount: "", jobId: "", description: "", paymentMethod: "Card" }); }}>Cancel edit</Button> : null}
          {message ? <span className="text-xs text-muted">{message}</span> : null}
        </div>
      </section>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <select className="h-8 rounded-full border border-line bg-white px-3 text-[11px]" value={category} onChange={(event) => setCategory(event.target.value)} aria-label="Filter category">
          <option value="">All categories</option>
          {(data?.categories ?? []).map((item) => <option key={item}>{item}</option>)}
        </select>
        <span className="text-xs text-muted">{data ? `${data.expenses.length} expenses · ${money(data.total)}` : ""}</span>
      </div>

      <div className="spl-table-wrap mt-2 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="min-w-full text-left text-[12px]">
          <thead className="text-[10px] uppercase text-muted"><tr>{["Date", "Vendor", "Category", "Job", "Note", "Receipt", "Synced", "Amount", ""].map((heading) => <th key={heading} className="px-3 py-2">{heading}</th>)}</tr></thead>
          <tbody>
            {(data?.expenses ?? []).map((item) => (
              <tr key={item.id} className="border-t border-line">
                <td className="whitespace-nowrap px-3 py-2">{prettyDate(item.spentOn)}</td>
                <td className="px-3 py-2">{item.vendor}</td>
                <td className="px-3 py-2">{item.category}</td>
                <td className="px-3 py-2">{item.jobNumber ?? <span className="text-muted">Overhead</span>}</td>
                <td className="px-3 py-2 text-muted">{item.description}</td>
                <td className="px-3 py-2">{item.hasReceipt ? <a className="font-semibold text-accent" href={`${API_URL}/expenses/${item.id}/receipt?access_token=${encodeURIComponent(getToken() ?? "")}`} target="_blank" rel="noreferrer">View</a> : <span className="text-muted">–</span>}</td>
                <td className="px-3 py-2 text-[11px]">{item.syncedTo.length ? item.syncedTo.map((name) => (name === "quickbooks" ? "QuickBooks" : "Wave")).join(", ") : <span className="text-muted">–</span>}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right font-medium">{money(item.amount)}</td>
                <td className="whitespace-nowrap px-3 py-2"><button type="button" className="rounded-full px-2 py-0.5 text-[11px] text-accent hover:bg-tint" onClick={() => { setEditingId(item.id); setFile(null); setMessage(""); setForm({ spentOn: item.spentOn.slice(0, 10), vendor: item.vendor, category: item.category, amount: String(item.amount), jobId: item.jobId ?? "", description: item.description ?? "", paymentMethod: item.paymentMethod ?? "Card" }); document.querySelector("main")?.scrollTo({ top: 0, behavior: "smooth" }); }}>Edit</button><DeleteButton kind="expense" id={item.id} noun="expense" variant="ghost" className="h-6 px-2 text-[11px] text-attention" onDeleted={load} /></td>
              </tr>
            ))}
            {data && data.expenses.length === 0 ? <tr><td colSpan={9} className="px-3 py-6 text-center text-muted">No expenses yet.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
