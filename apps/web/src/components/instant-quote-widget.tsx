"use client";

import { useEffect, useState } from "react";
import { FLOOR_SYSTEMS, QUOTE_SPACES, type FloorSystemId, type QuoteSpace } from "@serviceprolink/shared";
import { API_URL } from "@/lib/api";
import { FinancingCallout } from "@/components/financing-callout";

type Quote = {
  quote: { squareFeet: number; tiers: { key: string; name: string; recommended: boolean; highlights: string[]; low: number; high: number; itemName: string }[]; low: number; high: number; note: string };
  financing: { enabled: boolean; url?: string | null; heading?: string; body?: string; cta?: string; disclosure?: string };
};

export function InstantQuoteWidget({ slug, embed, blendName, system: initialSystem }: { slug: string; embed?: boolean; blendName?: string; system?: FloorSystemId }) {
  const [space, setSpace] = useState<QuoteSpace>("garage");
  const [system, setSystem] = useState<FloorSystemId>(initialSystem ?? "flake");
  const [sqft, setSqft] = useState("480");
  const [tier, setTier] = useState("better");
  const [data, setData] = useState<Quote | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [form, setForm] = useState({ name: "", phone: "", email: "", address1: "" });

  useEffect(() => {
    const squareFeet = Number(sqft);
    if (!(squareFeet > 0)) return;
    const params = new URLSearchParams({ squareFeet: String(squareFeet), space, system, ...(blendName ? { blendName } : {}) });
    const load = () => fetch(`${API_URL}/public/visualizer/${slug}/quote?${params}`).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || "Quote unavailable.");
      return body as Quote;
    });
    load()
      .catch(() => load())
      .then((body) => { setData(body); setError(""); })
      .catch((err: Error) => setError(err.message === "Failed to fetch" ? "The quote didn't load. Check the connection and try again." : err.message));
  }, [slug, sqft, space, system, blendName]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    const response = await fetch(`${API_URL}/public/visualizer/${slug}/quote-leads`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...form, squareFeet: Number(sqft), space, floorSystem: system, blendName, tier }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      setError(body.error?.message || "Couldn't send the quote request.");
      return;
    }
    setDone("Thanks. Your quote request is with the contractor.");
  }

  return (
    <section className={`rounded-2xl border border-line bg-white p-4 ${embed ? "" : "shadow-sm"}`} data-testid="instant-quote-widget">
      <h2 className="font-display text-lg font-bold">Instant quote</h2>
      <p className="mt-1 text-xs text-muted">Pick the space, square feet, and floor system to see Good / Better / Best ranges.</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        <label className="grid gap-1 text-[12px] font-semibold">Space
          <select className="h-10 rounded-lg border border-line px-2" value={space} onChange={(event) => setSpace(event.target.value as QuoteSpace)}>
            {QUOTE_SPACES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-[12px] font-semibold">Sq ft
          <input className="h-10 rounded-lg border border-line px-2" inputMode="decimal" value={sqft} onChange={(event) => setSqft(event.target.value)} data-testid="quote-sqft" />
        </label>
        <label className="grid gap-1 text-[12px] font-semibold">System
          <select className="h-10 rounded-lg border border-line px-2" value={system} onChange={(event) => setSystem(event.target.value as FloorSystemId)}>
            {FLOOR_SYSTEMS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
      </div>
      {error ? <p className="mt-2 text-sm text-attention">{error}</p> : null}
      {data ? (
        <div className="mt-3 grid gap-2 md:grid-cols-3">
          {data.quote.tiers.map((item) => (
            <button key={item.key} type="button" onClick={() => setTier(item.key)} className={`rounded-xl border p-3 text-left ${tier === item.key ? "border-accent bg-tint" : "border-line"}`} data-testid={`quote-tier-${item.key}`}>
              <p className="font-semibold">{item.name}{item.recommended ? " · Recommended" : ""}</p>
              <p className="mt-1 text-lg font-bold">${item.low.toFixed(0)} – ${item.high.toFixed(0)}</p>
              <ul className="mt-1 list-disc pl-4 text-[11px] text-muted">{item.highlights.map((line) => <li key={line}>{line}</li>)}</ul>
            </button>
          ))}
        </div>
      ) : null}
      {data?.quote.note ? <p className="mt-2 text-[11px] text-muted">{data.quote.note}</p> : null}
      {data?.financing.enabled ? <FinancingCallout financing={data.financing} /> : null}
      {done ? <p className="mt-3 text-sm" data-testid="quote-thanks">{done}</p> : (
        <form className="mt-3 grid gap-2" onSubmit={(event) => void submit(event)}>
          <input className="h-10 rounded-lg border border-line px-2" placeholder="Name" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required />
          <input className="h-10 rounded-lg border border-line px-2" placeholder="Phone" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} required />
          <input className="h-10 rounded-lg border border-line px-2" placeholder="Email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} required />
          <input className="h-10 rounded-lg border border-line px-2" placeholder="Address" value={form.address1} onChange={(event) => setForm({ ...form, address1: event.target.value })} />
          <button type="submit" className="h-11 rounded-lg bg-accent text-sm font-bold text-white" data-testid="submit-instant-quote">Send this quote request</button>
        </form>
      )}
    </section>
  );
}
