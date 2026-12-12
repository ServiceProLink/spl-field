"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { SettingsNav } from "@/components/settings-nav";

type Connector = { kind: string; enabled: boolean; secretMasked: string; webhookPath: string; lastReceivedAt: string | null; lastError: string | null };
type WebForm = { url: string; urlWithToken: string; token: string; autoReplyEnabled: boolean; fields: string[] };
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
  const [webForm, setWebForm] = useState<WebForm | null>(null);
  const [showToken, setShowToken] = useState(false);
  function load() {
    api<{ connectors: Connector[]; events: EventRow[] }>("/integrations").then((data) => { setConnectors(data.connectors); setEvents(data.events); }).catch(() => undefined);
    api<{ webForm: WebForm }>("/settings/web-form").then((data) => setWebForm(data.webForm)).catch(() => undefined);
  }
  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(what + " copied.");
    } catch {
      setMessage("Couldn't copy. Select the text and copy it by hand.");
    }
  }
  async function saveWebForm(path: string, init: RequestInit, done: string) {
    try {
      const data = await api<{ webForm: WebForm }>(path, init);
      setWebForm(data.webForm);
      setMessage(done);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't save.");
    }
  }
  useEffect(() => { load(); }, []);
  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div>
        <h1 className="text-2xl font-medium">Integrations</h1>
        <p className="text-xs text-muted">Every connector is off until you turn it on. A test lead is sample data and is not texted.</p>
        {webForm ? (
          <section className="mt-3 rounded-lg border border-line bg-white p-4" data-testid="web-form-settings">
            <h2 className="text-sm font-medium">Website form</h2>
            <p className="mt-1 text-[12px] text-muted">Point your website&apos;s contact or quote form here and each submission lands in Pipeline &gt; New Lead, color coded by what&apos;s missing. Repeat customers (same email or phone) are linked, not duplicated.</p>
            <label className="mt-2 grid gap-1 text-[12px]">Form URL (includes your private token)
              <div className="flex gap-2">
                <input readOnly className="h-8 min-w-0 flex-1 rounded-full border border-line bg-paper px-3 text-[11px]" value={showToken ? webForm.urlWithToken : webForm.url + "?token=••••••"} aria-label="Website form URL" />
                <button type="button" className="rounded-full bg-accent px-3 text-[11px] text-white" onClick={() => void copy(webForm.urlWithToken, "Form URL")}>Copy</button>
              </div>
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
              <span>Token {showToken ? <code className="rounded bg-paper px-1">{webForm.token}</code> : "••••••" + webForm.token.slice(-4)}</span>
              <button type="button" className="text-accent" onClick={() => setShowToken((value) => !value)}>{showToken ? "Hide" : "Show"}</button>
              <button type="button" className="text-accent" onClick={() => void copy(webForm.token, "Token")}>Copy token</button>
              <button type="button" className="rounded-full border border-line px-3 py-1 text-[11px]" onClick={() => { if (window.confirm("Make a new token? Forms using the old link will stop sending leads until you update them.")) void saveWebForm("/settings/web-form/regenerate", { method: "POST" }, "New token made. Update the link on your website."); }}>Regenerate token</button>
            </div>
            <div className="mt-3 flex items-start justify-between gap-3 rounded-md bg-paper p-2">
              <div className="text-[12px]">
                <p className="font-medium">Auto-reply for missing info</p>
                <p className="text-muted">Off by default. When on, a brand-new customer who leaves out their phone, address or project gets one short email asking only for what&apos;s missing. Existing customers never get it, and it still follows your outbound sending settings.</p>
              </div>
              <button type="button" role="switch" aria-checked={webForm.autoReplyEnabled} aria-label="Auto-reply for missing info" data-testid="web-form-auto-reply" className={`mt-1 h-5 w-9 shrink-0 rounded-full ${webForm.autoReplyEnabled ? "bg-accent" : "bg-line"}`}
                onClick={() => void saveWebForm("/settings/web-form", { method: "PATCH", body: JSON.stringify({ autoReplyEnabled: !webForm.autoReplyEnabled }) }, webForm.autoReplyEnabled ? "Auto-reply is off." : "Auto-reply is on for brand-new website leads.")} />
            </div>
            <p className="mt-2 text-[11px] text-muted">Fields: {webForm.fields.join(", ")}. JSON or a normal HTML form both work. Leave a hidden &quot;_gotcha&quot; field empty to catch spam bots.</p>
            <pre className="mt-2 overflow-auto rounded bg-paper p-2 text-[10px]">{`<form method="post" action="${showToken ? webForm.urlWithToken : webForm.url + "?token=YOUR_TOKEN"}">
  <input name="name" />
  <input name="email" type="email" />
  <input name="phone" />
  <input name="address" />
  <input name="project_type" />
  <textarea name="notes"></textarea>
  <input name="_gotcha" style="display:none" />
</form>`}</pre>
          </section>
        ) : null}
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
