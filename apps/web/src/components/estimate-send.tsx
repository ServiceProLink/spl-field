"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

export type SendEstimate = {
  id: string;
  number: string;
  customer: { firstName: string; lastName: string; phone: string | null; phoneType?: string; smsOptedOut?: boolean; email: string | null } | null;
};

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
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/30 p-4">
      <form
        className="max-h-[90vh] w-full max-w-lg overflow-auto rounded-lg bg-white p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void api<{ outbound: string }>(`/estimates/${estimate.id}/send`, { method: "POST", body: JSON.stringify({ email: emailOn, text: textOn }) })
            .then((result) => onDone(result.outbound === "blocked" ? "Recorded in the outbox. Nothing was sent." : "Sent."));
        }}
      >
        <h2 className="text-lg font-medium">Send and present estimate</h2>
        <p className="mt-1 text-[12px] text-muted">The email includes the company logo, a PDF, and a terms and conditions link. The text includes the online estimate link and the same terms link. Outbound stays mocked, so this is recorded only.</p>
        <section className="mt-3 rounded-lg border border-line p-3">
          <div className="flex items-center justify-between"><strong className="text-sm">Email</strong><input type="checkbox" checked={emailOn} onChange={(event) => setEmailOn(event.target.checked)} /></div>
          <p className="mt-2 text-[11px] text-muted">To {estimate.customer?.email || "No email on file"}</p>
          <p className="mt-1 text-[12px]">Subject Estimate {estimate.number} from this company</p>
          <p className="mt-1 text-[12px]">Hi {estimate.customer?.firstName} {estimate.customer?.lastName}, Attached please find estimate {estimate.number}. Thank you.</p>
          <p className="mt-1 text-[11px]">Attachment {estimate.number}.pdf</p>
          <p className="mt-2 rounded bg-tint px-2 py-1 text-[11px]">The terms link is added automatically. This message is not delivered while outbound is off.</p>
        </section>
        <section className="mt-3 rounded-lg border border-line p-3">
          <div className="flex items-center justify-between"><strong className="text-sm">Text</strong><input type="checkbox" checked={textOn && !textReason} disabled={Boolean(textReason)} onChange={(event) => setTextOn(event.target.checked)} /></div>
          <p className="mt-2 text-[11px]">To {estimate.customer?.phone || "No phone"} · {phoneType}</p>
          {textReason ? <p className="mt-1 text-[11px] text-attention">{textReason}</p> : null}
          <p className="mt-1 text-[12px]">Click to view your estimate. The online link and terms link are added when you send.</p>
        </section>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!estimate.customer?.email && !estimate.customer?.phone}>Send</Button>
        </div>
      </form>
    </div>
  );
}
