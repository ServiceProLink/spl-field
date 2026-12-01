"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { API_URL, DEMO_MODE, getToken } from "@/lib/api";

/**
 * DEMO ONLY: a "Feedback" tab on the right edge of every demo page. Testers' notes are saved for the
 * ServiceProLink team (demo API /demo-feedback). Nothing is texted or emailed. Not rendered on live.
 */
export function DemoFeedbackButton() {
  const path = usePathname() || "/";
  const [open, setOpen] = useState(false);
  const [embedded, setEmbedded] = useState(false);
  useEffect(() => setEmbedded(window.self !== window.top), []);
  if (!DEMO_MODE || embedded) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="demo-feedback-button"
        aria-label="Send feedback"
        className="fixed right-0 top-1/2 z-40 -translate-y-1/2 rounded-l-md bg-accent px-1.5 py-3 text-[11px] font-semibold tracking-wide text-white shadow-lg hover:bg-accent-deep print:hidden"
        style={{ writingMode: "vertical-rl", transform: "translateY(-50%) rotate(180deg)" }}
      >
        Send feedback
      </button>
      {open ? <DemoFeedbackForm screen={path} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function DemoFeedbackForm({ screen: initialScreen, onClose }: { screen: string; onClose: () => void }) {
  const [message, setMessage] = useState("");
  const [screen, setScreen] = useState(initialScreen);
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  useEffect(() => {
    const saved = localStorage.getItem("spl.demoFeedbackFrom");
    if (saved) {
      try {
        const from = JSON.parse(saved) as { name?: string; contact?: string };
        setName(from.name ?? "");
        setContact(from.contact ?? "");
      } catch {
        /* ignore */
      }
    }
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function send() {
    if (message.trim().length < 3 || busy) return;
    setBusy(true);
    setError("");
    try {
      const token = getToken();
      const response = await fetch(`${API_URL}/demo-feedback`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ message: message.trim(), screen, name, contact }),
      });
      const data = (await response.json().catch(() => ({}))) as { confirmation?: string; error?: { message?: string } };
      if (!response.ok) throw new Error(data.error?.message || "Couldn't send it. Try again.");
      localStorage.setItem("spl.demoFeedbackFrom", JSON.stringify({ name, contact }));
      setDone(data.confirmation || "Thanks! Your feedback was saved.");
      setMessage("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send it. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const field = "mt-1 w-full rounded border border-line px-2 py-1.5 text-[13px] outline-none focus:border-accent";
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Send feedback" data-testid="demo-feedback-form" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="max-h-[92vh] w-full overflow-y-auto rounded-t-xl bg-white p-4 text-[12px] shadow-xl sm:max-w-md sm:rounded-lg">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold">Send feedback</p>
            <p className="mt-0.5 text-muted">Ideas, confusing spots or anything broken. It goes to the ServiceProLink team. Nobody is texted or emailed.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded px-2 text-lg leading-none text-muted hover:bg-tint">×</button>
        </div>
        {done ? (
          <>
            <p role="status" className="mt-3 rounded border border-[#a5d6a7] bg-[#e8f5e9] px-2 py-2 text-[#1b5e20]" data-testid="demo-feedback-done">✓ {done}</p>
            <div className="mt-3 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setDone("")}>Send more</Button>
              <Button type="button" onClick={onClose}>Close</Button>
            </div>
          </>
        ) : (
          <form
            className="mt-3 space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <label className="block font-medium">
              What&apos;s your feedback? <span className="text-attention">*</span>
              <textarea autoFocus required className={`${field} min-h-28`} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="e.g. Put the customer's phone number on the job card" data-testid="demo-feedback-message" />
            </label>
            <label className="block font-medium">
              Which screen
              <input className={field} value={screen} onChange={(event) => setScreen(event.target.value)} data-testid="demo-feedback-screen" />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block font-medium">
                Your name <span className="font-normal text-muted">(optional)</span>
                <input className={field} value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" data-testid="demo-feedback-name" />
              </label>
              <label className="block font-medium">
                Your phone or email <span className="font-normal text-muted">(optional)</span>
                <input className={field} value={contact} onChange={(event) => setContact(event.target.value)} autoComplete="email" data-testid="demo-feedback-contact" />
              </label>
            </div>
            {error ? <p className="text-attention">{error}</p> : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={busy || message.trim().length < 3} data-testid="demo-feedback-send">{busy ? "Sending…" : "Send feedback"}</Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
