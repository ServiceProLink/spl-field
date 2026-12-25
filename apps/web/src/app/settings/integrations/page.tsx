"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { SettingsNav } from "@/components/settings-nav";
import { OutboundWebhooksCard } from "@/components/outbound-webhooks";
import { ConsentBasisCard } from "@/components/consent-basis-card";

type Connector = { kind: string; enabled: boolean; secretMasked: string; webhookPath: string; webhookUrl?: string; authHint?: string; tokenHeader?: string; lastReceivedAt: string | null; lastError: string | null };
type WebForm = { url: string; urlWithToken: string; token: string; autoReplyEnabled: boolean; fields: string[] };
type InboundEmailRow = { id: string; fromEmail: string | null; fromName: string | null; subject: string | null; action: "lead_created" | "lead_updated" | "customer_note" | "ignored"; reason: string | null; leadId: string | null; customerId: string | null; filled: string[]; createdAt: string };
type InboundEmail = { url: string; urlWithToken: string; token: string; tokenHeader: string; enabled: boolean; autoReplyEnabled: boolean; fields: string[]; setup: { name: string; steps: string }[]; recent: InboundEmailRow[] };
type LeadAlerts = { enabled: boolean; phone: string; phoneE164: string; textingConnected: boolean; textingLive: boolean };
type EventRow = { id: string; connector: string; error: string | null; createdAt: string };

const COPY: Record<string, string> = {
  gohighlevel: "GoHighLevel ContactCreate, form, or opportunity webhook. Workflows can post with the connector secret in a header; HMAC signatures still work.",
  webhook: "Generic JSON for Zapier, Make, Facebook Lead Ads, website forms, or Thumbtack. Fields: firstName, lastName, phone, email, address1, city, source, notes, externalId.",
  email: "Forward Angi or Google Local Services notification mail to this parser. The raw message is stored for audit.",
};

export default function IntegrationsPage() {
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [message, setMessage] = useState("");
  const [webForm, setWebForm] = useState<WebForm | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [inbound, setInbound] = useState<InboundEmail | null>(null);
  const [showInboundToken, setShowInboundToken] = useState(false);
  const [alerts, setAlerts] = useState<LeadAlerts | null>(null);
  const [alertPhone, setAlertPhone] = useState("");
  const [alertBusy, setAlertBusy] = useState(false);
  const [freshSecret, setFreshSecret] = useState<{ kind: string; secret: string } | null>(null);
  function load() {
    api<{ connectors: Connector[]; events: EventRow[] }>("/integrations").then((data) => { setConnectors(data.connectors); setEvents(data.events); }).catch(() => undefined);
    api<{ webForm: WebForm }>("/settings/web-form").then((data) => setWebForm(data.webForm)).catch(() => undefined);
    api<{ inboundEmail: InboundEmail }>("/settings/inbound-email").then((data) => setInbound(data.inboundEmail)).catch(() => undefined);
    api<{ leadAlerts: LeadAlerts }>("/settings/lead-alerts").then((data) => { setAlerts(data.leadAlerts); setAlertPhone(data.leadAlerts.phone); }).catch(() => undefined);
  }
  async function saveAlerts(body: { enabled?: boolean; phone?: string }, done: string) {
    setAlertBusy(true);
    try {
      const data = await api<{ leadAlerts: LeadAlerts }>("/settings/lead-alerts", { method: "PATCH", body: JSON.stringify(body) });
      setAlerts(data.leadAlerts);
      setAlertPhone(data.leadAlerts.phone);
      setMessage(done);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't save.");
    } finally {
      setAlertBusy(false);
    }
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
  async function saveInbound(path: string, init: RequestInit, done: string) {
    try {
      const data = await api<{ inboundEmail: InboundEmail }>(path, init);
      setInbound(data.inboundEmail);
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
        <div className="mt-3"><ConsentBasisCard /></div>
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
            <p className="mt-2 text-[11px] text-muted">Fields: {webForm.fields.join(", ")}. JSON or a normal HTML form both work. Leave a hidden &quot;_gotcha&quot; field empty to catch spam bots. Add unchecked sms_consent, call_consent and email_consent boxes plus the disclosure text.</p>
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
        {inbound ? (
          <section className="mt-3 rounded-lg border border-line bg-white p-4" data-testid="inbound-email-settings">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-medium">Inbound email</h2>
                <p className="mt-1 text-[12px] text-muted">Forward customer email here. New inquiries land in Pipeline &gt; New Lead, color coded by what&apos;s missing. Replies from a customer with an open lead fill in only the blanks (phone, address, project) and flip the card to Ready. Existing customers get a note, not a duplicate lead. Receipts, invoices, ad notices, newsletters, no-reply senders, vendor and SEO pitches, and your own address are skipped.</p>
              </div>
              <button type="button" role="switch" aria-checked={inbound.enabled} aria-label="Inbound email on" data-testid="inbound-email-enabled" className={"mt-1 h-5 w-9 shrink-0 rounded-full " + (inbound.enabled ? "bg-accent" : "bg-line")}
                onClick={() => void saveInbound("/settings/inbound-email", { method: "PATCH", body: JSON.stringify({ enabled: !inbound.enabled }) }, inbound.enabled ? "Inbound email is off." : "Inbound email is on.")} />
            </div>
            <p className="mt-1 text-[12px]">Status {inbound.enabled ? "On" : "Off"}</p>
            <label className="mt-2 grid gap-1 text-[12px]">Webhook URL (POST, includes your private token)
              <div className="flex gap-2">
                <input readOnly className="h-8 min-w-0 flex-1 rounded-full border border-line bg-paper px-3 text-[11px]" value={showInboundToken ? inbound.urlWithToken : inbound.url + "?token=••••••"} aria-label="Inbound email webhook URL" />
                <button type="button" className="rounded-full bg-accent px-3 text-[11px] text-white" onClick={() => void copy(inbound.urlWithToken, "Webhook URL")}>Copy</button>
              </div>
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
              <span>Token {showInboundToken ? <code className="rounded bg-paper px-1">{inbound.token}</code> : "••••••" + inbound.token.slice(-4)}</span>
              <button type="button" className="text-accent" onClick={() => setShowInboundToken((value) => !value)}>{showInboundToken ? "Hide" : "Show"}</button>
              <button type="button" className="text-accent" onClick={() => void copy(inbound.token, "Token")}>Copy token</button>
              <span className="text-muted">or send it in an {inbound.tokenHeader} header</span>
              <button type="button" className="rounded-full border border-line px-3 py-1 text-[11px]" onClick={() => { if (window.confirm("Make a new token? Forwarders using the old one will stop until you update them.")) void saveInbound("/settings/inbound-email/regenerate", { method: "POST" }, "New token made. Update your forwarder."); }}>Regenerate token</button>
            </div>
            <div className="mt-3 flex items-start justify-between gap-3 rounded-md bg-paper p-2">
              <div className="text-[12px]">
                <p className="font-medium">Replies: draft first (recommended)</p>
                <p className="text-muted">Off by default, so a person reviews every reply (use &quot;Draft missing-info reply&quot; on the lead). When on, a brand-new email lead that&apos;s missing info gets one short email asking only for what&apos;s missing. Never for existing customers, at most once per lead, and it still follows your outbound sending settings.</p>
              </div>
              <button type="button" role="switch" aria-checked={inbound.autoReplyEnabled} aria-label="Inbound email auto-reply" data-testid="inbound-email-auto-reply" className={"mt-1 h-5 w-9 shrink-0 rounded-full " + (inbound.autoReplyEnabled ? "bg-accent" : "bg-line")}
                onClick={() => void saveInbound("/settings/inbound-email", { method: "PATCH", body: JSON.stringify({ autoReplyEnabled: !inbound.autoReplyEnabled }) }, inbound.autoReplyEnabled ? "Back to draft-first. No automatic replies." : "Auto-reply is on for brand-new email leads.")} />
            </div>
            <h3 className="mt-3 text-[12px] font-medium">How to forward your email here</h3>
            <ul className="mt-1 space-y-1 text-[11px] text-muted">
              {inbound.setup.map((item) => <li key={item.name}><span className="font-medium">{item.name}:</span> {item.steps}</li>)}
            </ul>
            <p className="mt-2 text-[11px] text-muted">JSON or form fields: {inbound.fields.join(", ")}. Mailgun and Postmark field names work as-is.</p>
            <h3 className="mt-3 text-[12px] font-medium">Recent emails</h3>
            <ul className="mt-1 text-[11px]">
              {inbound.recent.map((row) => (
                <li key={row.id} className="border-t border-line py-1">
                  <span className={row.action === "ignored" ? "text-muted" : "font-medium"}>{row.action === "lead_created" ? "New lead" : row.action === "lead_updated" ? "Lead updated" + (row.filled.length ? " (" + row.filled.join(", ") + ")" : "") : row.action === "customer_note" ? "Customer note" : "Skipped"}</span>
                  {" · "}{row.fromName || row.fromEmail || "unknown sender"}{row.subject ? " · " + row.subject : ""}{row.action === "ignored" && row.reason ? " · " + row.reason.replace(/_/g, " ") : ""}{" · "}{new Date(row.createdAt).toLocaleString()}
                </li>
              ))}
              {inbound.recent.length === 0 ? <li className="text-muted">No emails yet.</li> : null}
            </ul>
          </section>
        ) : null}
        {alerts ? (
          <section className="mt-3 rounded-lg border border-line bg-white p-4" data-testid="lead-text-alerts">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-medium">Lead text alerts</h2>
                <p className="mt-1 text-[12px] text-muted">Also send text (SMS) alerts for new leads and customer emails. Texts go out alongside the app push notifications, using your connected texting setup (GoHighLevel). Covers new website form leads, new email leads, leads that become Ready, and emails from existing customers.</p>
              </div>
              <button type="button" role="switch" disabled={alertBusy} aria-checked={alerts.enabled} aria-label="Also send text (SMS) alerts for new leads and customer emails" data-testid="lead-text-alerts-enabled" className={"mt-1 h-5 w-9 shrink-0 rounded-full " + (alerts.enabled ? "bg-accent" : "bg-line")}
                onClick={() => void saveAlerts(alerts.enabled ? { enabled: false } : { enabled: true, phone: alertPhone }, alerts.enabled ? "Text alerts are off. App push alerts continue." : "Text alerts are on.")} />
            </div>
            <p className="mt-1 text-[12px]">Status {alerts.enabled ? "On" : "Off"}</p>
            <p className="mt-1 text-[12px]">Also send text (SMS) alerts for new leads and customer emails</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input type="tel" inputMode="tel" autoComplete="tel" data-testid="lead-text-alerts-phone" aria-label="Phone number for text alerts" placeholder="(850) 860-1181" className="h-8 w-48 rounded-full border border-line bg-paper px-3 text-[12px]" value={alertPhone} onChange={(event) => setAlertPhone(event.target.value)} />
              <button type="button" disabled={alertBusy || alertPhone.trim() === alerts.phone} data-testid="lead-text-alerts-save" className="rounded-full bg-accent px-3 py-1 text-[11px] text-white disabled:opacity-50" onClick={() => void saveAlerts({ phone: alertPhone }, "Alert number saved.")}>Save</button>
            </div>
            <p className="mt-2 text-[11px] text-muted">Turn it on only if you want texts in addition to the app alerts. It is off until you choose. {alerts.enabled && !alerts.textingLive ? "Heads up: texting isn't live for this company yet, so no texts will go out until outbound texting is turned on." : ""}</p>
          </section>
        ) : null}
        <OutboundWebhooksCard />
        <div className="mt-3 space-y-3">
          {connectors.map((item) => (
            <section key={item.kind} className="rounded-lg border border-line bg-white p-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-medium capitalize">{item.kind === "gohighlevel" ? "GoHighLevel" : item.kind}</h2>
                <button className={`h-5 w-9 rounded-full ${item.enabled ? "bg-accent" : "bg-line"}`} type="button" aria-label={`${item.kind} enabled`} onClick={() => void api(`/integrations/${item.kind}`, { method: "PATCH", body: JSON.stringify({ enabled: !item.enabled }) }).then(load)} />
              </div>
              <p className="mt-1 text-[12px] text-muted">{COPY[item.kind]}</p>
              <p className="mt-2 text-[12px]">Status {item.enabled ? "On" : "Off"} · Secret {item.secretMasked}</p>
              <p className="text-[12px]">URL <span className="font-mono">{item.webhookUrl || item.webhookPath}</span>
                {item.webhookUrl ? <button type="button" className="ml-2 text-accent" onClick={() => void copy(item.webhookUrl!, "Webhook URL")}>Copy</button> : null}
              </p>
              {item.kind === "gohighlevel" ? (
                <div className="mt-2 rounded-md bg-paper p-2 text-[11px] text-muted" data-testid="ghl-lead-webhook-setup">
                  <p>{item.authHint}</p>
                  <p className="mt-1">Ready to paste: POST <span className="font-mono text-ink">{item.webhookUrl || item.webhookPath}</span> with header <span className="font-mono text-ink">{item.tokenHeader ?? "X-Lead-Secret"}: YOUR_SECRET</span></p>
                  {freshSecret?.kind === "gohighlevel" ? <p className="mt-1 font-mono text-ink">Copy now, shown once: {freshSecret.secret}</p> : null}
                </div>
              ) : null}
              <p className="text-[12px]">Last received {item.lastReceivedAt || "never"}{item.lastError ? ` · Error ${item.lastError}` : ""}</p>
              <div className="mt-2 flex gap-2">
                <button className="rounded-full border border-line px-3 py-1 text-[11px]" type="button" onClick={() => void api<{ secret: string }>(`/integrations/${item.kind}/secret`, { method: "POST" }).then((data) => { setFreshSecret({ kind: item.kind, secret: data.secret }); setMessage("New secret made. Copy it now; it is shown once."); load(); })}>Regenerate secret</button>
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
