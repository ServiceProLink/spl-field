"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { FeedbackDialog } from "@/components/feedback-dialog";
import { SettingsNav } from "@/components/settings-nav";
import { Button } from "@/components/ui/button";
import { API_URL, ApiError, api, getToken } from "@/lib/api";
import { companyTz, useCompanyTimeZone, zoneLabel } from "@/lib/company-tz";

type Item = { id: string; company: string; from: string; role: string; page: string | null; message: string; status: "new" | "reviewed" | "done"; createdAt: string; category?: string | null; route?: string | null; appVersion?: string | null; updateId?: string | null; deviceModel?: string | null; os?: string | null; source?: string | null; hasScreenshot?: boolean };

const CATEGORY_LABEL: Record<string, string> = { bug: "Bug", idea: "Idea", question: "Question" };

/** Screenshot sent with in-app feedback (needs the sign-in token, so fetch it as a blob). */
function FeedbackShot({ id }: { id: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    const token = getToken();
    void fetch(`${API_URL}/feedback/${id}/screenshot`, { headers: token ? { authorization: `Bearer ${token}` } : {} })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch(() => undefined);
    return () => {
      if (made) URL.revokeObjectURL(made);
    };
  }, [id]);
  if (!url) return null;
  return <a href={url} target="_blank" rel="noreferrer"><img src={url} alt="Screenshot sent with the feedback" className="mt-2 max-h-64 rounded border border-line" /></a>;
}
type Inbox = { items: Item[]; canSeeAll: boolean; scope: "company" | "all" };

const FILTERS = [
  { key: "new", label: "New" },
  { key: "reviewed", label: "Reviewed" },
  { key: "done", label: "Done" },
  { key: "", label: "All" },
];
const TONE: Record<string, string> = { new: "bg-[#fff3e0] text-[#8a4b00]", reviewed: "bg-tint text-accent", done: "bg-[#e8f5e9] text-[#1b5e20]" };

export default function FeedbackInboxPage() {
  useCompanyTimeZone(); // re-render in the company's own time zone once it loads
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [status, setStatus] = useState("");
  const [all, setAll] = useState(false);
  const [error, setError] = useState("");
  const [forbidden, setForbidden] = useState(false);
  const [adding, setAdding] = useState(false);

  const load = useCallback(() => {
    const query = new URLSearchParams();
    if (status) query.set("status", status);
    if (all) query.set("scope", "all");
    api<Inbox>(`/feedback?${query}`)
      .then((data) => { setInbox(data); setForbidden(false); })
      .catch((err) => (err instanceof ApiError && err.status === 403 ? setForbidden(true) : setError(err instanceof Error ? err.message : "Couldn't load feedback.")));
  }, [status, all]);
  useEffect(load, [load]);

  async function mark(item: Item, next: Item["status"]) {
    try {
      await api(`/feedback/${item.id}`, { method: "PATCH", body: JSON.stringify({ status: next }) });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't save.");
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
      <SettingsNav />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-medium">Feedback inbox</h1>
          <Button type="button" onClick={() => setAdding(true)}>+ Add feedback</Button>
        </div>
        <p className="mt-1 text-xs text-muted">Suggestions and problem reports your team sent from Ask. Only the owner and the SPL team can see this. Nothing is texted or emailed when feedback comes in.</p>
        {forbidden ? <p className="mt-3 rounded border border-line bg-white px-3 py-2 text-[12px]" role="alert">Only the owner can see the Feedback inbox. You can still send feedback from <Link className="text-accent" href="/ask">Ask</Link>.</p> : null}
        {error ? <p className="mt-3 rounded border border-attention/40 bg-[#fdecec] px-3 py-2 text-[12px] text-attention" role="alert">{error}</p> : null}
        <FeedbackDialog open={adding} onClose={() => setAdding(false)} page="/settings/feedback" onSent={() => load()} />
        {inbox ? (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
              {FILTERS.map((filter) => (
                <button key={filter.label} type="button" onClick={() => setStatus(filter.key)} className={`rounded-full border px-3 py-1 ${status === filter.key ? "border-accent bg-tint font-semibold text-accent" : "border-line bg-white"}`}>{filter.label}</button>
              ))}
              {inbox.canSeeAll ? (
                <label className="ml-2 flex items-center gap-1 text-[11px] text-muted"><input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} /> All companies (SPL admin)</label>
              ) : null}
            </div>
            <div className="mt-3 space-y-2">
              {inbox.items.length === 0 ? <p className="rounded-lg border border-line bg-white p-3 text-[12px] text-muted">No feedback here yet.</p> : null}
              {inbox.items.map((item) => (
                <div key={item.id} className="rounded-lg border border-line bg-white p-3 text-[12px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p><span className="font-semibold">{item.from}</span> <span className="text-muted">· {item.role}{inbox.scope === "all" ? ` · ${item.company}` : ""}</span></p>
                    <span className="flex items-center gap-1">
                      {item.category ? <span className="rounded-full border border-line px-2 py-0.5 text-[10px] font-semibold uppercase">{CATEGORY_LABEL[item.category] ?? item.category}</span> : null}
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${TONE[item.status]}`}>{item.status}</span>
                    </span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap">{item.message}</p>
                  <p className="mt-1 text-[11px] text-muted">
                    {new Date(item.createdAt).toLocaleString("en-US", { timeZone: companyTz(), month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} {zoneLabel(companyTz())}
                    {item.page ? <> · from {item.page.startsWith("/") ? <Link className="text-accent" href={item.page}>{item.page}</Link> : <span>{item.page} (phone screen)</span>}</> : null}
                  </p>
                  {item.appVersion || item.updateId || item.deviceModel || item.os || item.source ? (
                    <p className="mt-1 text-[11px] text-muted">
                      {[item.source ? `Sent from ${item.source}` : null, item.appVersion ? `App ${item.appVersion}` : null, item.updateId ? `Update ${item.updateId}` : null, item.deviceModel, item.os].filter(Boolean).join(" · ")}
                    </p>
                  ) : null}
                  {item.hasScreenshot ? <FeedbackShot id={item.id} /> : null}
                  <div className="mt-2 flex gap-2">
                    {item.status !== "reviewed" ? <Button type="button" size="sm" variant="outline" onClick={() => void mark(item, "reviewed")}>Mark reviewed</Button> : null}
                    {item.status !== "done" ? <Button type="button" size="sm" variant="outline" onClick={() => void mark(item, "done")}>Mark done</Button> : null}
                    {item.status !== "new" ? <Button type="button" size="sm" variant="ghost" onClick={() => void mark(item, "new")}>Mark new</Button> : null}
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
