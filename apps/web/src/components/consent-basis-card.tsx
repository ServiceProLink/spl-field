"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type Basis = { certified: boolean; certifiedAt: string | null; note: string | null; verifiedConsentOnFile: boolean; canEnableAutomation: boolean };

/** Required before AI rep, auto-replies, or automated pipeline texts can be turned on. */
export function ConsentBasisCard() {
  const [basis, setBasis] = useState<Basis | null>(null);
  const [note, setNote] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    api<{ consentBasis: Basis }>("/settings/consent-basis").then((data) => {
      setBasis(data.consentBasis);
      setNote(data.consentBasis.note ?? "");
    }).catch(() => setBasis(null));
  }, []);
  if (!basis) return null;
  return (
    <section className="rounded-lg border border-line bg-white p-4 text-[12px]" data-testid="consent-basis-card">
      <h2 className="text-sm font-medium">Consent basis for automated messages</h2>
      <p className="mt-1 text-muted">AI rep, auto-replies and automated pipeline texts stay off until this company certifies it has consent, or at least one customer consent record is on file.</p>
      <p className="mt-2">{basis.canEnableAutomation ? "Automation can be turned on." : "Automation is locked until consent is certified or recorded."}{basis.verifiedConsentOnFile ? " A customer consent record is on file." : ""}</p>
      <label className="mt-2 flex items-start gap-2">
        <input type="checkbox" checked={basis.certified} data-testid="consent-basis-certified" onChange={(event) => {
          void api<{ consentBasis: Basis }>("/settings/consent-basis", { method: "PATCH", body: JSON.stringify({ certified: event.target.checked, note }) })
            .then((data) => { setBasis(data.consentBasis); setMessage(data.consentBasis.certified ? "Consent basis certified." : "Certification cleared."); })
            .catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't save."));
        }} />
        <span>I certify that this company has a lawful consent basis for the automated texts, emails and calls it turns on, and that consent records are kept.</span>
      </label>
      <label className="mt-2 block">Note (optional)
        <input className="mt-1 h-8 w-full rounded border border-line px-2" value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
      {message ? <p className="mt-2 text-accent">{message}</p> : null}
    </section>
  );
}
