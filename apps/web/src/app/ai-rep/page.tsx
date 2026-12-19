"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { fromZonedInput, toZonedInput } from "@/lib/zoned";
import { RoutePlanner, RouteWhy, type RouteNote } from "@/components/route-planner";
import { companyTz, useCompanyTimeZone } from "@/lib/company-tz";

type Summary = {
  id: string;
  leadId: string | null;
  lead: { number: string; name: string; phone: string | null; email: string | null; source: string | null } | null;
  channel: string;
  status: string;
  statusLabel: string;
  step: string;
  facts: { service: string | null; sqft: number | null; sqftNote: string | null; city: string | null; postalCode: string | null; inArea: boolean | null; timeline: string | null };
  handoffReason: string | null;
  firstResponseMs: number | null;
  lastMessage: { body: string; author: string; at: string } | null;
  messageCount: number;
  pendingDrafts: number;
  updatedAt: string;
};
type Hold = { estimateId: string; number: string; customerName: string; start: string | null; end: string | null; label: string | null; estimatorName: string | null; estimatorId: string | null; conversationId: string | null; route: RouteNote };
type Detail = Summary & {
  takenOverBy: string | null;
  estimate: { id: string; number: string; scheduledStart: string | null; status: string; hold: string | null; holdLabel: string | null; route: RouteNote } | null;
  job: { id: string; number: string; status: string } | null;
  pipeline: { key: string; label: string; done: boolean }[];
  messages: { id: string; direction: string; author: string; authorName: string; body: string; delivery: string; originalBody: string | null; approvedBy: string | null; createdAt: string }[];
  offeredSlots: { start: string; label: string }[];
  suggestions: string[];
  simulator: boolean;
};
type Overview = {
  available: boolean;
  simulator: boolean;
  provider: { provider: string; live: boolean; note: string };
  outbound: string;
  settings: { enabled: boolean; agentName: string; replyMode: "auto" | "approve"; reviewAfterComplete: boolean };
  holds: Hold[];
  conversations: Summary[];
  stats: { total: number; active: number; booked: number; pendingConfirmation: number; pendingDrafts: number; needsOffice: number; takenOver: number; avgFirstResponseMs: number | null };
};

const CHANNEL: Record<string, string> = { text: "Text", email: "Email", chat: "Web chat", dm: "Social DM", call: "Call" };
const TONE: Record<string, string> = {
  active: "bg-tint text-accent",
  booked: "bg-[#e8f5e9] text-[#1b5e20]",
  pending_confirmation: "bg-[#fff3e0] text-[#8a4b00] ring-1 ring-[#e0a000]",
  handed_off: "bg-[#fff3e0] text-[#8a4b00]",
  taken_over: "bg-[#ede7f6] text-[#4527a0]",
  closed: "bg-search text-muted",
};
const DELIVERY: Record<string, string> = { pending_approval: "Draft · needs approval", discarded: "Discarded", blocked: "Blocked (outbound off)", draft: "Draft", sent: "Sent", failed: "Failed" };
const time = (iso: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: companyTz() }).format(new Date(iso));

export default function AiRepPage() {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const [overview, setOverview] = useState<Overview | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [filter, setFilter] = useState("all");
  const [message, setMessage] = useState("");
  const [reply, setReply] = useState("");
  const [leadSays, setLeadSays] = useState("");
  const [busy, setBusy] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [moving, setMoving] = useState<{ estimateId: string; at: string } | null>(null);
  const [planning, setPlanning] = useState<string | null>(null);
  const [test, setTest] = useState({ channel: "text", firstName: "Sam", message: "Hi, I'd like a quote for my garage floor" });

  const load = useCallback(async (focus?: string | null) => {
    try {
      const data = await api<Overview>("/ai/rep");
      setOverview(data);
      const pick = focus ?? selected ?? data.conversations[0]?.id ?? null;
      setSelected(pick);
      if (pick) setDetail((await api<{ conversation: Detail }>(`/ai/conversations/${pick}`)).conversation);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Didn't load.");
    }
  }, [selected]);

  useEffect(() => {
    const focus = new URLSearchParams(window.location.search).get("c");
    void load(focus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function open(id: string) {
    setSelected(id);
    setDetail((await api<{ conversation: Detail }>(`/ai/conversations/${id}`)).conversation);
  }

  async function act(path: string, body?: Record<string, unknown>) {
    if (!detail) return;
    setBusy(true);
    setMessage("");
    try {
      const data = await api<{ conversation: Detail }>(`/ai/conversations/${detail.id}/${path}`, { method: "POST", body: JSON.stringify(body ?? {}) });
      setDetail(data.conversation);
      const fresh = await api<Overview>("/ai/rep");
      setOverview(fresh);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }

  async function holdAct(estimateId: string, action: "confirm" | "reschedule" | "decline", body: Record<string, unknown> = {}) {
    setBusy(true);
    setMessage("");
    try {
      await api(`/ai/holds/${estimateId}/${action}`, { method: "POST", body: JSON.stringify(body) });
      setMoving(null);
      setMessage(action === "decline" ? "Hold declined. The time is free again and the lead is marked Needs office." : "Confirmed. The estimate is booked, the lead is Won, and the confirmation went to the outbox.");
      await load(selected);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }

  function HoldActions({ hold }: { hold: { estimateId: string; start: string | null } }) {
    const isMoving = moving?.estimateId === hold.estimateId;
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" size="sm" disabled={busy} onClick={() => void holdAct(hold.estimateId, "confirm")}>Confirm</Button>
        {isMoving ? (
          <>
            <input aria-label="New time" type="datetime-local" className="h-7 rounded border border-line px-1 text-[11px]" value={moving.at} onChange={(event) => setMoving({ estimateId: hold.estimateId, at: event.target.value })} />
            <Button type="button" size="sm" variant="outline" disabled={busy || !moving.at} onClick={() => void holdAct(hold.estimateId, "reschedule", { start: fromZonedInput(moving.at, companyTz()) })}>Book new time</Button>
          </>
        ) : (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setMoving({ estimateId: hold.estimateId, at: toZonedInput(hold.start, companyTz()) })}>Reschedule</Button>
        )}
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { if (window.confirm("Decline this time? The slot is freed and the office follows up with the lead.")) void holdAct(hold.estimateId, "decline"); }}>Decline</Button>
      </div>
    );
  }

  async function startTest() {
    setBusy(true);
    setMessage("");
    try {
      const data = await api<{ conversation: Detail }>("/ai/simulate-lead", { method: "POST", body: JSON.stringify(test) });
      setTestOpen(false);
      await load(data.conversation.id);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't start.");
    } finally {
      setBusy(false);
    }
  }

  if (overview && !overview.available) {
    return (
      <div>
        <h1 className="text-2xl font-medium">AI rep</h1>
        <p className="mt-2 text-xs text-muted">The AI rep is a Phase 2 feature and is not turned on for this install.</p>
      </div>
    );
  }

  const list = (overview?.conversations ?? []).filter((item) => filter === "all" || (filter === "drafts" ? item.pendingDrafts > 0 : item.status === filter));

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-medium">AI rep</h1>
          <p className="mt-1 text-xs text-muted">
            Answers new leads in seconds by text, email, web chat, social DM and phone, qualifies them and holds an estimate time for the office to confirm. Take over any conversation at any time.
          </p>
        </div>
        <div className="flex gap-2">
          {overview?.simulator ? <Button type="button" onClick={() => setTestOpen((value) => !value)}>+ Test lead</Button> : null}
          <Button asChild variant="outline"><Link href="/settings/ai-rep">Rules and hours</Link></Button>
        </div>
      </div>

      {overview ? (
        <p className="mt-2 rounded border border-dashed border-[#e0b000] bg-[#fffbea] px-3 py-2 text-[12px] text-[#5c4300]">
          <b>{overview.settings.enabled ? `${overview.settings.agentName} is on.` : "The AI rep is off for this company."}</b> Replies: <b>{overview.settings.replyMode === "approve" ? "office approves each reply" : "auto-send"}</b> (change in Rules and hours). {overview.outbound === "live" ? (overview.settings.replyMode === "approve" ? "Approved replies go out through GoHighLevel." : "Auto-send replies go out through GoHighLevel during business and quiet hours.") : <>Every AI message goes to the outbox as <b>{overview.outbound}</b>: nothing reaches GoHighLevel or a real person until outbound texting is on.</>}
          {overview.simulator ? " Leads here are fake and their replies are simulated." : ""} Engine: {overview.provider.live ? "AI model" : "built-in demo engine (no AI key, no cost)"}.
        </p>
      ) : null}

      {testOpen ? (
        <div className="mt-3 grid gap-2 rounded-lg border border-line bg-white p-3 text-[12px] sm:grid-cols-[140px_140px_1fr_auto]">
          <label className="grid gap-1">Channel
            <select className="h-8 rounded border border-line px-2" value={test.channel} onChange={(event) => setTest({ ...test, channel: event.target.value })}>
              {Object.entries(CHANNEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="grid gap-1">First name
            <input className="h-8 rounded border border-line px-2" value={test.firstName} onChange={(event) => setTest({ ...test, firstName: event.target.value })} />
          </label>
          <label className="grid gap-1">What the lead wrote
            <input className="h-8 rounded border border-line px-2" value={test.message} onChange={(event) => setTest({ ...test, message: event.target.value })} />
          </label>
          <div className="flex items-end"><Button type="button" disabled={busy} onClick={() => void startTest()}>Send fake lead</Button></div>
        </div>
      ) : null}

      {overview ? (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
          {[
            ["Conversations", String(overview.stats.total)],
            ["AI handling", String(overview.stats.active)],
            ["Replies to approve", String(overview.stats.pendingDrafts)],
            ["Holds to confirm", String(overview.stats.pendingConfirmation)],
            ["Estimates booked", String(overview.stats.booked)],
            ["Needs office", String(overview.stats.needsOffice + overview.stats.takenOver)],
            ["Avg first reply", overview.stats.avgFirstResponseMs === null ? "–" : `${(overview.stats.avgFirstResponseMs / 1000).toFixed(1)}s`],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg border border-line bg-white px-3 py-2">
              <p className="text-[10px] uppercase text-muted">{label}</p>
              <p className="text-lg font-medium">{value}</p>
            </div>
          ))}
        </div>
      ) : null}

      {message ? <p className="mt-2 rounded bg-tint px-3 py-2 text-xs">{message}</p> : null}

      {overview?.holds.length ? (
        <section className="mt-3 rounded-lg border border-[#e0a000] bg-[#fffbea] p-3">
          <h2 className="text-sm font-semibold text-[#5c4300]">Pending confirmation ({overview.holds.length})</h2>
          <p className="text-[11px] text-[#5c4300]">The AI rep is holding these times on the estimator&apos;s calendar. They aren&apos;t booked, and the lead isn&apos;t Won, until the office confirms.</p>
          <ul className="mt-2 space-y-2">
            {overview.holds.map((hold) => (
              <li key={hold.estimateId} className="rounded border border-line bg-white px-3 py-2 text-[12px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <b>{hold.customerName}</b> · {hold.label ?? "no time"} · {hold.estimatorName ?? "no estimator"} ·{" "}
                    <Link href={`/estimates/${hold.estimateId}`}>{hold.number}</Link>
                    {hold.conversationId ? <> · <button type="button" className="text-accent" onClick={() => void open(hold.conversationId!)}>Conversation</button></> : null}
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <HoldActions hold={hold} />
                    <Button type="button" size="sm" variant="outline" onClick={() => setPlanning(planning === hold.estimateId ? null : hold.estimateId)}>{planning === hold.estimateId ? "Hide route" : "Route & map"}</Button>
                  </span>
                </div>
                {hold.route ? <div className="mt-1"><RouteWhy route={hold.route} /></div> : null}
                {planning === hold.estimateId ? (
                  <div className="mt-2 border-t border-dashed border-line pt-2">
                    <RoutePlanner estimateId={hold.estimateId} held onDone={(text) => { setMessage(text); setPlanning(null); void load(selected); }} />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="mt-3 grid gap-3 lg:grid-cols-[320px_1fr]">
        <div className="rounded-lg border border-line bg-white">
          <div className="flex flex-wrap gap-1 border-b border-line p-2">
            {[["all", "All"], ["drafts", "Replies to approve"], ["pending_confirmation", "Holds"], ["active", "AI handling"], ["handed_off", "Needs office"], ["taken_over", "Taken over"], ["booked", "Booked"]].map(([value, label]) => (
              <button key={value} type="button" className={`rounded-full px-2.5 py-1 text-[11px] ${filter === value ? "bg-tint font-semibold" : "text-muted hover:bg-search"}`} onClick={() => setFilter(value)}>{label}</button>
            ))}
          </div>
          <ul className="max-h-[640px] overflow-y-auto">
            {list.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => void open(item.id)} className={`block w-full border-b border-line px-3 py-2 text-left text-[12px] hover:bg-search ${selected === item.id ? "bg-tint" : ""}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{item.lead?.name ?? "Lead"}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${TONE[item.status] ?? ""}`}>{item.statusLabel}</span>
                  </div>
                  <p className="text-[11px] text-muted">{CHANNEL[item.channel] ?? item.channel} · {item.lead?.number} · {time(item.updatedAt)}</p>
                  {item.pendingDrafts ? <p className="mt-0.5 inline-block rounded-full bg-[#fffbea] px-2 text-[10px] font-semibold text-[#8a4b00] ring-1 ring-[#e0b000]">{item.pendingDrafts} reply to approve</p> : null}
                  <p className="mt-0.5 line-clamp-2 text-[11px]">{item.lastMessage?.body}</p>
                </button>
              </li>
            ))}
            {list.length === 0 ? <li className="px-3 py-6 text-center text-xs text-muted">No conversations here.</li> : null}
          </ul>
        </div>

        {detail ? (
          <div className="rounded-lg border border-line bg-white">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line p-3">
              <div>
                <p className="text-sm font-semibold">{detail.lead?.name} <span className="font-normal text-muted">· {detail.lead?.number} · {CHANNEL[detail.channel]}</span></p>
                <p className="text-[11px] text-muted">{detail.lead?.source} {detail.lead?.phone ? `· ${detail.lead.phone}` : ""} {detail.lead?.email ? `· ${detail.lead.email}` : ""}</p>
                {detail.handoffReason ? <p className="mt-1 text-[11px] font-semibold text-[#8a4b00]">{detail.handoffReason}</p> : null}
                {detail.takenOverBy ? <p className="mt-1 text-[11px] font-semibold text-[#4527a0]">{detail.takenOverBy} took over. The AI rep is paused.</p> : null}
              </div>
              <div className="flex gap-2">
                {detail.status === "active" || detail.status === "handed_off" || detail.status === "booked" || detail.status === "pending_confirmation" ? (
                  <Button type="button" variant="danger" disabled={busy} onClick={() => void act("takeover")}>Take over</Button>
                ) : null}
                {detail.status === "taken_over" || detail.status === "handed_off" ? (
                  <Button type="button" variant="outline" disabled={busy} onClick={() => void act("release")}>Hand back to AI</Button>
                ) : null}
              </div>
            </div>

            <ol className="flex flex-wrap gap-1 border-b border-line px-3 py-2 text-[11px]">
              {detail.pipeline.map((step) => (
                <li key={step.key} className={`rounded-full px-2 py-0.5 ${step.done ? "bg-[#e8f5e9] font-semibold text-[#1b5e20]" : "bg-search text-muted"}`}>{step.done ? "✓ " : ""}{step.label}</li>
              ))}
              {detail.estimate ? <li className="ml-auto"><Link className="font-semibold text-accent" href={`/estimates/${detail.estimate.id}`}>Open {detail.estimate.number}</Link></li> : null}
              {detail.job ? <li><Link className="font-semibold text-accent" href={`/jobs/${detail.job.id}`}>Open job {detail.job.number}</Link></li> : null}
            </ol>

            {detail.estimate?.hold === "pending" ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e0a000] bg-[#fffbea] px-3 py-2 text-[12px] text-[#5c4300]">
                <span><b>Pending confirmation:</b> the AI is holding {detail.estimate.holdLabel} for {detail.estimate.number}. Confirm to book it and mark the lead Won.{detail.estimate.route ? <span className="mt-0.5 block"><RouteWhy route={detail.estimate.route} /></span> : null}</span>
                <HoldActions hold={{ estimateId: detail.estimate.id, start: detail.estimate.scheduledStart }} />
              </div>
            ) : null}

            <div className="grid gap-0 md:grid-cols-[1fr_220px]">
              <div className="max-h-[520px] space-y-2 overflow-y-auto p-3">
                {detail.messages.map((item) =>
                  item.author === "system" ? (
                    <p key={item.id} className="text-center text-[11px] text-muted">{item.body}</p>
                  ) : (
                    <div key={item.id} className={`flex ${item.direction === "out" ? "justify-end" : "justify-start"}`}>
                      <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-[12px] ${item.delivery === "pending_approval" ? "border-2 border-dashed border-[#e0a000] bg-[#fffbea]" : item.delivery === "discarded" ? "bg-search text-muted line-through" : item.direction === "out" ? (item.author === "staff" ? "bg-[#ede7f6]" : "bg-tint") : "bg-search"}`}>
                        {editing?.id === item.id ? (
                          <textarea aria-label="Edit reply" className="h-24 w-72 max-w-full rounded border border-line bg-white p-2 text-[12px]" value={editing.body} onChange={(event) => setEditing({ id: item.id, body: event.target.value })} />
                        ) : (
                          <p className="whitespace-pre-wrap">{item.body}</p>
                        )}
                        <p className="mt-1 text-[10px] text-muted">
                          {item.authorName} · {time(item.createdAt)}
                          {item.direction === "out" ? <span className={`ml-1 rounded bg-white px-1 font-semibold uppercase ${item.delivery === "pending_approval" ? "text-[#8a4b00]" : "text-attention"}`}>{DELIVERY[item.delivery] ?? item.delivery}</span> : null}
                          {item.approvedBy && item.delivery !== "discarded" ? <span className="ml-1">· approved by {item.approvedBy}{item.originalBody ? " (edited)" : ""}</span> : null}
                          {item.approvedBy && item.delivery === "discarded" ? <span className="ml-1 no-underline">· discarded by {item.approvedBy}</span> : null}
                        </p>
                        {item.delivery === "pending_approval" ? (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {editing?.id === item.id ? (
                              <>
                                <Button type="button" size="sm" disabled={busy || !editing.body.trim()} onClick={() => void act(`drafts/${item.id}`, { action: "approve", body: editing.body }).then(() => setEditing(null))}>Approve edited</Button>
                                <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                              </>
                            ) : (
                              <>
                                <Button type="button" size="sm" disabled={busy} onClick={() => void act(`drafts/${item.id}`, { action: "approve" })}>Approve</Button>
                                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setEditing({ id: item.id, body: item.body })}>Edit</Button>
                                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void act(`drafts/${item.id}`, { action: "discard" })}>Discard</Button>
                              </>
                            )}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ),
                )}
              </div>
              <aside className="border-t border-line p-3 text-[11px] md:border-l md:border-t-0">
                <p className="text-[10px] font-semibold uppercase text-muted">Qualification</p>
                <dl className="mt-1 space-y-1">
                  <div><dt className="text-muted">Service</dt><dd>{detail.facts.service ?? "–"}</dd></div>
                  <div><dt className="text-muted">Size</dt><dd>{detail.facts.sqftNote ?? (detail.facts.sqft ? `${detail.facts.sqft} sq ft` : "–")}</dd></div>
                  <div><dt className="text-muted">Location</dt><dd>{[detail.facts.city, detail.facts.postalCode].filter(Boolean).join(" ") || "–"} {detail.facts.inArea === true ? <span className="text-[#1b5e20]">· in area</span> : detail.facts.inArea === false ? <span className="text-attention">· outside area</span> : null}</dd></div>
                  <div><dt className="text-muted">Timeline</dt><dd>{detail.facts.timeline ?? "–"}</dd></div>
                </dl>
                {detail.offeredSlots.length && detail.status === "active" ? (
                  <>
                    <p className="mt-3 text-[10px] font-semibold uppercase text-muted">Times offered</p>
                    <ul className="mt-1 space-y-0.5">{detail.offeredSlots.map((slot, index) => <li key={slot.start}>{index + 1}) {slot.label}</li>)}</ul>
                  </>
                ) : null}
              </aside>
            </div>

            {detail.status === "taken_over" || detail.status === "handed_off" ? (
              <div className="flex gap-2 border-t border-line p-3">
                <input className="h-9 flex-1 rounded-full border border-line px-3 text-[12px]" placeholder="Reply as the office (goes to the outbox)" value={reply} onChange={(event) => setReply(event.target.value)} />
                <Button type="button" disabled={busy || !reply.trim()} onClick={() => void act("reply", { body: reply }).then(() => setReply(""))}>Send</Button>
              </div>
            ) : null}

            {detail.simulator && detail.status === "active" ? (
              <div className="border-t border-dashed border-line bg-paper p-3">
                <p className="text-[10px] font-semibold uppercase text-muted">Demo: play the lead</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {detail.suggestions.map((text) => (
                    <button key={text} type="button" disabled={busy} className="rounded-full border border-line bg-white px-2.5 py-1 text-[11px] hover:bg-tint" onClick={() => void act("simulate", { body: text })}>{text}</button>
                  ))}
                </div>
                <div className="mt-2 flex gap-2">
                  <input className="h-8 min-w-0 flex-1 rounded-full border border-line bg-white px-3 text-[12px]" placeholder="Or type what the lead says" value={leadSays} onChange={(event) => setLeadSays(event.target.value)} />
                  <Button type="button" size="sm" variant="outline" disabled={busy || !leadSays.trim()} onClick={() => void act("simulate", { body: leadSays }).then(() => setLeadSays(""))}>Lead replies</Button>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="rounded-lg border border-line bg-white p-6 text-center text-xs text-muted">Pick a conversation.</div>
        )}
      </div>
    </div>
  );
}
