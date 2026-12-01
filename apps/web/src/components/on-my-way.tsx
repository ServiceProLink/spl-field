"use client";

import { useEffect, useState } from "react";
import { displayPhone } from "@serviceprolink/shared";
import { Button } from "@/components/ui/button";
import { ApiError, DEMO_MODE, api } from "@/lib/api";
import { companyTz, useCompanyTimeZone, zoneLabel } from "@/lib/company-tz";

type Kind = "estimate" | "job";
export type OnMyWayInfo = { body: string; to: string | null; customerName: string; blocked: string | null; lastSentAt: string | null; lastSentBy: string | null };


export function sentLabel(info: { lastSentAt: string | null; lastSentBy: string | null } | null): string {
  if (!info?.lastSentAt) return "";
  const when = new Intl.DateTimeFormat("en-US", { timeZone: companyTz(), month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(info.lastSentAt));
  return `On my way sent ${when} ${zoneLabel(companyTz())}${info.lastSentBy ? ` by ${info.lastSentBy}` : ""}`;
}

/** Loads the On my way preview/status for an estimate or job. */
export function useOnMyWay(kind: Kind, id: string | undefined) {
  const [info, setInfo] = useState<OnMyWayInfo | null>(null);
  const [error, setError] = useState("");
  const load = () => {
    if (!id) return;
    api<{ onMyWay: OnMyWayInfo }>(`/${kind === "estimate" ? "estimates" : "jobs"}/${id}/on-my-way`)
      .then((data) => { setInfo(data.onMyWay); setError(""); })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Couldn't load On my way."));
  };
  useEffect(load, [kind, id]);
  return { info, error, reload: load };
}

/**
 * Confirm dialog for the "On my way" text. Shows exactly what the customer gets and to which number,
 * and sends only after "Send text". The job version can also mark en route without texting.
 */
export function OnMyWayDialog({ kind, id, onClose, onMarkOnly }: { kind: Kind; id: string; onClose: (sent: boolean) => void; onMarkOnly?: () => Promise<void> }) {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const { info, error: loadError } = useOnMyWay(kind, id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(Boolean(done)); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, done, onClose]);

  async function send() {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ message: { status: string }; onMyWay: OnMyWayInfo }>(`/${kind === "estimate" ? "estimates" : "jobs"}/${id}/on-my-way`, { method: "POST", body: JSON.stringify({ confirm: true }) });
      setDone(result.message.status === "queued" ? "Queued. It goes out as soon as texting hours open." : sentLabel(result.onMyWay) || "Sent.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The text didn't go out.");
    } finally {
      setBusy(false);
    }
  }

  const who = kind === "estimate" ? "estimate visit" : "job";
  return (
    <div className="fixed inset-0 z-[2000] grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-labelledby="omw-title" data-testid="on-my-way-dialog">
      <div className="w-full max-w-md rounded-lg bg-white p-4 shadow-xl">
        {done ? (
          <>
            <h2 id="omw-title" className="text-lg font-medium">On my way sent</h2>
            <p className="mt-1 text-[12px]" data-testid="omw-done">{done}</p>
            {DEMO_MODE ? <p className="mt-2 text-[11px] text-muted">Demo: GoHighLevel is a test double here, so no real text left the app.</p> : null}
            <div className="mt-4 flex justify-end"><Button type="button" onClick={() => onClose(true)}>Done</Button></div>
          </>
        ) : (
          <>
            <h2 id="omw-title" className="text-lg font-medium">Send &quot;On my way&quot; for this {who}?</h2>
            {info ? (
              <>
                <p className="mt-1 text-[12px] text-muted">To {info.customerName || "the customer"}{info.to ? ` · ${displayPhone(info.to)}` : ""}</p>
                <pre className="mt-3 whitespace-pre-wrap rounded border border-line bg-paper p-3 font-sans text-[12px]" data-testid="omw-preview">{info.body}</pre>
                {info.lastSentAt ? <p className="mt-2 text-[11px] text-[#8a5a00]">{sentLabel(info)}. Sending again texts the customer again.</p> : null}
                {info.blocked ? <p className="mt-2 rounded border border-attention/40 bg-[#fdecec] p-2 text-[12px] text-attention" role="alert">{info.blocked}</p> : null}
              </>
            ) : !loadError ? <p className="mt-2 text-[12px] text-muted">Loading the text…</p> : null}
            {loadError || error ? <p className="mt-2 text-[12px] text-attention" role="alert">{loadError || error}</p> : null}
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => onClose(false)}>Cancel</Button>
              {onMarkOnly ? <Button type="button" variant="outline" disabled={busy} onClick={() => { setBusy(true); void onMarkOnly().finally(() => { setBusy(false); onClose(true); }); }}>Mark en route, no text</Button> : null}
              <Button type="button" disabled={busy || !info || Boolean(info.blocked)} onClick={() => void send()} data-testid="omw-send">{busy ? "Sending…" : "Send text"}</Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
