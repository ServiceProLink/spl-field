"use client";

import { useState, type FormEvent } from "react";
import { LegalChrome } from "@/components/LegalChrome";
import { API_URL } from "@/lib/api";

export default function DataDeletionPage() {
  const [form, setForm] = useState({ email: "", companyName: "", kind: "user", note: "" });
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const response = await fetch(`${API_URL}/public/deletion-requests`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(form),
    });
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      setError(data.error?.message || "Couldn't send the request.");
      return;
    }
    setDone(true);
  }

  return (
    <LegalChrome
      title="Delete an account"
      lede="If you cannot sign in, send the request below. Service Pro Link LLC confirms by email and deletes the account within 30 days."
    >
      <ul className="list-disc space-y-1 pl-5">
        <li>A person&apos;s account: sign-in, name, email, and phone are deleted. Deal records stay with the brokerage.</li>
        <li>A whole brokerage: deals, clients, documents, and messages are deleted 30 days after closing the account.</li>
        <li>Records the law requires the brokerage to keep are kept only as long as that law requires.</li>
      </ul>
      {done ? (
        <p className="rounded-lg border border-line bg-paper p-4" data-testid="deletion-done">We got your request. Service Pro Link LLC confirms by email and deletes the account within 30 days.</p>
      ) : (
        <form onSubmit={submit} className="space-y-3 rounded-lg border border-line bg-panel p-5" data-testid="deletion-form">
          <label className="block">Email you sign in with
            <input className="mt-1 w-full rounded-lg border border-line px-3 py-2" type="email" required value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} />
          </label>
          <label className="block">Brokerage name (optional)
            <input className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={form.companyName} onChange={(event) => setForm({ ...form, companyName: event.target.value })} />
          </label>
          <fieldset>
            <legend className="text-xs font-semibold">What should we delete?</legend>
            <label className="mr-4"><input type="radio" checked={form.kind === "user"} onChange={() => setForm({ ...form, kind: "user" })} /> My account</label>
            <label><input type="radio" checked={form.kind === "company"} onChange={() => setForm({ ...form, kind: "company" })} /> The whole brokerage (owners)</label>
          </fieldset>
          <label className="block">Anything else (optional)
            <textarea className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} />
          </label>
          {error ? <p className="text-coral">{error}</p> : null}
          <button className="rounded-full bg-teal px-4 py-2 text-panel" type="submit">Send deletion request</button>
        </form>
      )}
    </LegalChrome>
  );
}
