"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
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
  const [mounted, setMounted] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState("crew_member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [inviteUrl, setInviteUrl] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  if (!can) return null;
  const roles = ROLES.filter(([key]) => key !== "owner" || isOwner);

  async function save(event?: { preventDefault(): void; stopPropagation(): void }) {
    event?.preventDefault();
    event?.stopPropagation();
    if (!name.trim() || !email.trim()) {
      setError("Name and email are needed to make the invite.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const data = await api<{ userId: string; inviteUrl: string }>("/team/invite", {
        method: "POST",
        body: JSON.stringify({ name, email, phone: phone.trim() || undefined, role }),
      });
      setInviteUrl(data.inviteUrl);
      setCopied(false);
      onAdded({ id: data.userId, name: name.trim() });
      setOpen(false);
      setName("");
      setEmail("");
      setPhone("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The invite didn't save.");
    } finally {
      setBusy(false);
    }
  }

  async function copyInvite() {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const dialog = open && mounted ? createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" data-testid="add-team-dialog">
      {/* A div, not a form. This control sits inside the estimate and visit forms. */}
      <div
        className="w-full max-w-lg rounded-lg border border-line bg-white p-3 text-[12px]"
        data-testid="add-team-form"
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          event.stopPropagation();
          // Enter on a button (Cancel, or the save button itself) keeps that button's own action.
          if ((event.target as HTMLElement).closest("button")) return;
          if (busy) return;
          void save(event);
        }}
      >
        <p className="text-muted">Same invite as Team. They set their own password from the link. Each active person counts as a user. The first 5 are included; each extra user is billed. There is no seat cap unless billing blocks the invite.</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <div><Label htmlFor={`${testId}-name`}>Name</Label><Input id={`${testId}-name`} value={name} onChange={(event) => setName(event.target.value)} /></div>
          <div><Label htmlFor={`${testId}-email`}>Email</Label><Input id={`${testId}-email`} type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Needed to sign in" /></div>
          <div><Label htmlFor={`${testId}-phone`}>Phone</Label><Input id={`${testId}-phone`} value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Optional" /></div>
          <div>
            <Label htmlFor={`${testId}-role`}>Role</Label>
            <select id={`${testId}-role`} className="h-9 w-full rounded-lg border border-line px-2" value={role} onChange={(event) => setRole(event.target.value)}>
              {roles.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </div>
        </div>
        {error ? <p className="mt-2 text-attention" data-testid="add-team-error">{error}</p> : null}
        <div className="mt-2 flex gap-2">
          <Button type="button" size="sm" disabled={busy} data-testid="add-team-save" onClick={(event) => void save(event)}>{busy ? "Saving…" : "Make invite and select"}</Button>
          <Button type="button" size="sm" variant="outline" onClick={(event) => { event.preventDefault(); event.stopPropagation(); setOpen(false); }}>Cancel</Button>
        </div>
      </div>
    </div>,
    document.body,
  ) : null;

  return (
    <div className="mt-1">
      <button type="button" className="text-[12px] font-semibold text-accent" data-testid={testId} onClick={(event) => { event.preventDefault(); event.stopPropagation(); setOpen(true); }}>+ Add team member</button>
      {inviteUrl ? (
        <div className="mt-2 rounded-lg border border-line bg-paper p-2" data-testid="add-team-invite">
          <p className="break-all font-mono text-[11px]">{inviteUrl}</p>
          <button type="button" className="mt-1 text-[12px] font-semibold text-accent" data-testid="add-team-copy" onClick={(event) => { event.preventDefault(); event.stopPropagation(); void copyInvite(); }}>{copied ? "Copied" : "Copy invite link"}</button>
        </div>
      ) : null}
      {dialog}
    </div>
  );
}
