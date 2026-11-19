"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { SettingsNav } from "@/components/settings-nav";

type Connector = { kind: string; enabled: boolean; secretMasked: string; webhookPath: string; lastReceivedAt: string | null; lastError: string | null };
type EventRow = { id: string; connector: string; error: string | null; createdAt: string };

const COPY: Record<string, string> = {
  gohighlevel: "GoHighLevel ContactCreate, form, or opportunity webhook. Nothing is configured in GoHighLevel from this screen.",
  webhook: "Generic JSON for Zapier, Make, Facebook Lead Ads, website forms, or Thumbtack. Fields: firstName, lastName, phone, email, address1, city, source, notes, externalId.",
  email: "Forward Angi or Google Local Services notification mail to this parser. The raw message is stored for audit.",
};

export default function IntegrationsPage() {
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [message, setMessage] = useState("");
  function load() {
    api<{ connectors: Connector[]; events: EventRow[] }>("/integrations").then((data) => { setConnectors(data.connectors); setEvents(data.events); }).catch(() => undefined);
  }
  useEffect(() => { load(); }, []);
  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div>
        <h1 className="text-2xl font-medium">Integrations</h1>
        <p className="text-xs text-muted">Every connector is off until you turn it on. A test lead is sample data and is not texted.</p>
        <div className="mt-3 space-y-3">
          {connectors.map((item) => (
            <section key={item.kind} className="rounded-lg border border-line bg-white p-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-medium capitalize">{item.kind === "gohighlevel" ? "GoHighLevel" : item.kind}</h2>
                <button className={`h-5 w-9 rounded-full ${item.enabled ? "bg-accent" : "bg-line"}`} type="button" aria-label={`${item.kind} enabled`} onClick={() => void api(`/integrations/${item.kind}`, { method: "PATCH", body: JSON.stringify({ enabled: !item.enabled }) }).then(load)} />
              </div>
              <p className="mt-1 text-[12px] text-muted">{COPY[item.kind]}</p>
              <p className="mt-2 text-[12px]">Status {item.enabled ? "On" : "Off"} · Secret {item.secretMasked}</p>
              <p className="text-[12px]">URL {item.webhookPath}</p>
              <p className="text-[12px]">Last received {item.lastReceivedAt || "never"}{item.lastError ? ` · Error ${item.lastError}` : ""}</p>
              <div className="mt-2 flex gap-2">
                <button className="rounded-full border border-line px-3 py-1 text-[11px]" type="button" onClick={() => void api(`/integrations/${item.kind}`, { method: "PATCH", body: JSON.stringify({ regenerate: true }) }).then(load)}>Regenerate secret</button>
                <button className="rounded-full bg-accent px-3 py-1 text-[11px] text-white" type="button" onClick={() => void api(`/integrations/${item.kind}/test`, { method: "POST" }).then(() => { setMessage("Sample lead created in New Lead."); load(); })}>Send test lead</button>
              </div>
              {item.kind === "webhook" ? <pre className="mt-2 overflow-auto rounded bg-paper p-2 text-[10px]">{`<form method="post" action="${item.webhookPath}">\n  <input name="firstName" />\n  <input name="phone" />\n</form>`}</pre> : null}
            </section>
          ))}
        </div>
        {message ? <p className="mt-3 text-xs">{message}</p> : null}
        <h2 className="mt-4 text-sm font-medium">Error log</h2>
        <ul className="mt-2 text-[12px]">{events.map((event) => <li key={event.id}>{event.connector} · {event.error || "ok"} · {event.createdAt}</li>)}{events.length === 0 ? <li className="text-muted">No intake events yet.</li> : null}</ul>
      </div>
    </div>
  );
}
