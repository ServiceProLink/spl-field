"use client";

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { ApiError, api } from "@/lib/api";

type Knowledge = { staff: string; pricing: string; customer: string; updatedAt: string | null; maxChars: number };

/** AI knowledge (Dec 10 2026). What Ask SPL, text suggestions, lead replies and the AI rep know about this one business. Owner only. */
export default function AiKnowledgePage() {
  const [k, setK] = useState<Knowledge | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api<Knowledge>("/settings/ai-knowledge")
      .then(setK)
      .catch((err) => setError(err instanceof ApiError ? err.message : "AI knowledge didn't load."));
  }, []);
  async function save() {
    if (!k) return;
    setError("");
    setMessage("");
    setSaving(true);
    try {
      const d = await api<Knowledge>("/settings/ai-knowledge", { method: "PUT", body: JSON.stringify({ staff: k.staff, pricing: k.pricing, customer: k.customer }) });
      setK(d);
      setMessage("Saved. The AI will use this on its next answer.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save.");
    } finally {
      setSaving(false);
    }
  }
  const box = (label: string, hint: string, field: "staff" | "pricing" | "customer", testId: string) =>
    k ? (
      <label className="block text-sm font-semibold">
        {label}
        <span className="mb-1 block text-xs font-normal text-muted">{hint}</span>
        <textarea className="mt-1 h-72 w-full rounded-lg border border-line px-3 py-2 font-mono text-xs font-normal" value={k[field]} maxLength={k.maxChars} onChange={(e) => setK({ ...k, [field]: e.target.value })} data-testid={testId} />
        <span className="text-xs font-normal text-muted">{k[field].length.toLocaleString()} of {k.maxChars.toLocaleString()} characters</span>
      </label>
    ) : null;
  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-bold">AI knowledge</h1>
        <p className="mb-3 text-sm text-muted">What the AI knows about your business. Ask SPL uses all of it. Text suggestions, lead reply drafts and the AI rep follow your customer guide. Only your company ever sees or uses this. How the app and ServiceProLink billing work is already built in. Your live price book is added automatically for people who can see prices, never with unit cost.</p>
        {message ? <p className="mb-2 rounded-lg bg-tint px-3 py-2 text-sm" role="status">{message}</p> : null}
        {error ? <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p> : null}
        {k ? (
          <section className="grid gap-5 rounded-xl border border-line bg-white p-4">
            {box("Business knowledge", "Services, products and data sheets, how jobs run, warranty, terms, team, common questions. No prices. Shown to everyone on your team who asks.", "staff", "ai-knowledge-staff")}
            {box("Pricing notes", "Extra internal price information. Only given to people who can see prices.", "pricing", "ai-knowledge-pricing")}
            {box("Customer guide", "Rules for anything written to your customers: tone, what never to promise, whether prices may be quoted, your review link, who follows up.", "customer", "ai-knowledge-customer")}
            <div className="flex items-center gap-3">
              <button type="button" disabled={saving} className="rounded-lg bg-accent px-4 py-2 text-sm font-bold disabled:opacity-60" onClick={() => void save()} data-testid="ai-knowledge-save">{saving ? "Saving…" : "Save"}</button>
              {k.updatedAt ? <span className="text-xs text-muted">Last saved {new Date(k.updatedAt).toLocaleString()}</span> : null}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
