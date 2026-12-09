"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { DEMO_MODE, api, type Session } from "@/lib/api";

export default function AccountPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [closePassword, setClosePassword] = useState("");
  const [closeName, setCloseName] = useState("");
  const [message, setMessage] = useState("");
  const [closeMessage, setCloseMessage] = useState("");
  useEffect(() => {
    api<Session>("/auth/me").then(setSession).catch(() => undefined);
  }, []);
  async function deleteMe() {
    setMessage("");
    try {
      await api("/account/delete", { method: "POST", body: JSON.stringify({ password, confirm }) });
      localStorage.removeItem("spl.token");
      window.location.href = "/login?manual=1";
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
    }
  }
  async function closeCompany() {
    setCloseMessage("");
    try {
      const data = await api<{ purgeAfter: string }>("/company/close", { method: "POST", body: JSON.stringify({ password: closePassword, confirmName: closeName }) });
      setCloseMessage(`Closed. Everyone is signed out and all data is deleted on ${new Date(data.purgeAfter).toLocaleDateString()}.`);
      localStorage.removeItem("spl.token");
      setTimeout(() => { window.location.href = "/login?manual=1"; }, 2500);
    } catch (err) {
      setCloseMessage(err instanceof Error ? err.message : "That didn't work.");
    }
  }
  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-medium">My account</h1>
      {session ? <p className="text-xs text-muted">{session.user.name} · {session.user.email} · {session.user.role.replace("_", " ")} at {session.company.name}</p> : null}
      <p className="mt-2 text-[12px]"><Link className="text-accent" href="/account/password">Change password</Link></p>

      <section className="mt-5 rounded-lg border border-line bg-white p-4" data-testid="delete-account">
        <h2 className="text-sm font-semibold">Delete my account</h2>
        <p className="mt-1 text-[12px] text-muted">Removes your sign-in, name, email and phone right away. Jobs, notes and time entries you worked on stay with {session?.company.name ?? "the company"} and show “Deleted user”. This can&apos;t be undone.</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {DEMO_MODE ? null : <div><Label htmlFor="pw">Password</Label><Input id="pw" type="password" value={password} onChange={(event) => setPassword(event.target.value)} /></div>}
          <div><Label htmlFor="confirm">Type DELETE</Label><Input id="confirm" value={confirm} onChange={(event) => setConfirm(event.target.value)} /></div>
        </div>
        <Button className="mt-3" variant="danger" type="button" onClick={() => void deleteMe()}>Delete my account</Button>
        {message ? <p className="mt-2 text-xs text-attention" data-testid="delete-message">{message}</p> : null}
      </section>

      {session?.user.role === "owner" ? (
        <section className="mt-5 rounded-lg border border-attention bg-white p-4" data-testid="close-company">
          <h2 className="text-sm font-semibold text-attention">Close {session.company.name}</h2>
          <p className="mt-1 text-[12px] text-muted">For owners leaving ServiceProLink. Everyone is signed out, the GoHighLevel token is deleted, the plan is canceled and customer links stop working. Every record is permanently deleted after 30 days. Export anything you need first.</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {DEMO_MODE ? null : <div><Label htmlFor="cpw">Password</Label><Input id="cpw" type="password" value={closePassword} onChange={(event) => setClosePassword(event.target.value)} /></div>}
            <div><Label htmlFor="cname">Type the company name</Label><Input id="cname" value={closeName} onChange={(event) => setCloseName(event.target.value)} placeholder={session.company.name} /></div>
          </div>
          <Button className="mt-3" variant="danger" type="button" disabled={!closePassword || !closeName.trim()} onClick={() => void closeCompany()}>Close company</Button>
          {closeMessage ? <p className="mt-2 text-xs" data-testid="close-message">{closeMessage}</p> : null}
        </section>
      ) : null}
      <p className="mt-5 text-[11px] text-muted">Can&apos;t sign in? Ask for deletion at <a className="text-accent" href="/delete-account">serviceprolink.io/delete-account</a>.</p>
    </div>
  );
}
