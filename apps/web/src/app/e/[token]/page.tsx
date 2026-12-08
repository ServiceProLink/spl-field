"use client";

import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { API_URL } from "@/lib/api";
import { money } from "@/lib/palette";
import { PayBox, PaymentBadge, type PublicPaymentOptions } from "@/components/demo-pay-form";

type OptionTotals = { subtotal: number; discount: number; tax: number; total: number; deposit: number; depositPercent: number | null };
type PublicOption = { id: string; name: string; description: string | null; subtotal: number; totals?: OptionTotals };
type PublicEstimate = {
  number: string;
  customerCanApprove?: string;
  status: string;
  taxRate?: number;
  discountAmount?: number;
  options: PublicOption[];
  approval?: { signerName: string } | null;
  decline?: { signerName: string | null; reason: string | null } | null;
  terms?: { version: number; body: string; savedAt: string };
  photos?: { id: string; caption: string | null }[];
  deposit?: { amount: number; paid: number; balance: number; status: string };
};
type Company = { name: string; phone: string | null; slug?: string };

/** The server sends each option's total (discount and tax applied, same as the estimate document). */
function optionTotal(estimate: PublicEstimate, option: PublicOption): number {
  if (option.totals) return option.totals.total;
  const discount = Math.min(Math.max(Number(estimate.discountAmount) || 0, 0), option.subtotal);
  const taxed = (option.subtotal - discount) * (1 + (Number(estimate.taxRate) || 0) / 100);
  return Math.round(taxed * 100) / 100;
}

function telHref(phone: string | null | undefined): string {
  return `tel:${(phone ?? "").replace(/[^\d+]/g, "")}`;
}

export default function PublicEstimatePage() {
  const params = useParams<{ token: string }>();
  const [estimate, setEstimate] = useState<PublicEstimate | null>(null);
  const [optionId, setOptionId] = useState("");
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [company, setCompany] = useState<Company | null>(null);
  const [frameKey, setFrameKey] = useState(0);
  const [frameHeight, setFrameHeight] = useState(900);
  const [payOptions, setPayOptions] = useState<PublicPaymentOptions | null>(null);
  const [linkState, setLinkState] = useState<"loading" | "ok" | "missing" | "offline">("loading");
  const approveRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    fetch(`${API_URL}/public/estimates/${params.token}`)
      .then(async (response) => {
        if (response.status === 404 || response.status === 400) { setLinkState("missing"); return; }
        const data = (await response.json().catch(() => null)) as { estimate?: PublicEstimate; company?: Company; payments?: PublicPaymentOptions } | null;
        if (!response.ok || !data?.estimate) { setLinkState("offline"); return; }
        const found = { ...data.estimate, options: data.estimate.options ?? [] };
        setEstimate(found);
        setCompany(data.company ?? null);
        setPayOptions(data.payments ?? null);
        setOptionId((current) => current || found.options[0]?.id || "");
        setLinkState("ok");
      })
      .catch(() => setLinkState("offline"));
  }, [params.token]);

  // The embedded estimate document reports its height so the page scrolls as one (no box-in-a-box scrolling on phones).
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const data = event.data as { type?: string; height?: number } | null;
      if (data?.type === "spl-estimate-height" && typeof data.height === "number" && data.height > 200) setFrameHeight((current) => (Math.abs(current - data.height!) > 1 ? Math.min(Math.ceil(data.height!), 20000) : current));
    }
    window.addEventListener("message", onMessage);
    // The iframe can finish loading before this page hydrates; ask it for its height again.
    for (const frame of Array.from(document.querySelectorAll("iframe"))) frame.contentWindow?.postMessage({ type: "spl-estimate-ping" }, "*");
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Opened from the "pay your deposit" link: once the estimate is approved, bring the deposit box into view.
  const approvedNow = estimate?.status === "customer_approved" || estimate?.status === "pro_approved" || Boolean(estimate?.approval);
  useEffect(() => {
    if (approvedNow && new URLSearchParams(window.location.search).get("pay") === "deposit") document.getElementById("deposit-box")?.scrollIntoView({ block: "center" });
  }, [approvedNow, estimate?.deposit?.balance]);

  if (linkState === "missing" || linkState === "offline") {
    return (
      <div className="mx-auto max-w-3xl p-4">
        <div className="rounded-lg border border-line bg-white p-6 text-sm">
          <h1 className="text-base font-medium">{linkState === "missing" ? "This estimate link isn't valid" : "We couldn't load this estimate"}</h1>
          <p className="mt-2 text-muted">{linkState === "missing" ? "The link may be mistyped, or the estimate was replaced or removed. Please contact the company that sent it for a new link." : "Please check your connection and refresh the page in a moment."}</p>
        </div>
      </div>
    );
  }
  const declined = estimate?.status === "declined" || Boolean(estimate?.decline);
  // Opened from the "pay your deposit" link in the estimate text or email: approving comes first, then the deposit box.
  const wantsDeposit = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("pay") === "deposit";
  const approved = !declined && (estimate?.status === "customer_approved" || estimate?.status === "pro_approved" || Boolean(estimate?.approval));
  const open = Boolean(estimate) && !declined && !approved;
  const termsName = company?.name ?? "the company";
  const termsHref = company?.slug && estimate?.terms ? `/terms/${company.slug}/v/${estimate.terms.version}` : null;
  const options = estimate?.options ?? [];
  // Gap 21: the office can let the customer approve several options (e.g. garage + patio).
  const multiple = estimate?.customerCanApprove === "multiple" && options.length > 1;
  const pickedOptions = options.filter((option) => pickedIds.includes(option.id));
  const chosen = options.find((option) => option.id === optionId) ?? options[0];
  const chosenTotal = estimate && multiple ? pickedOptions.reduce((sum, option) => sum + optionTotal(estimate, option), 0) : estimate && chosen ? optionTotal(estimate, chosen) : 0;
  // Percent deposits follow the chosen option (e.g. 50% of the option total after the discount).
  const depositPercent = chosen?.totals?.depositPercent ?? null;
  const chosenDeposit = multiple && depositPercent !== null ? pickedOptions.reduce((sum, option) => sum + (option.totals?.deposit ?? 0), 0) : depositPercent !== null && chosen?.totals ? chosen.totals.deposit : estimate?.deposit?.amount ?? 0;
  const depositNote = depositPercent !== null ? ` (${depositPercent}%)` : "";

  return (
    <div className={`mx-auto max-w-[860px] px-0 pt-0 sm:px-4 sm:pt-4 ${open ? "pb-28 sm:pb-8" : "pb-8"}`}>
      <div className="overflow-hidden bg-white sm:rounded-2xl sm:border sm:border-line sm:shadow-[0_8px_30px_rgba(13,43,78,0.06)]">
        <iframe
          key={frameKey}
          title="Your estimate"
          className="block w-full border-0 bg-white"
          style={{ height: frameHeight }}
          scrolling="no"
          onLoad={(event) => event.currentTarget.contentWindow?.postMessage({ type: "spl-estimate-ping" }, "*")}
          src={`${API_URL}/public/estimates/${params.token}/page?embed=1`}
        />
      </div>

      {estimate?.photos?.length ? (
        <div className="mt-3 px-3 sm:px-0" data-testid="estimate-photos">
          <p className="text-sm font-semibold">Photos of your project</p>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {estimate.photos.map((photo) => (
              <a key={photo.id} href={`${API_URL}/public/estimates/${params.token}/photos/${photo.id}`} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="aspect-[4/3] w-full rounded-lg border border-line object-cover" src={`${API_URL}/public/estimates/${params.token}/photos/${photo.id}`} alt={photo.caption || "Project photo"} />
                {photo.caption ? <span className="mt-0.5 block text-[11px] text-muted">{photo.caption}</span> : null}
              </a>
            ))}
          </div>
        </div>
      ) : null}

      <div className="px-3 sm:px-0">
        {declined ? (
          <div className="mt-4 space-y-2" data-testid="declined-note">
            <p className="rounded-xl border border-line bg-white p-4 text-sm">You declined this estimate{estimate?.decline?.reason ? `. Your reason: “${estimate.decline.reason}”` : ""}. {termsName} has been told. If you change your mind, please contact {termsName}{company?.phone ? ` at ${company.phone}` : ""}.</p>
          </div>
        ) : approved ? (
          <div className="mt-4 space-y-3">
            <div className="rounded-xl border border-[#b7dfb9] bg-[#e8f5e9] p-5 text-[#1b5e20]">
              <p className="text-base font-semibold">This estimate has been approved.</p>
              <p className="mt-1 text-sm">Thank you! {termsName} will contact you to schedule your install.</p>
            </div>
            {estimate?.deposit && estimate.deposit.amount > 0 ? (
              estimate.deposit.balance > 0 ? (
                <div id="deposit-box" data-testid="deposit-box" className={`rounded-xl border bg-white p-4 ${wantsDeposit ? "border-accent ring-2 ring-accent/30" : "border-line"}`}>
                  <p className="mb-2 text-sm">{company?.name ?? "The company"} asks for a {money(estimate.deposit.amount)} deposit to hold your spot. You can pay it now, or later from this same link. <PaymentBadge status={estimate.deposit.status} /></p>
                  <PayBox
                    basePath={`/public/estimates/${params.token}/deposit`}
                    amount={estimate.deposit.balance}
                    allowPartial={false}
                    options={payOptions ?? { mode: "off", demo: false, enabled: false, acceptCard: true, acceptAch: true }}
                    label={`Pay deposit for ${estimate.number}`}
                    contactPhone={company?.phone ?? null}
                    onPaid={(data) => {
                      const next = (data as { estimate?: PublicEstimate }).estimate;
                      if (next) { setEstimate(next); setFrameKey((value) => value + 1); }
                    }}
                  />
                </div>
              ) : (
                <p className="rounded-xl border border-[#b7dfb9] bg-[#e8f5e9] p-4 text-sm text-[#1b5e20]">Deposit of {money(estimate.deposit.paid)} received. Thank you! <PaymentBadge status="paid" /></p>
              )
            ) : null}
          </div>
        ) : estimate ? (
          <form
            id="approve"
            ref={approveRef}
            className="mt-4 rounded-2xl border border-line bg-white p-5 shadow-[0_8px_30px_rgba(13,43,78,0.06)] sm:p-6"
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              setError("");
              setBusy(true);
              const picked = optionId || options[0]?.id || "";
              if (multiple && !pickedIds.length) { setBusy(false); setError("Tick at least one option, then tap Approve estimate."); return; }
              void fetch(`${API_URL}/public/estimates/${params.token}/approve`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(multiple ? { optionId: pickedIds[0], optionIds: pickedIds } : { optionId: picked }),
              })
                .then(async (response) => {
                  if (!response.ok) { setError(response.status === 409 ? "This estimate was already decided. Refresh the page." : "Choose an option and tap Approve estimate."); return; }
                  const data = (await response.json()) as { estimate?: PublicEstimate };
                  if (data.estimate) setEstimate(data.estimate);
                  setFrameKey((value) => value + 1);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                })
                .finally(() => setBusy(false));
            }}
          >
            <h2 className="text-lg font-semibold">Ready to move forward?</h2>
            <p className="mt-1 text-[13px] text-muted">{multiple ? "Tick every option you want, then approve." : options.length > 1 ? "Choose the option you want, then approve." : "Review the estimate above, then approve it here. No signature needed."}</p>
            {options.length > 1 ? (
              <fieldset className="mt-4 space-y-2">
                <legend className="sr-only">Option</legend>
                {options.map((option, index) => (
                  <label key={option.id} className={`flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 text-sm ${(multiple ? pickedIds.includes(option.id) : optionId === option.id) ? "border-accent bg-tint/40" : "border-line"}`}>
                    {multiple ? (
                      <input className="mt-1 accent-[#0e1c33]" type="checkbox" name="option" checked={pickedIds.includes(option.id)} onChange={(event) => setPickedIds((ids) => (event.target.checked ? [...ids, option.id] : ids.filter((value) => value !== option.id)))} data-testid={`approve-pick-${index + 1}`} />
                    ) : (
                      <input className="mt-1 accent-[#0e1c33]" type="radio" name="option" checked={optionId === option.id} onChange={() => setOptionId(option.id)} />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block text-[11px] font-semibold uppercase tracking-wide text-accent">Option {index + 1}</span>
                      <span className="block font-semibold">{option.name}</span>
                      {option.description ? <span className="block text-[12.5px] text-muted">{option.description}</span> : null}
                    </span>
                    <span className="whitespace-nowrap font-semibold tabular-nums">{money(optionTotal(estimate, option))}</span>
                  </label>
                ))}
              </fieldset>
            ) : null}
            <div className="mt-4 flex items-baseline justify-between border-t border-line pt-4">
              <span className="text-sm text-muted">Total{options.length > 1 ? " for your choice" : ""}</span>
              <span className="text-2xl font-extrabold tabular-nums">{money(chosenTotal)}</span>
            </div>
            {chosenDeposit > 0 ? <p className="mt-1 text-right text-[13px] text-muted" data-testid="approve-deposit">Deposit due at approval{depositNote}: <strong className="text-ink">{money(chosenDeposit)}</strong>. You can pay it right away or later.</p> : null}
            {wantsDeposit && chosenDeposit > 0 ? <p className="mt-1 text-right text-[13px] text-accent" data-testid="deposit-link-note">Approve the estimate, then you can pay your deposit right here.</p> : null}
            <button
              className="mt-4 w-full rounded-full bg-accent px-6 py-3.5 text-base font-bold text-white shadow-[0_6px_18px_rgba(0,87,255,0.28)] hover:bg-accent-deep disabled:opacity-60"
              type="submit"
              disabled={busy}
              data-testid="approve-button"
            >
              {busy ? "Approving…" : "Approve estimate"}
            </button>
            <p className="mt-2 text-center text-[12.5px] text-muted" data-testid="approve-fine-print">
              By clicking Approve, you agree to the {termsName}{" "}
              {termsHref ? (
                <a className="font-semibold text-accent underline" href={termsHref} target="_blank" rel="noreferrer" data-testid="terms-link">Terms and Conditions</a>
              ) : (
                <span>Terms and Conditions</span>
              )}
              .
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-line pt-3 text-[13px]">
              {company?.phone ? <a className="font-semibold text-ink" href={telHref(company.phone)}>Questions? Call {company.phone}</a> : null}
              <button className="text-muted underline" type="button" data-testid="decline-button" onClick={() => { setDeclining((value) => !value); setError(""); }}>Decline</button>
            </div>
            {declining ? (
              <div className="mt-3 rounded-xl border border-line p-3 text-[13px]" data-testid="decline-form">
                <label className="block">Reason for declining (optional)
                  <textarea className="mt-1 min-h-16 w-full rounded-md border border-line p-2 text-sm" maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} data-testid="decline-reason" />
                </label>
                <button
                  className="mt-2 rounded-full bg-[#b3261e] px-4 py-2 text-[13px] font-semibold text-white"
                  type="button"
                  data-testid="decline-confirm"
                  onClick={() => {
                    setError("");
                    void fetch(`${API_URL}/public/estimates/${params.token}/decline`, {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ reason }),
                    }).then(async (response) => {
                      if (!response.ok) { setError(response.status === 409 ? "This estimate was already approved, so it can't be declined here. Please contact the company." : "We couldn't record that. Please try again."); return; }
                      const data = (await response.json()) as { estimate?: PublicEstimate };
                      if (data.estimate) setEstimate(data.estimate);
                      setFrameKey((value) => value + 1);
                    });
                  }}
                >Confirm decline</button>
                <p className="mt-2 text-[12px] text-muted">Nothing is charged. {termsName} is told you declined.</p>
              </div>
            ) : null}
            {error ? <p className="mt-2 text-sm text-attention" role="alert" data-testid="approve-error">{error}</p> : null}
          </form>
        ) : (
          <p className="mt-4 text-sm text-muted">Loading your estimate…</p>
        )}
      </div>

      {open ? (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white/95 px-4 py-3 backdrop-blur sm:hidden" data-testid="sticky-approve">
          <div className="mx-auto flex max-w-[860px] items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-[11px] uppercase tracking-wide text-muted">{estimate?.number}</div>
              <div className="text-lg font-extrabold tabular-nums">{money(chosenTotal)}</div>
              {chosenDeposit > 0 ? <div className="text-[11px] text-muted" data-testid="sticky-deposit">Deposit{depositNote} {money(chosenDeposit)}</div> : null}
            </div>
            <button
              type="button"
              className="rounded-full bg-accent px-5 py-3 text-[15px] font-bold text-white"
              onClick={() => approveRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
            >
              Approve estimate
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
