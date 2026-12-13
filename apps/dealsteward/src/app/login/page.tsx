"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { API_URL, api, setToken } from "@/lib/api";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await api<{ token: string }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
      setToken(result.token);
      router.push("/pipeline");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4">
      <p className="text-xs uppercase tracking-[0.2em] text-brass">DealSteward</p>
      <h1 className="mt-2 text-4xl">The file, from offer to close.</h1>
      <p className="mt-3 text-sm text-muted">Florida deals, contingency dates, your own contract forms, and messages that wait for your approval. API: {API_URL}</p>
      <form onSubmit={submit} className="mt-6 space-y-3 rounded-2xl border border-line bg-panel p-5">
        <label className="block text-sm">
          Email
          <input className="mt-1 w-full rounded-lg border border-line px-3 py-2" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="username" required />
        </label>
        <label className="block text-sm">
          Password
          <input className="mt-1 w-full rounded-lg border border-line px-3 py-2" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
        </label>
        {error ? <p className="text-sm text-coral">{error}</p> : null}
        <button className="w-full rounded-full bg-teal px-4 py-2 text-panel" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </div>
  );
}
