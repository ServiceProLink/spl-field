"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { companyTz } from "@/lib/company-tz";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Delivery = { id: string; event: string; statusCode: number | null; ok: boolean; durationMs: number | null; error: string | null; createdAt: string };
type Hook = { id: string; name: string; targetUrl: string; secretHint: string; events: string[]; enabled: boolean; createdAt: string; lastDelivery: Delivery | null };
type EventInfo = { event: string; label: string };
type Payload = { webhooks: Hook[]; events: EventInfo[]; max: number };
type Draft = { id: string | null; name: string; targetUrl: string; events: string[] };

function when(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: companyTz() }).format(date);
}

/**
 * Settings > Integrations: send signed messages to Zapier, Make, n8n or your own endpoint when something happens
 * (new lead, estimate sent / approved, job scheduled / completed, invoice paid). Owner and office staff only: for anyone
 * else the API says no and this card stays hidden.
 */
export function OutboundWebhooksCard() {
  const [data, setData] = useState<Payload | null>(null);
  const [hidden, setHidden] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [newSecret, setNewSecret] = useState<{ id: string; name: string; secret: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [log, setLog] = useState<Delivery[]>([]);

  function load() {
    return api<Payload>("/settings/webhooks").then(setData).catch(() => setHidden(true));
  }
  useEffect(() => {
    void load();
  }, []);

  if (hidden) return null;
  if (!data) return <section className="mt-3 rounded-lg border border-line bg-white p-4 text-xs text-muted" data-testid="outbound-webhooks">Loading outbound webhooks…</section>;

  async function run<T>(work: () => Promise<T>, done?: string): Promise<T | null> {
    setBusy(true);
    try {
      const result = await work();
      if (done) setMessage(done);
      return result;
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
      return null;
    } finally {
      setBusy(false);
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

  async function save() {
    if (!draft) return;
    const body = JSON.stringify({ name: draft.name, targetUrl: draft.targetUrl, events: draft.events });
    if (draft.id) {
      const done = await run(() => api("/settings/webhooks/" + draft.id, { method: "PATCH", body }), "Webhook saved.");
      if (done) {
        setDraft(null);
        await load();
      }
      return;
    }
    const created = await run(() => api<{ webhook: Hook; secret: string }>("/settings/webhooks", { method: "POST", body }), "Webhook added. Copy the signing secret now; you can always copy it again here.");
    if (created) {
      setNewSecret({ id: created.webhook.id, name: created.webhook.name, secret: created.secret });
      setDraft(null);
      await load();
    }
  }

  async function toggle(hook: Hook) {
    await run(() => api("/settings/webhooks/" + hook.id, { method: "PATCH", body: JSON.stringify({ enabled: !hook.enabled }) }), hook.enabled ? "Paused. Nothing is sent until you turn it back on." : "On. New events will be sent.");
    await load();
  }

  async function copySecret(hook: Hook) {
    const result = await run(() => api<{ secret: string }>("/settings/webhooks/" + hook.id + "/secret"));
    if (result) await copy(result.secret, "Signing secret");
  }

  async function rotate(hook: Hook) {
    if (!window.confirm("Make a new signing secret for " + hook.name + "? Anything still using the old secret will fail to verify until you paste the new one.")) return;
    const result = await run(() => api<{ secret: string }>("/settings/webhooks/" + hook.id + "/rotate-secret", { method: "POST" }), "New signing secret made. Copy it now.");
    if (result) {
      setNewSecret({ id: hook.id, name: hook.name, secret: result.secret });
      await load();
    }
  }

  async function sendTest(hook: Hook) {
    const result = await run(() => api<{ delivery: Delivery }>("/settings/webhooks/" + hook.id + "/test", { method: "POST" }));
    if (result) {
      setMessage(result.delivery.ok ? "Test sent. Your endpoint answered " + result.delivery.statusCode + "." : "Test failed: " + (result.delivery.error || "no answer") + ".");
      await load();
      if (open === hook.id) await showLog(hook.id, true);
    }
  }

  async function remove(hook: Hook) {
    if (!window.confirm("Delete " + hook.name + " and its delivery history? This can't be undone.")) return;
    const done = await run(() => api("/settings/webhooks/" + hook.id, { method: "DELETE" }), "Webhook deleted.");
    if (done) {
      if (open === hook.id) setOpen(null);
      await load();
    }
  }

  async function showLog(id: string, keepOpen = false) {
    if (open === id && !keepOpen) {
      setOpen(null);
      return;
    }
    const result = await run(() => api<{ deliveries: Delivery[] }>("/settings/webhooks/" + id + "/deliveries"));
    if (result) {
      setLog(result.deliveries);
      setOpen(id);
    }
  }

  const atMax = data.webhooks.length >= data.max;
  const toggleEvent = (event: string) => setDraft((current) => (current ? { ...current, events: current.events.includes(event) ? current.events.filter((item) => item !== event) : [...current.events, event] } : current));

  return (
    <section className="mt-3 rounded-lg border border-line bg-white p-4" data-testid="outbound-webhooks">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium">Outbound webhooks (Zapier / Make)</h2>
          <p className="mt-1 text-[12px] text-muted">Send a message to Zapier, Make, n8n or your own endpoint when something happens here: a new lead, an estimate sent or approved, a job scheduled or completed, an invoice paid. In Zapier or Make, start with a &quot;Catch Hook&quot; step and paste its address below. Every message is signed so your tool can tell it came from us.</p>
        </div>
        {!draft ? <Button type="button" size="sm" data-testid="add-webhook" disabled={busy || atMax} onClick={() => setDraft({ id: null, name: "", targetUrl: "", events: ["lead.created"] })}>Add webhook</Button> : null}
      </div>

      {newSecret ? (
        <div className="mt-3 rounded-md border border-line bg-paper p-3 text-[12px]" data-testid="webhook-new-secret">
          <p className="font-medium">Signing secret for {newSecret.name}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <code className="break-all rounded bg-white px-2 py-1 text-[11px]">{newSecret.secret}</code>
            <Button type="button" size="sm" onClick={() => void copy(newSecret.secret, "Signing secret")}>Copy</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setNewSecret(null)}>Hide</Button>
          </div>
          <p className="mt-1 text-[11px] text-muted">Each message has an X-SPL-Signature header: sha256= followed by HMAC-SHA256 of the X-SPL-Timestamp, a dot, and the raw body, using this secret. You only need it if your tool checks signatures.</p>
        </div>
      ) : null}

      {draft ? (
        <div className="mt-3 rounded-md border border-line p-3" data-testid="webhook-form">
          <p className="text-[12px] font-medium">{draft.id ? "Edit webhook" : "New webhook"}</p>
          <label className="mt-2 block text-[12px] font-semibold">Label
            <Input data-testid="webhook-name" maxLength={60} placeholder="Zapier new leads" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </label>
          <label className="mt-2 block text-[12px] font-semibold">Web address (URL)
            <Input data-testid="webhook-url" inputMode="url" autoCapitalize="none" placeholder="https://hooks.zapier.com/hooks/catch/…" value={draft.targetUrl} onChange={(event) => setDraft({ ...draft, targetUrl: event.target.value })} />
          </label>
          <p className="mt-1 text-[11px] text-muted">Must start with https:// and be a public address.</p>
          <fieldset className="mt-2">
            <legend className="text-[12px] font-semibold">Send me a message when</legend>
            <div className="mt-1 grid gap-1 sm:grid-cols-2">
              {data.events.map((item) => (
                <label key={item.event} className="flex items-center gap-2 text-[12px]">
                  <input type="checkbox" data-testid={"webhook-event-" + item.event} checked={draft.events.includes(item.event)} onChange={() => toggleEvent(item.event)} />
                  <span>{item.label} <code className="text-[10px] text-muted">{item.event}</code></span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="mt-3 flex gap-2">
            <Button type="button" size="sm" data-testid="save-webhook" disabled={busy || !draft.name.trim() || !draft.targetUrl.trim() || draft.events.length === 0} onClick={() => void save()}>{draft.id ? "Save changes" : "Add webhook"}</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </div>
      ) : null}

      <ul className="mt-3 divide-y divide-line rounded-lg border border-line" data-testid="webhook-list">
        {data.webhooks.map((hook) => (
          <li key={hook.id} className="px-3 py-3 text-[12px]" data-testid="webhook-row">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium">{hook.name}</p>
                <p className="truncate text-muted">{hook.targetUrl}</p>
                <p className="mt-1 flex flex-wrap gap-1">
                  {hook.events.map((event) => <span key={event} className="rounded-full border border-line bg-paper px-2 py-0.5 text-[10px]">{event}</span>)}
                </p>
                <p className="mt-1 text-[11px] text-muted">
                  Secret {hook.secretHint} ·{" "}
                  {hook.lastDelivery ? <span className={hook.lastDelivery.ok ? "text-complete" : "text-attention"}>Last message {hook.lastDelivery.ok ? "worked" : "failed"} ({when(hook.lastDelivery.createdAt)})</span> : "Nothing sent yet"}
                </p>
              </div>
              <button type="button" role="switch" aria-checked={hook.enabled} aria-label={"Send events to " + hook.name} data-testid="webhook-enabled" disabled={busy} className={"mt-1 h-5 w-9 shrink-0 rounded-full " + (hook.enabled ? "bg-accent" : "bg-line")} onClick={() => void toggle(hook)} />
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Button type="button" size="sm" variant="outline" data-testid="webhook-test" disabled={busy} onClick={() => void sendTest(hook)}>Send test</Button>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setDraft({ id: hook.id, name: hook.name, targetUrl: hook.targetUrl, events: hook.events })}>Edit</Button>
              <Button type="button" size="sm" variant="outline" data-testid="webhook-copy-secret" disabled={busy} onClick={() => void copySecret(hook)}>Copy secret</Button>
              <Button type="button" size="sm" variant="outline" data-testid="webhook-rotate" disabled={busy} onClick={() => void rotate(hook)}>Rotate secret</Button>
              <Button type="button" size="sm" variant="outline" data-testid="webhook-log-toggle" aria-expanded={open === hook.id} disabled={busy} onClick={() => void showLog(hook.id)}>{open === hook.id ? "Hide recent messages" : "Recent messages"}</Button>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void remove(hook)}>Delete</Button>
            </div>
            {open === hook.id ? (
              <ul className="mt-2 divide-y divide-line rounded-md border border-line bg-paper" data-testid="webhook-deliveries">
                {log.map((row) => (
                  <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-2 py-1.5 text-[11px]">
                    <span className={row.ok ? "font-medium text-complete" : "font-medium text-attention"}>{row.ok ? "Worked" : "Failed"}</span>
                    <code>{row.event}</code>
                    <span>{row.statusCode ?? "no answer"}</span>
                    <span className="text-muted">{row.durationMs ?? 0} ms · {when(row.createdAt)}</span>
                    {row.error ? <span className="basis-full text-muted">{row.error}</span> : null}
                  </li>
                ))}
                {log.length === 0 ? <li className="px-2 py-2 text-[11px] text-muted">No messages yet. Press Send test.</li> : null}
              </ul>
            ) : null}
          </li>
        ))}
        {data.webhooks.length === 0 ? <li className="px-3 py-3 text-[12px] text-muted">No webhooks yet. Press Add webhook to connect Zapier, Make or n8n.</li> : null}
      </ul>
      <p className="mt-2 text-[11px] text-muted">Up to {data.max} webhooks. Failed messages aren&apos;t retried; the last 50 for each webhook are kept here. Messages include the customer&apos;s contact details, so only connect tools you trust.</p>
      {message ? <p className="mt-2 text-[12px]" role="status">{message}</p> : null}
    </section>
  );
}
