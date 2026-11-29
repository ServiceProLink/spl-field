"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

export type SendEstimate = {
  id: string;
  number: string;
  customer: { firstName: string; lastName: string; phone: string | null; phoneType?: string; smsOptedOut?: boolean; email: string | null } | null;
};

type Preview = {
  email: { enabled: boolean; to: string | null; subject: string; body: string; html: string; attachmentName: string };
  text: { enabled: boolean; body: string };
  textTo: string | null;
  outbound: "open" | "blocked";
};

/** The exact text message bubble the customer will get. */
export function TextBubble({ body }: { body: string }) {
  return (
    <div className="rounded-2xl bg-[#e9e9eb] px-3.5 py-2.5 text-[13px] leading-snug text-[#111] whitespace-pre-wrap break-words" data-testid="sms-preview">
      {body.split(/(https?:\/\/\S+)/g).map((part, index) => (/^https?:\/\//.test(part) ? <span key={index} className="text-[#0a60ff] underline">{part}</span> : <span key={index}>{part}</span>))}
    </div>
  );
}

export function SendDialog({ estimate, onClose, onDone }: { estimate: SendEstimate; onClose: () => void; onDone: (text: string) => void }) {
  const phoneType = estimate.customer?.phoneType || "mobile";
  const textReason = !estimate.customer?.phone
    ? "No phone number on the customer."
    : estimate.customer.smsOptedOut
      ? "This number opted out. Text stays off until they reply START."
      : phoneType !== "mobile"
        ? `Text is only sent to mobile numbers. This number is a ${phoneType}.`
        : "";
  const [emailOn, setEmailOn] = useState(true);
  const [textOn, setTextOn] = useState(!textReason);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [tab, setTab] = useState<"email" | "text">("email");
  useEffect(() => {
    api<Preview>(`/estimates/${estimate.id}/send-preview`).then(setPreview).catch(() => setPreview(null));
  }, [estimate.id]);
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/30 p-4">
      <form
        className="max-h-[92vh] w-full max-w-2xl overflow-auto rounded-lg bg-white p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void api<{ outbound: string }>(`/estimates/${estimate.id}/send`, { method: "POST", body: JSON.stringify({ email: emailOn, text: textOn }) })
            .then((result) => onDone(result.outbound === "blocked" ? "Recorded in the outbox. Nothing was sent." : "Sent."));
        }}
      >
        <h2 className="text-lg font-medium">Send estimate {estimate.number}</h2>
        <p className="mt-1 text-[12px] text-muted">This is exactly what the customer gets. Unit cost and profit are never included. {preview?.outbound === "blocked" ? "Outbound is off, so sending only records it in the outbox." : ""}</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <label className="flex items-center justify-between rounded-lg border border-line px-3 py-2 text-[12px]">
            <span><strong className="text-sm">Email</strong><span className="block text-muted">To {estimate.customer?.email || "No email on file"}</span></span>
            <input type="checkbox" checked={emailOn} onChange={(event) => setEmailOn(event.target.checked)} />
          </label>
          <label className="flex items-center justify-between rounded-lg border border-line px-3 py-2 text-[12px]">
            <span><strong className="text-sm">Text</strong><span className="block text-muted">To {estimate.customer?.phone || "No phone"} · {phoneType}</span>{textReason ? <span className="block text-attention">{textReason}</span> : null}</span>
            <input type="checkbox" checked={textOn && !textReason} disabled={Boolean(textReason)} onChange={(event) => setTextOn(event.target.checked)} />
          </label>
        </div>
        <div className="mt-3 flex gap-3 border-b border-line text-[12px]">
          <button type="button" className={`pb-1 ${tab === "email" ? "border-b-2 border-accent font-semibold text-accent" : "text-muted"}`} onClick={() => setTab("email")}>Email preview</button>
          <button type="button" className={`pb-1 ${tab === "text" ? "border-b-2 border-accent font-semibold text-accent" : "text-muted"}`} onClick={() => setTab("text")}>Text preview</button>
        </div>
        {!preview ? (
          <p className="mt-3 text-[12px] text-muted">Loading the preview…</p>
        ) : tab === "email" ? (
          <div className="mt-3">
            <p className="text-[12px]"><span className="text-muted">Subject:</span> <strong>{preview.email.subject}</strong></p>
            <iframe title="Email preview" className="mt-2 h-[520px] w-full rounded-lg border border-line bg-white" srcDoc={preview.email.html} data-testid="email-preview" />
          </div>
        ) : (
          <div className="mt-3 rounded-2xl bg-white p-4 ring-1 ring-line">
            <div className="max-w-[320px]"><TextBubble body={preview.text.body} /></div>
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!estimate.customer?.email && !estimate.customer?.phone}>Send</Button>
        </div>
      </form>
    </div>
  );
}
