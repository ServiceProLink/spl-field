"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PageHeader, Panel } from "@/components/ui";
import { api, getToken } from "@/lib/api";
import { formatWhen } from "@/lib/format";

type LinkRow = { id: string; label: string; createdAt: string; expiresAt: string | null; submittedAt: string | null; revokedAt: string | null; demo: boolean; path: string | null };
type Submission = { id: string; linkId: string; createdAt: string; brokerageName: string; kind: string; state: string };

export default function OnboardingAdminPage() {
  const router = useRouter();
  const [links, setLinks] = useState<LinkRow[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [demoPreviewPath, setDemoPreviewPath] = useState<string | null>(null);
  const [label, setLabel] = useState("Brokerage onboarding");
  const [createdPath, setCreatedPath] = useState("");
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const fullUrl = (path: string) => `${origin}${path}`;

  function load() {
    return api<{ links: LinkRow[]; submissions: Submission[]; demoPreviewPath: string | null }>("/dealsteward/onboarding-links").then((data) => {
      setLinks(data.links);
      setSubmissions(data.submissions);
      setDemoPreviewPath(data.demoPreviewPath);
    });
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load().catch((err: Error) => setError(err.message));
  }, [router]);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const created = await api<{ path: string }>("/dealsteward/onboarding-links", { method: "POST", body: JSON.stringify({ label }) });
      setCreatedPath(created.path);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create that link.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-testid="onboarding-admin" className="mx-auto max-w-3xl">
      <PageHeader title="Brokerage onboarding" detail="Create a private intake link, then read what the brokerage or solo realtor submitted." />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      {demoPreviewPath ? (
        <Panel className="mb-4 p-4">
          <p className="text-sm font-medium">Demo preview</p>
          <p className="mt-1 text-[13px] text-muted">Open this form to test Harbor & Pine onboarding without sending email.</p>
          <Link href={demoPreviewPath} className="mt-2 inline-block break-all text-sm font-semibold text-teal" data-testid="onboarding-demo-preview">{fullUrl(demoPreviewPath)}</Link>
        </Panel>
      ) : null}
      <Panel className="mb-4 p-4">
        <form className="flex flex-wrap items-end gap-2" onSubmit={create}>
          <label className="block min-w-56 flex-1 text-sm">Link label
            <input className="mt-1 h-10 w-full rounded-lg border border-line px-3" value={label} onChange={(event) => setLabel(event.target.value)} />
          </label>
          <button className="h-10 rounded-lg bg-teal px-3 text-sm font-semibold text-white" type="submit" disabled={busy} data-testid="onboarding-create-link">Create onboarding link</button>
        </form>
        {createdPath ? <p className="mt-3 break-all text-sm">New link: <Link href={createdPath} className="font-semibold text-teal">{fullUrl(createdPath)}</Link></p> : null}
      </Panel>
      <Panel className="mb-4">
        <ul>
          {links.map((link) => (
            <li key={link.id} className="border-b border-line px-4 py-3 last:border-b-0">
              <p className="text-sm font-medium">{link.label}{link.demo ? " · demo" : ""}</p>
              <p className="text-[12px] text-muted">Created {formatWhen(link.createdAt)}{link.submittedAt ? ` · submitted ${formatWhen(link.submittedAt)}` : ""}{link.revokedAt ? " · revoked" : ""}</p>
              {link.path ? <Link href={link.path} className="break-all text-[12px] font-medium text-teal">{fullUrl(link.path)}</Link> : <p className="text-[12px] text-muted">The token is shown only when the link is created.</p>}
              {!link.demo && !link.revokedAt ? (
                <button type="button" className="mt-1 block text-[12px] font-medium text-coral" onClick={() => api(`/dealsteward/onboarding-links/${link.id}/revoke`, { method: "POST" }).then(load).catch((err: Error) => setError(err.message))}>Revoke</button>
              ) : null}
            </li>
          ))}
        </ul>
      </Panel>
      <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-[0.14em] text-faint">Submissions</h2>
      <Panel>
        {submissions.length === 0 ? <p className="px-4 py-6 text-sm text-muted">No submissions yet.</p> : (
          <ul>
            {submissions.map((row) => (
              <li key={row.id} className="border-b border-line last:border-b-0">
                <button type="button" className="block w-full px-4 py-3 text-left hover:bg-paper" onClick={() => api<{ payload: Record<string, unknown> }>(`/dealsteward/onboarding-submissions/${row.id}`).then((data) => setDetail(data.payload)).catch((err: Error) => setError(err.message))}>
                  <span className="text-sm font-medium">{row.brokerageName}</span>
                  <span className="block text-[12px] text-muted">{row.kind} · {row.state || "State not set"} · {formatWhen(row.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {detail ? (
        <pre className="mt-4 overflow-x-auto rounded-xl border border-line bg-panel p-4 text-[12px]">{JSON.stringify(detail, null, 2)}</pre>
      ) : null}
    </div>
  );
}
