"use client";

import { useEffect, useState } from "react";
import { api, DEMO_MODE } from "@/lib/api";

type Share = { id: string; url: string; status: string; submittedAt: string | null };

export function SelfMeasureShare({ leadId, estimateId }: { leadId?: string; estimateId?: string }) {
  const [shares, setShares] = useState<Share[]>([]);
  const [message, setMessage] = useState("");
  const query = estimateId ? `estimateId=${estimateId}` : `leadId=${leadId}`;

  useEffect(() => {
    api<{ shares: Share[] }>(`/measure-shares?${query}`).then((data) => setShares(data.shares)).catch(() => setShares([]));
  }, [query]);

  async function create() {
    setMessage("");
    try {
      const data = await api<{ share: Share }>("/measure-shares", { method: "POST", body: JSON.stringify({ leadId, estimateId }) });
      setShares((current) => [data.share, ...current]);
      await navigator.clipboard.writeText(data.share.url).catch(() => undefined);
      setMessage(DEMO_MODE
        ? "Demo: link created. Nothing is sent. Preview the homeowner page below."
        : "Self-measure link ready. Copy it or open the preview and send it to the homeowner.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't create the link.");
    }
  }

  return (
    <section className="rounded-lg border border-line bg-white p-3 text-xs" data-testid="self-measure-share">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold">Homeowner self-measure</p>
        <button type="button" className="font-semibold text-accent" data-testid="create-self-measure" onClick={() => void create()}>Create link</button>
      </div>
      <p className="mt-1 text-muted">The homeowner traces the garage or patio on their phone and the measurements land on this record.</p>
      {message ? <p className="mt-1" data-testid="self-measure-notice">{message}</p> : null}
      {shares.length ? (
        <ul className="mt-2 space-y-1">
          {shares.slice(0, 3).map((share) => (
            <li key={share.id} className="break-all">
              <a className="text-accent" href={share.url} target="_blank" rel="noreferrer">{share.url}</a>
              <span className="text-muted"> · {share.status}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
