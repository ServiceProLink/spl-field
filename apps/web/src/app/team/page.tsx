"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Toast } from "@/components/toast";
import { roleLabel } from "@/components/shell";
import { api, type Session } from "@/lib/api";
import { colorForName, initials } from "@/lib/palette";

type User = { id: string; name: string; email: string; phone: string | null; role: string; active: boolean };

const ROLES = [
  ["crew_member", "Crew member", "Sees their own jobs in the crew phone app."],
  ["crew_lead", "Crew lead", "Runs a crew's jobs in the crew phone app."],
  ["dispatcher", "Office", "Schedules jobs, builds estimates, talks to customers."],
] as const;

export default function TeamPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [canInvite, setCanInvite] = useState(false);
  const [open, setOpen] = useState(false);
  const [invite, setInvite] = useState({ name: "", email: "", role: "crew_member" });
  const [links, setLinks] = useState<{ name: string; url: string }[]>([]);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  function load() {
    api<{ users: User[] }>("/users").then((data) => setUsers(data.users)).catch(() => setUsers([]));
  }
  useEffect(() => {
    load();
    api<Session>("/auth/me").then((me) => setCanInvite(me.user.role === "owner" || me.user.role === "dispatcher")).catch(() => setCanInvite(false));
  }, []);

  async function send() {
    if (saving) return;
    setSaving(true);
    try {
      const data = await api<{ inviteUrl: string }>("/team/invite", { method: "POST", body: JSON.stringify(invite) });
      setLinks((list) => [{ name: invite.name, url: data.inviteUrl }, ...list]);
      setMessage(`Invite made for ${invite.name}. Copy the link below and send it to them.`);
      setInvite({ name: "", email: "", role: invite.role });
      load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't make the invite.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-3xl">Team members</h1>
          <p className="mt-1 text-[13px] text-muted">Everyone who signs in for this company. To change what someone can see or do, use <Link className="font-semibold text-accent" href="/settings/roles">Team and permissions</Link>.</p>
        </div>
        {canInvite ? <Button type="button" onClick={() => setOpen((value) => !value)} data-testid="invite-open">{open ? "Close" : "+ Invite someone"}</Button> : null}
      </div>
      {canInvite && open ? (
        <form className="mt-3 rounded-xl border-2 border-accent bg-white p-4" data-testid="invite-form" onSubmit={(event) => { event.preventDefault(); void send(); }}>
          <h2 className="text-lg">Invite a team member</h2>
          <p className="text-[12px] text-muted">They get a private link to set their own password. Nothing is emailed or texted from here; you send them the link. Each active person counts as a user on your ServiceProLink plan.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div><Label htmlFor="invite-name">Name</Label><Input id="invite-name" required value={invite.name} onChange={(event) => setInvite({ ...invite, name: event.target.value })} placeholder="First and last name" /></div>
            <div><Label htmlFor="invite-email">Email</Label><Input id="invite-email" type="email" required value={invite.email} onChange={(event) => setInvite({ ...invite, email: event.target.value })} placeholder="name@example.com" /></div>
          </div>
          <fieldset className="mt-3">
            <legend className="mb-1 text-[12px] font-semibold">What will they do?</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {ROLES.map(([value, label, help]) => (
                <label key={value} className={`cursor-pointer rounded-lg border p-3 text-[13px] ${invite.role === value ? "border-accent bg-tint" : "border-line bg-white"}`}>
                  <input className="mr-2 accent-[#ff7a1a]" type="radio" name="invite-role" value={value} checked={invite.role === value} onChange={() => setInvite({ ...invite, role: value })} />
                  <b>{label}</b>
                  <span className="mt-1 block text-[12px] text-muted">{help}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <Button className="mt-3" type="submit" size="lg" disabled={saving}>{saving ? "Making invite…" : "Make invite link"}</Button>
          {links.length ? (
            <ul className="mt-3 space-y-2" data-testid="invite-links">
              {links.map((item) => (
                <li key={item.url} className="flex flex-wrap items-center gap-2 rounded-lg bg-paper px-3 py-2 text-[12px]">
                  <b>{item.name}</b>
                  <span className="min-w-0 flex-1 break-all font-mono text-[11px]">{item.url}</span>
                  <Button type="button" size="sm" variant="outline" onClick={() => void navigator.clipboard?.writeText(item.url).then(() => setMessage("Link copied."))}>Copy link</Button>
                </li>
              ))}
            </ul>
          ) : null}
        </form>
      ) : null}
      <div className="spl-table-wrap mt-3 overflow-x-auto rounded-xl border border-line bg-white">
        <table className="min-w-full text-left text-[13px]">
          <thead className="text-[11px] uppercase text-muted"><tr><th className="px-3 py-2">Name</th><th className="px-3 py-2">Role</th><th className="px-3 py-2">Email</th><th className="px-3 py-2">Status</th></tr></thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id} className="border-t border-line">
                <td className="whitespace-nowrap px-3 py-2 font-semibold">
                  <span className="mr-2 inline-flex h-7 w-7 items-center justify-center rounded-full text-[10px] text-white" style={{ background: colorForName(user.name) }}>{initials(user.name)}</span>
                  {user.name}
                </td>
                <td className="px-3 py-2">{roleLabel(user.role)}</td>
                <td className="px-3 py-2">{user.email}</td>
                <td className="px-3 py-2">{user.active ? <span className="rounded-full bg-[#e3f4ec] px-2 py-0.5 text-[11px] font-semibold text-complete">Active</span> : <span className="rounded-full bg-paper px-2 py-0.5 text-[11px] font-semibold text-muted">Off</span>}</td>
              </tr>
            ))}
            {users.length === 0 ? <tr><td colSpan={4} className="px-3 py-6 text-center text-muted">No team members yet.</td></tr> : null}
          </tbody>
        </table>
      </div>
      <Toast message={message} onClose={() => setMessage("")} tone={/n't|already|valid|Enter/i.test(message) ? "error" : "ok"} />
    </div>
  );
}
