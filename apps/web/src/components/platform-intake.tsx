"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

type Link = { id: string; label: string; status: "waiting" | "opened" | "submitted" | "revoked" | "expired"; url: string | null; createdAt: string; expiresAt: string; openedCount: number; submittedAt: string | null; freeAccess: boolean; companyId: string | null; companyName: string | null; intakeId: string | null; source?: "signup" | "admin"; email?: string | null; lastEmailedAt?: string | null; canResend?: boolean };
type Alert = { id: string; intakeId: string | null; linkId?: string | null; kind?: "client_link" | "staff_alert"; recipient: string; to: string | null; from?: string | null; subject: string; body: string; html?: string | null; status: string; reason: string | null; createdAt: string };
type Detail = {
  id: string; companyName: string | null; submittedAt: string; einMasked: string;
  texting: { status: string; legal_name: string; dba: string | null; business_structure: string | null; legal_address1: string; legal_address2: string | null; legal_city: string; legal_state: string; legal_postal_code: string; rep_first_name: string; rep_last_name: string; rep_title: string; rep_email: string; rep_mobile: string; opt_in_method: string; sample_message_1: string; sample_message_2: string } | null;
  payments: { intent: string | null; email: string | null; connected: boolean; chargesEnabled: boolean; card: boolean; ach: boolean } | null;
  users: { id: string; name: string; email: string; role: string; signedIn: boolean; inviteExpiresAt: string | null }[];
  files: { id: string; kind: string; name: string; size: number }[];
  alerts: { id: string; recipient: string; to: string | null; status: string; reason: string | null }[];
  audit: { actor: string; action: string; at: string }[];
};

const STATUS: Record<Link["status"], string> = { waiting: "Waiting for them", opened: "They opened it", submitted: "Submitted", revoked: "Revoked", expired: "Expired" };
const INTENT: Record<string, string> = { existing: "Has a Stripe account", new: "Needs a new account", unsure: "Not sure", later: "Later" };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");

export function PlatformIntake() {
  const [links, setLinks] = useState<Link[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [form, setForm] = useState({ companyName: "", ownerName: "", email: "", phone: "", freeAccess: false });
  const [open, setOpen] = useState<Detail | null>(null);
  const [message, setMessage] = useState("");
  const [fresh, setFresh] = useState<{ title: string; url: string } | null>(null);
  const [ein, setEin] = useState<{ ein: string } | null>(null);
  const [openMail, setOpenMail] = useState<Alert | null>(null);

  function load() {
    api<{ links: Link[]; alerts: Alert[] }>("/platform/intake-links").then((data) => { setLinks(data.links); setAlerts(data.alerts); setOpenMail((current) => { if (current && data.alerts.some((a) => a.id === current.id)) return current; return data.alerts.find((a) => a.kind === "client_link") ?? current; }); }).catch((err) => setMessage(err instanceof Error ? err.message : "Couldn't load."));
  }
  useEffect(load, []);

  async function make() {
    setMessage("");
    try {
      const data = await api<{ url: string }>("/platform/intake-links", { method: "POST", body: JSON.stringify(form) });
      setFresh({ title: `Private onboarding link for ${form.companyName}`, url: data.url });
      setForm({ companyName: "", ownerName: "", email: "", phone: "", freeAccess: false });
      load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
    }
  }
  async function view(intakeId: string) {
    setEin(null);
    try { setOpen(await api<Detail>(`/platform/intakes/${intakeId}`)); } catch (err) { setMessage(err instanceof Error ? err.message : "Couldn't open that."); }
  }
  async function signInLink(person: Detail["users"][number]) {
    if (!open) return;
    try {
      const data = await api<{ inviteUrl: string }>(`/platform/intakes/${open.id}/users/${person.id}/invite`, { method: "POST" });
      setFresh({ title: `First sign-in link for ${person.name} (shown once, expires in 14 days)`, url: data.inviteUrl });
      void view(open.id);
    } catch (err) { setMessage(err instanceof Error ? err.message : "That didn't work."); }
  }
  async function reveal() {
    if (!open) return;
    const reason = window.prompt("Why do you need the full EIN? This is logged.", "Submitting the texting brand registration");
    if (!reason) return;
    try { setEin(await api<{ ein: string }>(`/platform/intakes/${open.id}/reveal-ein`, { method: "POST", body: JSON.stringify({ reason }) })); void view(open.id); } catch (err) { setMessage(err instanceof Error ? err.message : "That didn't work."); }
  }
  async function revoke(link: Link) {
    try { await api(`/platform/intake-links/${link.id}/revoke`, { method: "POST" }); load(); } catch (err) { setMessage(err instanceof Error ? err.message : "That didn't work."); }
  }
  async function resend(link: Link) {
    try {
      const data = await api<{ to: string; status: string }>(`/platform/intake-links/${link.id}/resend`, { method: "POST" });
      setMessage(`The setup form email was captured for ${data.to}. Nothing was sent from this screen.`);
      load();
    } catch (err) { setMessage(err instanceof Error ? err.message : "That didn't work."); }
  }

  const input = "mt-0.5 h-8 w-full rounded border border-line px-2 text-[12px]";
  return (
    <section className="mt-4 rounded-lg border border-line bg-white p-3" data-testid="platform-intake">
      <h2 className="text-sm font-medium">Customer onboarding</h2>
      <p className="mt-1 text-[11px] text-muted">New signups get a private setup form by email automatically, from michael@serviceprolink.io. You can also make a link by hand, resend it, or revoke it. On the demo, emails are captured here and never sent to real addresses.</p>
      <form className="mt-2 grid max-w-3xl gap-2 sm:grid-cols-4" onSubmit={(event) => { event.preventDefault(); void make(); }}>
        <label className="block text-[10px] text-muted">Company name<input required className={input} value={form.companyName} onChange={(e) => setForm({ ...form, companyName: e.target.value })} data-testid="intake-company" /></label>
        <label className="block text-[10px] text-muted">Owner name<input className={input} value={form.ownerName} onChange={(e) => setForm({ ...form, ownerName: e.target.value })} data-testid="intake-owner" /></label>
        <label className="block text-[10px] text-muted">Owner email<input type="email" className={input} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} data-testid="intake-email" /></label>
        <label className="block text-[10px] text-muted">Owner phone<input className={input} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
        <label className="flex items-center gap-2 text-[11px] sm:col-span-3"><input type="checkbox" checked={form.freeAccess} onChange={(e) => setForm({ ...form, freeAccess: e.target.checked })} /> Start them with free access (otherwise a 14-day trial)</label>
        <div><Button size="sm" type="submit" data-testid="intake-make">Make link</Button></div>
      </form>
      {fresh ? (
        <div className="mt-2 rounded border border-[#e0b000] bg-[#fffbea] p-2 text-[11px]" data-testid="intake-fresh">
          <p className="font-semibold">{fresh.title}</p>
          <p className="mt-1 break-all font-mono text-[11px]" data-testid="intake-fresh-url">{fresh.url}</p>
          <p className="mt-1 text-muted">Send this yourself, privately. Anyone who has it can open it.</p>
          <Button size="sm" variant="outline" className="mt-1" type="button" onClick={() => { void navigator.clipboard?.writeText(fresh.url); }}>Copy</Button>
          <Button size="sm" variant="ghost" className="mt-1" type="button" onClick={() => setFresh(null)}>Hide</Button>
        </div>
      ) : null}
      {message ? <p className="mt-2 text-xs text-attention">{message}</p> : null}
      <table className="mt-3 w-full text-[12px]" data-testid="intake-links">
        <thead className="text-left text-[10px] uppercase text-muted"><tr><th className="py-1">Customer</th><th>Status</th><th>Made</th><th>Expires</th><th></th></tr></thead>
        <tbody>
          {links.length === 0 ? <tr><td colSpan={5} className="py-2 text-muted">No links yet.</td></tr> : null}
          {links.map((link) => (
            <tr key={link.id} className="border-t border-line" data-testid={`intake-row-${link.label}`}>
              <td className="py-1"><b>{link.companyName ?? link.label}</b>{link.freeAccess ? <span className="ml-1 text-[10px] text-muted">free access</span> : null}{link.source === "signup" ? <span className="ml-1 text-[10px] text-muted">after signup</span> : null}</td>
              <td>{STATUS[link.status]}{link.status === "opened" ? <span className="text-[10px] text-muted"> ({link.openedCount}×)</span> : null}{link.submittedAt ? <span className="text-[10px] text-muted"> {when(link.submittedAt)}</span> : null}</td>
              <td>{when(link.createdAt)}</td>
              <td>{link.status === "submitted" ? "" : when(link.expiresAt)}</td>
              <td className="space-x-1 text-right">
                {link.intakeId ? <Button size="sm" variant="outline" type="button" data-testid="intake-view" onClick={() => void view(link.intakeId!)}>Open</Button> : null}
                {link.url ? <Button size="sm" variant="ghost" type="button" onClick={() => setFresh({ title: `Private onboarding link for ${link.label}`, url: link.url! })}>Show link</Button> : null}
                {link.canResend ? <Button size="sm" variant="ghost" type="button" data-testid={`intake-resend-${link.label}`} onClick={() => void resend(link)}>Resend email</Button> : null}
                {link.status === "waiting" || link.status === "opened" ? <Button size="sm" variant="ghost" type="button" onClick={() => void revoke(link)}>Revoke</Button> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {open ? (
        <div className="mt-3 rounded border border-line p-3 text-[12px]" data-testid="intake-detail">
          <div className="flex items-center justify-between"><h3 className="font-medium">{open.companyName}: what they sent ({when(open.submittedAt)})</h3><Button size="sm" variant="ghost" type="button" onClick={() => { setOpen(null); setEin(null); }}>Close</Button></div>
          <p className="mt-1">EIN: <span className="font-mono" data-testid="intake-ein">{ein ? ein.ein : open.einMasked}</span> <Button size="sm" variant="outline" type="button" onClick={() => void reveal()} data-testid="intake-reveal">Show full EIN (logged)</Button></p>
          {open.texting ? (
            <div className="mt-2" data-testid="intake-a2p">
              <p className="font-semibold">Texting registration: {open.texting.status}</p>
              <p>{open.texting.legal_name}{open.texting.dba ? ` (DBA ${open.texting.dba})` : ""}, {open.texting.business_structure}. {open.texting.legal_address1}{open.texting.legal_address2 ? `, ${open.texting.legal_address2}` : ""}, {open.texting.legal_city}, {open.texting.legal_state} {open.texting.legal_postal_code}</p>
              <p>Authorized rep: {open.texting.rep_first_name} {open.texting.rep_last_name}, {open.texting.rep_title}, {open.texting.rep_email}, {open.texting.rep_mobile}</p>
              <p className="text-muted">Opt-in: {open.texting.opt_in_method}</p>
              <p className="text-muted">Sample 1: {open.texting.sample_message_1}</p>
              <p className="text-muted">Sample 2: {open.texting.sample_message_2}</p>
            </div>
          ) : null}
          {open.payments ? <p className="mt-2" data-testid="intake-stripe"><b>Stripe:</b> {INTENT[open.payments.intent ?? ""] ?? "Not answered"}{open.payments.email ? `, ${open.payments.email}` : ""}. Pays by {open.payments.card && open.payments.ach ? "card and ACH" : open.payments.card ? "card" : "ACH"}. {open.payments.connected ? (open.payments.chargesEnabled ? "Connected and ready." : "Connected, Stripe is still verifying.") : "Not connected yet."}</p> : null}
          <table className="mt-2 w-full">
            <thead className="text-left text-[10px] uppercase text-muted"><tr><th>Person</th><th>Role</th><th>Signed in</th><th></th></tr></thead>
            <tbody>
              {open.users.map((person) => (
                <tr key={person.id} className="border-t border-line"><td className="py-1">{person.name}<span className="block text-[10px] text-muted">{person.email}</span></td><td>{person.role}</td><td>{person.signedIn ? "Yes" : "Not yet"}</td>
                  <td className="text-right">{person.signedIn ? null : <Button size="sm" variant="outline" type="button" data-testid={`intake-invite-${person.role}`} onClick={() => void signInLink(person)}>Get first sign-in link</Button>}</td></tr>
              ))}
            </tbody>
          </table>
          {open.files.length ? <p className="mt-2 text-muted">Files: {open.files.map((f) => `${f.kind} ${f.name}`).join(", ")}</p> : null}
          <p className="mt-2 text-[11px] font-semibold">Alerts (captured only, nothing was sent)</p>
          <ul className="text-[11px] text-muted">{open.alerts.map((a) => <li key={a.id}>{a.recipient}{a.to ? ` <${a.to}>` : ""}: {a.status}. {a.reason}</li>)}</ul>
          <details className="mt-2"><summary className="cursor-pointer text-[11px] text-muted">Activity log</summary><ul className="text-[11px] text-muted">{open.audit.map((a, i) => <li key={i}>{when(a.at)} · {a.actor === "public" ? "customer" : a.actor === "system" ? "system" : "SPL admin"} · {a.action.replace(/_/g, " ")}</li>)}</ul></details>
        </div>
      ) : null}
      {alerts.length ? (
        <details className="mt-3" open>
          <summary className="cursor-pointer text-[11px] text-muted">Captured emails ({alerts.length}, none sent)</summary>
          <ul className="mt-1 text-[11px]" data-testid="intake-alerts">
            {alerts.slice(0, 20).map((a) => (
              <li key={a.id} className="border-t border-line py-1" data-testid={a.kind === "client_link" ? "intake-captured-client-email" : "intake-captured-staff-email"}>
                <button type="button" className="text-left" onClick={() => setOpenMail(openMail?.id === a.id ? null : a)}>
                  {when(a.createdAt)} · {a.kind === "client_link" ? "Client setup form" : "Staff alert"} · {a.recipient}{a.to ? ` <${a.to}>` : ""} · {a.subject} · {a.status}
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {openMail ? (
        <div className="mt-3 rounded border border-line bg-[#fffdf8] p-3 text-[12px]" data-testid="intake-email-preview">
          <p className="font-semibold">{openMail.subject}</p>
          <p className="mt-1 text-[11px] text-muted">From: {openMail.from || "michael@serviceprolink.io"} · To: {openMail.to || "—"} · {openMail.status}. {openMail.reason}</p>
          <pre className="mt-2 whitespace-pre-wrap font-sans text-[12px] leading-5" data-testid="intake-email-body">{openMail.body}</pre>
        </div>
      ) : null}
    </section>
  );
}
