"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { PlatformIntake } from "@/components/platform-intake";
import { api, type Access } from "@/lib/api";

type AiUsage = {
  requests: number; promptTokens: number; completionTokens: number; estimatedCostMicros: number;
  monthRequests: number; monthPromptTokens: number; monthCompletionTokens: number; monthEstimatedCostMicros: number;
};
type Company = {
  id: string; name: string; slug: string; status: string; access: Access; createdAt: string; createdVia: string; suspendedReason: string | null; purgeAfter: string | null;
  plan: string | null; subscriptionStatus: string | null; trialEndsAt: string | null; currentPeriodEnd: string | null; users: number; jobs: number; estimates: number; ghlConnected: boolean; seats: number; monthlyCents: number; quoteLabel: string;
  freeAccess: { until: string | null; note: string | null; grantedAt: string | null; grantedBy: string | null } | null;
  floorVisualizerAccess?: boolean;
  aiUsage: AiUsage | null;
};
type AuditEntry = { id: string; companyId: string | null; companyName: string | null; actorName: string; action: string; note: string | null; until: string | null; at: string };

const ACTION_LABEL: Record<string, string> = { "grant-free": "gave free access", "revoke-free": "ended free access", free_access_expired: "free access ran out (end date)", suspend: "suspended", unsuspend: "unsuspended", "extend-trial": "extended the trial", purge: "purged" };
type DeletionRequest = { id: string; email: string; companyName: string | null; kind: string; note: string | null; status: string; createdAt: string };

const moneyMicros = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`;

function AiUsageCell({ usage }: { usage: AiUsage | null }) {
  if (!usage) return <span className="text-muted">—</span>;
  if (usage.requests === 0 && usage.monthRequests === 0) return <span data-testid="ai-usage-empty">No AI usage yet</span>;
  return (
    <div data-testid="ai-usage">
      <span className="font-semibold">{moneyMicros(usage.monthEstimatedCostMicros)}</span>
      <span className="block text-[10px] text-muted">this month · {usage.monthRequests} call{usage.monthRequests === 1 ? "" : "s"}</span>
      <span className="block text-[10px] text-muted">all time {moneyMicros(usage.estimatedCostMicros)} · {usage.requests} call{usage.requests === 1 ? "" : "s"}</span>
      <span className="block text-[10px] text-muted">{usage.promptTokens + usage.completionTokens} tokens (estimate, SPL covers)</span>
    </div>
  );
}

const emptyCreate = { companyName: "", ownerName: "", email: "", password: "", timezone: "America/Chicago", freeAccess: true, note: "", until: "" };

export default function PlatformPage() {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [requests, setRequests] = useState<DeletionRequest[]>([]);
  const [message, setMessage] = useState("");
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [granting, setGranting] = useState<string | null>(null);
  const [grant, setGrant] = useState({ note: "", until: "" });
  const [creating, setCreating] = useState(false);
  const [create, setCreate] = useState(emptyCreate);
  function load() {
    api<{ companies: Company[]; deletionRequests: DeletionRequest[]; audit: AuditEntry[] }>("/platform/companies").then((data) => {
      setCompanies(data.companies);
      setRequests(data.deletionRequests);
      setAudit(data.audit ?? []);
    }).catch((err) => setMessage(err instanceof Error ? err.message : "Not available."));
  }
  useEffect(load, []);
  async function act(company: Company, action: string, body: Record<string, unknown> = {}) {
    setMessage("");
    try {
      const data = await api<{ companies: Company[]; audit?: AuditEntry[] }>(`/platform/companies/${company.id}/${action}`, { method: "POST", body: JSON.stringify(body) });
      setCompanies(data.companies);
      if (data.audit) setAudit(data.audit);
      setGranting(null);
      setMessage(action === "grant-free" ? `${company.name} now has free access.` : action === "revoke-free" ? `${company.name} is now read-only until they start the paid plan.` : `${company.name}: ${action.replace("-", " ")} done.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
    }
  }
  async function createCompany() {
    setMessage("");
    try {
      const data = await api<{ companies: Company[]; audit?: AuditEntry[]; companyId: string; freeAccess: boolean }>(
        "/platform/companies",
        {
          method: "POST",
          body: JSON.stringify({
            companyName: create.companyName,
            ownerName: create.ownerName,
            email: create.email,
            password: create.password,
            timezone: create.timezone || "America/Chicago",
            acceptTerms: true,
            freeAccess: create.freeAccess,
            note: create.note || undefined,
            until: create.until || undefined,
          }),
        },
      );
      setCompanies(data.companies);
      if (data.audit) setAudit(data.audit);
      setCreating(false);
      setCreate(emptyCreate);
      setMessage(data.freeAccess ? `${create.companyName} was created with free access (no end date unless you set one).` : `${create.companyName} was created. The free month starts when texting is turned on for the account.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "That didn't work.");
    }
  }
  const mrr = companies.filter((item) => item.status === "active" && item.subscriptionStatus === "active").reduce((sum, item) => sum + item.monthlyCents, 0);
  const counts = {
    active: companies.filter((item) => item.status === "active" && item.access.mode === "full").length,
    trial: companies.filter((item) => item.subscriptionStatus === "trialing").length,
    readOnly: companies.filter((item) => item.access.mode === "read_only").length,
  };
  return (
    <div className="max-w-6xl">
      <h1 className="text-2xl font-medium">ServiceProLink admin</h1>
      <p className="text-xs text-muted">SPL staff only. Shows each contractor company&apos;s plan and counts, never their customers. Free accounts have no end date unless you set one, unlimited users, and AI usage is covered by ServiceProLink.</p>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
        {[["Companies", companies.length], ["Full access", counts.active], ["On trial", counts.trial], ["Read-only", counts.readOnly], ["Paying monthly (demo)", `$${(mrr / 100).toFixed(0)}`]].map(([label, value]) => (
          <div key={label} className="rounded-lg border border-line bg-white p-3"><p className="text-[10px] uppercase text-muted">{label}</p><p className="text-xl font-semibold">{value}</p></div>
        ))}
      </div>
      <section className="mt-4 rounded-lg border border-line bg-white p-3" data-testid="create-company">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium">Add a company</h2>
          {!creating ? <Button size="sm" type="button" onClick={() => setCreating(true)}>Add company</Button> : null}
        </div>
        {creating ? (
          <form className="mt-3 grid max-w-3xl gap-2 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void createCompany(); }}>
            <label className="block text-[10px] text-muted">Company name
              <input required className="mt-0.5 h-8 w-full rounded border border-line px-2 text-[12px]" value={create.companyName} onChange={(event) => setCreate({ ...create, companyName: event.target.value })} />
            </label>
            <label className="block text-[10px] text-muted">Owner name
              <input required className="mt-0.5 h-8 w-full rounded border border-line px-2 text-[12px]" value={create.ownerName} onChange={(event) => setCreate({ ...create, ownerName: event.target.value })} />
            </label>
            <label className="block text-[10px] text-muted">Owner email
              <input required type="email" className="mt-0.5 h-8 w-full rounded border border-line px-2 text-[12px]" value={create.email} onChange={(event) => setCreate({ ...create, email: event.target.value })} />
            </label>
            <label className="block text-[10px] text-muted">Owner password (at least 10 characters)
              <input required minLength={10} type="password" autoComplete="new-password" className="mt-0.5 h-8 w-full rounded border border-line px-2 text-[12px]" value={create.password} onChange={(event) => setCreate({ ...create, password: event.target.value })} />
            </label>
            <label className="block text-[10px] text-muted">Time zone
              <input className="mt-0.5 h-8 w-full rounded border border-line px-2 text-[12px]" value={create.timezone} onChange={(event) => setCreate({ ...create, timezone: event.target.value })} />
            </label>
            <label className="flex items-center gap-2 text-[12px] sm:col-span-2">
              <input type="checkbox" checked={create.freeAccess} onChange={(event) => setCreate({ ...create, freeAccess: event.target.checked })} />
              Give free access (unlimited users, no charge, AI included; no end date unless you set one)
            </label>
            {create.freeAccess ? (
              <>
                <label className="block text-[10px] text-muted">Note (optional)
                  <input className="mt-0.5 h-8 w-full rounded border border-line px-2 text-[12px]" value={create.note} onChange={(event) => setCreate({ ...create, note: event.target.value })} placeholder="e.g. founding partner" />
                </label>
                <label className="block text-[10px] text-muted">Ends on (optional)
                  <input type="date" className="mt-0.5 h-8 w-full rounded border border-line px-2 text-[12px]" value={create.until} onChange={(event) => setCreate({ ...create, until: event.target.value })} />
                </label>
              </>
            ) : null}
            <div className="flex gap-1 sm:col-span-2">
              <Button size="sm" type="submit">Create company</Button>
              <Button size="sm" variant="ghost" type="button" onClick={() => { setCreating(false); setCreate(emptyCreate); }}>Cancel</Button>
            </div>
          </form>
        ) : (
          <p className="mt-1 text-[11px] text-muted">Creates an owner login. Check “Give free access” to start the company as a Partner account, with no trial and no Stripe charge.</p>
        )}
      </section>
      <PlatformIntake />
      <div className="spl-table-wrap mt-4 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="w-full min-w-[1280px] text-[12px]" data-testid="platform-companies">
          <thead className="bg-paper text-left text-[10px] uppercase text-muted">
            <tr><th className="p-2">Company</th><th className="p-2">Plan</th><th className="p-2">Status</th><th className="p-2">Users</th><th className="p-2">Monthly</th><th className="p-2">Free access</th><th className="p-2">AI usage (SPL covers)</th><th className="p-2">Jobs</th><th className="p-2">Estimates</th><th className="p-2">GHL</th><th className="p-2">Created</th><th className="p-2">Actions</th></tr>
          </thead>
          <tbody>
            {companies.map((company) => (
              <tr key={company.id} className="border-t border-line align-top">
                <td className="p-2"><b>{company.name}</b><br /><span className="text-[10px] text-muted">{company.slug} · {company.createdVia}</span></td>
                <td className="p-2">{company.plan ?? "—"}{company.trialEndsAt && company.subscriptionStatus === "trialing" ? <span className="block text-[10px] text-muted">trial to {new Date(company.trialEndsAt).toLocaleDateString()}</span> : null}</td>
                <td className="p-2">
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${company.status === "active" && company.access.mode === "full" ? "bg-[#e8f3ec] text-[#2f6f4e]" : company.status === "closed" ? "bg-line text-muted" : "bg-[#fdecee] text-attention"}`}>
                    {company.status === "active" ? (company.access.mode === "full" ? company.subscriptionStatus ?? "active" : company.access.code?.toLowerCase().replace("_", " ")) : company.status}
                  </span>
                  {company.suspendedReason ? <span className="block text-[10px] text-muted">{company.suspendedReason}</span> : null}
                  {company.purgeAfter ? <span className="block text-[10px] text-muted">purge {new Date(company.purgeAfter).toLocaleDateString()}</span> : null}
                </td>
                <td className="p-2">{company.users}</td>
                <td className="p-2" title={company.quoteLabel}><b>${(company.monthlyCents / 100).toFixed(0)}</b>{company.plan !== "partner" && company.seats > 5 ? <span className="block text-[10px] text-muted">$80 + {company.seats - 5} × $20</span> : company.plan === "partner" ? <span className="block text-[10px] text-muted">free, no user cap</span> : <span className="block text-[10px] text-muted">5 users incl.</span>}{company.subscriptionStatus === "trialing" ? <span className="block text-[10px] text-muted">after trial</span> : null}</td>
                <td className="p-2" data-testid={`free-${company.id}`}>
                  {company.freeAccess ? (
                    <div>
                      <span className="rounded-full bg-[#e8f3ec] px-2 py-0.5 text-[10px] font-semibold text-[#2f6f4e]">Free{company.freeAccess.until ? ` until ${new Date(company.freeAccess.until).toLocaleDateString("en-US", { timeZone: "America/Chicago" })}` : ", no end date"}</span>
                      {company.freeAccess.note ? <span className="mt-0.5 block text-[10px]">“{company.freeAccess.note}”</span> : null}
                      <span className="block text-[10px] text-muted">{company.freeAccess.grantedBy ? `by ${company.freeAccess.grantedBy}${company.freeAccess.grantedAt ? `, ${new Date(company.freeAccess.grantedAt).toLocaleDateString()}` : ""}` : "built in"}</span>
                      <button type="button" className="mt-1 text-[11px] text-attention underline" onClick={() => { if (window.confirm(`End free access for ${company.name}? They become read-only right away until they start the paid plan.`)) void act(company, "revoke-free"); }}>End free access</button>
                    </div>
                  ) : company.status !== "closed" ? (
                    granting === company.id ? (
                      <div className="w-56 space-y-1 rounded-md border border-line bg-paper p-2" data-testid="grant-form">
                        <input aria-label="Reason or note" className="h-7 w-full rounded border border-line px-2 text-[11px]" placeholder="Note (optional), e.g. founding partner" value={grant.note} onChange={(event) => setGrant({ ...grant, note: event.target.value })} />
                        <label className="block text-[10px] text-muted">Ends on (optional)
                          <input aria-label="Ends on" type="date" className="h-7 w-full rounded border border-line px-2 text-[11px]" value={grant.until} onChange={(event) => setGrant({ ...grant, until: event.target.value })} />
                        </label>
                        <div className="flex gap-1">
                          <Button size="sm" type="button" onClick={() => void act(company, "grant-free", { note: grant.note, until: grant.until || undefined })}>Give free access</Button>
                          <Button size="sm" variant="ghost" type="button" onClick={() => setGranting(null)}>Cancel</Button>
                        </div>
                      </div>
                    ) : (
                      <Button size="sm" variant="outline" type="button" onClick={() => { setGrant({ note: "", until: "" }); setGranting(company.id); }}>Give free access</Button>
                    )
                  ) : "—"}
                </td>
                <td className="p-2" data-testid={`ai-${company.id}`}><AiUsageCell usage={company.aiUsage} /></td>
                <td className="p-2">{company.jobs}</td>
                <td className="p-2">{company.estimates}</td>
                <td className="p-2">{company.ghlConnected ? "Yes" : "No"}</td>
                <td className="p-2">{new Date(company.createdAt).toLocaleDateString()}</td>
                <td className="p-2">
                  <div className="flex flex-wrap gap-1">
                    {company.status === "active" ? <Button size="sm" variant="outline" type="button" onClick={() => { const reason = window.prompt("Reason for suspending (shown to the company)", "Unpaid balance"); if (reason !== null) void act(company, "suspend", { reason }); }}>Suspend</Button> : null}
                    {company.status === "suspended" ? <Button size="sm" type="button" onClick={() => void act(company, "unsuspend")}>Unsuspend</Button> : null}
                    {company.subscriptionStatus === "trialing" || company.access.code === "TRIAL_ENDED" ? <Button size="sm" variant="ghost" type="button" onClick={() => void act(company, "extend-trial", { days: 30 })}>+30 days of trial</Button> : null}
                    {company.floorVisualizerAccess ? <Button size="sm" variant="ghost" type="button" onClick={() => void act(company, "revoke-visualizer")}>Revoke visualizer</Button> : <Button size="sm" variant="outline" type="button" onClick={() => void act(company, "grant-visualizer")}>Grant visualizer</Button>}
                    {company.status === "closed" ? <Button size="sm" variant="danger" type="button" onClick={() => { if (window.confirm(`Purge every record for ${company.name} now?`)) void act(company, "purge"); }}>Purge now</Button> : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2 className="mt-5 text-sm font-medium">Admin activity</h2>
      <ul className="mt-1 text-[12px]" data-testid="platform-audit">
        {audit.slice(0, 15).map((item) => (
          <li key={item.id} className="border-b border-line py-1">
            {new Date(item.at).toLocaleString()} · <b>{item.actorName}</b> {ACTION_LABEL[item.action] ?? item.action} · {item.companyName ?? item.companyId}
            {item.note ? ` · “${item.note}”` : ""}{item.until && item.action === "grant-free" ? ` · until ${new Date(item.until).toLocaleDateString("en-US", { timeZone: "America/Chicago" })}` : ""}
          </li>
        ))}
        {audit.length === 0 ? <li className="text-muted">Nothing yet.</li> : null}
      </ul>
      <h2 className="mt-5 text-sm font-medium">Account deletion requests (from the public page)</h2>
      <ul className="mt-1 text-[12px]">
        {requests.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-2 border-b border-line py-1">
            <span>{new Date(item.createdAt).toLocaleString()} · {item.email} · {item.kind}{item.companyName ? ` · ${item.companyName}` : ""} · <b>{item.status}</b>{item.note ? ` · “${item.note}”` : ""}</span>
            {item.status !== "done" ? <Button size="sm" variant="ghost" type="button" onClick={() => void api<{ requests: DeletionRequest[] }>(`/platform/deletion-requests/${item.id}`, { method: "POST", body: JSON.stringify({ status: "done" }) }).then((data) => setRequests(data.requests))}>Mark done</Button> : null}
          </li>
        ))}
        {requests.length === 0 ? <li className="text-muted">None.</li> : null}
      </ul>
      {message ? <p className="mt-3 text-xs" data-testid="platform-message">{message}</p> : null}
    </div>
  );
}
