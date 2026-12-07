"use client";

import { useParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { API_URL } from "@/lib/api";

export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const [info, setInfo] = useState<{ companyName: string; name: string; email: string; role: string } | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    fetch(`${API_URL}/public/invites/${token}`)
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error?.message || "Invite not found.");
        setInfo(data);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Invite not found."));
  }, [token]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const response = await fetch(`${API_URL}/public/invites/${token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
    const data = (await response.json()) as { token?: string; landing?: string; error?: { message?: string } };
    if (!response.ok || !data.token) {
      setError(data.error?.message || "Couldn't accept the invite.");
      return;
    }
    localStorage.setItem("spl.token", data.token);
    window.location.href = data.landing && data.landing.startsWith("/") ? data.landing : "/";
  }
  return (
    <div className="flex min-h-screen items-center justify-center bg-paper px-6">
      <form onSubmit={submit} className="w-full max-w-sm rounded-lg border border-line bg-white p-6">
        <p className="display text-3xl text-accent">ServiceProLink</p>
        {info ? (
          <>
            <h1 className="display mt-2 text-3xl">Join {info.companyName}</h1>
            <p className="mt-2 text-sm text-muted">Hi {info.name}. Set a password for {info.email}.</p>
            <div className="mt-4"><Label htmlFor="pw">Password (10+ characters)</Label><Input id="pw" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></div>
            <Button className="mt-4 w-full" type="submit">Set password and sign in</Button>
          </>
        ) : null}
        {error ? <p className="mt-3 text-sm text-attention">{error}</p> : null}
      </form>
    </div>
  );
}
