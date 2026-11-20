"use client";

import { useState } from "react";
import { API_URL } from "@/lib/api";
import { money } from "@/lib/palette";

export type PublicPaymentOptions = { mode: "demo" | "stripe" | "off"; demo: boolean; enabled: boolean; acceptCard: boolean; acceptAch: boolean };

/**
 * Customer payment box. In the public demo it is a fake card form clearly marked
 * DEMO that never touches Stripe. With real Stripe configured it redirects to
 * Stripe Checkout on the contractor's own account.
 */
export function PayBox({
  basePath,
  amount,
  allowPartial,
  options,
  label,
  onPaid,
}: {
  basePath: string;
  amount: number;
  allowPartial: boolean;
  options: PublicPaymentOptions;
  label: string;
  onPaid: (data: unknown) => void;
}) {
  const [custom, setCustom] = useState("");
  const [card, setCard] = useState("4242 4242 4242 4242");
  const [expiry, setExpiry] = useState("12 / 34");
  const [cvc, setCvc] = useState("123");
  const [name, setName] = useState("");
  const [method, setMethod] = useState<"card" | "ach">(options.acceptCard ? "card" : "ach");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  if (!options.enabled) {
    return <p className="rounded-lg border border-line bg-white p-4 text-[12px]">Online payment isn&apos;t turned on for this company yet. Please call the office to pay.</p>;
  }
  const payAmount = allowPartial && custom.trim() ? Number(custom) : amount;

  async function submit() {
    setBusy(true);
    setResult(null);
    try {
      if (!options.demo) {
        const response = await fetch(`${API_URL}${basePath}/checkout`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amount: payAmount }) });
        const data = (await response.json()) as { url?: string; error?: { message?: string } };
        if (!response.ok || !data.url) throw new Error(data.error?.message || "Couldn't start the payment.");
        window.location.href = data.url;
        return;
      }
      const response = await fetch(`${API_URL}${basePath}/demo-pay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ amount: payAmount, cardNumber: card, name, method }),
      });
      const data = (await response.json()) as { ok?: boolean; message?: string; error?: { message?: string } };
      if (response.status === 402 || data.ok === false) {
        setResult({ ok: false, text: data.message || "Declined." });
        onPaid(data);
        return;
      }
      if (!response.ok) throw new Error(data.error?.message || "Payment failed.");
      setResult({ ok: true, text: data.message || "Paid." });
      onPaid(data);
    } catch (error) {
      setResult({ ok: false, text: error instanceof Error ? error.message : "Payment failed." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="rounded-lg border border-line bg-white p-4" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{label}</h2>
        {options.demo ? <span className="rounded bg-[#fff3cd] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#7a5600]">Demo · no real money</span> : null}
      </div>
      {options.demo ? (
        <p className="mt-2 rounded border border-dashed border-[#e0b000] bg-[#fffbea] px-3 py-2 text-[11px] text-[#5c4300]">
          DEMO payment form. Nothing is charged and only test card numbers are accepted. Use <b>4242 4242 4242 4242</b> to approve or <b>4000 0000 0000 0002</b> to see a decline.
        </p>
      ) : null}
      <p className="mt-3 text-2xl font-semibold">{money(Number.isFinite(payAmount) ? payAmount : 0)}</p>
      {allowPartial ? (
        <label className="mt-2 block text-[11px] text-muted">
          Pay a different amount (optional)
          <input className="mt-1 h-8 w-40 rounded-full border border-line px-3 text-[12px] text-ink" inputMode="decimal" placeholder={amount.toFixed(2)} value={custom} onChange={(event) => setCustom(event.target.value)} />
        </label>
      ) : null}
      {options.acceptCard && options.acceptAch ? (
        <div className="mt-3 flex gap-2 text-[11px]">
          {(["card", "ach"] as const).map((item) => (
            <button key={item} type="button" className={`rounded-full border px-3 py-1 ${method === item ? "border-accent bg-tint font-semibold text-accent" : "border-line"}`} onClick={() => setMethod(item)}>
              {item === "card" ? "Card" : "Bank transfer (ACH)"}
            </button>
          ))}
        </div>
      ) : null}
      {options.demo && method === "card" ? (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <label className="col-span-2 text-[11px] text-muted">Card number (DEMO)<input className="mt-1 h-9 w-full rounded border border-line px-2 text-[13px] text-ink" value={card} onChange={(event) => setCard(event.target.value)} inputMode="numeric" autoComplete="off" /></label>
          <label className="text-[11px] text-muted">Expiry<input className="mt-1 h-9 w-full rounded border border-line px-2 text-[13px] text-ink" value={expiry} onChange={(event) => setExpiry(event.target.value)} autoComplete="off" /></label>
          <label className="text-[11px] text-muted">CVC<input className="mt-1 h-9 w-full rounded border border-line px-2 text-[13px] text-ink" value={cvc} onChange={(event) => setCvc(event.target.value)} autoComplete="off" /></label>
        </div>
      ) : null}
      {options.demo && method === "ach" ? <p className="mt-3 text-[11px] text-muted">DEMO bank transfer. In the live app the customer links a bank through Stripe; here it just approves.</p> : null}
      {options.demo ? (
        <label className="mt-2 block text-[11px] text-muted">Name on payment<input className="mt-1 h-9 w-full rounded border border-line px-2 text-[13px] text-ink" value={name} onChange={(event) => setName(event.target.value)} /></label>
      ) : (
        <p className="mt-2 text-[11px] text-muted">You&apos;ll finish on a secure Stripe page. Money goes straight to the company.</p>
      )}
      <button className="mt-3 w-full rounded-full bg-accent px-4 py-2.5 text-[13px] font-semibold text-white disabled:opacity-50" type="submit" disabled={busy}>
        {busy ? "Processing…" : `${options.demo ? "Pay (DEMO) " : "Pay "}${money(Number.isFinite(payAmount) ? payAmount : 0)}`}
      </button>
      {result ? <p className={`mt-2 rounded px-3 py-2 text-[12px] ${result.ok ? "bg-[#e8f5e9] text-[#1b5e20]" : "bg-[#fdecea] text-attention"}`}>{result.text}</p> : null}
    </form>
  );
}

export function PaymentBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    paid: "bg-[#e8f5e9] text-[#1b5e20]",
    partial: "bg-[#fff3cd] text-[#7a5600]",
    unpaid: "bg-[#fdecea] text-attention",
    none: "bg-tint text-muted",
  };
  const text: Record<string, string> = { paid: "Paid", partial: "Partially paid", unpaid: "Unpaid", none: "No deposit" };
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${styles[status] ?? styles.none}`}>{text[status] ?? status}</span>;
}
