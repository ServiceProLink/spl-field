"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { money } from "@/lib/palette";

const SAMPLE = "440 square foot two-car garage, two stem walls, minor pitting near the apron, add moisture barrier, Cappuccino flake, give them a good better best quote.";

type WalkLine = {
  itemId: string | null;
  name: string;
  qty: number;
  unit: string;
  unitPrice: number;
  total: number;
  kind: string;
  color: string | null;
  notes: string | null;
  confidence: "high" | "medium" | "low";
  matched: boolean;
  why: string;
};
type WalkOption = { name: string; lines: WalkLine[]; subtotal: number; total: number };
type Proposal = {
  transcript: string;
  source: string;
  parser: string;
  jobDescription: string;
  surface: string | null;
  sqFt: number | null;
  flakeColor: string | null;
  notes: string;
  options: WalkOption[];
  unmatched: { name: string; qty: number; unit: string; note: string }[];
  flags: string[];
  needsTranscript: boolean;
  audio: { configured: boolean; label: string };
  note: string;
};
type AudioStatus = { configured: boolean; label: string };

function lineTotal(line: WalkLine) {
  return Math.round((Number(line.qty) || 0) * (Number(line.unitPrice) || 0) * 100) / 100;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function WalkAndTalkButton({
  estimateId,
  leadId,
  jobId,
  customerId,
  firstName,
  disabled,
  onApplied,
}: {
  estimateId?: string;
  leadId?: string;
  jobId?: string;
  customerId?: string | null;
  firstName?: string;
  disabled?: boolean;
  onApplied: (estimateId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" variant="outline" disabled={disabled} data-testid="walk-and-talk-open" onClick={() => setOpen(true)}>
        Walk & Talk Voice Estimate
      </Button>
      {open ? (
        <WalkAndTalkDrawer
          estimateId={estimateId}
          leadId={leadId}
          jobId={jobId}
          customerId={customerId}
          firstName={firstName}
          onClose={() => setOpen(false)}
          onApplied={(id) => { setOpen(false); onApplied(id); }}
        />
      ) : null}
    </>
  );
}

function WalkAndTalkDrawer({
  estimateId,
  leadId,
  jobId,
  customerId,
  firstName,
  onClose,
  onApplied,
}: {
  estimateId?: string;
  leadId?: string;
  jobId?: string;
  customerId?: string | null;
  firstName?: string;
  onClose: () => void;
  onApplied: (estimateId: string) => void;
}) {
  const [status, setStatus] = useState<AudioStatus | null>(null);
  const [paste, setPaste] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [optionIndex, setOptionIndex] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    api<{ audio: AudioStatus }>("/estimates/walk-and-talk").then((data) => setStatus(data.audio)).catch((err: Error) => setError(err.message));
    return () => {
      recorderRef.current?.stop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  async function parseBody(body: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      const data = await api<{ proposal: Proposal }>("/estimates/walk-and-talk/parse", {
        method: "POST",
        body: JSON.stringify({ ...body, estimateId, leadId, jobId }),
      });
      setProposal(data.proposal);
      setOptionIndex(0);
      setNotice(data.proposal.needsTranscript ? data.proposal.flags[0] || "Paste the walkthrough." : "Review the lines, then populate the estimate.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The walkthrough didn't parse.");
    } finally {
      setBusy(false);
    }
  }

  async function startRecord() {
    setError("");
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    streamRef.current = stream;
    const recorder = new MediaRecorder(stream);
    chunksRef.current = [];
    recorder.ondataavailable = (event) => { if (event.data.size) chunksRef.current.push(event.data); };
    recorderRef.current = recorder;
    recorder.start();
    setRecording(true);
    setNotice("Recording the walkthrough. Tap Stop when you finish talking.");
  }

  async function stopRecord() {
    const recorder = recorderRef.current;
    if (!recorder) return;
    const blob = await new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" }));
      recorder.stop();
    });
    streamRef.current?.getTracks().forEach((track) => track.stop());
    setRecording(false);
    await parseBody({ audioBase64: await blobToBase64(blob), contentType: blob.type || "audio/webm" });
  }

  function editLine(index: number, patch: Partial<WalkLine>) {
    if (!proposal) return;
    const options = proposal.options.map((option, optionAt) => {
      if (optionAt !== optionIndex) return option;
      const lines = option.lines.map((line, lineAt) => {
        if (lineAt !== index) return line;
        const next = { ...line, ...patch };
        next.total = lineTotal(next);
        return next;
      });
      const subtotal = lines.reduce((sum, line) => sum + line.total, 0);
      return { ...option, lines, subtotal, total: subtotal };
    });
    setProposal({ ...proposal, options });
  }

  async function populate() {
    if (!proposal) return;
    setBusy(true);
    setError("");
    try {
      const data = await api<{ estimate: { id: string }; message: string }>("/estimates/walk-and-talk/apply", {
        method: "POST",
        body: JSON.stringify({
          estimateId,
          leadId,
          jobId,
          customerId: customerId || undefined,
          firstName: firstName || undefined,
          jobDescription: proposal.jobDescription,
          notes: proposal.notes,
          options: proposal.options.map((option) => ({ name: option.name, lines: option.lines })),
        }),
      });
      onApplied(data.estimate.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The estimate didn't populate.");
      setBusy(false);
    }
  }

  const option = proposal?.options[optionIndex];
  const total = option ? option.lines.reduce((sum, line) => sum + lineTotal(line), 0) : 0;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-ink/40" role="dialog" aria-modal="true" aria-labelledby="walk-and-talk-title" data-testid="walk-and-talk-drawer" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <aside className="flex h-full w-full max-w-xl flex-col bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div>
            <p className="text-[11px] font-semibold uppercase text-muted">SPL Field</p>
            <h2 id="walk-and-talk-title" className="text-lg font-medium">Walk & Talk Voice Estimate</h2>
            <p className="text-[12px] text-muted">Record the walkthrough on site, or paste what was said. Review the price book matches, then populate the estimate.</p>
          </div>
          <button type="button" className="rounded px-2 py-1 text-muted hover:bg-search" aria-label="Close Walk and Talk" onClick={onClose}>✕</button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[12px]">
          {error ? <p className="mb-2 rounded bg-[#fdecec] px-3 py-2 text-attention" role="alert">{error}</p> : null}
          {notice ? <p className="mb-2 rounded bg-tint px-3 py-2" role="status">{notice}</p> : null}
          <p className="text-muted" data-testid="walk-and-talk-status">{status?.label || "Checking audio…"}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {recording ? (
              <Button type="button" size="sm" data-testid="walk-and-talk-stop" onClick={() => void stopRecord().catch((err: Error) => setError(err.message))}>Stop recording</Button>
            ) : (
              <Button type="button" size="sm" data-testid="walk-and-talk-record" disabled={busy} onClick={() => void startRecord().catch((err: Error) => setError(err.message || "The microphone is blocked. Paste the walkthrough instead."))}>Record walkthrough</Button>
            )}
            <label className="inline-flex h-8 cursor-pointer items-center rounded-lg border border-line px-3 text-[12px] font-bold">
              Upload audio
              <input className="sr-only" type="file" accept="audio/*" data-testid="walk-and-talk-upload" onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                void blobToBase64(file).then((audioBase64) => parseBody({ audioBase64, contentType: file.type || "audio/webm" }));
              }} />
            </label>
          </div>
          <label className="mt-3 grid gap-1">
            Paste or dictate the walkthrough
            <textarea className="min-h-24 rounded-lg border border-line px-3 py-2" data-testid="walk-and-talk-paste" placeholder={SAMPLE} value={paste} onChange={(event) => setPaste(event.target.value)} />
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={busy || !paste.trim()} data-testid="walk-and-talk-parse" onClick={() => void parseBody({ transcript: paste, pasted: true })}>Match price book</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setPaste(SAMPLE)}>Use sample walkthrough</Button>
          </div>
          {proposal && !proposal.needsTranscript ? (
            <section className="mt-4 space-y-3" data-testid="walk-and-talk-review">
              <div>
                <p className="text-[10px] font-semibold uppercase text-muted">Transcript</p>
                <p className="mt-1 whitespace-pre-wrap rounded bg-paper p-2">{proposal.transcript}</p>
              </div>
              <p>{proposal.jobDescription}</p>
              {proposal.flags.map((flag) => <p key={flag} className="text-muted">{flag}</p>)}
              {proposal.options.length > 1 ? (
                <div className="flex flex-wrap gap-1">
                  {proposal.options.map((item, index) => (
                    <button key={item.name} type="button" className={`rounded-full px-3 py-1 ${index === optionIndex ? "bg-tint font-semibold text-accent" : "border border-line"}`} onClick={() => setOptionIndex(index)}>{item.name}</button>
                  ))}
                </div>
              ) : null}
              <ul className="space-y-2">
                {option?.lines.map((line, index) => (
                  <li key={`${line.name}-${index}`} className="rounded-lg border border-line p-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <input aria-label={`Name for line ${index + 1}`} className="h-8 flex-1 rounded border border-line px-2" value={line.name} onChange={(event) => editLine(index, { name: event.target.value })} />
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${line.confidence === "high" ? "bg-[#e8f5e9] text-[#1b5e20]" : line.confidence === "medium" ? "bg-tint text-accent" : "bg-[#fff3e0] text-[#8a4b00]"}`}>{line.matched ? `${line.confidence} match` : "custom line"}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-muted">{line.why}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <label className="flex items-center gap-1">Qty <input aria-label={`Quantity for ${line.name}`} className="h-8 w-20 rounded border border-line px-2" inputMode="decimal" value={String(line.qty)} onChange={(event) => editLine(index, { qty: Number(event.target.value) || 0 })} /></label>
                      <span className="self-center text-muted">{line.unit}</span>
                      <label className="flex items-center gap-1">Price <input aria-label={`Price for ${line.name}`} className="h-8 w-24 rounded border border-line px-2" inputMode="decimal" disabled={line.matched} value={String(line.unitPrice)} onChange={(event) => editLine(index, { unitPrice: Number(event.target.value) || 0 })} /></label>
                      <span className="self-center font-semibold">{money(lineTotal(line))}</span>
                      <button type="button" className="text-attention" onClick={() => {
                        if (!proposal || !option) return;
                        const lines = option.lines.filter((_, lineAt) => lineAt !== index);
                        const subtotal = lines.reduce((sum, item) => sum + lineTotal(item), 0);
                        setProposal({ ...proposal, options: proposal.options.map((item, optionAt) => optionAt === optionIndex ? { ...item, lines, subtotal, total: subtotal } : item) });
                      }}>Remove</button>
                    </div>
                    {line.color ? <p className="mt-1 text-[11px]">Color: {line.color}</p> : null}
                  </li>
                ))}
              </ul>
              <label className="grid gap-1">
                Estimator notes
                <textarea className="min-h-20 rounded-lg border border-line px-3 py-2" value={proposal.notes} onChange={(event) => setProposal({ ...proposal, notes: event.target.value })} />
              </label>
              <p className="text-sm font-medium">Total {money(total)}</p>
            </section>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
          <Button type="button" disabled={!proposal || proposal.needsTranscript || busy || !option?.lines.length} data-testid="walk-and-talk-populate" onClick={() => void populate()}>Populate Estimate</Button>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        </div>
      </aside>
    </div>
  );
}
