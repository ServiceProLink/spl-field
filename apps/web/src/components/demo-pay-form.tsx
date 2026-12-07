"use client";

import { useState } from "react";
import { API_URL } from "@/lib/api";
import { money } from "@/lib/palette";

export type PublicPaymentOptions = {
  mode: "demo" | "stripe" | "off";
  demo: boolean;
  enabled: boolean;
  acceptCard: boolean;
  acceptAch: boolean;
  acceptCash?: boolean;
  acceptCheck?: boolean;
  fees?: { passFees: boolean; card: { percent: number; fixed: number; text: string }; ach: { percent: number; cap: number; text: string } };
};

type Method = "card" | "ach" | "cash" | "check";
const METHOD_NAME: Record<Method, string> = { card: "Credit card", ach: "ACH (bank transfer)", cash: "Cash", check: "Check" };

/** Preview only. The server figures the real fee (same gross-up): the customer's total is set so the company nets the full amount after Stripe's cut. */
export function previewFee(method: Method, amount: number, fees: PublicPaymentOptions["fees"]): number {
  if (!fees?.passFees || !(amount > 0) || (method !== "card" && method !== "ach")) return 0;
  const r2 = (value: number) => Math.round((value + 1e-9) * 100) / 100;
  const pct = (method === "card" ? fees.card.percent : fees.ach.percent) / 100;
  const fixed = method === "card" ? fees.card.fixed : 0;
  const cap = method === "ach" && fees.ach.cap > 0 ? fees.ach.cap : Infinity;
  if (pct >= 0.95) return 0;
  const cost = (total: number) => Math.min(r2(total * pct + fixed), cap);
  let fee = Math.min(Math.ceil(((amount + fixed) / (1 - pct) - amount) * 100 - 1e-6) / 100, cap);
  for (let i = 0; i < 5; i += 1) {
    const total = r2(amount + fee);
    if (r2(total - cost(total)) >= amount - 1e-9 || fee >= cap) break;
    fee = r2(fee + 0.01);
  }
  return r2(fee);
}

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
  contactPhone,
}: {
  basePath: string;
  amount: number;
  allowPartial: boolean;
  options: PublicPaymentOptions;
  label: string;
  onPaid: (data: unknown) => void;
  /** Office phone for cash/check instructions. */
  contactPhone?: string | null;
}) {
  const [custom, setCustom] = useState("");
  const [card, setCard] = useState("4242 4242 4242 4242");
  const [expiry, setExpiry] = useState("12 / 34");
  const [cvc, setCvc] = useState("123");
  const [name, setName] = useState("");
  const onlineMethods: Method[] = options.enabled ? ([options.acceptCard ? "card" : null, options.acceptAch ? "ach" : null].filter(Boolean) as Method[]) : [];
  const methods: Method[] = [...onlineMethods, ...((options.acceptCash ? ["cash"] : []) as Method[]), ...((options.acceptCheck ? ["check"] : []) as Method[])];
  const [method, setMethod] = useState<Method>(methods[0] ?? "card");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  if (!options.enabled && !methods.length) {
    return <p className="rounded-lg border border-line bg-white p-4 text-[12px]">Online payment isn&apos;t turned on for this company yet. Please call the office to pay.</p>;
  }
  const payAmount = allowPartial && custom.trim() ? Number(custom) : amount;
  const base = Number.isFinite(payAmount) ? payAmount : 0;
  const online = method === "card" || method === "ach";
  const fee = online ? previewFee(method, base, options.fees) : 0;
  const total = Math.round((base + fee) * 100) / 100;
  const rateText = method === "card" ? options.fees?.card.text : method === "ach" ? options.fees?.ach.text : "";

  async function submit() {
    if (!online) return;
    setBusy(true);
    setResult(null);
    try {
      if (!options.demo) {
        const response = await fetch(`${API_URL}${basePath}/checkout`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amount: payAmount, method }) });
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
      {allowPartial ? (
        <label className="mt-3 block text-[11px] text-muted">
          Pay a different amount (optional)
          <input className="mt-1 h-8 w-40 rounded-full border border-line px-3 text-[12px] text-ink" inputMode="decimal" placeholder={amount.toFixed(2)} value={custom} onChange={(event) => setCustom(event.target.value)} data-testid="pay-custom-amount" />
        </label>
      ) : null}
      {methods.length > 1 ? (
        <div className="mt-3 grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4" role="radiogroup" aria-label="Payment method">
          {methods.map((item) => (
            <button key={item} type="button" role="radio" aria-checked={method === item} data-testid={`pay-method-${item}`} className={`rounded-lg border px-3 py-2 text-left ${method === item ? "border-accent bg-tint font-semibold text-accent" : "border-line"}`} onClick={() => { setMethod(item); setResult(null); }}>
              {METHOD_NAME[item]}
            </button>
          ))}
        </div>
      ) : null}
      <table className="mt-3 w-full text-[13px] tabular-nums" data-testid="pay-breakdown">
        <tbody>
          <tr><td className="py-0.5 text-muted">Amount</td><td className="py-0.5 text-right" data-testid="pay-amount">{money(base)}</td></tr>
          <tr>
            <td className="py-0.5 text-muted">Processing fee{online && fee > 0 ? ` (${method === "card" ? "credit card" : "ACH"}: ${rateText})` : ""}</td>
            <td className="py-0.5 text-right" data-testid="pay-fee">{online && fee > 0 ? money(fee) : "No fee"}</td>
          </tr>
          <tr className="border-t border-line"><td className="pt-1.5 font-semibold">{online ? "Total" : "Amount due"}</td><td className="pt-1.5 text-right text-lg font-bold" data-testid="pay-total">{money(online ? total : base)}</td></tr>
        </tbody>
      </table>
      {online && options.demo && method === "card" ? (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <label className="col-span-2 text-[11px] text-muted">Card number (DEMO)<input className="mt-1 h-9 w-full rounded border border-line px-2 text-[13px] text-ink" value={card} onChange={(event) => setCard(event.target.value)} inputMode="numeric" autoComplete="off" /></label>
          <label className="text-[11px] text-muted">Expiry<input className="mt-1 h-9 w-full rounded border border-line px-2 text-[13px] text-ink" value={expiry} onChange={(event) => setExpiry(event.target.value)} autoComplete="off" /></label>
          <label className="text-[11px] text-muted">CVC<input className="mt-1 h-9 w-full rounded border border-line px-2 text-[13px] text-ink" value={cvc} onChange={(event) => setCvc(event.target.value)} autoComplete="off" /></label>
        </div>
      ) : null}
      {online && options.demo && method === "ach" ? <p className="mt-3 text-[11px] text-muted">DEMO bank transfer. In the live app the customer links a bank through Stripe; here it just approves.</p> : null}
      {online ? (
        options.demo ? (
          <label className="mt-2 block text-[11px] text-muted">Name on payment<input className="mt-1 h-9 w-full rounded border border-line px-2 text-[13px] text-ink" value={name} onChange={(event) => setName(event.target.value)} /></label>
        ) : (
          <p className="mt-2 text-[11px] text-muted">You&apos;ll finish on a secure Stripe page. Money goes straight to the company.</p>
        )
      ) : (
        <p className="mt-3 rounded-lg bg-tint px-3 py-2 text-[12px]" data-testid="pay-office-note">
          No processing fee for {method === "cash" ? "cash" : "check"}. Please pay {money(base)} to the office by {method === "cash" ? "cash" : "check"}{contactPhone ? <> (call <a className="font-semibold text-accent" href={`tel:${contactPhone.replace(/[^\d+]/g, "")}`}>{contactPhone}</a> to arrange)</> : null}. The office records it when they receive it.
        </p>
      )}
      {online ? (
        <button className="mt-3 w-full rounded-full bg-accent px-4 py-2.5 text-[13px] font-semibold text-white disabled:opacity-50" type="submit" disabled={busy} data-testid="pay-submit">
          {busy ? "Processing…" : `${options.demo ? "Pay (DEMO) " : "Pay "}${money(total)}`}
        </button>
      ) : null}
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
