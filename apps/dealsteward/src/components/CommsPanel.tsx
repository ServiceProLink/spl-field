"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CLIENT_MESSAGE_TEMPLATES } from "@serviceprolink/shared";
import { api } from "@/lib/api";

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

function statusLabel(message: Message): string {
  if (message.channel === "note" || message.direction === "note") return "Note";
  if (message.status === "draft") return "Draft · waiting for approval";
  if (message.status === "queued") return "Approved · waiting to send";
  if (message.direction === "inbound") return "From the client";
  if (message.status === "sent") return "Recorded";
  return message.status.replaceAll("_", " ");
}

export function CommsPanel({ dealId, partyId }: { dealId?: string; partyId?: string }) {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [active, setActive] = useState(partyId ?? "");
  const [body, setBody] = useState("");
  const [channel, setChannel] = useState<"sms" | "email">("sms");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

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

  async function saveDraft(template?: string) {
    if (!thread) return;
    setError("");
    setNotice("");
    try {
      await api("/dealsteward/messages/drafts", {
        method: "POST",
        body: JSON.stringify({ partyId: thread.party.id, channel, body, template }),
      });
      setBody("");
      setNotice("Saved as a draft. It stays here until someone approves it.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the draft.");
    }
  }

  return (
    <section className="mt-4 rounded-xl border border-line bg-panel p-4 shadow-[0_1px_2px_rgba(16,20,24,0.04)]" data-testid="comms-panel">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-[15px] font-semibold">Communication</h2>
          <p className="text-[13px] text-muted">Texts, emails, notes, and drafts. Nothing sends until you approve it.</p>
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
          <ul className="mt-3 space-y-2">
            {thread.messages.map((message) => (
              <li key={message.id} className={`rounded-lg px-3 py-2 text-sm ${message.direction === "inbound" ? "bg-sand" : "bg-paper"}`}>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{statusLabel(message)} · {message.channel}</p>
                {message.subject ? <p className="font-semibold">{message.subject}</p> : null}
                <p className="whitespace-pre-wrap">{message.body}</p>
                {message.status === "draft" ? (
                  <button
                    type="button"
                    className="mt-2 rounded-lg bg-teal px-3 py-1 text-xs font-bold text-white"
                    onClick={() => api(`/dealsteward/messages/${message.id}/approve`, { method: "POST", body: JSON.stringify({ confirm: true }) }).then(load).catch((err: Error) => setError(err.message))}
                  >
                    Approve
                  </button>
                ) : null}
              </li>
            ))}
            {thread.messages.length === 0 ? <li className="text-sm text-muted">No messages yet.</li> : null}
          </ul>
          {reminders.length > 0 ? (
            <div className="mt-4">
              <h3 className="text-sm font-semibold">Reminder drafts from the playbook</h3>
              <ul className="mt-2 space-y-2">
                {reminders.map((draft) => (
                  <li key={draft.id} className="rounded-lg border border-line px-3 py-2 text-sm">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-brass">Waiting for approval · {draft.recipientName}</p>
                    <p>{draft.body}</p>
                    {draft.partyId ? (
                      <button type="button" className="mt-1 text-xs font-semibold text-teal" onClick={() => api("/dealsteward/messages/drafts", { method: "POST", body: JSON.stringify({ partyId: draft.partyId, channel: draft.channel === "email" ? "email" : "sms", body: draft.body }) }).then(() => { setNotice("Copied into a message draft."); return load(); }).catch((err: Error) => setError(err.message))}>
                        Save as a message draft
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="mt-4 space-y-2">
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
              <button type="button" className="rounded-lg bg-teal px-3 py-1.5 text-sm font-bold text-white" data-testid="save-draft" onClick={() => saveDraft()}>Save draft</button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
