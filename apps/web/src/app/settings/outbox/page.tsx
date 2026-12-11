"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { SettingsNav } from "@/components/settings-nav";

type Message = { id: string; channel: string; to: string | null; subject: string | null; body: string; html: string | null; status: string; attachmentName: string | null };

export default function OutboxPage() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [current, setCurrent] = useState<Message | null>(null);
  useEffect(() => {
    api<{ messages: Message[] }>("/outbox").then((data) => {
      setMessages(data.messages);
      setCurrent(data.messages.find((item) => item.channel === "email") ?? data.messages[0] ?? null);
    }).catch(() => setMessages([]));
  }, []);
  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div>
        <h1 className="text-2xl font-medium">Outbox preview</h1>
        <p className="text-xs text-muted">Every customer text and email the app recorded. Sent means it went out through GoHighLevel; blocked or draft means it was held and nothing was delivered.</p>
        <div className="mt-3 grid gap-3 lg:grid-cols-[240px_1fr]">
          <div className="rounded-lg border border-line bg-white">
            {messages.map((item) => (
              <button key={item.id} className="block w-full border-b border-line px-3 py-2 text-left text-[12px]" type="button" onClick={() => setCurrent(item)}>
                {item.channel} · {item.status}
                <span className="block text-[10px] text-muted">{item.subject || item.to}</span>
              </button>
            ))}
            {messages.length === 0 ? <p className="p-3 text-xs text-muted">No preview messages yet. Send an estimate to record one.</p> : null}
          </div>
          {current?.html ? <iframe title="Email preview" className="min-h-[480px] w-full rounded-lg border border-line bg-white" srcDoc={current.html} /> : <pre className="whitespace-pre-wrap rounded-lg border border-line bg-white p-4 text-[12px]">{current?.body}</pre>}
        </div>
      </div>
    </div>
  );
}
