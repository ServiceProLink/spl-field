"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

export default function PublicFeedbackPage() {
  const params = useParams<{ token: string }>();
  const [address, setAddress] = useState("");
  const [prompt, setPrompt] = useState("");
  const [interest, setInterest] = useState("medium");
  const [price, setPrice] = useState("");
  const [condition, setCondition] = useState("good");
  const [notes, setNotes] = useState("");
  const [done, setDone] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ address: string; prompt: string }>(`/showing-feedback/${params.token}`).then((data) => { setAddress(data.address); setPrompt(data.prompt); }).catch((err: Error) => setError(err.message));
  }, [params.token]);

  return (
    <main className="mx-auto min-h-screen max-w-lg px-4 py-10" data-testid="public-feedback">
      <p className="text-xs uppercase tracking-[0.16em] text-brass">Showing feedback</p>
      <h1 className="mt-2 text-3xl">{address || "This home"}</h1>
      <p className="mt-2 text-sm text-muted">{prompt || "No login is required."}</p>
      {error ? <p className="mt-3 text-sm text-coral">{error}</p> : null}
      {done ? <p className="mt-4 text-sm" data-testid="feedback-thanks">{done}</p> : (
        <form className="mt-4 grid gap-2" onSubmit={(event) => { event.preventDefault(); api(`/showing-feedback/${params.token}`, { method: "POST", body: JSON.stringify({ interestLevel: interest, priceOpinion: price, conditionRating: condition, notes }) }).then(() => setDone("Thanks. The listing agent will review this.")).catch((err: Error) => setError(err.message)); }}>
          <select className="rounded-lg border border-line px-3 py-2" value={interest} onChange={(event) => setInterest(event.target.value)}>{["high", "medium", "low", "none"].map((item) => <option key={item}>{item}</option>)}</select>
          <select className="rounded-lg border border-line px-3 py-2" value={condition} onChange={(event) => setCondition(event.target.value)}>{["excellent", "good", "fair", "poor"].map((item) => <option key={item}>{item}</option>)}</select>
          <input className="rounded-lg border border-line px-3 py-2" placeholder="Price opinion" value={price} onChange={(event) => setPrice(event.target.value)} />
          <textarea className="min-h-24 rounded-lg border border-line px-3 py-2" placeholder="What did the buyer notice?" value={notes} onChange={(event) => setNotes(event.target.value)} />
          <button className="rounded-full bg-teal px-4 py-2 text-white" type="submit">Send feedback</button>
        </form>
      )}
    </main>
  );
}
