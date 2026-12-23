"use client";

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { companyTz, useCompanyTimeZone, zoneLabel } from "@/lib/company-tz";

type Item = { id: string; kind: string; recordId: string; label: string; counts: Record<string, number>; deletedBy: string | null; deletedAt: string };

const KIND_LABEL: Record<string, string> = {
  customer: "Customer",
  estimate: "Estimate",
  job: "Job",
  invoice: "Invoice",
  lead: "Lead",
  event: "Event",
  price_book_item: "Price book item",
  expense: "Expense",
  note: "Note",
  photo: "Photo",
  time_shift: "Time entry",
  lead_source: "Lead source",
};

export default function TrashPage() {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const [items, setItems] = useState<Item[] | null>(null);
  const [role, setRole] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmPurge, setConfirmPurge] = useState<Item | null>(null);

  async function load() {
    try {
      setItems((await api<{ items: Item[] }>("/trash")).items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Recently deleted didn't load.");
    }
  }
  useEffect(() => {
    void load();
    api<{ user: { role: string } }>("/auth/me").then((me) => setRole(me.user.role)).catch(() => undefined);
  }, []);

  async function restore(item: Item) {
    setError("");
    setMessage("");
    try {
      await api(`/trash/${item.id}/restore`, { method: "POST" });
      setMessage(`${item.label} restored.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't restore.");
    }
  }

  async function purge(item: Item) {
    setError("");
    try {
      await api(`/trash/${item.id}`, { method: "DELETE" });
      setMessage(`${item.label} was permanently deleted.`);
      setConfirmPurge(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't delete.");
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
      <SettingsNav />
      <div className="min-w-0">
        <h1 className="text-2xl font-medium">Recently deleted</h1>
        <p className="mt-1 text-xs text-muted">Anything deleted in the app lands here first. Restore puts it back exactly as it was, including its notes, photos, line items and links. {role === "owner" ? "Only an owner can delete permanently." : ""}</p>
        {message ? <p className="mt-3 rounded border border-line bg-white px-3 py-2 text-[12px]" role="status">{message}</p> : null}
        {error ? <p className="mt-3 rounded border border-attention/40 bg-[#fdecec] px-3 py-2 text-[12px] text-attention" role="alert">{error}</p> : null}
        <div className="spl-table-wrap mt-3 overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full min-w-[560px] text-[12px]">
            <thead className="bg-paper text-left text-[11px] text-muted">
              <tr><th className="p-2">What</th><th className="p-2">Type</th><th className="p-2">Deleted</th><th className="p-2 text-right">Actions</th></tr>
            </thead>
            <tbody>
              {(items ?? []).map((item) => {
                const extra = Object.entries(item.counts).filter(([, value]) => value > 0).map(([key, value]) => `${value} ${key.replace(/_/g, " ")}`).join(", ");
                return (
                  <tr key={item.id} className="border-t border-line align-top">
                    <td className="p-2"><span className="font-medium">{item.label}</span>{extra ? <span className="block text-[11px] text-muted">with {extra}</span> : null}</td>
                    <td className="p-2">{KIND_LABEL[item.kind] ?? item.kind}</td>
                    <td className="p-2">{new Date(item.deletedAt).toLocaleString("en-US", { timeZone: companyTz(), month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} {zoneLabel(companyTz())}{item.deletedBy ? <span className="block text-[11px] text-muted">by {item.deletedBy}</span> : null}</td>
                    <td className="p-2 text-right">
                      <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" size="sm" onClick={() => void restore(item)}>Restore</Button>
                        {role === "owner" ? <Button type="button" size="sm" variant="outline" className="border-attention text-attention" onClick={() => setConfirmPurge(item)}>Delete forever</Button> : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {items && items.length === 0 ? <tr><td className="p-3 text-muted" colSpan={4}>Nothing deleted. Deleted customers, estimates, jobs, invoices and more show up here so they can be restored.</td></tr> : null}
              {!items && !error ? <tr><td className="p-3 text-muted" colSpan={4}>Loading…</td></tr> : null}
            </tbody>
          </table>
        </div>
      </div>
      {confirmPurge ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-lg bg-white p-4">
            <h2 className="text-lg font-medium">Delete forever?</h2>
            <p className="mt-1 text-[12px]">{confirmPurge.label} can't be restored after this.</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setConfirmPurge(null)}>Cancel</Button>
              <Button type="button" variant="danger" onClick={() => void purge(confirmPurge)}>Delete forever</Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
