"use client";

import { use, useEffect, useState } from "react";
import { API_URL } from "@/lib/api";

type Item = { id: string; category: string; title: string; detail: string; sourceLabel: string; sourceUrl: string; done: boolean; doneBy: string | null };
type Note = { id: string; authorName: string; optionVote: string | null; body: string; createdAt: string };

export default function PublicInheritedWorkspacePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [data, setData] = useState<{
    workspace: { propertyAddress: string; familyLabel: string; preferredOption: string; sharedWithAgent: boolean };
    items: Item[];
    notes: Note[];
    disclaimers: string[];
    agent: { displayName: string; smsConsentText: string } | null;
  } | null>(null);
  const [authorName, setAuthorName] = useState("");
  const [noteBody, setNoteBody] = useState("");
  const [optionVote, setOptionVote] = useState("undecided");
  const [contactName, setContactName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [smsConsentGranted, setSmsConsentGranted] = useState(false);
  const [error, setError] = useState("");

  async function load() {
    const r = await fetch(`${API_URL}/dealsteward/public/inherited-home/workspace/${encodeURIComponent(token)}`);
    if (!r.ok) {
      setError("Workspace not found.");
      return;
    }
    setData(await r.json());
  }

  useEffect(() => {
    load();
  }, [token]);

  async function toggle(item: Item) {
    const r = await fetch(`${API_URL}/dealsteward/public/inherited-home/workspace/${encodeURIComponent(token)}/items/${item.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ done: !item.done, doneBy: authorName || "Family member" }),
    });
    if (r.ok) await load();
  }

  async function addNote() {
    const r = await fetch(`${API_URL}/dealsteward/public/inherited-home/workspace/${encodeURIComponent(token)}/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authorName, body: noteBody, optionVote }),
    });
    if (r.ok) {
      setNoteBody("");
      await load();
    }
  }

  async function shareWithAgent() {
    const r = await fetch(`${API_URL}/dealsteward/public/inherited-home/workspace/${encodeURIComponent(token)}/share-with-agent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contactName, contactEmail, contactPhone, smsConsentGranted }),
    });
    if (r.ok) await load();
  }

  if (error) return <div className="mx-auto max-w-3xl p-8 text-sm text-red-600">{error}</div>;
  if (!data) return <div className="mx-auto max-w-3xl p-8 text-sm">Loading Family Workspace…</div>;

  return (
    <main className="mx-auto max-w-4xl px-4 py-8 space-y-6">
      <header className="rounded-xl border p-6 border-t-4 border-t-slate-800">
        <p className="text-xs font-semibold uppercase tracking-wide opacity-70">Private Family Workspace • {data.workspace.familyLabel}</p>
        <h1 className="mt-1 text-2xl font-bold">{data.workspace.propertyAddress}</h1>
        <p className="mt-1 text-xs opacity-75">Share this page URL only with trusted family members or your probate attorney.</p>
      </header>

      <section className="rounded-xl border p-5 space-y-3">
        <h2 className="text-base font-semibold">Florida Probate & Homestead Educational Checklist</h2>
        {data.items.map((item) => (
          <label key={item.id} className="flex items-start gap-3 rounded-lg border p-3 text-sm">
            <input type="checkbox" checked={item.done} onChange={() => toggle(item)} className="mt-1" />
            <div>
              <p className="font-medium">{item.category}: {item.title}</p>
              <p className="mt-0.5 text-xs opacity-80">{item.detail}</p>
              <a href={item.sourceUrl} target="_blank" rel="noreferrer" className="mt-1 inline-block text-xs underline">Source: {item.sourceLabel}</a>
            </div>
          </label>
        ))}
      </section>

      <section className="rounded-xl border p-5 space-y-3">
        <h2 className="text-base font-semibold">Shared Family Notes & Option Preference</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <input className="rounded border px-3 py-2 text-sm" placeholder="Your name" value={authorName} onChange={(e) => setAuthorName(e.target.value)} />
          <select className="rounded border px-3 py-2 text-sm" value={optionVote} onChange={(e) => setOptionVote(e.target.value)}>
            <option value="undecided">Undecided</option>
            <option value="sell_as_is">Sell As-Is</option>
            <option value="prep_and_list">Prep & List on Market</option>
            <option value="rent">Rent Out</option>
            <option value="keep">Keep / Family Buyout</option>
          </select>
        </div>
        <textarea className="w-full rounded border px-3 py-2 text-sm" rows={2} placeholder="Add a family note or question..." value={noteBody} onChange={(e) => setNoteBody(e.target.value)} />
        <button type="button" onClick={addNote} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white">Add Note</button>
        <div className="space-y-2 pt-2">
          {data.notes.map((n) => (
            <div key={n.id} className="rounded border p-2.5 text-sm">
              <p className="font-medium">{n.authorName} {n.optionVote ? `(${n.optionVote})` : ""}</p>
              <p className="text-xs opacity-85">{n.body}</p>
            </div>
          ))}
        </div>
      </section>

      {!data.workspace.sharedWithAgent && (
        <section className="rounded-xl border p-5 space-y-3">
          <h2 className="text-base font-semibold">Optional: Share with {data.agent?.displayName || "Your Agent"}</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <input className="rounded border px-3 py-2 text-sm" placeholder="Contact name" value={contactName} onChange={(e) => setContactName(e.target.value)} />
            <input className="rounded border px-3 py-2 text-sm" placeholder="Email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} />
            <input className="rounded border px-3 py-2 text-sm" placeholder="Phone (optional)" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
          </div>
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" checked={smsConsentGranted} onChange={(e) => setSmsConsentGranted(e.target.checked)} className="mt-0.5" />
            <span>{data.agent?.smsConsentText}</span>
          </label>
          <button type="button" onClick={shareWithAgent} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white">Share Workspace with Agent</button>
        </section>
      )}

      <footer className="space-y-1 border-t pt-3 text-xs opacity-70">{data.disclaimers.map((d, i) => <p key={i}>• {d}</p>)}</footer>
    </main>
  );
}
