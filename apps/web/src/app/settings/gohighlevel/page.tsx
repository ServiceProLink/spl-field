"use client";

import { useEffect, useState } from "react";
import { SettingsNav } from "@/components/settings-nav";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { api } from "@/lib/api";

type Connection = {
  mode: "mock" | "live";
  connected: boolean;
  locationId: string | null;
  tokenSaved: boolean;
  tokenHint: string | null;
  source: string | null;
  fromNumber: string | null;
  outboundEnabled: boolean;
  serverOutbound: boolean;
  effectiveOutbound: boolean;
  webhookUrl: string;
  leadWebhookUrl: string;
  webhookSecretHint: string | null;
  lastTestAt: string | null;
  lastTestResult: string | null;
  rateLimitedUntil: string | null;
  canEdit: boolean;
};

export default function GhlConnectionPage() {
  const [conn, setConn] = useState<Connection | null>(null);
  const [form, setForm] = useState({ locationId: "", token: "", fromNumber: "", outboundEnabled: false });
  const [message, setMessage] = useState("");
  const [secret, setSecret] = useState("");
  function load() {
    api<{ connection: Connection }>("/settings/ghl-connection").then((data) => {
      setConn(data.connection);
      setForm({ locationId: data.connection.locationId ?? "", token: "", fromNumber: data.connection.fromNumber ?? "", outboundEnabled: data.connection.outboundEnabled });
    }).catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't load."));
  }
  useEffect(load, []);
  async function run(fn: () => Promise<unknown>) {
    setMessage("");
    try {
      await fn();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
    }
  }
  const disabled = !conn?.canEdit;
  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div className="max-w-3xl">
        <h1 className="text-2xl font-medium">GoHighLevel connection</h1>
        <p className="text-xs text-muted">This company&apos;s own GoHighLevel location. Other companies on ServiceProLink never use it. The token is stored encrypted and is never shown again.</p>
        {conn ? (
          <>
            <div className="mt-3 flex flex-wrap gap-2 text-[11px]" data-testid="ghl-status">
              <span className={`rounded-full px-2 py-0.5 font-semibold ${conn.connected ? "bg-[#e8f3ec] text-[#2f6f4e]" : "bg-line text-muted"}`}>{conn.connected ? "Connected" : "Not connected"}</span>
              <span className="rounded-full border border-accent px-2 py-0.5 text-accent">{conn.mode === "mock" ? "Mock GoHighLevel (no real calls)" : "Live GoHighLevel"}</span>
              <span className={`rounded-full px-2 py-0.5 ${conn.effectiveOutbound ? "bg-accent text-white" : "bg-[#fdecee] text-attention"}`}>Outbound texts: {conn.effectiveOutbound ? "on" : "off"}</span>
              {conn.rateLimitedUntil ? <span className="rounded-full bg-[#fff4d6] px-2 py-0.5">Paused by GoHighLevel rate limit until {new Date(conn.rateLimitedUntil).toLocaleTimeString()}</span> : null}
              {conn.source === "env-migrated" ? <span className="rounded-full bg-tint px-2 py-0.5">Moved from server settings</span> : null}
            </div>
            <section className="mt-4 grid gap-3 rounded-lg border border-line bg-white p-4">
              <div><Label htmlFor="loc">Location id</Label><Input id="loc" disabled={disabled} value={form.locationId} onChange={(event) => setForm({ ...form, locationId: event.target.value })} /></div>
              <div>
                <Label htmlFor="pit">Private integration token</Label>
                <Input id="pit" disabled={disabled} type="password" value={form.token} onChange={(event) => setForm({ ...form, token: event.target.value })} placeholder={conn.tokenSaved ? `Saved (${conn.tokenHint}). Paste a new one to replace it.` : "Paste the token from GoHighLevel → Settings → Private Integrations"} />
              </div>
              <div><Label htmlFor="from">Texts come from</Label><Input id="from" disabled={disabled} value={form.fromNumber} onChange={(event) => setForm({ ...form, fromNumber: event.target.value })} /></div>
              <label className="flex items-start gap-2 text-[12px]">
                <input type="checkbox" disabled={disabled} checked={form.outboundEnabled} onChange={(event) => setForm({ ...form, outboundEnabled: event.target.checked })} />
                <span>
                  Let ServiceProLink text this company&apos;s customers through GoHighLevel.
                  <span className="block text-[11px] text-muted">Both this switch and the server-wide switch must be on. Server-wide outbound is <b>{conn.serverOutbound ? "on" : "off"}</b>{conn.serverOutbound ? "" : ", so nothing is sent from this build no matter what this box says"}.</span>
                </span>
              </label>
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={disabled} onClick={() => void run(async () => {
                  await api("/settings/ghl-connection", { method: "PUT", body: JSON.stringify(form) });
                  setMessage("Saved.");
                  load();
                })}>Save</Button>
                <Button type="button" variant="outline" disabled={disabled} onClick={() => void run(async () => {
                  const data = await api<{ ok: boolean; message: string }>("/settings/ghl-connection/test", { method: "POST" });
                  setMessage(data.message);
                  load();
                })}>Test connection</Button>
                <Button type="button" variant="ghost" disabled={disabled || !conn.connected} onClick={() => void run(async () => {
                  if (!window.confirm("Disconnect GoHighLevel? The saved token is deleted.")) return;
                  await api("/settings/ghl-connection", { method: "DELETE" });
                  setMessage("Disconnected. The token was deleted.");
                  load();
                })}>Disconnect</Button>
              </div>
              {!conn.canEdit ? <p className="text-[11px] text-muted">Only an owner can change this.</p> : null}
              {conn.lastTestAt ? <p className="text-[11px] text-muted">Last test {new Date(conn.lastTestAt).toLocaleString()}: {conn.lastTestResult}</p> : null}
            </section>
            <section className="mt-4 rounded-lg border border-line bg-white p-4 text-[12px]">
              <h2 className="text-sm font-medium">Webhooks (paste into GoHighLevel workflows)</h2>
              <p className="mt-2">Job and message events: <span className="font-mono">{conn.webhookUrl}</span></p>
              <p className="text-[11px] text-muted">Routed to this company by its location id. Header X-Webhook-Secret: {conn.webhookSecretHint ?? "not set"}</p>
              <p className="mt-2">New leads: <span className="font-mono">{conn.leadWebhookUrl}</span></p>
              <p className="mt-1 text-[11px] text-muted">GoHighLevel workflows cannot sign the body. Paste this URL and send the lead-connector secret as header X-Lead-Secret (or X-Webhook-Secret, Authorization: Bearer, or ?token=). HMAC x-lead-signature still works. Copy the connector secret from Settings → Integrations.</p>
              <div className="mt-2 flex items-center gap-2">
                <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => void run(async () => {
                  const data = await api<{ secret: string }>("/settings/ghl-connection/webhook-secret", { method: "POST" });
                  setSecret(data.secret);
                  load();
                })}>New webhook secret</Button>
                {secret ? <span className="break-all font-mono text-[11px]">Copy now, shown once: {secret}</span> : null}
              </div>
            </section>
          </>
        ) : null}
        {message ? <p className="mt-3 text-xs" data-testid="ghl-message">{message}</p> : null}
      </div>
    </div>
  );
}
