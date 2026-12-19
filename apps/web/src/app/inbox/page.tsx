"use client";

/**
 * Customer message center (Dec 8 2026, modeled on Housecall Pro's Inbox): conversations on the left (one per customer,
 * All / Unread, search), the thread on the right with bubbles, automatic texts labeled, quick replies and photos.
 * On the demo nothing is delivered and "Simulate customer reply" tests the inbound path and push alerts.
 */
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { displayPhone } from "@serviceprolink/shared";
import { api } from "@/lib/api";

type Row = {
  customerId: string;
  customer: { firstName: string; lastName: string; phone: string | null };
  lastMessage: { body: string; direction: string; createdAt: string; automated: boolean; hasMedia: boolean };
  unread: number;
};
type CustomerHit = {
  customerId: string;
  customer: { firstName: string; lastName: string; phone: string | null };
};
type StartNumber = { phone: string; display: string };
type InboxPayload = { conversations: Row[]; customers?: CustomerHit[]; startNumber?: StartNumber | null; unreadTotal: number };
type Message = { id: string; direction: string; body: string; media: { url: string }[]; createdAt: string; statusLabel: string; automated: boolean; label: string | null; senderName: string | null; jobNumber: string | null; simulated: boolean };
type Thread = {
  customer: { id: string; firstName: string; lastName: string; phone: string | null; smsOptedOut: boolean };
  messages: Message[];
  jobs: { id: string; number: string; title: string }[];
  templates: { key: string; label: string; body: string }[];
  canSend: boolean;
  blocked: string | null;
  demo: boolean;
  canSimulateReply: boolean;
  aiSuggest?: boolean;
  note: string;
};
type Suggestion = { id: string; label: string; text: string };

const nameOf = (c: { firstName: string; lastName: string; phone?: string | null }) => `${c.firstName} ${c.lastName}`.trim() || (c.phone ? displayPhone(c.phone) : "Customer");
const when = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  return d.toDateString() === today.toDateString() ? d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
};

function InboxInner() {
  const params = useSearchParams();
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [customerHits, setCustomerHits] = useState<CustomerHit[]>([]);
  const [startNumber, setStartNumber] = useState<StartNumber | null>(null);
  const [unreadTotal, setUnreadTotal] = useState(0);
  const [selected, setSelected] = useState<string | null>(params.get("customer"));
  const [thread, setThread] = useState<Thread | null>(null);
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [photos, setPhotos] = useState<{ name: string; contentType: string; dataBase64: string }[]>([]);
  const end = useRef<HTMLDivElement>(null);
  // "AI suggest": three reply options. Picking one only fills the box; nothing is sent from here.
  const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestError, setSuggestError] = useState("");
  const [showQuick, setShowQuick] = useState(false);

  const loadList = useCallback(async () => {
    try {
      const data = await api<InboxPayload>(`/conversations?filter=${filter}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ""}`);
      setRows(data.conversations);
      setCustomerHits(q.trim() ? data.customers ?? [] : []);
      setStartNumber(q.trim() ? data.startNumber ?? null : null);
      setUnreadTotal(data.unreadTotal);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Inbox didn't load.");
    }
  }, [filter, q]);

  const loadThread = useCallback(async () => {
    if (!selected) return;
    try {
      setThread(await api<Thread>(`/customers/${selected}/conversation`));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Messages didn't load.");
    }
  }, [selected]);

  useEffect(() => {
    const timer = setTimeout(() => void loadList(), 200);
    const poll = setInterval(() => void loadList(), 15000);
    return () => { clearTimeout(timer); clearInterval(poll); };
  }, [loadList]);
  useEffect(() => {
    const first = setTimeout(() => void loadThread().then(loadList), 0);
    const poll = setInterval(() => void loadThread(), 8000);
    return () => { clearTimeout(first); clearInterval(poll); };
  }, [loadThread]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setSuggestions(null); setSuggestError(""); setShowQuick(false); }, [selected]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [thread?.messages.length]);

  async function send() {
    if (!selected || (!body.trim() && !photos.length)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await api(`/customers/${selected}/conversation/messages`, { method: "POST", body: JSON.stringify({ body, media: photos.map(({ contentType, dataBase64 }) => ({ contentType, dataBase64 })) }) });
      setBody(""); setPhotos([]);
      if (thread?.demo) setNotice("Demo: saved to the thread. Nothing was sent to a real phone.");
      await loadThread(); await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Text didn't send.");
    } finally { setBusy(false); }
  }

  async function suggest() {
    if (!selected || suggesting) return;
    setSuggesting(true); setSuggestError(""); setSuggestions([]);
    try {
      const result = await api<{ suggestions: Suggestion[] }>(`/customers/${selected}/conversation/suggest`, { method: "POST", body: JSON.stringify({}) });
      setSuggestions(result.suggestions);
    } catch (err) {
      setSuggestions(null);
      const status = (err as { status?: number })?.status;
      setSuggestError(err instanceof Error && (status === 429 || status === 409 || status === 403) ? err.message : "Couldn't come up with replies just now. Try again, or use a quick text.");
    } finally { setSuggesting(false); }
  }

  async function simulate() {
    if (!selected) return;
    try {
      await api(`/customers/${selected}/conversation/simulate-reply`, { method: "POST", body: JSON.stringify({}) });
      await loadThread(); await loadList();
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't simulate a reply."); }
  }

  function openCustomer(customerId: string) {
    if (customerId !== selected) setThread(null);
    setSelected(customerId);
  }

  async function startUnknownNumber() {
    if (!startNumber) return;
    setBusy(true); setError("");
    try {
      const started = await api<{ customerId: string }>("/conversations/start", { method: "POST", body: JSON.stringify({ phone: startNumber.phone }) });
      openCustomer(started.customerId);
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start a text to that number.");
    } finally { setBusy(false); }
  }

  function addFiles(files: FileList | null) {
    if (!files) return;
    for (const file of Array.from(files).slice(0, 3 - photos.length)) {
      const reader = new FileReader();
      reader.onload = () => setPhotos((list) => [...list, { name: file.name, contentType: file.type || "image/jpeg", dataBase64: String(reader.result).replace(/^data:[^;]+;base64,/, "") }].slice(0, 3));
      reader.readAsDataURL(file);
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-medium">Inbox {unreadTotal ? <span className="ml-1 rounded-full bg-accent px-2 py-0.5 text-sm font-bold" data-testid="inbox-unread-total">{unreadTotal} unread</span> : null}</h1>
      <div className="mt-3 grid gap-3 md:grid-cols-[320px_1fr]">
        <div className="rounded-lg border border-line bg-white">
          <div className="border-b border-line p-2">
            <input className="w-full rounded-md border border-line px-2 py-1.5 text-[13px]" placeholder="Search customers or messages" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search conversations" data-testid="inbox-search" />
            <div className="mt-2 flex gap-1 text-[12px]">
              {(["all", "unread"] as const).map((key) => (
                <button key={key} type="button" onClick={() => setFilter(key)} className={`rounded-full px-3 py-1 font-semibold ${filter === key ? "bg-accent" : "bg-search"}`}>{key === "all" ? "All" : "Unread"}</button>
              ))}
            </div>
          </div>
          <ul className="max-h-[70vh] overflow-y-auto">
            {q.trim() && rows.length > 0 ? <li className="bg-search/50 px-3 py-1 text-[11px] font-bold uppercase tracking-wide text-muted">Texts</li> : null}
            {rows.map((row) => (
              <li key={row.customerId}>
                <button type="button" onClick={() => openCustomer(row.customerId)} className={`flex w-full gap-2 border-b border-line px-3 py-2 text-left hover:bg-tint ${selected === row.customerId ? "bg-tint" : ""}`} data-testid={`web-inbox-${row.customerId}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex justify-between gap-2"><span className={`truncate text-[13px] ${row.unread ? "font-bold" : "font-semibold"}`}>{nameOf(row.customer)}</span><span className="shrink-0 text-[11px] text-muted">{when(row.lastMessage.createdAt)}</span></div>
                    <div className="flex justify-between gap-2"><span className="truncate text-[12px] text-muted">{row.lastMessage.direction === "inbound" ? "" : row.lastMessage.automated ? "Auto: " : "You: "}{row.lastMessage.body.replace(/\s+/g, " ") || (row.lastMessage.hasMedia ? "Photo" : "")}</span>{row.unread ? <span className="shrink-0 rounded-full bg-red-600 px-1.5 text-[11px] font-bold text-white">{row.unread}</span> : null}</div>
                  </div>
                </button>
              </li>
            ))}
            {q.trim() && customerHits.length > 0 ? <li className="bg-search/50 px-3 py-1 text-[11px] font-bold uppercase tracking-wide text-muted">Customers</li> : null}
            {customerHits.map((hit) => (
              <li key={hit.customerId}>
                <button type="button" onClick={() => openCustomer(hit.customerId)} className={`flex w-full gap-2 border-b border-line px-3 py-2 text-left hover:bg-tint ${selected === hit.customerId ? "bg-tint" : ""}`} data-testid={`web-inbox-customer-${hit.customerId}`}>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-semibold">{nameOf(hit.customer)}</div>
                    <div className="truncate text-[12px] text-muted">{hit.customer.phone ? displayPhone(hit.customer.phone) : "No phone number on file"} · Start new text</div>
                  </div>
                </button>
              </li>
            ))}
            {q.trim() && startNumber ? (
              <li>
                <button type="button" disabled={busy} onClick={() => void startUnknownNumber()} className="flex w-full gap-2 border-b border-line px-3 py-2 text-left hover:bg-tint" data-testid="web-inbox-start-number">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-semibold">{startNumber.display}</div>
                    <div className="truncate text-[12px] text-muted">Start new text</div>
                  </div>
                </button>
              </li>
            ) : null}
            {rows.length === 0 && customerHits.length === 0 && !startNumber ? <li className="px-3 py-8 text-center text-[12px] text-muted">{filter === "unread" ? "You're all caught up." : q.trim() ? "No customers or texts match." : "No texts yet."}</li> : null}
          </ul>
        </div>
        <div className="flex min-h-[60vh] flex-col rounded-lg border border-line bg-white">
          {!selected ? <p className="m-auto text-[13px] text-muted">Pick a conversation.</p> : !thread ? <p className="m-auto text-[13px] text-muted">Loading…</p> : (
            <>
              <div className="border-b border-line px-4 py-2">
                <div className="flex items-center justify-between gap-2">
                  <div><Link href={`/customers/${thread.customer.id}`} className="text-[15px] font-bold text-accent">{nameOf(thread.customer)}</Link> <span className="text-[12px] text-muted">{thread.customer.phone ? displayPhone(thread.customer.phone) : "No phone number on file"}{thread.customer.smsOptedOut ? " · opted out" : ""}</span></div>
                  <div className="flex gap-1">{thread.jobs.slice(0, 3).map((job) => <Link key={job.id} href={`/jobs/${job.id}`} className="rounded-full border border-line px-2 py-0.5 text-[11px]">{job.number}</Link>)}</div>
                </div>
                <p className="text-[11px] text-muted">{thread.note}</p>
              </div>
              <div className="max-h-[55vh] flex-1 space-y-2 overflow-y-auto bg-search/40 p-4">
                {thread.messages.length === 0 ? <p className="py-6 text-center text-[12px] text-muted">No texts yet. Send the first message below.</p> : null}
                {thread.messages.map((m) => {
                  const mine = m.direction === "outbound";
                  return (
                    <div key={m.id} className={`flex flex-col ${mine ? "items-end" : "items-start"}`}>
                      <div className={`max-w-[75%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-[13px] ${mine ? (m.automated ? "border border-orange-200 bg-tint" : "bg-[#0e1c33] text-white") : "border border-line bg-white"}`}>
                        {m.label ? <div className="text-[10px] font-bold uppercase text-accent">{m.label}</div> : null}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {m.media.map((item) => <a key={item.url} href={item.url} target="_blank" rel="noreferrer"><img src={item.url} alt="Photo" className="mb-1 max-h-48 rounded-lg" /></a>)}
                        {m.body}
                      </div>
                      <span className="mt-0.5 text-[10px] text-muted">{[new Date(m.createdAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }), mine ? m.senderName : null, mine ? m.statusLabel : null, m.jobNumber, m.simulated ? "demo" : null].filter(Boolean).join(" · ")}</span>
                    </div>
                  );
                })}
                <div ref={end} />
              </div>
              <div className="border-t border-line p-3">
                {error ? <p className="mb-1 text-[12px] text-red-700">{error}</p> : null}
                {notice ? <p className="mb-1 text-[12px] text-green-700">{notice}</p> : null}
                {thread.blocked ? <p className="mb-1 text-[12px] text-red-700">{thread.blocked}</p> : null}
                {thread.canSimulateReply ? <button type="button" onClick={() => void simulate()} className="mb-2 rounded-full border border-dashed border-accent px-3 py-1 text-[12px] font-semibold" data-testid="web-simulate-reply">Simulate customer reply (demo)</button> : null}
                {thread.canSend ? (
                  <>
                    {thread.aiSuggest ? (
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <button type="button" onClick={() => void suggest()} disabled={suggesting} className="inline-flex items-center gap-1.5 rounded-full bg-accent px-3.5 py-1.5 text-[12px] font-bold disabled:opacity-60" data-testid="web-ai-suggest">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l1.9 5.6L19.5 9.5l-5.6 1.9L12 17l-1.9-5.6L4.5 9.5l5.6-1.9L12 2zm7 11l.9 2.6 2.6.9-2.6.9L19 20l-.9-2.6-2.6-.9 2.6-.9L19 13zM5 14l.7 2 2 .7-2 .7L5 19.4l-.7-2-2-.7 2-.7L5 14z" /></svg>
                          {suggesting ? "Writing options…" : "AI suggest"}
                        </button>
                        <button type="button" onClick={() => setShowQuick((on) => !on)} className="text-[12px] font-semibold text-muted hover:text-ink" data-testid="web-quick-toggle">Quick texts {showQuick ? "▴" : "▾"}</button>
                      </div>
                    ) : null}
                    {suggestions ? (
                      <div className="mb-2 rounded-lg border border-line bg-search/40 p-2" data-testid="web-ai-panel">
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <p className="text-[11px] text-muted">{suggesting ? "Writing options…" : "Click one to edit it. Nothing sends until you press Send."}</p>
                          <button type="button" onClick={() => { setSuggestions(null); setSuggestError(""); }} className="text-[13px] text-muted" aria-label="Close suggestions">✕</button>
                        </div>
                        <div className="grid gap-1.5 md:grid-cols-3">
                          {suggesting ? <p className="col-span-3 py-2 text-[12px] text-muted">One moment…</p> : null}
                          {suggestions.map((item) => (
                            <button key={item.id} type="button" onClick={() => { setBody(item.text); setSuggestions(null); setSuggestError(""); }} className="rounded-lg border border-accent bg-white p-2 text-left hover:bg-tint" data-testid={`web-ai-suggestion-${item.id}`}>
                              <span className="block text-[10px] font-bold uppercase tracking-wide text-muted">{item.label}</span>
                              <span className="mt-0.5 block text-[13px] leading-snug">{item.text}</span>
                            </button>
                          ))}
                        </div>
                        {!suggesting && suggestions.length ? <button type="button" onClick={() => void suggest()} className="mt-1.5 text-[12px] font-semibold text-muted hover:text-ink" data-testid="web-ai-retry">↻ Try again</button> : null}
                      </div>
                    ) : null}
                    {suggestError ? (
                      <div className="mb-2 rounded-lg border border-line p-2 text-[12px]"><span className="text-red-700">{suggestError}</span> <button type="button" onClick={() => void suggest()} className="ml-1 font-semibold text-muted hover:text-ink">↻ Try again</button></div>
                    ) : null}
                    {showQuick || !thread.aiSuggest ? <div className="mb-2 flex flex-wrap gap-1">{thread.templates.map((t) => <button key={t.key} type="button" onClick={() => setBody(t.body)} className="rounded-full bg-search px-2.5 py-1 text-[11px] font-semibold">{t.label}</button>)}</div> : null}
                    {photos.length ? <div className="mb-2 flex gap-2 text-[11px]">{photos.map((p, i) => <button key={i} type="button" onClick={() => setPhotos((list) => list.filter((_, j) => j !== i))} className="rounded border border-line px-2 py-1">{p.name} ✕</button>)}</div> : null}
                    <div className="flex items-end gap-2">
                      <label className="cursor-pointer rounded-md border border-line px-2 py-2 text-[12px]">Photo<input type="file" accept="image/jpeg,image/png,image/webp,image/heic" className="hidden" multiple onChange={(e) => addFiles(e.target.files)} /></label>
                      <textarea className="min-h-[42px] flex-1 rounded-md border border-line px-2 py-2 text-[13px]" rows={2} maxLength={1500} value={body} onChange={(e) => setBody(e.target.value)} placeholder={`Text ${thread.customer.firstName || "customer"}`} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send(); }} />
                      <button type="button" disabled={busy || (!body.trim() && !photos.length)} onClick={() => void send()} className="rounded-md bg-accent px-4 py-2 text-[13px] font-bold disabled:opacity-40">Send</button>
                    </div>
                  </>
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function InboxPage() {
  return <Suspense fallback={null}><InboxInner /></Suspense>;
}
