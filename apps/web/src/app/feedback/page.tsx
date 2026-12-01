"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { API_URL, DEMO_MODE, api, type Session } from "@/lib/api";
import { companyTz, useCompanyTimeZone, zoneLabel } from "@/lib/company-tz";

/** DEMO ONLY: testers' "Send feedback" notes, newest first, with CSV export. Owner-only and needs the feedback key. */
type Item = { id: string; createdAt: string; message: string; screen: string | null; name: string | null; contact: string | null; signedInAs: string | null };
const KEY = "spl.demoFeedbackKey";

export default function DemoFeedbackListPage() {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const [role, setRole] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [typed, setTyped] = useState("");
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Session>("/auth/me").then((me) => setRole(me.user.role)).catch(() => setRole(""));
    setKey(localStorage.getItem(KEY) ?? "");
  }, []);

  const load = useCallback(async (useKey: string) => {
    if (!useKey) return;
    setError("");
    const response = await fetch(`${API_URL}/demo-feedback`, { headers: { "x-feedback-key": useKey }, cache: "no-store" });
    if (response.status === 403) {
      localStorage.removeItem(KEY);
      setKey("");
      setItems(null);
      setError("That feedback key didn't work.");
      return;
    }
    if (!response.ok) return setError("Couldn't load feedback. Try again.");
    localStorage.setItem(KEY, useKey);
    setItems(((await response.json()) as { items: Item[] }).items);
  }, []);
  useEffect(() => void load(key), [key, load]);

  async function exportCsv() {
    const response = await fetch(`${API_URL}/demo-feedback.csv`, { headers: { "x-feedback-key": key }, cache: "no-store" });
    if (!response.ok) return setError("Couldn't export. Try again.");
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = `spl-demo-feedback-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  if (!DEMO_MODE) return <p className="text-sm text-muted">Feedback from demo testers is only on the demo.</p>;
  if (role === null) return <p className="text-sm text-muted">Loading…</p>;
  if (role !== "owner") return <p className="rounded border border-line bg-white px-3 py-2 text-[12px]" role="alert">Only the owner can see demo feedback. Use the Send feedback tab on the right to send yours.</p>;

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-medium">Demo feedback</h1>
        {items ? (
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => void load(key)}>Refresh</Button>
            <Button type="button" onClick={() => void exportCsv()} data-testid="demo-feedback-export">Export CSV</Button>
          </div>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-muted">What testers sent with the Send feedback tab, newest first. Saved on the demo only; nobody is texted or emailed. It survives demo resets.</p>
      {error ? <p className="mt-3 rounded border border-attention/40 bg-[#fdecec] px-3 py-2 text-[12px] text-attention" role="alert">{error}</p> : null}
      {!items ? (
        <form
          className="mt-4 max-w-sm rounded-lg border border-line bg-white p-4 text-[12px]"
          onSubmit={(event) => {
            event.preventDefault();
            setKey(typed.trim());
          }}
        >
          <label className="block font-medium">
            Feedback key
            <input type="password" autoComplete="off" className="mt-1 w-full rounded border border-line px-2 py-1.5 outline-none focus:border-accent" value={typed} onChange={(event) => setTyped(event.target.value)} data-testid="demo-feedback-key" />
          </label>
          <p className="mt-1 text-muted">Every demo visitor is signed in as the sample owner, so the list also needs this key. This browser remembers it.</p>
          <Button type="submit" className="mt-3" disabled={!typed.trim()}>Show feedback</Button>
        </form>
      ) : items.length === 0 ? (
        <p className="mt-4 rounded-lg border border-line bg-white px-3 py-6 text-center text-[12px] text-muted">No feedback yet.</p>
      ) : (
        <ul className="mt-4 space-y-2" data-testid="demo-feedback-list">
          {items.map((item) => (
            <li key={item.id} className="rounded-lg border border-line bg-white p-3 text-[12px]">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                <span>{new Date(item.createdAt).toLocaleString("en-US", { timeZone: companyTz(), month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} {zoneLabel(companyTz())}{item.screen ? ` · ${item.screen}` : ""}</span>
                <span>{[item.name, item.contact].filter(Boolean).join(" · ") || "No name left"}</span>
              </div>
              <p className="mt-1 whitespace-pre-wrap break-words text-[13px]">{item.message}</p>
              {item.signedInAs ? <p className="mt-1 text-[11px] text-muted">Demo login: {item.signedInAs}</p> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
