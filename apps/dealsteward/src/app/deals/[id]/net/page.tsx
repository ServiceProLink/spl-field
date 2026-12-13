"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DealNav } from "@/components/Shell";
import { api, getToken } from "@/lib/api";

type Result = { sheet: { estimatedNet: number; docStamp: number; lines: { label: string; amount: number; kind: string }[] }; split: { agentNet: number; brokerageNet: number; referral: number }; summaryText: string };

export default function NetSheetPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [salePrice, setSalePrice] = useState("400000");
  const [payoff, setPayoff] = useState("200000");
  const [miami, setMiami] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");

  const body = {
    salePrice: Number(salePrice),
    mortgagePayoffs: payoff.split(",").map((item) => Number(item.trim()) || 0),
    miamiDade: miami,
    titleFees: 1500,
    proratedTaxes: 800,
    hoaFees: 250,
    sellerConcessions: 2000,
    listingCommissionPercent: 3,
    buyerBrokerPercent: 2.5,
    split: { gross: 0, agentSplitPercent: 70, transactionFee: 395, referralPercent: 10 },
  };

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    api<Result & { sheet: Result["sheet"] | null }>(`/dealsteward/deals/${params.id}/net-sheet`)
      .then((saved) => {
        if (saved.sheet) setResult(saved);
      })
      .catch((err: Error) => setError(err.message));
  }, [params.id, router]);

  return (
    <div>
      <h1 className="text-3xl">Seller net sheet</h1>
      <DealNav id={params.id} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <div className="grid gap-3 rounded-2xl border border-line bg-panel p-4 sm:grid-cols-2">
        <label className="text-sm">Sale price<input className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={salePrice} onChange={(event) => setSalePrice(event.target.value)} /></label>
        <label className="text-sm">Mortgage payoffs, comma separated<input className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={payoff} onChange={(event) => setPayoff(event.target.value)} /></label>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={miami} onChange={(event) => setMiami(event.target.checked)} /> Miami-Dade deed stamp ($0.60 per $100 instead of $0.70)</label>
        <button className="rounded-full bg-teal px-4 py-2 text-panel" onClick={() => api<Result>("/dealsteward/net-sheet/calculate", { method: "POST", body: JSON.stringify(body) }).then(setResult).catch((err: Error) => setError(err.message))}>Calculate</button>
        <button className="rounded-full border border-line px-4 py-2" onClick={() => api(`/dealsteward/deals/${params.id}/net-sheet`, { method: "PUT", body: JSON.stringify(body) }).then(() => window.print()).catch((err: Error) => setError(err.message))}>Save and print</button>
      </div>
      {result ? (
        <section className="mt-4 rounded-2xl border border-line bg-panel p-4 text-sm">
          <ul>{result.sheet.lines.map((line) => <li key={line.label}>{line.label}: ${line.amount.toLocaleString()}</li>)}</ul>
          <p className="mt-2 font-medium">Estimated net ${result.sheet.estimatedNet.toLocaleString()}</p>
          <p>Doc stamp ${result.sheet.docStamp.toLocaleString()} · Agent net ${result.split.agentNet.toLocaleString()} · Brokerage net ${result.split.brokerageNet.toLocaleString()}</p>
          <pre className="mt-3 whitespace-pre-wrap text-xs">{result.summaryText}</pre>
        </section>
      ) : null}
    </div>
  );
}
