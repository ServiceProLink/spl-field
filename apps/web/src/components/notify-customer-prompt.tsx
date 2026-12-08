"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";

type Preview = { body: string; to: string | null; blocked: string | null; note: string | null; demo?: boolean };

/** HCP-style "Notify customer / Don't notify" after a job is scheduled or rescheduled. Demo texts are only logged. */
export function NotifyCustomerPrompt({ jobId, label, onClose }: { jobId: string; label?: string; onClose: () => void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api<Preview>(`/jobs/${jobId}/scheduled-message`)
      .then((data) => { if (live) setPreview(data); })
      .catch((err) => { if (live) setError(err instanceof Error ? err.message : "Couldn't load the Scheduled text."); });
    return () => { live = false; };
  }, [jobId]);
  async function send() {
    setBusy(true);
    setError("");
    try {
      const sent = await api<{ result: { status: string; error?: string }; demo: boolean }>(`/jobs/${jobId}/scheduled-message`, { method: "POST", body: JSON.stringify({}) });
      setResult(sent.demo ? "Logged on the demo. No text was delivered." : sent.result.status === "sent" ? "Scheduled text sent." : `Not sent: ${sent.result.error ?? sent.result.status}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The text didn't send.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-3 rounded-lg border border-line bg-white p-3 text-xs" data-testid="schedule-notify-prompt">
      <p className="font-medium">Notify the customer?{label ? <span className="font-normal text-muted"> {label}</span> : null}</p>
      {preview ? (
        <>
          <p className="mt-1 text-muted">{preview.to ? `Text to ${preview.to}` : "Text"}</p>
          <p className="mt-1 whitespace-pre-wrap rounded bg-paper p-2">{preview.body}</p>
          {preview.note ? <p className="mt-1 text-muted">{preview.note}</p> : null}
          {preview.blocked ? <p className="mt-1 text-attention">{preview.blocked}</p> : null}
        </>
      ) : !error ? <p className="mt-1 text-muted">Loading the Scheduled text…</p> : null}
      {result ? <p className="mt-1 text-accent" role="status">{result}</p> : null}
      {error ? <p className="mt-1 text-attention">{error}</p> : null}
      <div className="mt-2 flex gap-2">
        {!result ? (
          <Button type="button" size="sm" disabled={busy || !preview || Boolean(preview.blocked)} data-testid="schedule-notify-yes" onClick={() => void send()}>Notify customer</Button>
        ) : null}
        <Button type="button" size="sm" variant="outline" data-testid="schedule-notify-no" onClick={onClose}>{result ? "Done" : "Don't notify"}</Button>
      </div>
    </div>
  );
}
