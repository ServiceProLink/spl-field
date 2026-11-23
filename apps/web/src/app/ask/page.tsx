"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

type Block =
  | { type: "stats"; title: string; items: { label: string; value: string }[] }
  | { type: "table"; title: string; columns: string[]; rows: string[][]; links?: (string | null)[] }
  | { type: "steps"; title: string; steps: string[]; notes?: string[]; href?: string | null };
type Action = { id: string; label: string; kind: "navigate" | "api"; href?: string; method?: "POST"; path?: string; body?: Record<string, unknown>; confirm?: string };
type Answer = { question: string; answer: string; blocks: Block[]; actions: Action[]; toolsUsed: { name: string }[]; provider: { provider: string; live: boolean } };
type Turn = { question: string; answer?: Answer; error?: string; done: Record<string, string> };

type Recognition = { lang: string; interimResults: boolean; onresult: (event: { results: { 0: { transcript: string } }[] }) => void; onend: () => void; onerror: () => void; start: () => void; stop: () => void };

export default function AskPage() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [speak, setSpeak] = useState(false);
  const [voiceOk, setVoiceOk] = useState(false);
  const [pending, setPending] = useState<{ turn: number; action: Action } | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackText, setFeedbackText] = useState("");
  const [feedbackDone, setFeedbackDone] = useState("");
  const [feedbackError, setFeedbackError] = useState("");
  const [from, setFrom] = useState<string | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const bottom = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    api<{ available: boolean; suggestions: string[] }>("/ask")
      .then((data) => {
        setAvailable(data.available);
        setSuggestions(data.suggestions);
      })
      .catch(() => setAvailable(false));
    const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
    setVoiceOk(Boolean(w.SpeechRecognition || w.webkitSpeechRecognition));
    const param = new URLSearchParams(window.location.search).get("from");
    setFrom(param && /^\/[\w\-/]{0,120}$/.test(param) ? param : null);
  }, []);

  async function sendFeedback() {
    const message = feedbackText.trim();
    if (message.length < 3) return;
    setFeedbackError("");
    try {
      const result = await api<{ confirmation: string }>("/feedback", { method: "POST", body: JSON.stringify({ message, page: from ?? "/ask" }) });
      setFeedbackDone(result.confirmation);
      setFeedbackText("");
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : "Couldn't send it. Try again.");
    }
  }

  useEffect(() => {
    // scrollIntoView can return a Promise in newer browsers; an effect must not return one.
    void bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns]);

  async function submit(text = question) {
    const value = text.trim();
    if (!value || busy) return;
    setQuestion("");
    setBusy(true);
    const index = turns.length;
    setTurns((list) => [...list, { question: value, done: {} }]);
    try {
      const answer = await api<Answer>("/ask", { method: "POST", body: JSON.stringify({ question: value, page: from }) });
      setTurns((list) => list.map((turn, at) => (at === index ? { ...turn, answer } : turn)));
      if (speak && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(answer.answer.replace(/\$/g, " dollars ").slice(0, 600)));
      }
    } catch (err) {
      setTurns((list) => list.map((turn, at) => (at === index ? { ...turn, error: err instanceof Error ? err.message : "Couldn't answer." } : turn)));
    } finally {
      setBusy(false);
    }
  }

  function listen() {
    const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) return;
    if (listening) {
      recognition.current?.stop();
      return;
    }
    const rec = new Ctor();
    rec.lang = "en-US";
    rec.interimResults = false;
    rec.onresult = (event) => {
      const text = event.results[0]?.[0]?.transcript ?? "";
      setQuestion(text);
      void submit(text);
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognition.current = rec;
    setListening(true);
    rec.start();
  }

  async function approve() {
    if (!pending) return;
    const { turn, action } = pending;
    setPending(null);
    try {
      const result = await api<{ confirmation?: string; message?: string }>(action.path as string, { method: action.method ?? "POST", body: JSON.stringify(action.body ?? {}) });
      const text = result?.confirmation ?? result?.message ?? "Done.";
      setTurns((list) => list.map((item, at) => (at === turn ? { ...item, done: { ...item.done, [action.id]: text } } : item)));
    } catch (err) {
      setTurns((list) => list.map((item, at) => (at === turn ? { ...item, done: { ...item.done, [action.id]: err instanceof Error ? err.message : "Didn't work." } } : item)));
    }
  }

  if (available === false) {
    return (
      <div>
        <h1 className="text-2xl font-medium">Ask</h1>
        <p className="mt-2 text-xs text-muted">Ask is a Phase 2 feature and is not turned on for this install.</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-2xl font-medium">Ask</h1>
      <p className="mt-1 text-xs text-muted">
        Plain-English questions about customers, jobs, the schedule, leads and money. Read-only: Ask never changes anything. Suggested actions wait for your tap. You only see what your role can see. Ask how to do anything in the app, too.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => { setFeedbackOpen(true); setFeedbackDone(""); setFeedbackError(""); }}>Send feedback</Button>
        <span className="text-[11px] text-muted">Suggest a change or report a problem. It goes to the owner&apos;s Feedback inbox.</span>
      </div>

      <div className="mt-4 space-y-4">
        {turns.length === 0 ? (
          <div className="flex flex-wrap gap-2">
            {suggestions.map((text) => (
              <button key={text} type="button" className="rounded-full border border-line bg-white px-3 py-1.5 text-[12px] hover:bg-tint" onClick={() => (text.trim().endsWith(":") ? setQuestion(text) : void submit(text))}>{text.trim().endsWith(":") ? `${text.trim()} …` : text}</button>
            ))}
          </div>
        ) : null}
        {turns.map((turn, index) => (
          <div key={index} className="space-y-2">
            <div className="flex justify-end"><p className="max-w-[80%] rounded-2xl bg-accent px-3 py-2 text-[12px] text-white">{turn.question}</p></div>
            {turn.error ? <p className="text-xs text-attention">{turn.error}</p> : null}
            {!turn.answer && !turn.error ? <p className="text-xs text-muted">Looking that up…</p> : null}
            {turn.answer ? (
              <div className="rounded-lg border border-line bg-white p-3 text-[12px]">
                <p className="whitespace-pre-wrap">{turn.answer.answer}</p>
                {turn.answer.blocks.map((block, at) =>
                  block.type === "steps" ? (
                    <div key={at} className="mt-3 rounded border border-line bg-paper p-2">
                      <p className="text-[10px] font-semibold uppercase text-muted">{block.title}</p>
                      <ol className="mt-1 list-decimal space-y-1 pl-5">
                        {block.steps.map((step, stepIndex) => <li key={stepIndex}>{step}</li>)}
                      </ol>
                      {block.notes?.length ? <ul className="mt-2 space-y-0.5 text-[11px] text-muted">{block.notes.map((note, noteIndex) => <li key={noteIndex}>• {note}</li>)}</ul> : null}
                    </div>
                  ) : block.type === "stats" ? (
                    <div key={at} className="mt-3">
                      <p className="text-[10px] font-semibold uppercase text-muted">{block.title}</p>
                      <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {block.items.map((item) => (
                          <div key={item.label} className="rounded border border-line px-2 py-1.5"><p className="text-[10px] text-muted">{item.label}</p><p className="text-sm font-medium">{item.value}</p></div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div key={at} className="mt-3 overflow-x-auto">
                      <p className="text-[10px] font-semibold uppercase text-muted">{block.title}</p>
                      <table className="mt-1 min-w-full text-left text-[11px]">
                        <thead className="text-[10px] uppercase text-muted"><tr>{block.columns.map((column) => <th key={column} className="px-2 py-1">{column}</th>)}</tr></thead>
                        <tbody>
                          {block.rows.map((row, rowIndex) => (
                            <tr key={rowIndex} className="border-t border-line">
                              {row.map((cell, cellIndex) => (
                                <td key={cellIndex} className="px-2 py-1">
                                  {cellIndex === 0 && block.links?.[rowIndex] ? <Link className="font-semibold text-accent" href={block.links[rowIndex] as string}>{cell}</Link> : cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ),
                )}
                {turn.answer.actions.length ? (
                  <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-2">
                    {turn.answer.actions.map((action) =>
                      turn.done[action.id] ? (
                        <p key={action.id} role="status" className="rounded border border-[#a5d6a7] bg-[#e8f5e9] px-2 py-1.5 text-[11px] text-[#1b5e20]">✓ {turn.done[action.id]}</p>
                      ) : action.kind === "navigate" ? (
                        <Button key={action.id} asChild size="sm" variant="outline"><Link href={action.href as string}>{action.label}</Link></Button>
                      ) : (
                        <Button key={action.id} size="sm" variant="outline" type="button" onClick={() => setPending({ turn: index, action })}>{action.label}…</Button>
                      ),
                    )}
                  </div>
                ) : null}
                <p className="mt-2 text-[10px] text-muted">Looked at: {turn.answer.toolsUsed.map((tool) => tool.name.replace(/_/g, " ")).join(", ") || "nothing"} · {turn.answer.provider.live ? "AI model" : "built-in demo engine"} · read-only</p>
              </div>
            ) : null}
          </div>
        ))}
        <div ref={bottom} />
      </div>

      {feedbackOpen ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4">
          <div className="w-full max-w-md rounded-lg bg-white p-4 text-[12px] shadow">
            <p className="font-semibold">Send feedback to the owner</p>
            {feedbackDone ? (
              <>
                <p role="status" className="mt-2 rounded border border-[#a5d6a7] bg-[#e8f5e9] px-2 py-2 text-[#1b5e20]">✓ {feedbackDone}</p>
                <div className="mt-3 flex justify-end"><Button type="button" onClick={() => setFeedbackOpen(false)}>Close</Button></div>
              </>
            ) : (
              <>
                <p className="mt-1 text-muted">What should change, or what isn&apos;t working? Your name, role{from ? ` and the screen you came from (${from})` : ""} are included. Nobody is texted or emailed.</p>
                <textarea className="mt-2 min-h-24 w-full rounded border border-line px-2 py-1.5 outline-none" aria-label="Your feedback" value={feedbackText} onChange={(event) => setFeedbackText(event.target.value)} placeholder="e.g. Put the customer's phone number on the job card" />
                {feedbackError ? <p className="mt-1 text-attention">{feedbackError}</p> : null}
                <div className="mt-3 flex justify-end gap-2">
                  <Button type="button" variant="ghost" onClick={() => setFeedbackOpen(false)}>Cancel</Button>
                  <Button type="button" disabled={feedbackText.trim().length < 3} onClick={() => void sendFeedback()}>Send to the owner</Button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      {pending ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4">
          <div className="max-w-sm rounded-lg bg-white p-4 text-[12px] shadow">
            <p className="font-semibold">{pending.action.id === "send-feedback" ? "Send this feedback?" : "Approve this action?"}</p>
            <p className="mt-1">{pending.action.confirm ?? pending.action.label}</p>
            <div className="mt-3 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setPending(null)}>Cancel</Button>
              <Button type="button" onClick={() => void approve()}>{pending.action.id === "send-feedback" ? "Send to the owner" : "Approve"}</Button>
            </div>
          </div>
        </div>
      ) : null}

      <form
        className="sticky bottom-0 mt-4 flex items-end gap-2 border-t border-line bg-paper py-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <textarea
          className="min-h-11 flex-1 resize-none rounded-2xl border border-line bg-white px-3 py-2.5 text-[12px] outline-none"
          rows={1}
          placeholder={listening ? "Listening…" : "Ask in plain English"}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        {voiceOk ? (
          <Button type="button" variant={listening ? "danger" : "outline"} onClick={listen} aria-label="Ask by voice">{listening ? "Stop" : "🎤 Voice"}</Button>
        ) : null}
        <Button type="submit" disabled={busy || !question.trim()}>Ask</Button>
      </form>
      <label className="flex items-center gap-2 pb-2 text-[11px] text-muted">
        <input type="checkbox" checked={speak} onChange={(event) => setSpeak(event.target.checked)} /> Read answers aloud
        {!voiceOk ? <span>· Voice input needs Chrome, Edge or Safari.</span> : <span>· Voice uses your browser&apos;s speech recognition.</span>}
      </label>
    </div>
  );
}
