"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import { API_URL } from "@/lib/api";

/** Public account deletion page (the web link Apple and Google Play require). */
export default function DeleteAccountPage() {
  const [form, setForm] = useState({ email: "", companyName: "", kind: "user", note: "" });
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const response = await fetch(`${API_URL}/public/deletion-requests`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(form) });
    const data = (await response.json().catch(() => ({}))) as { message?: string; error?: { message?: string } };
    if (!response.ok) setError(data.error?.message || "Couldn't send the request.");
    else setDone(data.message || "Request received.");
  }
  return (
    <article className="mx-auto max-w-xl px-6 py-12">
      <p className="display text-3xl text-accent">ServiceProLink</p>
      <h1 className="display mt-2 text-4xl">Delete an account</h1>
      <p className="mt-3 text-sm">You can delete your account inside the app: <b>My account → Delete my account</b>. Company owners can close the whole company there too. If you can&apos;t sign in, send the request below.</p>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted">
        <li>A person&apos;s account: sign-in, name, email and phone are deleted. Work records stay with the company that employs them.</li>
        <li>A whole company: every job, customer, photo, estimate and invoice is deleted 30 days after closing.</li>
        <li>Payment records a company must keep for taxes are kept only as long as the law requires.</li>
      </ul>
      {done ? (
        <p className="mt-6 rounded-lg border border-[#2f6f4e] bg-[#e8f3ec] p-4 text-sm" data-testid="deletion-done">{done}</p>
      ) : (
        <form onSubmit={submit} className="mt-6 space-y-3 rounded-lg border border-line bg-white p-5">
          <div><Label htmlFor="email">Email you sign in with</Label><Input id="email" type="email" required value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></div>
          <div><Label htmlFor="company">Company name (optional)</Label><Input id="company" value={form.companyName} onChange={(event) => setForm({ ...form, companyName: event.target.value })} /></div>
          <fieldset className="text-sm">
            <legend className="text-xs font-semibold">What should we delete?</legend>
            <label className="mr-4"><input type="radio" checked={form.kind === "user"} onChange={() => setForm({ ...form, kind: "user" })} /> My account</label>
            <label><input type="radio" checked={form.kind === "company"} onChange={() => setForm({ ...form, kind: "company" })} /> My whole company (owners)</label>
          </fieldset>
          <div><Label htmlFor="note">Anything else (optional)</Label><Textarea id="note" value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></div>
          {error ? <p className="text-sm text-attention">{error}</p> : null}
          <Button type="submit">Send deletion request</Button>
        </form>
      )}
      <p className="mt-6 text-xs text-muted"><a href="/privacy">Privacy policy</a> · <a href="/terms">Terms</a></p>
    </article>
  );
}
