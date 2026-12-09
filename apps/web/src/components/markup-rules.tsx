"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";

type Rule = { upTo: number | null; percent: number };
type Row = { upTo: string; percent: string };

/** Material markup by cost range (HCP parity, Dec 2026). Owners/admins only; "Apply" reprices every active material from its cost. */
export function MarkupRules({ onApplied }: { onApplied: () => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ rules: Rule[] }>("/price-book/markup").then((d) => setRows(d.rules.map((r) => ({ upTo: r.upTo == null ? "" : String(r.upTo), percent: String(r.percent) })))).catch(() => undefined);
  }, []);

  async function save(apply: boolean) {
    setError("");
    setMessage("");
    try {
      const rules = rows.filter((r) => r.percent !== "").map((r) => ({ upTo: r.upTo === "" ? null : Number(r.upTo), percent: Number(r.percent) }));
      const saved = await api<{ rules: Rule[] }>("/price-book/markup", { method: "PUT", body: JSON.stringify({ rules }) });
      setRows(saved.rules.map((r) => ({ upTo: r.upTo == null ? "" : String(r.upTo), percent: String(r.percent) })));
      if (apply) {
        if (!window.confirm("Reprice every active material from its cost using these ranges? Estimates you already sent keep their prices.")) return setMessage("Ranges saved.");
        const result = await api<{ changed: number }>("/price-book/markup/apply", { method: "POST" });
        setMessage(`Ranges saved. ${result.changed} material price${result.changed === 1 ? "" : "s"} updated.`);
        onApplied();
      } else setMessage("Ranges saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save.");
    }
  }

  return (
    <div className="mt-3 rounded-lg border border-line bg-white p-3 text-[13px]" data-testid="markup-rules">
      <p className="font-semibold">Material markup by cost</p>
      <p className="text-xs text-muted">Example: cost up to $50 gets 100% markup, everything above gets 40%. Leave the last &ldquo;up to&rdquo; blank for &ldquo;and up&rdquo;.</p>
      <div className="mt-2 grid gap-1">
        {rows.map((row, index) => (
          <div key={index} className="flex items-center gap-2">
            <span className="text-xs text-muted">Cost up to $</span>
            <input aria-label="Cost up to" className="h-8 w-20 rounded border border-line px-1 text-right" inputMode="decimal" placeholder="and up" value={row.upTo} onChange={(e) => setRows(rows.map((r, i) => (i === index ? { ...r, upTo: e.target.value } : r)))} />
            <span className="text-xs text-muted">markup</span>
            <input aria-label="Markup percent" className="h-8 w-16 rounded border border-line px-1 text-right" inputMode="decimal" value={row.percent} onChange={(e) => setRows(rows.map((r, i) => (i === index ? { ...r, percent: e.target.value } : r)))} />
            <span className="text-xs">%</span>
            <button type="button" className="text-xs text-attention" onClick={() => setRows(rows.filter((_, i) => i !== index))}>Remove</button>
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => setRows([...rows, { upTo: "", percent: "" }])}>+ Add range</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => void save(false)}>Save ranges</Button>
        <Button type="button" size="sm" onClick={() => void save(true)}>Save and reprice materials</Button>
      </div>
      {message ? <p className="mt-2 text-xs" role="status">{message}</p> : null}
      {error ? <p className="mt-2 text-xs text-attention" role="alert">{error}</p> : null}
    </div>
  );
}
