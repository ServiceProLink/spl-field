"use client";

import { useEffect } from "react";

/** A message that stays in view (bottom of the screen) after a save, with an optional Undo. */
export function Toast({ message, onUndo, onClose, tone = "ok" }: { message: string; onUndo?: (() => void) | null; onClose: () => void; tone?: "ok" | "error" }) {
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(onClose, onUndo ? 12000 : 6000);
    return () => window.clearTimeout(timer);
  }, [message, onUndo, onClose]);
  if (!message) return null;
  return (
    <div role="status" aria-live="polite" data-testid="toast" className="fixed inset-x-3 bottom-4 z-50 mx-auto flex max-w-xl items-center gap-3 rounded-xl bg-navy px-4 py-3 text-[13px] font-medium text-white shadow-lg sm:inset-x-auto sm:left-1/2 sm:w-[min(36rem,calc(100%-2rem))] sm:-translate-x-1/2">
      <span className={`h-2 w-2 shrink-0 rounded-full ${tone === "error" ? "bg-[#ff6b6b]" : "bg-[#3ddc97]"}`} />
      <span className="min-w-0 flex-1">{message}</span>
      {onUndo ? <button type="button" data-testid="toast-undo" className="shrink-0 rounded-lg bg-accent px-3 py-1 text-[13px] font-bold" onClick={() => { onUndo(); onClose(); }}>Undo</button> : null}
      <button type="button" aria-label="Dismiss" className="shrink-0 px-1 text-white/60 hover:text-white" onClick={onClose}>×</button>
    </div>
  );
}
