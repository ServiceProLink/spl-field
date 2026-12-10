"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { money } from "@/lib/palette";

type Data = {
  financials: { revenue: number; revenueSource: string; materials: number; labor: number; otherCosts: number; totalCost: number; profit: number; margin: number | null } | null;
  costs: { id: string; kind: string; description: string; qty: number; unitCost: number; amount: number }[];
  expenses: { id: string; vendor: string; category: string; amount: number; spentOn: string }[];
  timeClock?: { lines: { userId: string; userName: string; hours: number; rate: number | null; amount: number }[]; hours: number; amount: number; unapprovedEntries: number };
};

/** Owner/admin only. Renders nothing for anyone without the "see margins" permission (the API returns 403). */
export function JobProfitPanel({ jobId }: { jobId: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [allowed, setAllowed] = useState(true);
  const [form, setForm] = useState({ kind: "materials", description: "", qty: "1", unitCost: "" });
  const [message, setMessage] = useState("");

  const load = useCallback(() => {
    // Check cost/profit access first so people without it don't make a request the API refuses (403) (QA R20).
    api<{ features?: { finance?: boolean } }>("/auth/me")
      .then((me) => {
        if (me.features?.finance === false) {
          setAllowed(false);
          return;
        }
        return api<Data>(`/jobs/${jobId}/profit`).then(setData).catch(() => setAllowed(false));
      })
      .catch(() => setAllowed(false));
  }, [jobId]);
  useEffect(() => {
    load();
  }, [load]);

  async function post(path: string, body: Record<string, unknown> = {}) {
    setMessage("");
    try {
      setData(await api<Data>(path, { method: "POST", body: JSON.stringify(body) }));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Didn't save.");
    }
  }

  if (!allowed || !data) return null;
  const fin = data.financials;
  return (
    <section className="rounded-lg border border-line bg-white p-3 text-xs">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Job profit</h2>
        <span className="rounded-full bg-tint px-2 py-0.5 text-[10px] font-semibold text-accent">Owner only · never on customer pages</span>
      </div>
      {fin ? (
        <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-6">
          {[["Revenue", money(fin.revenue)], ["Materials", money(fin.materials)], ["Labor", money(fin.labor)], ["Other", money(fin.otherCosts)], ["Profit", money(fin.profit)], ["Margin", fin.margin === null ? "–" : `${fin.margin}%`]].map(([label, value]) => (
            <div key={label} className="rounded border border-line px-2 py-1"><p className="text-[10px] text-muted">{label}</p><p className={`font-semibold ${label === "Profit" && fin.profit < 0 ? "text-attention" : ""}`}>{value}</p></div>
          ))}
        </div>
      ) : null}
      {fin ? <p className="mt-1 text-[10px] text-muted">Revenue from the {fin.revenueSource}. Labor = approved time clock hours + labor lines + subcontractor expenses. Job-linked expenses: materials count as materials, the rest as other.</p> : null}
      {data.timeClock ? (
        <div className="mt-2 rounded border border-line bg-paper p-2">
          <div className="flex items-center justify-between">
            <p className="font-medium">Time clock labor <span className="font-normal text-muted">· approved hours × each person's rate</span></p>
            <a className="text-[11px]" href="/timesheets">Timesheets ›</a>
          </div>
          {data.timeClock.lines.length ? (
            <ul className="mt-1 divide-y divide-line">
              {data.timeClock.lines.map((line) => (
                <li key={line.userId} className="flex justify-between py-1"><span>{line.userName} <span className="text-muted">· {line.hours.toFixed(2)} h × {line.rate == null ? "no rate" : money(line.rate)}</span></span><span>{money(line.amount)}</span></li>
              ))}
              <li className="flex justify-between py-1 font-semibold"><span>{data.timeClock.hours.toFixed(2)} h</span><span>{money(data.timeClock.amount)}</span></li>
            </ul>
          ) : <p className="mt-1 text-muted">No approved hours on this job yet.</p>}
          {data.timeClock.unapprovedEntries ? <p className="mt-1 text-[11px] text-amber-800">{data.timeClock.unapprovedEntries} time {data.timeClock.unapprovedEntries === 1 ? "entry is" : "entries are"} waiting for approval and not counted yet.</p> : null}
        </div>
      ) : null}
      <ul className="mt-2 divide-y divide-line">
        {data.costs.map((cost) => (
          <li key={cost.id} className="flex items-center justify-between py-1">
            <span><span className="rounded bg-search px-1 text-[10px] uppercase">{cost.kind}</span> {cost.description} <span className="text-muted">· {cost.qty} × {money(cost.unitCost)}</span></span>
            <span className="flex items-center gap-2">{money(cost.amount)}<button type="button" className="text-[10px] text-attention" onClick={() => { if (window.confirm(`Remove the cost "${cost.description}" from this job?`)) void api<Data>(`/jobs/${jobId}/costs/${cost.id}`, { method: "DELETE" }).then(setData); }}>Remove</button></span>
          </li>
        ))}
        {data.expenses.map((expense) => (
          <li key={expense.id} className="flex items-center justify-between py-1">
            <span><span className="rounded bg-search px-1 text-[10px] uppercase">expense</span> {expense.vendor} <span className="text-muted">· {expense.category}</span></span>
            <span>{money(expense.amount)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-2 grid gap-2 sm:grid-cols-[110px_1fr_60px_90px_auto]">
        <select className="h-8 rounded border border-line px-2" value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value })} aria-label="Cost type"><option value="materials">Materials</option><option value="labor">Labor</option></select>
        <input className="h-8 rounded border border-line px-2" placeholder={form.kind === "labor" ? "Crew hours" : "Material"} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
        <input className="h-8 rounded border border-line px-2" placeholder="Qty" value={form.qty} onChange={(event) => setForm({ ...form, qty: event.target.value })} aria-label="Quantity" />
        <input className="h-8 rounded border border-line px-2" placeholder="Unit cost" value={form.unitCost} onChange={(event) => setForm({ ...form, unitCost: event.target.value })} aria-label="Unit cost" />
        <Button type="button" size="sm" onClick={() => void post(`/jobs/${jobId}/costs`, { ...form, qty: Number(form.qty), unitCost: Number(form.unitCost) }).then(() => setForm({ ...form, description: "", unitCost: "" }))}>Add cost</Button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => void post(`/jobs/${jobId}/costs/from-estimate`)}>Pull material cost from estimate</Button>
      </div>
      {message ? <p className="mt-1 text-[11px] text-attention">{message}</p> : null}
    </section>
  );
}
