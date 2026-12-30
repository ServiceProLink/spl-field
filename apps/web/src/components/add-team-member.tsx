"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { api, type Session } from "@/lib/api";

const ROLES = [
  ["crew_member", "Crew member"],
  ["crew_lead", "Crew lead"],
  ["dispatcher", "Office"],
  ["owner", "Admin / Owner"],
] as const;

export function useCanInvite() {
  const [can, setCan] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  useEffect(() => {
    api<Session>("/auth/me").then((me) => {
      setCan(me.user.role === "owner" || me.user.role === "dispatcher");
      setIsOwner(me.user.role === "owner");
    }).catch(() => { setCan(false); setIsOwner(false); });
  }, []);
  return { can, isOwner };
}

export function AddTeamMember({ onAdded, testId = "add-team-member" }: { onAdded: (person: { id: string; name: string }) => void; testId?: string }) {
  const { can, isOwner } = useCanInvite();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState("crew_member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [inviteUrl, setInviteUrl] = useState("");
  if (!can) return null;
  const roles = ROLES.filter(([key]) => key !== "owner" || isOwner);

  async function save() {
    setBusy(true);
    setError("");
    try {
      const data = await api<{ userId: string; inviteUrl: string }>("/team/invite", {
        method: "POST",
        body: JSON.stringify({ name, email, phone: phone.trim() || undefined, role }),
      });
      setInviteUrl(data.inviteUrl);
      onAdded({ id: data.userId, name: name.trim() });
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The invite didn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-1">
      <button type="button" className="text-[12px] font-semibold text-accent" data-testid={testId} onClick={() => setOpen((value) => !value)}>+ Add team member</button>
      {open ? (
        <form className="mt-2 rounded-lg border border-line bg-white p-3 text-[12px]" data-testid="add-team-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <p className="text-muted">Same invite as Team. They set their own password from the link. Each active person counts as a user. The first 5 are included; each extra user is billed. There is no seat cap unless billing blocks the invite.</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <div><Label htmlFor={`${testId}-name`}>Name</Label><Input id={`${testId}-name`} required value={name} onChange={(event) => setName(event.target.value)} /></div>
            <div><Label htmlFor={`${testId}-email`}>Email</Label><Input id={`${testId}-email`} type="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Needed to sign in" /></div>
            <div><Label htmlFor={`${testId}-phone`}>Phone</Label><Input id={`${testId}-phone`} value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Optional" /></div>
            <div>
              <Label htmlFor={`${testId}-role`}>Role</Label>
              <select id={`${testId}-role`} className="h-9 w-full rounded-lg border border-line px-2" value={role} onChange={(event) => setRole(event.target.value)}>
                {roles.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </div>
          </div>
          {error ? <p className="mt-2 text-attention" data-testid="add-team-error">{error}</p> : null}
          {inviteUrl ? <p className="mt-2 break-all font-mono text-[11px]">{inviteUrl}</p> : null}
          <div className="mt-2 flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>{busy ? "Saving…" : "Make invite and select"}</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
