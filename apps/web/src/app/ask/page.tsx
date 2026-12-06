"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { FeedbackDialog } from "@/components/feedback-dialog";
import { api } from "@/lib/api";

type Block =
  | { type: "stats"; title: string; items: { label: string; value: string }[] }
  | { type: "table"; title: string; columns: string[]; rows: string[][]; links?: (string | null)[] }
  | { type: "steps"; title: string; steps: string[]; notes?: string[]; href?: string | null }
  | { type: "draft"; title: string; text: string; href?: string | null; note?: string };
type AiStatus = { connected: boolean; provider: string; model: string | null; dailyCap: number; usedToday: number; canDraft: boolean };
type Action = { id: string; label: string; kind: "navigate" | "api" | "feedback"; href?: string; method?: "POST"; path?: string; body?: Record<string, unknown>; confirm?: string };
type Answer = { question: string; answer: string; blocks: Block[]; actions: Action[]; toolsUsed: { name: string }[]; provider: { provider: string; live: boolean } };
type Turn = { question: string; answer?: Answer; error?: string; done: Record<string, string>; links?: Record<string, string> };

type Recognition = { lang: string; interimResults: boolean; onresult: (event: { results: { 0: { transcript: string } }[] }) => void; onend: () => void; onerror: () => void; start: () => void; stop: () => void };

export default function AskPage() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [speak, setSpeak] = useState(false);
  const [voiceOk, setVoiceOk] = useState(false);
  const [pending, setPending] = useState<{ turn: number; action: Action } | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [from, setFrom] = useState<string | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const bottom = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    api<{ available: boolean; suggestions: string[]; ai?: AiStatus }>("/ask")
      .then((data) => {
        setAvailable(data.available);
        setSuggestions(data.suggestions);
        setAi(data.ai ?? null);
      })
      .catch(() => setAvailable(false));
    const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
    setVoiceOk(Boolean(w.SpeechRecognition || w.webkitSpeechRecognition));
    const param = new URLSearchParams(window.location.search).get("from");
    setFrom(param && /^\/[\w\-/]{0,120}$/.test(param) ? param : null);
  }, []);

  // A question typed in the top bar arrives as ?q= (from another screen) or as an event (already on Ask).
  const asked = useRef(false);
  useEffect(() => {
    if (available !== true || asked.current) return;
    const q = new URLSearchParams(window.location.search).get("q");
    if (q?.trim()) {
      asked.current = true;
      void submit(q);
      window.history.replaceState(null, "", window.location.pathname + (from ? `?from=${encodeURIComponent(from)}` : ""));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available]);
  useEffect(() => {
    const onAsk = (event: Event) => {
      const q = (event as CustomEvent<string>).detail;
      if (typeof q === "string" && q.trim()) void submit(q);
    };
    window.addEventListener("spl:ask", onAsk);
    return () => window.removeEventListener("spl:ask", onAsk);
  });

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
      const result = await api<{ confirmation?: string; message?: string; href?: string }>(action.path as string, { method: action.method ?? "POST", body: JSON.stringify(action.body ?? {}) });
      const text = result?.confirmation ?? result?.message ?? "Done.";
      const href = typeof result?.href === "string" && result.href.startsWith("/") ? result.href : null;
      setTurns((list) => list.map((item, at) => (at === turn ? { ...item, done: { ...item.done, [action.id]: text }, links: href ? { ...(item.links ?? {}), [action.id]: href } : item.links } : item)));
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
        Plain-English questions about customers, jobs, the schedule, leads and money. Ask can also draft an estimate from your notes or a reply text to a lead. Drafts wait for your tap, and Ask never texts or emails anyone. You only see your own company&apos;s data and what your role can see. Ask how to do anything in the app, too.
      </p>
      {ai ? (
        <div className={`mt-3 rounded-lg border px-3 py-2 text-[11px] ${ai.connected ? "border-[#a5d6a7] bg-[#e8f5e9] text-[#1b5e20]" : "border-line bg-paper text-muted"}`} data-testid="ai-status">
          {ai.connected ? (
            <p><span className="font-semibold">AI connected.</span> Answers and drafts are written by the AI model, using only your company&apos;s data. {ai.usedToday}/{ai.dailyCap} questions used today.</p>
          ) : (
            <p><span className="font-semibold">AI not connected yet.</span> Ask is running on the built-in helper: it still answers common questions, drafts estimates from your price book and drafts lead replies from a template. Once the AI is connected, answers get smarter. {ai.usedToday}/{ai.dailyCap} questions used today.</p>
          )}
          {ai.canDraft ? <p className="mt-1">Try: &quot;Draft an estimate for a 2-car garage, 480 sq ft, flake, 2 cracks&quot; or &quot;Draft a reply to [lead name]&quot;.</p> : null}
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent bg-tint px-3 py-2" data-testid="feedback-callout">
        <div>
          <p className="text-[12px] font-semibold text-accent">💬 Have a suggestion or found a problem?</p>
          <p className="text-[11px] text-muted">Send it to the owner&apos;s Feedback inbox. Your name, role and screen are included. Nobody is texted or emailed.</p>
        </div>
        <Button type="button" size="sm" onClick={() => setFeedbackOpen(true)}>Send feedback</Button>
      </div>

      <div className="mt-4 space-y-4">
        {turns.length === 0 ? (
          <div className="flex flex-wrap gap-2">
            {suggestions.map((text) => (
              <button key={text} type="button" className="rounded-full border border-line bg-white px-3 py-1.5 text-[12px] hover:bg-tint" onClick={() => (text.endsWith(" ") || text.trim().endsWith(":") ? setQuestion(text) : void submit(text))}>{text.endsWith(" ") || text.trim().endsWith(":") ? `${text.trim()} …` : text}</button>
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
                  block.type === "draft" ? (
                    <div key={at} className="mt-3 rounded border border-accent bg-tint p-2" data-testid="ask-draft">
                      <p className="text-[10px] font-semibold uppercase text-muted">{block.title}</p>
                      <p className="mt-1 whitespace-pre-wrap rounded bg-white p-2 text-[12px]">{block.text}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(block.text).then(() => setCopied(`${index}-${at}`)).catch(() => setCopied(null));
                          }}
                        >
                          {copied === `${index}-${at}` ? "Copied" : "Copy text"}
                        </Button>
                        {block.href ? <Button asChild size="sm" variant="outline"><Link href={block.href}>Open the lead to send it</Link></Button> : null}
                        <span className="text-[10px] text-muted">{block.note ?? ""} Not sent. You send it yourself.</span>
                      </div>
                    </div>
                  ) : block.type === "steps" ? (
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
                        <p key={action.id} role="status" className="rounded border border-[#a5d6a7] bg-[#e8f5e9] px-2 py-1.5 text-[11px] text-[#1b5e20]">
                          ✓ {turn.done[action.id]}
                          {turn.links?.[action.id] ? <> <Link className="font-semibold underline" href={turn.links[action.id]}>Open it</Link></> : null}
                        </p>
                      ) : action.kind === "feedback" ? (
                        <Button key={action.id} size="sm" type="button" onClick={() => setFeedbackOpen(true)}>💬 {action.label}</Button>
                      ) : action.kind === "navigate" ? (
                        <Button key={action.id} asChild size="sm" variant="outline"><Link href={action.href as string}>{action.label}</Link></Button>
                      ) : (
                        <Button key={action.id} size="sm" variant="outline" type="button" onClick={() => setPending({ turn: index, action })}>{action.label}…</Button>
                      ),
                    )}
                  </div>
                ) : null}
                <p className="mt-2 text-[10px] text-muted">Looked at: {turn.answer.toolsUsed.map((tool) => tool.name.replace(/_/g, " ")).join(", ") || "nothing"} · {turn.answer.provider.live ? "AI model" : "built-in helper (AI not connected yet)"} · nothing is sent</p>
              </div>
            ) : null}
          </div>
        ))}
        <div ref={bottom} />
      </div>

      <FeedbackDialog open={feedbackOpen} onClose={() => setFeedbackOpen(false)} page={from ?? "/ask"} />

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
        <Button type="button" variant="outline" onClick={() => setFeedbackOpen(true)} aria-label="Feedback">💬 Feedback</Button>
      </form>
      <label className="flex items-center gap-2 pb-2 text-[11px] text-muted">
        <input type="checkbox" checked={speak} onChange={(event) => setSpeak(event.target.checked)} /> Read answers aloud
        {!voiceOk ? <span>· Voice input needs Chrome, Edge or Safari.</span> : <span>· Voice uses your browser&apos;s speech recognition.</span>}
      </label>
    </div>
  );
}
