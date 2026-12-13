"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { HouseThumb } from "@/components/PropertyMedia";
import { api } from "@/lib/api";
import { displayAddress } from "@/lib/format";

type Tone = "danger" | "warn" | "good" | "neutral";
type Row = { label: string; detail: string; stateLabel: string; tone: Tone };

export type DealDrawerFile = {
  dealId: string;
  propertyAddress: string;
  stageLabel: string;
  sideLabel: string;
  agentName: string;
  clients: string[];
  complianceLabel: string;
  complianceNotes: string | null;
  summary: string[];
  canReview: boolean;
  documents: Row[];
  deadlines: Row[];
  inspections: Row[];
  appointments?: Row[];
};

function toneClass(tone: Tone): string {
  if (tone === "danger") return "text-coral";
  if (tone === "warn") return "text-brass";
  if (tone === "good") return "text-teal";
  return "text-muted";
}

export function DealDrawer({
  dealId,
  title,
  onClose,
}: {
  dealId: string | null;
  title: string;
  onClose: () => void;
}) {
  const [file, setFile] = useState<DealDrawerFile | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!dealId) return;
    setFile(null);
    setError("");
    api<DealDrawerFile>(`/dealsteward/deals/${dealId}/drawer`).then(setFile).catch((err: Error) => setError(err.message));
  }, [dealId]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40">
      <button type="button" className="absolute inset-0 bg-ink/40" aria-label="Close deal details" onClick={onClose} />
      <aside role="dialog" aria-modal="true" aria-label="Deal details" className="absolute inset-y-0 right-0 flex w-full max-w-md flex-col overflow-y-auto bg-panel shadow-xl sm:max-w-lg">
        <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-4">
          <div>
            <p className="text-xs uppercase tracking-[0.16em] text-brass">Deal file</p>
            <h2 className="text-2xl">{file ? displayAddress(file.propertyAddress) : title}</h2>
            {file ? <HouseThumb address={file.propertyAddress} className="mt-3 h-24 w-full rounded-lg" /> : null}
          </div>
          <button type="button" className="rounded-full border border-line px-3 py-1 text-sm" onClick={onClose}>Close</button>
        </div>
        <div className="space-y-5 px-4 py-4">
          {!dealId ? <p className="text-sm text-muted">This appointment is not tied to a deal file yet.</p> : null}
          {error ? <p className="text-sm text-coral">{error}</p> : null}
          {dealId && !file && !error ? <p className="text-sm text-muted">Loading the file…</p> : null}
          {file ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="rounded-full bg-teal px-2 py-1 text-xs text-panel">{file.stageLabel}</span>
                <span>{file.sideLabel}</span>
                <span className="text-muted">{file.agentName}</span>
                {file.clients.length > 0 ? <span className="text-muted">{file.clients.join(", ")}</span> : null}
              </div>
              <section>
                <h3 className="text-lg">What&apos;s needed</h3>
                {file.summary.length === 0 ? <p className="mt-1 text-sm text-muted">Nothing is blocking this stage.</p> : (
                  <ul className="mt-2 flex flex-wrap gap-1">
                    {file.summary.map((line) => <li key={line} className="rounded-full bg-sand px-2 py-1 text-xs">{line}</li>)}
                  </ul>
                )}
              </section>
              <section>
                <h3 className="text-lg">Documents &amp; signatures</h3>
                <ul className="mt-2 space-y-2 text-sm">
                  {file.documents.map((row) => (
                    <li key={`${row.label}-${row.detail}`} className="flex items-start justify-between gap-3">
                      <span>{row.label}<span className="block text-xs text-muted">{row.detail}</span></span>
                      <span className={`shrink-0 text-xs ${toneClass(row.tone)}`}>{row.stateLabel}</span>
                    </li>
                  ))}
                  {file.documents.length === 0 ? <li className="text-muted">No documents on this file yet.</li> : null}
                </ul>
              </section>
              <section>
                <h3 className="text-lg">Inspections &amp; deadlines</h3>
                <ul className="mt-2 space-y-2 text-sm">
                  {file.deadlines.map((row) => (
                    <li key={`due-${row.label}-${row.detail}`} className="flex items-center justify-between gap-3">
                      <span>{row.label}</span>
                      <span className={`text-xs ${toneClass(row.tone)}`}>{row.detail} · {row.stateLabel}</span>
                    </li>
                  ))}
                  {(file.appointments ?? []).map((row) => (
                    <li key={`appt-${row.label}-${row.detail}`} className="flex items-center justify-between gap-3">
                      <span>{row.label}<span className="block text-xs text-muted">{row.detail}</span></span>
                      <span className={`text-xs ${toneClass(row.tone)}`}>{row.stateLabel}</span>
                    </li>
                  ))}
                  {file.deadlines.length === 0 && (file.appointments ?? []).length === 0 ? <li className="text-muted">No dates on this file yet.</li> : null}
                </ul>
              </section>
              <section>
                <h3 className="text-lg">Broker sign-off</h3>
                <p className="mt-1 text-sm">{file.complianceLabel}</p>
                {file.complianceNotes ? <p className="mt-1 text-sm text-muted">{file.complianceNotes}</p> : null}
              </section>
              <div className="flex flex-wrap gap-2 pb-4">
                <Link href={`/deals/${file.dealId}`} className="rounded-full bg-teal px-4 py-2 text-sm text-panel">Open full deal file</Link>
                {file.canReview ? <Link href={`/oversight?deal=${file.dealId}`} className="rounded-full border border-line px-4 py-2 text-sm">Open compliance packet</Link> : null}
              </div>
            </>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
