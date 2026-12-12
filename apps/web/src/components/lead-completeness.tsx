"use client";

import { useEffect, useState } from "react";
import { missingFieldsLabel, type LeadCompleteness, type LeadMissingField } from "@serviceprolink/shared";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";

/** Red = no phone yet, yellow = reachable but missing details, green = ready to book. */
export const COMPLETENESS_STYLE: Record<LeadCompleteness, { border: string; pill: string; dot: string; label: string }> = {
  red: { border: "border-l-4 border-l-[#d32f2f]", pill: "bg-[#fdecec] text-[#b71c1c]", dot: "bg-[#d32f2f]", label: "Needs phone" },
  yellow: { border: "border-l-4 border-l-[#f9a825]", pill: "bg-[#fff8e1] text-[#8a5a00]", dot: "bg-[#f9a825]", label: "Missing info" },
  green: { border: "border-l-4 border-l-[#2e7d32]", pill: "bg-[#e8f5e9] text-[#1b5e20]", dot: "bg-[#2e7d32]", label: "Ready" },
};

export function CompletenessPill({ completeness, missingFields }: { completeness?: LeadCompleteness | null; missingFields?: LeadMissingField[] | null }) {
  if (!completeness) return null;
  const style = COMPLETENESS_STYLE[completeness];
  const text = completeness === "green" ? "Ready" : missingFieldsLabel(missingFields ?? []);
  return (
    <span className={"inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-semibold " + style.pill} data-testid="completeness-pill" data-completeness={completeness}>
      <span className={"h-1.5 w-1.5 rounded-full " + style.dot} aria-hidden="true" />
      {text}
    </span>
  );
}

type Draft = { channel: "email" | "text"; to: string; subject: string | null; body: string; missingFields: LeadMissingField[]; usedModel: boolean; note: string };

/**
 * "Draft missing-info reply": asks the API for a short reply that asks only for what's missing.
 * Nothing goes out until the person reads it, edits it if they like, and taps Send.
 */
export function MissingInfoDraftDialog({ lead, onClose, onSent }: { lead: { id: string; number: string; name: string; email?: string | null; phone?: string | null }; onClose: () => void; onSent?: (message: string) => void }) {
  const [channel, setChannel] = useState<"email" | "text" | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  function fetchDraft(next: "email" | "text" | null) {
    return api<{ draft: Draft }>("/leads/" + lead.id + "/draft-missing-info", { method: "POST", body: JSON.stringify(next ? { channel: next } : {}) })
      .then((data) => {
        setDraft(data.draft);
        setChannel(data.draft.channel);
        setSubject(data.draft.subject ?? "");
        setBody(data.draft.body);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "The draft didn't load."))
      .finally(() => setBusy(false));
  }
  function load(next: "email" | "text") {
    setBusy(true);
    setError("");
    void fetchDraft(next);
  }
  // First draft when the dialog opens (state is only set once the request answers).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void fetchDraft(null); }, [lead.id]);

  async function send() {
    if (!channel) return;
    setBusy(true);
    setError("");
    try {
      const data = await api<{ result: { status: string; reason: string | null } }>("/leads/" + lead.id + "/send-missing-info", { method: "POST", body: JSON.stringify({ channel, subject, body }) });
      const status = data.result.status;
      const message = status === "sent" ? (channel === "email" ? "Email sent to " : "Text sent to ") + lead.name + "." : status === "draft" ? "Saved to the outbox as a draft (direct sending is off for this company)." : "Not sent: " + (data.result.reason || status) + ".";
      onSent?.(message);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't send.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 p-3" role="dialog" aria-modal="true" aria-label={"Missing-info reply for " + lead.number} data-testid="missing-info-dialog" onClick={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <div className="w-full max-w-lg rounded-lg bg-white p-4 text-xs shadow-xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-medium">Ask {lead.name || lead.number} for the missing info</h2>
            {draft ? <p className="mt-0.5 text-muted">{missingFieldsLabel(draft.missingFields)} · {draft.channel === "email" ? "Email to " : "Text to "}{draft.to}</p> : null}
          </div>
          <button type="button" className="text-muted" aria-label="Close" onClick={onClose} disabled={busy}>✕</button>
        </div>
        {lead.email && lead.phone ? (
          <div className="mt-2 flex gap-1" role="radiogroup" aria-label="Send as">
            {(["email", "text"] as const).map((option) => (
              <button key={option} type="button" role="radio" aria-checked={channel === option} disabled={busy} className={"rounded-full px-3 py-1 text-[11px] " + (channel === option ? "bg-accent text-white" : "border border-line bg-white")} onClick={() => load(option)}>{option === "email" ? "Email" : "Text"}</button>
            ))}
          </div>
        ) : null}
        {busy && !draft ? <p className="mt-3 text-muted" role="status">Writing a draft…</p> : null}
        {draft ? (
          <div className="mt-3 grid gap-2">
            {channel === "email" ? <label className="grid gap-1">Subject<input className="h-8 rounded-full border border-line px-3" value={subject} maxLength={200} onChange={(event) => setSubject(event.target.value)} /></label> : null}
            <label className="grid gap-1">Message<textarea className="min-h-40 rounded-lg border border-line p-2 leading-relaxed" value={body} maxLength={channel === "text" ? 1500 : 5000} onChange={(event) => setBody(event.target.value)} data-testid="missing-info-body" /></label>
            <p className="text-[10px] text-muted">{draft.note}{draft.usedModel ? " Worded by your company AI; please read it over." : ""}</p>
          </div>
        ) : null}
        {error ? <p className="mt-2 rounded bg-[#fdecec] px-3 py-2 text-attention" role="alert">{error}</p> : null}
        <div className="mt-3 flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="button" size="sm" onClick={() => void send()} disabled={busy || !draft || !body.trim()} data-testid="missing-info-send">{channel === "text" ? "Send text" : "Send email"}</Button>
        </div>
      </div>
    </div>
  );
}
