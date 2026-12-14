"use client";

import { useEffect, useState } from "react";
import { API_URL, api } from "@/lib/api";

export function CalendarSubscribe() {
  const [path, setPath] = useState<string | null>(null);
  const [revoked, setRevoked] = useState(false);
  const [copied, setCopied] = useState("");

  function apply(data: { path: string | null; revoked?: boolean }) {
    setPath(data.path);
    setRevoked(data.revoked === true);
  }

  useEffect(() => {
    api<{ path: string | null; revoked?: boolean }>("/dealsteward/calendar/feed", { method: "POST" }).then(apply).catch(() => setPath(null));
  }, []);

  const url = path ? `${API_URL}${path}` : "";
  const webcal = url.replace(/^https?:/, "webcal:");

  async function copy(value: string) {
    await navigator.clipboard.writeText(value);
    setCopied("Link copied.");
  }

  return (
    <section className="mb-4 rounded-xl border border-line bg-panel p-4" data-testid="calendar-subscribe">
      <h2 className="text-[15px] font-semibold">Subscribe in Google / Outlook / Apple</h2>
      <p className="mt-1 text-sm text-muted">This link is only your deals: deadlines, showings, and closings. It updates when the file changes. Google and Outlook sign-in sync stays off until those accounts are connected.</p>
      {revoked || !url ? <p className="mt-2 text-sm">This subscribe link is revoked.</p> : (
        <>
          <p className="mt-2 break-all text-xs" data-testid="calendar-feed-url">{url}</p>
          <ol className="mt-2 list-decimal pl-5 text-sm text-muted">
            <li>Google Calendar: Other calendars → From URL, and paste the link.</li>
            <li>Outlook: Add calendar → Subscribe from web, and paste the link.</li>
            <li>Apple Calendar: File → New calendar subscription, or open the webcal link.</li>
          </ol>
          <div className="mt-3 flex flex-wrap gap-2">
            <button className="rounded-full bg-ink px-3 py-1 text-xs font-semibold text-white" type="button" data-testid="calendar-copy" onClick={() => copy(url).catch(() => setCopied("Copy the link above."))}>Copy link</button>
            <a className="rounded-full border border-line px-3 py-1 text-xs" href={`https://calendar.google.com/calendar/u/0/r?cid=${encodeURIComponent(url)}`}>Google</a>
            <a className="rounded-full border border-line px-3 py-1 text-xs" href={`https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(url)}`}>Outlook</a>
            <a className="rounded-full border border-line px-3 py-1 text-xs" href={webcal}>Apple</a>
          </div>
        </>
      )}
      <div className="mt-3 flex gap-2">
        <button className="rounded-full border border-line px-3 py-1 text-xs" type="button" onClick={() => api<{ path: string }>("/dealsteward/calendar/feed/regenerate", { method: "POST" }).then(apply)}>Regenerate</button>
        <button className="rounded-full border border-line px-3 py-1 text-xs" type="button" data-testid="calendar-revoke" onClick={() => api("/dealsteward/calendar/feed/revoke", { method: "POST" }).then(() => apply({ path: null, revoked: true }))}>Revoke</button>
      </div>
      {copied ? <p className="mt-2 text-xs">{copied}</p> : null}
    </section>
  );
}
