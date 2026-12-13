"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Mail, MessageSquare, StickyNote } from "lucide-react";
import { CLIENT_MESSAGE_TEMPLATES } from "@serviceprolink/shared";
import { api } from "@/lib/api";
import { formatMessageTime, messageDayLabel } from "@/lib/format";

type Message = {
  id: string;
  direction: string;
  channel: string;
  body: string;
  subject: string | null;
  status: string;
  createdAt: string;
};
type Thread = { party: { id: string; name: string; role: string }; messages: Message[] };
type Reminder = { id: string; partyId?: string | null; recipientName: string; body: string; channel: string };

function isNote(message: Message): boolean {
  return message.channel === "note" || message.direction === "note";
}

function isDraft(message: Message): boolean {
  return message.status === "draft" || message.status === "queued";
}

export function CommsPanel({ dealId, partyId }: { dealId?: string; partyId?: string }) {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [active, setActive] = useState(partyId ?? "");
  const [body, setBody] = useState("");
  const [channel, setChannel] = useState<"sms" | "email">("sms");
  const [editing, setEditing] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const scroller = useRef<HTMLDivElement>(null);

  async function load() {
    if (partyId) {
      const data = await api<{ person: { id: string; name: string; role: string }; messages: Message[]; reminderDrafts: Reminder[] }>(`/dealsteward/people/${partyId}`);
      setThreads([{ party: data.person, messages: data.messages }]);
      setReminders(data.reminderDrafts);
      setActive(data.person.id);
      return;
    }
    if (!dealId) return;
    const [box, queued] = await Promise.all([
      api<{ threads: Thread[] }>(`/dealsteward/deals/${dealId}/threads`),
      api<{ drafts: Reminder[] }>(`/dealsteward/deals/${dealId}/reminder-drafts`),
    ]);
    setThreads(box.threads);
    setReminders(queued.drafts);
    setActive((current) => current || box.threads[0]?.party.id || "");
  }

  useEffect(() => {
    load().catch((err: Error) => setError(err.message));
  }, [dealId, partyId]);

  const thread = threads.find((item) => item.party.id === active) ?? threads[0];
  const history = (thread?.messages ?? [])
    .filter((message) => message.status !== "discarded" && !isDraft(message))
    .slice()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const drafts = (thread?.messages ?? [])
    .filter((message) => isDraft(message))
    .slice()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [thread?.party.id, history.length, history.at(-1)?.id]);

  async function saveDraft(template?: string) {
    if (!thread) return;
    setError("");
    setNotice("");
    try {
      if (editing && !template) {
        await api(`/dealsteward/messages/${editing}`, { method: "PATCH", body: JSON.stringify({ body }) });
        setEditing("");
      } else {
        await api("/dealsteward/messages/drafts", {
          method: "POST",
          body: JSON.stringify({ partyId: thread.party.id, channel, body, template }),
        });
      }
      setBody("");
      setNotice("Saved as a draft. It is not sent.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the draft.");
    }
  }

  function dayKey(value: string): string {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  }

  return (
    <section className="mt-4 rounded-xl border border-line bg-panel p-4 shadow-[0_1px_2px_rgba(16,20,24,0.04)]" data-testid="comms-panel">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-[15px] font-semibold">Communication</h2>
          <p className="text-[13px] text-muted">Oldest first, like a phone. Nothing sends until you approve it.</p>
        </div>
        {dealId ? <Link href={`/deals/${dealId}/comms`} className="text-sm font-semibold text-teal">Open the full thread</Link> : null}
      </div>
      {error ? <p className="mt-2 text-sm text-coral" role="alert">{error}</p> : null}
      {notice ? <p className="mt-2 text-sm text-teal">{notice}</p> : null}
      {threads.length > 1 ? (
        <div className="mt-3 flex gap-2 overflow-x-auto">
          {threads.map((item) => (
            <button key={item.party.id} type="button" className={`shrink-0 rounded-full px-3 py-1 text-sm ${item.party.id === thread?.party.id ? "bg-teal font-semibold text-white" : "bg-sand"}`} onClick={() => setActive(item.party.id)}>
              {item.party.name}
            </button>
          ))}
        </div>
      ) : null}
      {!thread ? <p className="mt-3 text-sm text-muted">No one is on this file yet. Add them from the deal's Comms page.</p> : (
        <>
          <div ref={scroller} className="mt-3 max-h-[28rem] space-y-2 overflow-y-auto rounded-xl bg-paper p-3" data-testid="message-thread">
            {history.length === 0 ? <p className="text-sm text-muted">No messages yet.</p> : null}
            {history.map((message, index) => {
              const previous = history[index - 1];
              const showDay = !previous || dayKey(previous.createdAt) !== dayKey(message.createdAt);
              const note = isNote(message);
              const inbound = message.direction === "inbound";
              const Icon = note ? StickyNote : message.channel === "email" ? Mail : MessageSquare;
              return (
                <div key={message.id}>
                  {showDay ? <p className="py-2 text-center text-[11px] font-medium text-faint">{messageDayLabel(message.createdAt)}</p> : null}
                  <div className={`flex ${note ? "justify-center" : inbound ? "justify-start" : "justify-end"}`} data-testid={`message-${message.id}`}>
                    <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${note ? "border border-dashed border-line bg-[#f7f4ee] text-ink" : inbound ? "rounded-bl-md bg-white text-ink" : "rounded-br-md bg-teal text-white"}`}>
                      {note ? <p className="text-[11px] font-semibold uppercase tracking-wide text-[#7a5410]">Note, not sent</p> : null}
                      {message.subject ? <p className="font-semibold">{message.subject}</p> : null}
                      <p className="whitespace-pre-wrap">{message.body}</p>
                      <p className={`mt-1 flex items-center gap-1 text-[11px] ${note || inbound ? "text-muted" : "text-white/80"}`}>
                        <Icon size={12} aria-hidden />
                        <span>{note ? "Note" : message.channel === "email" ? "Email" : "SMS"} · {formatMessageTime(message.createdAt)}</span>
                      </p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {drafts.map((message) => (
            <div key={message.id} className="mt-3 rounded-xl border border-[#e7d7b4] bg-[#fbf6ea] px-3 py-2 text-sm" data-testid={`draft-${message.id}`}>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#7a5410]">Draft, not sent · {message.channel === "email" ? "Email" : "SMS"}</p>
              {message.subject ? <p className="mt-1 font-semibold">{message.subject}</p> : null}
              <p className="mt-1 whitespace-pre-wrap">{message.body}</p>
              <p className="mt-1 text-[11px] text-muted">{formatMessageTime(message.createdAt)}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className="rounded-lg bg-teal px-3 py-1 text-xs font-bold text-white" onClick={() => api(`/dealsteward/messages/${message.id}/approve`, { method: "POST", body: JSON.stringify({ confirm: true }) }).then(load).catch((err: Error) => setError(err.message))}>Approve</button>
                <button type="button" className="rounded-lg border border-line bg-white px-3 py-1 text-xs font-semibold" onClick={() => { setEditing(message.id); setBody(message.body); setChannel(message.channel === "email" ? "email" : "sms"); }}>Edit</button>
                <button type="button" className="rounded-lg px-3 py-1 text-xs font-semibold text-coral" onClick={() => api(`/dealsteward/messages/${message.id}/discard`, { method: "POST" }).then(() => { if (editing === message.id) { setEditing(""); setBody(""); } return load(); }).catch((err: Error) => setError(err.message))}>Discard</button>
              </div>
            </div>
          ))}
          {reminders.length > 0 ? (
            <div className="mt-3">
              {reminders.map((draft) => (
                <div key={draft.id} className="mt-2 rounded-xl border border-dashed border-line px-3 py-2 text-sm">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-brass">Playbook draft, not sent · {draft.recipientName}</p>
                  <p className="mt-1">{draft.body}</p>
                  {draft.partyId ? (
                    <button type="button" className="mt-1 text-xs font-semibold text-teal" onClick={() => api("/dealsteward/messages/drafts", { method: "POST", body: JSON.stringify({ partyId: draft.partyId, channel: draft.channel === "email" ? "email" : "sms", body: draft.body }) }).then(() => { setNotice("Copied into a message draft."); return load(); }).catch((err: Error) => setError(err.message))}>
                      Save as a message draft
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
          <div className="mt-3 space-y-2 border-t border-line pt-3">
            {editing ? <p className="text-[12px] font-medium text-[#7a5410]">Editing a draft. Save keeps it unsent.</p> : null}
            <div className="flex flex-wrap gap-2">
              {CLIENT_MESSAGE_TEMPLATES.map((template) => (
                <button key={template.id} type="button" className="rounded-full border border-line px-3 py-1 text-xs font-semibold" data-testid={`template-${template.id}`} onClick={() => saveDraft(template.id)}>
                  {template.label}
                </button>
              ))}
            </div>
            <textarea className="h-20 w-full rounded-lg border border-line px-3 py-2 text-sm" placeholder={`Message ${thread.party.name}`} value={body} onChange={(event) => setBody(event.target.value)} data-testid="message-body" />
            <div className="flex flex-wrap gap-2">
              <select className="rounded-lg border border-line px-2 py-1 text-sm" value={channel} onChange={(event) => setChannel(event.target.value === "email" ? "email" : "sms")} aria-label="Channel">
                <option value="sms">Text</option>
                <option value="email">Email</option>
              </select>
              <button type="button" className="rounded-lg bg-teal px-3 py-1.5 text-sm font-bold text-white" data-testid="save-draft" onClick={() => saveDraft()}>{editing ? "Save edit" : "Save draft"}</button>
            </div>
            <p className="text-[11px] text-muted">Drafts stay unsent until you approve them. <a className="underline" href="/sms-terms">SMS terms</a>. Reply STOP to opt out.</p>
          </div>
        </>
      )}
    </section>
  );
}
