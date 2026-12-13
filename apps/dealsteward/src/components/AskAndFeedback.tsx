"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { api } from "@/lib/api";

type Citation = { label: string; href: string; detail: string };
type Answer = { question: string; answer: string; citations: Citation[]; actions: { label: string; href: string }[]; known: boolean; provider: string };

export function AskPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<Answer[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    api<{ suggestions: string[] }>("/dealsteward/ask").then((data) => setSuggestions(data.suggestions)).catch(() => setSuggestions([]));
  }, [open]);

  async function ask(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    setBusy(true);
    setError("");
    setQuestion("");
    try {
      const answer = await api<Answer>("/dealsteward/ask", { method: "POST", body: JSON.stringify({ question: trimmed }) });
      setTurns((current) => [...current, answer]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ask couldn't answer that.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#101418]/40 md:items-center" data-testid="ask-panel">
      <button className="absolute inset-0" type="button" aria-label="Close Ask" onClick={onClose} />
      <section className="relative flex max-h-[88vh] w-full max-w-lg flex-col rounded-t-3xl bg-white p-4 shadow-xl md:rounded-2xl">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-[17px] font-semibold">Ask DealSteward</h2>
          <button type="button" className="text-sm text-muted" onClick={onClose}>Close</button>
        </div>
        <p className="text-[12px] text-muted">Answers come from your files and the app guide. It does not send messages or change a file. If it is unsure, it says so.</p>
        <div className="mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto">
          {turns.length === 0 ? (
            <div className="flex flex-wrap gap-2">
              {suggestions.map((item) => (
                <button key={item} type="button" className="rounded-full border border-line px-3 py-1 text-[12px]" data-testid="ask-suggestion" onClick={() => void ask(item)}>{item}</button>
              ))}
            </div>
          ) : null}
          {turns.map((turn) => (
            <article key={turn.question} className="rounded-xl border border-line bg-paper p-3" data-testid="ask-answer">
              <p className="text-[12px] font-semibold">{turn.question}</p>
              <p className="mt-1 text-[13px]">{turn.answer}</p>
              {turn.citations.length > 0 ? (
                <ul className="mt-2 space-y-1 text-[12px] text-muted">
                  {turn.citations.map((item) => (
                    <li key={`${item.href}-${item.detail}`}>
                      <button type="button" className="text-teal underline" onClick={() => { onClose(); router.push(item.href); }}>{item.label}</button>
                      {item.detail ? <> · {item.detail}</> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </article>
          ))}
          {error ? <p className="text-sm text-coral">{error}</p> : null}
        </div>
        <form className="mt-3 flex gap-2" onSubmit={(event) => { event.preventDefault(); void ask(question); }}>
          <input className="h-10 flex-1 rounded-lg border border-line px-3 text-sm" data-testid="ask-input" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask about a file or how the app works" />
          <button className="rounded-lg bg-teal px-3 text-sm font-semibold text-white" type="submit" disabled={busy} data-testid="ask-send">{busy ? "…" : "Ask"}</button>
        </form>
      </section>
    </div>
  );
}

export function FeedbackSheet({ open, page, onClose }: { open: boolean; page: string; onClose: () => void }) {
  const [category, setCategory] = useState("bug");
  const [message, setMessage] = useState("");
  const [shot, setShot] = useState("");
  const [done, setDone] = useState("");
  const [error, setError] = useState("");

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#101418]/40 md:items-center" data-testid="feedback-sheet">
      <button className="absolute inset-0" type="button" aria-label="Close feedback" onClick={onClose} />
      <section className="relative w-full max-w-lg rounded-t-3xl bg-white p-4 shadow-xl md:rounded-2xl">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-[17px] font-semibold">Send feedback</h2>
          <button type="button" className="text-sm text-muted" onClick={onClose}>Close</button>
        </div>
        {done ? <p data-testid="feedback-done">{done}</p> : (
          <form className="space-y-3" onSubmit={(event) => {
            event.preventDefault();
            api<{ confirmation: string }>("/dealsteward/product-feedback", { method: "POST", body: JSON.stringify({ message, category, page, screenshot: shot ? { contentType: "image/png", dataBase64: shot } : undefined }) })
              .then((result) => setDone(result.confirmation))
              .catch((err: Error) => setError(err.message));
          }}>
            <p className="text-[12px] text-muted">This is about the app, not a showing. Page: {page}</p>
            <div className="flex gap-2">
              {["bug", "idea", "question"].map((item) => (
                <button key={item} type="button" data-testid={`feedback-category-${item}`} className={`rounded-full px-3 py-1 text-sm capitalize ${category === item ? "bg-ink text-white" : "bg-paper"}`} onClick={() => setCategory(item)}>{item}</button>
              ))}
            </div>
            <textarea className="h-24 w-full rounded-lg border border-line px-3 py-2 text-sm" data-testid="feedback-note" value={message} onChange={(event) => setMessage(event.target.value)} placeholder="What happened, or what would you like?" required />
            <label className="block text-[12px] text-muted">Screenshot (optional)
              <input className="mt-1 block text-sm" type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => setShot(String(reader.result).split(",")[1] ?? "");
                reader.readAsDataURL(file);
              }} />
            </label>
            {error ? <p className="text-sm text-coral">{error}</p> : null}
            <button className="rounded-lg bg-teal px-3 py-2 text-sm font-semibold text-white" type="submit" data-testid="feedback-send">Send feedback</button>
          </form>
        )}
      </section>
    </div>
  );
}
