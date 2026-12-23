"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import Link from "next/link";
import { EqualHousingMark } from "@/components/LegalChrome";
import { api, setToken } from "@/lib/api";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const personas = [
    { key: "taylor", label: "Transaction Coordinator", name: "Taylor Brooks" },
    { key: "jordan", label: "Agent", name: "Jordan Hale" },
    { key: "priya", label: "Agent", name: "Priya Shah" },
    { key: "luis", label: "Agent", name: "Luis Ortega" },
  ];

  function openDemo(persona?: string) {
    setBusy(true);
    setError("");
    api<{ token: string }>("/dealsteward/demo/session", {
      method: "POST",
      body: persona ? JSON.stringify({ persona }) : undefined,
    })
      .then(async (result) => {
        setToken(result.token);
        const boot = await api<{ viewer: { oversight?: boolean } }>("/dealsteward/bootstrap");
        router.push("/");
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await api<{ token: string }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
      setToken(result.token);
      const boot = await api<{ viewer: { oversight?: boolean } }>("/dealsteward/bootstrap");
      router.push("/");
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
      <p className="mt-3 text-sm text-muted">Florida deals, contingency dates, your own contract forms, and messages that wait for your approval.</p>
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
      <button className="mt-4 w-full rounded-full bg-ink px-4 py-2 text-sm text-panel" type="button" disabled={busy} onClick={() => openDemo()}>
        Open the sample brokerage
      </button>
      <p className="mt-2 text-center text-xs text-muted">Maya Chen, managing broker</p>
      <div className="mt-3 grid gap-2">
        {personas.map((persona) => (
          <button key={persona.key} className="rounded-full border border-line bg-panel px-4 py-2 text-sm" type="button" disabled={busy} onClick={() => openDemo(persona.key)}>
            {persona.name}
            <span className="text-muted"> · {persona.label}</span>
          </button>
        ))}
      </div>
      <p className="mt-3 text-xs text-muted">Harbor &amp; Pine Realty is made-up data. It is not a live office, and it does not text or email anyone.</p>
      <p className="mt-2 text-center text-xs"><Link href="/onboarding/harbor-pine-onboarding-demo" className="font-medium text-teal" data-testid="login-onboarding-preview">Preview the brokerage onboarding form</Link></p>
      <p className="mt-4 text-center text-xs text-muted" data-testid="login-legal">
        <Link href="/terms">Terms</Link>
        {" · "}
        <Link href="/privacy">Privacy</Link>
        {" · "}
        <Link href="/sms-terms">SMS terms</Link>
        {" · "}
        <Link href="/data-deletion">Delete an account</Link>
      </p>
      <EqualHousingMark className="mt-3 justify-center" />
      <p className="mt-2 text-center text-[11px] text-muted">DealSteward is software from Service Pro Link LLC. It is not a brokerage and not legal advice. admin@serviceprolink.io · (844) 484-3800</p>
    </div>
  );
}
