"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

/**
 * The one feedback form (Ask page, Ask answers, Settings › Feedback inbox). Saves to the owner's Feedback inbox
 * with the sender's name, role and screen. Never texts or emails anyone.
 */
export function FeedbackDialog({ open, onClose, page, onSent }: { open: boolean; onClose: () => void; page: string | null; onSent?: (confirmation: string) => void }) {
  const [text, setText] = useState("");
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setDone("");
      setError("");
    }
  }, [open]);

  if (!open) return null;

  async function send() {
    const message = text.trim();
    if (message.length < 3 || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ confirmation: string }>("/feedback", { method: "POST", body: JSON.stringify({ message, page: page ?? null }) });
      setDone(result.confirmation);
      setText("");
      onSent?.(result.confirmation);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send it. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Send feedback">
      <div className="w-full max-w-md rounded-lg bg-white p-4 text-[12px] shadow">
        <p className="font-semibold">Send feedback to the owner</p>
        {done ? (
          <>
            <p role="status" className="mt-2 rounded border border-[#a5d6a7] bg-[#e8f5e9] px-2 py-2 text-[#1b5e20]">✓ {done}</p>
            <div className="mt-3 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setDone("")}>Send more feedback</Button>
              <Button type="button" onClick={onClose}>Close</Button>
            </div>
          </>
        ) : (
          <>
            <p className="mt-1 text-muted">What should change, or what isn&apos;t working? Your name, role{page ? ` and the screen you came from (${page})` : ""} are included. Nobody is texted or emailed.</p>
            <textarea autoFocus className="mt-2 min-h-24 w-full rounded border border-line px-2 py-1.5 outline-none" aria-label="Your feedback" value={text} onChange={(event) => setText(event.target.value)} placeholder="e.g. Put the customer's phone number on the job card" />
            {error ? <p className="mt-1 text-attention">{error}</p> : null}
            <div className="mt-3 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
              <Button type="button" disabled={busy || text.trim().length < 3} onClick={() => void send()}>Send to the owner</Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
