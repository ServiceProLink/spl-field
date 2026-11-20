"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { API_URL } from "@/lib/api";
import { money } from "@/lib/palette";

type PublicOption = { id: string; name: string; description: string | null; subtotal: number };
type PublicEstimate = {
  number: string;
  status: string;
  options: PublicOption[];
  approval?: { signerName: string } | null;
};

export default function PublicEstimatePage() {
  const params = useParams<{ token: string }>();
  const [estimate, setEstimate] = useState<PublicEstimate | null>(null);
  const [optionId, setOptionId] = useState("");
  const [name, setName] = useState("");
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    fetch(`${API_URL}/public/estimates/${params.token}`)
      .then((response) => response.json())
      .then((data: { estimate: PublicEstimate }) => {
        setEstimate(data.estimate);
        setOptionId((current) => current || data.estimate.options[0]?.id || "");
      })
      .catch(() => undefined);
  }, [params.token]);
  const approved = estimate?.status === "customer_approved" || Boolean(estimate?.approval) || done.startsWith("Approved");
  return (
    <div className="mx-auto max-w-3xl p-4">
      <iframe title="Customer estimate" className="min-h-[720px] w-full rounded-lg border border-line bg-white" src={`${API_URL}/public/estimates/${params.token}/page`} />
      {approved ? (
        <p className="mt-4 rounded-lg border border-line bg-white p-4 text-sm">This estimate has been approved{estimate?.approval?.signerName ? ` by ${estimate.approval.signerName}` : ""}.</p>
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
          <button className="mt-3 rounded-full bg-accent px-4 py-2 text-[12px] font-semibold text-white" type="submit">Approve</button>
          {error ? <p className="mt-2 text-xs text-attention">{error}</p> : null}
          {done ? <p className="mt-2 text-xs">{done}</p> : null}
        </form>
      )}
    </div>
  );
}
