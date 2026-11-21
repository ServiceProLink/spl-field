"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { API_URL } from "@/lib/api";
import { money } from "@/lib/palette";
import { PayBox, PaymentBadge, type PublicPaymentOptions } from "@/components/demo-pay-form";

type PublicOption = { id: string; name: string; description: string | null; subtotal: number };
type PublicEstimate = {
  number: string;
  status: string;
  options: PublicOption[];
  approval?: { signerName: string } | null;
  deposit?: { amount: number; paid: number; balance: number; status: string };
};
type Company = { name: string; phone: string | null };

export default function PublicEstimatePage() {
  const params = useParams<{ token: string }>();
  const [estimate, setEstimate] = useState<PublicEstimate | null>(null);
  const [optionId, setOptionId] = useState("");
  const [name, setName] = useState("");
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const [company, setCompany] = useState<Company | null>(null);
  const [frameKey, setFrameKey] = useState(0);
  const [payOptions, setPayOptions] = useState<PublicPaymentOptions | null>(null);
  const [linkState, setLinkState] = useState<"loading" | "ok" | "missing" | "offline">("loading");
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
  const approved = estimate?.status === "customer_approved" || Boolean(estimate?.approval) || done.startsWith("Approved");
  return (
    <div className="mx-auto max-w-3xl p-4">
      <iframe key={frameKey} title="Customer estimate" className="min-h-[720px] w-full rounded-lg border border-line bg-white" src={`${API_URL}/public/estimates/${params.token}/page`} />
      {approved ? (
        <div className="mt-4 space-y-3">
          <p className="rounded-lg border border-line bg-white p-4 text-sm">This estimate has been approved{estimate?.approval?.signerName ? ` by ${estimate.approval.signerName}` : ""}.</p>
          {estimate?.deposit && estimate.deposit.amount > 0 ? (
            estimate.deposit.balance > 0 ? (
              <div>
                <p className="mb-2 text-[12px]">{company?.name ?? "The company"} asks for a {money(estimate.deposit.amount)} deposit to hold your spot. You can pay it now, or later from this same link. <PaymentBadge status={estimate.deposit.status} /></p>
                <PayBox
                  basePath={`/public/estimates/${params.token}/deposit`}
                  amount={estimate.deposit.balance}
                  allowPartial={false}
                  options={payOptions ?? { mode: "off", demo: false, enabled: false, acceptCard: true, acceptAch: true }}
                  label={`Pay deposit for ${estimate.number}`}
                  onPaid={(data) => {
                    const next = (data as { estimate?: PublicEstimate }).estimate;
                    if (next) { setEstimate(next); setFrameKey((value) => value + 1); }
                  }}
                />
              </div>
            ) : (
              <p className="rounded-lg border border-[#b7dfb9] bg-[#e8f5e9] p-4 text-sm text-[#1b5e20]">Deposit of {money(estimate.deposit.paid)} received. Thank you! <PaymentBadge status="paid" /></p>
            )
          ) : null}
        </div>
      ) : (
        <form
          className="mt-4 rounded-lg border border-line bg-white p-4"
          onSubmit={(event) => {
            event.preventDefault();
            setError("");
            const chosen = optionId || estimate?.options[0]?.id || "";
            void fetch(`${API_URL}/public/estimates/${params.token}/approve`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ optionId: chosen, signerName: name }),
            }).then(async (response) => {
              if (!response.ok) { setError("Choose an option and type your name."); return; }
              setDone("Approved. Nothing was emailed or texted.");
              setFrameKey((value) => value + 1);
              const data = (await response.json()) as { estimate?: PublicEstimate };
              if (data.estimate) setEstimate(data.estimate);
            });
          }}
        >
          <h2 className="text-sm font-medium">Approve online</h2>
          <p className="mt-1 text-[12px] text-muted">Review the estimate above, choose an option, and type your name to approve. A terms and conditions link is included in the estimate.</p>
          <fieldset className="mt-3 space-y-2">
            <legend className="text-[12px] font-medium">Option</legend>
            {(estimate?.options ?? []).map((option) => (
              <label key={option.id} className="flex items-start gap-2 rounded border border-line px-3 py-2 text-[12px]">
                <input className="mt-0.5" type="radio" name="option" checked={optionId === option.id} onChange={() => setOptionId(option.id)} />
                <span>
                  <span className="font-medium">{option.name}</span>
                  {option.description ? <span className="block text-muted">{option.description}</span> : null}
                  <span className="block">{money(option.subtotal)}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <label className="mt-3 block text-[12px]">Type your name <input className="mt-1 h-8 w-full rounded-full border border-line px-3" value={name} onChange={(event) => setName(event.target.value)} required /></label>
          {estimate?.deposit && estimate.deposit.amount > 0 ? <p className="mt-3 text-[12px]">A {money(estimate.deposit.amount)} deposit is requested after you approve. You can pay it right away or later.</p> : null}
          <button className="mt-3 rounded-full bg-accent px-4 py-2 text-[12px] font-semibold text-white" type="submit">Approve</button>
          {error ? <p className="mt-2 text-xs text-attention">{error}</p> : null}
          {done ? <p className="mt-2 text-xs">{done}</p> : null}
        </form>
      )}
    </div>
  );
}
