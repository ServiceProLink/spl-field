"use client";

import { SEND_UPDATES_LABEL } from "@serviceprolink/shared";
import { useState } from "react";

/** Staff switch for transactional texts and emails. On by default. Not a customer consent checkbox. */
export function ConsentFields({
  defaultOn = true,
}: {
  companyName?: string;
  showEmail?: boolean;
  defaultOn?: boolean;
}) {
  const [on, setOn] = useState(defaultOn);
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-paper p-3" data-testid="consent-fields">
      <div>
        <p className="text-sm font-semibold text-ink">{SEND_UPDATES_LABEL}</p>
        <p className="mt-0.5 text-[12px] text-muted">Estimate, appointment, job, invoice, and payment updates. The customer can reply STOP to stop texts.</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        data-testid="send-updates"
        onClick={() => setOn((value) => !value)}
        className={`relative h-7 w-12 shrink-0 rounded-full transition ${on ? "bg-accent" : "bg-line"}`}
      >
        <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition ${on ? "left-5" : "left-0.5"}`} />
      </button>
      <input type="hidden" name="sendUpdates" value={on ? "true" : "false"} />
    </div>
  );
}

export function consentFromForm(form: FormData) {
  return {
    sendUpdates: form.get("sendUpdates") !== "false",
  };
}
