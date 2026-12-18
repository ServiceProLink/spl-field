"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, CalendarCheck, Plus, Trash2, Users } from "lucide-react";
import { api } from "@/lib/api";
import { displayAddress, formatWhen } from "@/lib/format";
import { Avatar, EmptyState, PageHeader, Panel, SkeletonRows } from "@/components/ui";

type Channel = {
  id: string;
  kind: "team" | "direct" | "group";
  title: string;
  memberIds: string[] | null;
  memberNames: string[] | null;
  lastMessage: { body: string; authorName: string | null; createdAt: string; kind: string } | null;
  unread: number;
};

type Message = {
  id: string;
  kind: string;
  authorId: string;
  authorName: string;
  authorRole: string | null;
  mine: boolean;
  body: string;
  deleted: boolean;
  dealId: string | null;
  dealAddress: string | null;
  eventId: string | null;
  createdAt: string;
};

type Person = { id: string; name: string; roleLabel: string };

const POLL_MS = 8000;

function channelDetail(channel: Channel): string {
  if (channel.kind === "team") return "Everyone at the brokerage";
  if (channel.kind === "group") return (channel.memberNames ?? []).join(", ");
  return "Direct message";
}

export default function TeamChatPage() {
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [activeId, setActiveId] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [picker, setPicker] = useState<"" | "direct" | "group">("");
  const [people, setPeople] = useState<Person[]>([]);
  const [groupName, setGroupName] = useState("");
  const [groupMembers, setGroupMembers] = useState<string[]>([]);
  const [canModerate, setCanModerate] = useState(false);
  const bottom = useRef<HTMLDivElement | null>(null);
  const lastStamp = useRef("");

  const loadChannels = useCallback(() => api<{ channels: Channel[] }>("/dealsteward/team-chat").then((data) => {
    setChannels(data.channels);
    return data.channels;
  }), []);

  useEffect(() => {
    loadChannels()
      .then((list) => {
        if (typeof window !== "undefined" && window.matchMedia("(min-width: 768px)").matches && list[0]) setActiveId((current) => current || list[0].id);
      })
      .catch((err: Error) => setError(err.message));
    api<{ viewer: { key?: string } }>("/dealsteward/bootstrap").then((boot) => setCanModerate(boot.viewer.key !== undefined && boot.viewer.key !== "agent")).catch(() => setCanModerate(false));
    const timer = window.setInterval(() => void loadChannels().catch(() => undefined), POLL_MS * 2);
    return () => window.clearInterval(timer);
  }, [loadChannels]);

  const openChannel = useCallback(async (channelId: string) => {
    const data = await api<{ messages: Message[] }>("/dealsteward/team-chat/" + channelId + "/messages?limit=100");
    setMessages(data.messages);
    lastStamp.current = data.messages.at(-1)?.createdAt ?? "";
    await api("/dealsteward/team-chat/" + channelId + "/read", { method: "POST" });
    setChannels((list) => (list ?? []).map((channel) => (channel.id === channelId ? { ...channel, unread: 0 } : channel)));
    window.dispatchEvent(new Event("ds-team-chat-read"));
  }, []);

  useEffect(() => {
    if (!activeId) return;
    setError("");
    openChannel(activeId).catch((err: Error) => setError(err.message));
    const timer = window.setInterval(async () => {
      try {
        const query = lastStamp.current ? "?after=" + encodeURIComponent(lastStamp.current) : "";
        const data = await api<{ messages: Message[] }>("/dealsteward/team-chat/" + activeId + "/messages" + query);
        if (data.messages.length) {
          setMessages((current) => [...current, ...data.messages.filter((message) => !current.some((item) => item.id === message.id))]);
          lastStamp.current = data.messages.at(-1)!.createdAt;
          await api("/dealsteward/team-chat/" + activeId + "/read", { method: "POST" });
          window.dispatchEvent(new Event("ds-team-chat-read"));
        }
      } catch {
        /* keep polling */
      }
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [activeId, openChannel]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  async function send(event?: React.FormEvent) {
    event?.preventDefault();
    const body = draft.trim();
    if (!body || !activeId || sending) return;
    setSending(true);
    setError("");
    try {
      const saved = await api<{ message: Message }>("/dealsteward/team-chat/" + activeId + "/messages", { method: "POST", body: JSON.stringify({ body }) });
      setMessages((current) => [...current, saved.message]);
      lastStamp.current = saved.message.createdAt;
      setDraft("");
      void loadChannels();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send that message.");
    } finally {
      setSending(false);
    }
  }

  async function remove(message: Message) {
    try {
      await api("/dealsteward/team-chat/" + activeId + "/messages/" + message.id, { method: "DELETE" });
      setMessages((current) => current.map((item) => (item.id === message.id ? { ...item, deleted: true, body: "" } : item)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete that message.");
    }
  }

  async function openPicker(kind: "direct" | "group") {
    setPicker(kind);
    setGroupName("");
    setGroupMembers([]);
    if (!people.length) {
      try {
        setPeople((await api<{ people: Person[] }>("/dealsteward/team-chat/people")).people);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load the team.");
      }
    }
  }

  async function startDirect(personId: string) {
    try {
      const opened = await api<{ channel: Channel }>("/dealsteward/team-chat/direct", { method: "POST", body: JSON.stringify({ userId: personId }) });
      setPicker("");
      await loadChannels();
      setActiveId(opened.channel.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open that conversation.");
    }
  }

  async function createGroup(event: React.FormEvent) {
    event.preventDefault();
    try {
      const made = await api<{ channel: Channel }>("/dealsteward/team-chat/groups", { method: "POST", body: JSON.stringify({ name: groupName, memberIds: groupMembers }) });
      setPicker("");
      await loadChannels();
      setActiveId(made.channel.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the group.");
    }
  }

  const active = (channels ?? []).find((channel) => channel.id === activeId) ?? null;

  return (
    <div data-testid="team-chat-screen" className="mx-auto max-w-5xl">
      <PageHeader title="Team chat" detail="Message your agents, brokers, and coordinators. Team chat stays inside DealSteward. Nothing here is texted or emailed to clients." />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      <div className="grid gap-4 md:grid-cols-[280px_minmax(0,1fr)]">
        <div className={activeId ? "hidden md:block" : ""}>
          <div className="mb-2 flex gap-2">
            <button type="button" className="flex items-center gap-1 rounded-full bg-teal px-3 py-1.5 text-[13px] font-semibold text-white" onClick={() => void openPicker("direct")} data-testid="team-chat-new-direct"><Plus size={14} /> New message</button>
            <button type="button" className="flex items-center gap-1 rounded-full bg-panel px-3 py-1.5 text-[13px] font-medium text-ink ring-1 ring-line" onClick={() => void openPicker("group")} data-testid="team-chat-new-group"><Users size={14} /> New group</button>
          </div>
          {picker ? (
            <Panel className="mb-3 p-3">
              {picker === "direct" ? (
                <ul className="max-h-64 overflow-y-auto" data-testid="team-chat-people">
                  {people.map((person) => (
                    <li key={person.id}>
                      <button type="button" className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] hover:bg-paper" onClick={() => void startDirect(person.id)}>
                        <Avatar name={person.name} size="sm" />
                        <span className="flex-1">{person.name}</span>
                        <span className="text-[11px] text-muted">{person.roleLabel}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <form onSubmit={createGroup} className="space-y-2">
                  <input className="w-full rounded-lg border border-line px-3 py-1.5 text-[13px]" placeholder="Group name" value={groupName} onChange={(event) => setGroupName(event.target.value)} maxLength={60} required />
                  <ul className="max-h-48 overflow-y-auto">
                    {people.map((person) => (
                      <li key={person.id}>
                        <label className="flex items-center gap-2 px-1 py-1 text-[13px]">
                          <input type="checkbox" checked={groupMembers.includes(person.id)} onChange={(event) => setGroupMembers((current) => (event.target.checked ? [...current, person.id] : current.filter((value) => value !== person.id)))} />
                          <span className="flex-1">{person.name}</span>
                          <span className="text-[11px] text-muted">{person.roleLabel}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  <button className="rounded-full bg-teal px-3 py-1.5 text-[13px] font-semibold text-white" disabled={!groupMembers.length}>Create group</button>
                </form>
              )}
              <button type="button" className="mt-2 text-[12px] text-muted" onClick={() => setPicker("")}>Cancel</button>
            </Panel>
          ) : null}
          {channels === null ? <Panel className="p-4"><SkeletonRows /></Panel> : (
            <Panel>
              {channels.length === 0 ? <EmptyState title="No conversations yet" detail="Start one with New message." /> : channels.map((channel) => (
                <button key={channel.id} type="button" onClick={() => setActiveId(channel.id)} className={"flex w-full items-start gap-3 border-b border-line px-3 py-2.5 text-left last:border-b-0 transition-colors " + (channel.id === activeId ? "bg-paper" : "hover:bg-paper")} data-testid={"team-channel-" + channel.kind}>
                  <Avatar name={channel.title} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-[13px] font-medium">{channel.title}</span>
                      {channel.unread > 0 ? <span className="shrink-0 rounded-full bg-coral px-1.5 text-[10px] font-semibold text-white">{channel.unread}</span> : null}
                    </span>
                    <span className="block truncate text-[12px] text-muted">{channel.lastMessage ? (channel.lastMessage.authorName ? channel.lastMessage.authorName + ": " : "") + channel.lastMessage.body : channelDetail(channel)}</span>
                  </span>
                </button>
              ))}
            </Panel>
          )}
        </div>
        <div className={activeId ? "" : "hidden md:block"}>
          {active ? (
            <Panel className="flex h-[calc(100dvh-19rem)] min-h-[360px] flex-col md:h-[70vh]">
              <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
                <button type="button" className="rounded-md p-1 text-muted md:hidden" aria-label="Back to conversations" onClick={() => setActiveId("")}><ArrowLeft size={18} /></button>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold">{active.title}</span>
                  <span className="block truncate text-[12px] text-muted">{channelDetail(active)}</span>
                </span>
              </div>
              <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3" data-testid="team-chat-messages">
                {messages.length === 0 ? <EmptyState title="No messages yet" detail="Say hello to the team." /> : messages.map((message) => (
                  <div key={message.id} className={"flex " + (message.mine ? "justify-end" : "justify-start")}>
                    <div className={"max-w-[80%] rounded-2xl px-3 py-2 text-[13px] " + (message.kind === "booking" ? "bg-[#f3eef8] text-ink" : message.mine ? "bg-teal text-white" : "bg-paper text-ink")}>
                      {!message.mine ? <p className="mb-0.5 text-[11px] font-semibold opacity-80">{message.authorName}{message.authorRole ? " · " + message.authorRole : ""}</p> : null}
                      {message.deleted ? <p className="italic opacity-70">Message deleted</p> : (
                        <>
                          {message.kind === "booking" ? <p className="flex items-start gap-1.5"><CalendarCheck size={14} className="mt-0.5 shrink-0" /><span>{message.body}</span></p> : <p className="whitespace-pre-wrap break-words">{message.body}</p>}
                          {message.kind === "booking" ? <Link href="/calendar" className="mt-1 block text-[11px] font-semibold underline">Open calendar</Link> : null}
                          {message.dealId ? <Link href={"/deals/" + message.dealId} className="mt-1 block text-[11px] font-semibold underline">{message.dealAddress ? displayAddress(message.dealAddress) : "Open deal"}</Link> : null}
                        </>
                      )}
                      <p className="mt-1 flex items-center gap-2 text-[10px] opacity-70">
                        <span>{formatWhen(message.createdAt)}</span>
                        {!message.deleted && (message.mine || canModerate) ? <button type="button" aria-label="Delete message" onClick={() => void remove(message)}><Trash2 size={11} /></button> : null}
                      </p>
                    </div>
                  </div>
                ))}
                <div ref={bottom} />
              </div>
              <form onSubmit={send} className="flex items-end gap-2 border-t border-line px-3 py-2.5">
                <textarea
                  className="max-h-32 min-h-[40px] flex-1 resize-none rounded-xl border border-line px-3 py-2 text-[13px]"
                  placeholder={"Message " + active.title}
                  value={draft}
                  maxLength={4000}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                  data-testid="team-chat-input"
                />
                <button className="rounded-full bg-teal px-4 py-2 text-[13px] font-semibold text-white disabled:opacity-50" disabled={!draft.trim() || sending}>Send</button>
              </form>
            </Panel>
          ) : (
            <Panel className="hidden h-[70vh] items-center justify-center md:flex"><EmptyState title="Pick a conversation" detail="Or start a new message." /></Panel>
          )}
        </div>
      </div>
    </div>
  );
}
