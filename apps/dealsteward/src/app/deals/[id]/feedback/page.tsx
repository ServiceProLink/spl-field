"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DealNav } from "@/components/Shell";
import { api, getToken } from "@/lib/api";

type Row = { id: string; interestLevel: string | null; priceOpinion: string | null; conditionRating: string | null; notes: string | null; recordedAt: string };

export default function FeedbackPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>([]);
  const [interest, setInterest] = useState("medium");
  const [price, setPrice] = useState("at");
  const [condition, setCondition] = useState("good");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");

  async function load() {
    setRows((await api<{ feedback: Row[] }>(`/dealsteward/deals/${params.id}/feedback`)).feedback);
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load().catch((err: Error) => setError(err.message));
  }, [params.id, router]);

  return (
    <div>
      <h1 className="text-3xl">Showing feedback</h1>
      <p className="text-sm text-muted">Completing a showing queues an approve-first text. Nothing sends until you approve it in Comms, and only inside Florida quiet hours with consent.</p>
      <DealNav id={params.id} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <form className="grid gap-2 rounded-2xl border border-line bg-panel p-4 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); api(`/dealsteward/deals/${params.id}/feedback`, { method: "POST", body: JSON.stringify({ interestLevel: interest, priceOpinion: price, conditionRating: condition, notes }) }).then(load).catch((err: Error) => setError(err.message)); }}>
        <select className="rounded-lg border border-line px-3 py-2" value={interest} onChange={(event) => setInterest(event.target.value)}>{["high", "medium", "low", "none"].map((item) => <option key={item}>{item}</option>)}</select>
        <select className="rounded-lg border border-line px-3 py-2" value={condition} onChange={(event) => setCondition(event.target.value)}>{["excellent", "good", "fair", "poor"].map((item) => <option key={item}>{item}</option>)}</select>
        <input className="rounded-lg border border-line px-3 py-2" placeholder="Price opinion" value={price} onChange={(event) => setPrice(event.target.value)} />
        <input className="rounded-lg border border-line px-3 py-2" placeholder="Notes" value={notes} onChange={(event) => setNotes(event.target.value)} />
        <button className="rounded-full bg-teal px-4 py-2 text-panel sm:col-span-2">Save feedback</button>
      </form>
      <ul className="mt-4 space-y-2 text-sm">{rows.map((row) => <li key={row.id} className="rounded-xl border border-line bg-panel px-3 py-2">{row.recordedAt.slice(0, 16)} · {row.interestLevel} interest · price {row.priceOpinion} · {row.conditionRating} · {row.notes}</li>)}</ul>
    </div>
  );
}
