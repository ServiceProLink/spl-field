"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { API_URL, api, getToken } from "@/lib/api";
import { ProviderSettings, LeadEmailCard } from "@/components/OfficePanels";

type KeyRow = { id: string; label: string; prefix: string; revokedAt: string | null };
type Hook = { id: string; label: string; targetUrl: string; events: string[]; enabled: boolean };
type Delivery = { id: string; event: string; ok: boolean; statusCode: number | null; error: string | null; createdAt: string };

const EVENTS = ["deal.created", "deal.stage_changed", "contract.approved", "signature.completed", "listing_pack.approved", "document.reviewed", "showing.feedback_logged"];

export default function IntegrationsPage() {
  const router = useRouter();
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [freshKey, setFreshKey] = useState("");
  const [hooks, setHooks] = useState<Hook[]>([]);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [label, setLabel] = useState("Zapier");
  const [url, setUrl] = useState("");
  const [picked, setPicked] = useState<string[]>(["deal.created"]);
  const [error, setError] = useState("");
  const [canManage, setCanManage] = useState(false);

  async function load() {
    const [keyData, hookData] = await Promise.all([
      api<{ keys: KeyRow[]; inboundUrl: string }>("/dealsteward/integrations/api-keys"),
      api<{ webhooks: Hook[] }>("/dealsteward/integrations/webhooks"),
    ]);
    setKeys(keyData.keys);
    setHooks(hookData.webhooks);
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    api<{ viewer: { key?: string } }>("/dealsteward/bootstrap").then((boot) => {
      const allowed = boot.viewer.key === "managing_broker" || boot.viewer.key === "transaction_coordinator";
      setCanManage(allowed);
      if (!allowed) {
        setError("Only a managing broker or transaction coordinator can do that.");
        return;
      }
      return load();
    }).catch((err: Error) => setError(err.message));
  }, [router]);

  return (
    <div className="space-y-4">
      <div>
        <p className="text-xs uppercase tracking-[0.18em] text-brass">Brokerage</p>
        <h1 className="text-3xl">Integrations</h1>
        <p className="text-sm text-muted">Zapier or your CRM can post a new lead to {API_URL}/dealsteward/webhooks/inbound/lead with the API key as Authorization: Bearer. A lead missing a phone or email is flagged on the deal for follow-up. Each outbound delivery is signed and includes source dealsteward.</p>
      </div>
      {error ? <p className="text-sm text-coral">{error}</p> : null}
      {canManage ? <LeadEmailCard /> : null}
      <ProviderSettings />
      {freshKey ? <p className="rounded-xl bg-sand px-3 py-2 text-sm">Copy this key now. It will not be shown again: {freshKey}</p> : null}
      {canManage ? <>
      <section className="rounded-2xl border border-line bg-panel p-4">
        <h2 className="text-xl">API keys</h2>
        <form className="mt-2 flex gap-2" onSubmit={(event) => { event.preventDefault(); api<{ apiKey: string }>("/dealsteward/integrations/api-keys", { method: "POST", body: JSON.stringify({ label }) }).then((row) => { setFreshKey(row.apiKey); return load(); }).catch((err: Error) => setError(err.message)); }}>
          <input className="flex-1 rounded-lg border border-line px-3 py-2" value={label} onChange={(event) => setLabel(event.target.value)} />
          <button className="rounded-full bg-teal px-4 py-2 text-panel">Create key</button>
        </form>
        <ul className="mt-3 space-y-2 text-sm">
          {keys.map((key) => (
            <li key={key.id} className="flex items-center justify-between">
              <span>{key.label} · {key.prefix}… {key.revokedAt ? "(revoked)" : ""}</span>
              {!key.revokedAt ? <button className="text-coral" onClick={() => api(`/dealsteward/integrations/api-keys/${key.id}/revoke`, { method: "POST" }).then(load)}>Revoke</button> : null}
            </li>
          ))}
        </ul>
        {keys.length === 0 ? <p className="mt-2 text-sm text-muted">No API keys yet.</p> : null}
      </section>
      <section className="rounded-2xl border border-line bg-panel p-4">
        <h2 className="text-xl">Outbound webhooks</h2>
        <p className="mt-1 text-sm text-muted">HTTPS only. Local and private addresses are refused. Each delivery is signed with HMAC-SHA256 in X-DealSteward-Signature.</p>
        <form className="mt-2 space-y-2" onSubmit={(event) => { event.preventDefault(); api<{ signingSecret?: string }>("/dealsteward/integrations/webhooks", { method: "POST", body: JSON.stringify({ label, targetUrl: url, events: picked }) }).then((row) => { if (row.signingSecret) setFreshKey(row.signingSecret); return load(); }).catch((err: Error) => setError(err.message)); }}>
          <input className="w-full rounded-lg border border-line px-3 py-2" placeholder="https://hooks.zapier.com/..." value={url} onChange={(event) => setUrl(event.target.value)} />
          <div className="flex flex-wrap gap-2 text-xs">{EVENTS.map((event) => <label key={event} className="flex items-center gap-1"><input type="checkbox" checked={picked.includes(event)} onChange={(change) => setPicked(change.target.checked ? [...picked, event] : picked.filter((item) => item !== event))} />{event}</label>)}</div>
          <button className="rounded-full bg-teal px-4 py-2 text-panel" type="submit">Add webhook</button>
        </form>
        <ul className="mt-3 space-y-2 text-sm">
          {hooks.map((hook) => (
            <li key={hook.id} className="rounded-xl bg-sand/50 px-3 py-2">
              <p>{hook.label} · {hook.targetUrl}</p>
              <p className="text-xs text-muted">{hook.events.join(", ")}</p>
              <button className="mt-1 underline" onClick={() => api<{ deliveries: Delivery[] }>(`/dealsteward/integrations/webhooks/${hook.id}/test`, { method: "POST" }).then((data) => setDeliveries(data.deliveries))}>Send test event</button>
            </li>
          ))}
        </ul>
        {hooks.length === 0 ? <p className="mt-2 text-sm text-muted">No webhooks yet. Add an https catch hook when you are ready. Nothing is sent until you save one.</p> : null}
        {deliveries.length ? <ul className="mt-3 text-xs">{deliveries.map((row) => <li key={row.id}>{row.createdAt.slice(0, 16).replace("T", " ")} · {row.event} · {row.ok ? "delivered" : row.error || "not delivered"}</li>)}</ul> : null}
      </section>
      </> : null}
    </div>
  );
}
