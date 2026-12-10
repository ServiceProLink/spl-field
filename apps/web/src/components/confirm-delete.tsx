"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { useMyAccess } from "@/lib/my-access";

/** Deleting these needs the "Delete and cancel jobs" switch (API: trash.ts assertCanDelete). */
const NEEDS_DELETE_JOBS: DeleteKind[] = ["customer", "estimate", "job", "invoice"];

export type DeleteKind = "customer" | "estimate" | "job" | "invoice" | "lead" | "event" | "price_book_item" | "expense" | "note" | "photo" | "time_shift" | "lead_source";

const PATHS: Record<DeleteKind, (id: string) => string> = {
  customer: (id) => `/customers/${id}`,
  estimate: (id) => `/estimates/${id}`,
  job: (id) => `/jobs/${id}`,
  invoice: (id) => `/invoices/${id}`,
  lead: (id) => `/leads/${id}`,
  event: (id) => `/events/${id}`,
  price_book_item: (id) => `/price-book/items/${id}`,
  expense: (id) => `/expenses/${id}`,
  note: (id) => `/notes/${id}`,
  photo: (id) => `/photos/${id}`,
  time_shift: (id) => `/time/shifts/${id}`,
  lead_source: (id) => `/lead-sources/${id}`,
};

const COUNT_NAMES: Record<string, string> = {
  estimates: "estimate",
  jobs: "job",
  invoices: "unpaid invoice",
  photos: "photo",
  notes: "note",
  messages: "message",
  payments: "payment record",
  job_costs: "job cost line",
  time_breaks: "break",
};

type Preview = { label: string; canDelete: boolean; blocked: string | null; counts: Record<string, number>; warnings: string[] };

/** A Delete button that always asks first, shows what goes with it, and offers Undo. Deleted items land in Settings > Recently deleted. */
export function DeleteButton({
  kind,
  id,
  noun,
  onDeleted,
  size = "sm",
  variant = "outline",
  className = "",
  children,
}: {
  kind: DeleteKind;
  id: string;
  noun?: string;
  onDeleted: () => void;
  size?: "sm" | "default";
  variant?: "outline" | "ghost" | "danger";
  className?: string;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const access = useMyAccess();
  // Dec 10 2026: hide Delete for someone whose "Delete and cancel jobs" switch is off (the API refuses it anyway).
  if (NEEDS_DELETE_JOBS.includes(kind) && access && !access.canDeleteJobs) return null;
  return (
    <>
      <Button type="button" size={size} variant={variant} className={`${variant === "outline" ? "border-attention text-attention hover:bg-[#fdecec]" : ""} ${className}`} onClick={() => setOpen(true)} aria-label={`Delete ${noun ?? kind.replace(/_/g, " ")}`}>
        {children ?? "Delete"}
      </Button>
      {open ? <ConfirmDeleteDialog kind={kind} id={id} noun={noun ?? kind.replace(/_/g, " ")} onClose={(deleted) => { setOpen(false); if (deleted) onDeleted(); }} /> : null}
    </>
  );
}

export function ConfirmDeleteDialog({ kind, id, noun, onClose }: { kind: DeleteKind; id: string; noun: string; onClose: (deleted: boolean) => void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ trashId: string; label: string } | null>(null);
  const [undone, setUndone] = useState(false);

  useEffect(() => {
    api<{ preview: Preview }>(`/delete-preview/${kind}/${id}`)
      .then((data) => setPreview(data.preview))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Couldn't check what would be deleted."));
  }, [kind, id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(Boolean(done) && !undone); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, done, undone, onClose]);

  async function confirm() {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ trashId: string; label: string }>(PATHS[kind](id), { method: "DELETE" });
      setDone(result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't delete.");
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    if (!done) return;
    setBusy(true);
    try {
      await api(`/trash/${done.trashId}/restore`, { method: "POST" });
      setUndone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Undo didn't work. Restore it from Settings > Recently deleted.");
    } finally {
      setBusy(false);
    }
  }

  const counts = preview ? Object.entries(preview.counts).filter(([key, value]) => value > 0 && COUNT_NAMES[key]) : [];
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-labelledby="confirm-delete-title" data-testid="confirm-delete">
      <div className="w-full max-w-md rounded-lg bg-white p-4 shadow-xl">
        {done ? (
          <>
            <h2 id="confirm-delete-title" className="text-lg font-medium">{undone ? "Restored" : "Deleted"}</h2>
            <p className="mt-1 text-[12px]">{undone ? `${done.label} is back.` : `${done.label} was moved to Recently deleted. You can restore it any time from Settings > Recently deleted.`}</p>
            {error ? <p className="mt-2 text-[12px] text-attention">{error}</p> : null}
            <div className="mt-4 flex justify-end gap-2">
              {!undone ? <Button type="button" variant="outline" disabled={busy} onClick={() => void undo()}>Undo</Button> : null}
              <Button type="button" onClick={() => onClose(!undone)}>Done</Button>
            </div>
          </>
        ) : (
          <>
            <h2 id="confirm-delete-title" className="text-lg font-medium">Delete this {noun}?</h2>
            {preview ? <p className="mt-1 text-[12px] font-medium">{preview.label}</p> : !error ? <p className="mt-1 text-[12px] text-muted">Checking what goes with it…</p> : null}
            {preview && counts.length ? (
              <div className="mt-3 rounded border border-line bg-paper p-2 text-[12px]">
                <p className="font-medium">This also deletes:</p>
                <ul className="mt-1 list-disc pl-5">
                  {counts.map(([key, value]) => <li key={key}>{value} {COUNT_NAMES[key]}{value === 1 ? "" : "s"}</li>)}
                </ul>
              </div>
            ) : null}
            {preview?.warnings.length ? (
              <ul className="mt-3 space-y-1 text-[12px] text-[#8a5a00]">
                {preview.warnings.map((line) => <li key={line}>• {line}</li>)}
              </ul>
            ) : null}
            {preview?.blocked ? <p className="mt-3 rounded border border-attention/40 bg-[#fdecec] p-2 text-[12px] text-attention" role="alert">{preview.blocked}</p> : null}
            {preview && !preview.canDelete && !preview.blocked ? <p className="mt-3 rounded border border-attention/40 bg-[#fdecec] p-2 text-[12px] text-attention" role="alert">Your role can't delete this. Ask the owner or office.</p> : null}
            {preview && !preview.blocked && preview.canDelete ? <p className="mt-3 text-[11px] text-muted">It goes to Recently deleted, so it can be restored. Nobody is texted or emailed.</p> : null}
            {error ? <p className="mt-2 text-[12px] text-attention" role="alert">{error}</p> : null}
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => onClose(false)} disabled={busy}>Cancel</Button>
              <Button type="button" variant="danger" disabled={busy || !preview || Boolean(preview.blocked) || !preview.canDelete} onClick={() => void confirm()}>{busy ? "Deleting…" : "Delete"}</Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
