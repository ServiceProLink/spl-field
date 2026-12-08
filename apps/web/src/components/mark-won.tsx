"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { money } from "@/lib/palette";

export const WON_STAGE = "Won Job";

type WonResult = { jobId: string; jobNumber: string | null; created: boolean; alreadyWon: boolean };

/**
 * "Mark as won job" — the same server action everywhere (estimate page, customer page, pipeline card, drag into Won Job).
 * Asks first, then offers Open job and Undo.
 */
export function MarkWonButton({
  estimate,
  onChanged,
  size = "sm",
  variant = "default",
  className = "",
  label = "Mark as won job",
}: {
  estimate: { id: string; number: string; customerName?: string; total?: number };
  onChanged: () => void;
  size?: "sm" | "default";
  variant?: "default" | "outline" | "ghost";
  className?: string;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size={size} variant={variant} className={className} onClick={(event) => { event.preventDefault(); event.stopPropagation(); setOpen(true); }} aria-label={`Mark ${estimate.number} as won job`}>
        {label}
      </Button>
      {open ? <MarkWonDialog estimate={estimate} onClose={(changed) => { setOpen(false); if (changed) onChanged(); }} /> : null}
    </>
  );
}

export function MarkWonDialog({ estimate, onClose }: { estimate: { id: string; number: string; customerName?: string; total?: number }; onClose: (changed: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<WonResult | null>(null);
  const [undone, setUndone] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(Boolean(done)); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, done, undone, onClose]);

  async function confirm() {
    setBusy(true);
    setError("");
    try {
      setDone(await api<WonResult>(`/estimates/${estimate.id}/won`, { method: "POST" }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save.");
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    setBusy(true);
    setError("");
    try {
      await api(`/estimates/${estimate.id}/won/undo`, { method: "POST" });
      setUndone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Undo didn't work.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-labelledby="mark-won-title" data-testid="mark-won" onClick={(event) => event.stopPropagation()}>
      <div className="w-full max-w-md rounded-lg bg-white p-4 text-left shadow-xl">
        {done ? (
          <>
            <h2 id="mark-won-title" className="text-lg font-medium">{undone ? "Moved back" : done.alreadyWon ? "Already a won job" : "Won job"}</h2>
            <p className="mt-1 text-[12px]">
              {undone
                ? `${estimate.number} is back where it was${done.created ? `, and job ${done.jobNumber} went to Recently deleted` : ""}.`
                : `${estimate.number} is in Won Job on the pipeline${done.jobNumber ? ` and job ${done.jobNumber} is on the Jobs board, ready to schedule` : ""}. Nobody was texted or emailed.`}
            </p>
            {error ? <p className="mt-2 text-[12px] text-attention" role="alert">{error}</p> : null}
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              {!undone && !done.alreadyWon ? <Button type="button" variant="outline" disabled={busy} onClick={() => void undo()}>Undo</Button> : null}
              {!undone && done.jobId ? <Link className="inline-flex h-8 items-center rounded-full border border-accent px-3 text-xs font-semibold text-accent" href={`/jobs/${done.jobId}`}>Open job</Link> : null}
              {!undone && done.jobId ? <Link className="inline-flex h-8 items-center rounded-full bg-accent px-3 text-xs font-semibold text-white" href={`/jobs/${done.jobId}?schedule=1`} data-testid="mark-won-schedule-job">Schedule job</Link> : null}
              <Button type="button" onClick={() => onClose(true)}>Done</Button>
            </div>
          </>
        ) : (
          <>
            <h2 id="mark-won-title" className="text-lg font-medium">Mark {estimate.number} as a won job?</h2>
            {estimate.customerName || estimate.total !== undefined ? <p className="mt-1 text-[12px] font-medium">{[estimate.customerName, estimate.total !== undefined ? money(estimate.total) : null].filter(Boolean).join(" · ")}</p> : null}
            <ul className="mt-3 list-disc space-y-1 pl-5 text-[12px]">
              <li>Approves the estimate for the office (a customer approval stays as is).</li>
              <li>Creates the job from it, the same as Copy to job, ready to schedule.</li>
              <li>Moves the card to <b>Won Job</b> on the pipeline.</li>
            </ul>
            <p className="mt-3 text-[11px] text-muted">Nobody is texted or emailed. You can undo this until the crew starts the job.</p>
            {error ? <p className="mt-2 text-[12px] text-attention" role="alert">{error}</p> : null}
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => onClose(false)}>Cancel</Button>
              <Button type="button" disabled={busy} onClick={() => void confirm()}>{busy ? "Saving…" : "Mark as won job"}</Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Move a won estimate back (undo). Removes the job "Mark as won" created if the crew hasn't started it. */
export function MoveBackDialog({ estimate, onClose }: { estimate: { id: string; number: string }; onClose: (changed: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" data-testid="move-back">
      <div className="w-full max-w-md rounded-lg bg-white p-4 shadow-xl">
        <h2 className="text-lg font-medium">Move {estimate.number} back out of Won Job?</h2>
        <p className="mt-2 text-[12px]">It goes back to the stage and approval it had before. If marking it won created a job that hasn&apos;t started, that job moves to Recently deleted (you can restore it).</p>
        {error ? <p className="mt-2 text-[12px] text-attention" role="alert">{error}</p> : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => onClose(false)}>Cancel</Button>
          <Button type="button" disabled={busy} onClick={() => {
            setBusy(true);
            void api(`/estimates/${estimate.id}/won/undo`, { method: "POST" })
              .then(() => onClose(true))
              .catch((err) => { setError(err instanceof ApiError ? err.message : "That didn't work."); setBusy(false); });
          }}>Move back</Button>
        </div>
      </div>
    </div>
  );
}
