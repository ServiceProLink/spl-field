"use client";

import { useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";

type Settings = {
  enabled: boolean;
  slug: string;
  publicPath: string;
  publicUrl: string;
  embedSnippet: string;
  quoteUrl?: string;
  quoteEmbedSnippet?: string;
  customHost: string | null;
  canEdit: boolean;
};

export function PublicVisualizerSettingsCard() {
  const features = useCompanyFeatures();
  const [data, setData] = useState<Settings | null>(null);
  const [host, setHost] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!companyFeatureOn(features, "publicFloorVisualizer")) return;
    api<Settings>("/settings/visualizer")
      .then((next) => {
        setData(next);
        setHost(next.customHost ?? "");
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Visualizer settings didn't load."));
  }, [features]);

  if (!companyFeatureOn(features, "publicFloorVisualizer")) return null;
  if (!data && !error) return <p className="text-sm text-muted">Loading public visualizer…</p>;

  async function copy(value: string, label: string) {
    await navigator.clipboard.writeText(value);
    setMessage(`${label} copied.`);
  }

  return (
    <section className="rounded-xl border border-line bg-white p-4" data-testid="public-visualizer-settings">
      <h2 className="font-display text-lg font-bold">Public Floor Visualizer</h2>
      <p className="mt-1 text-sm text-muted">Share a branded visualizer with homeowners. Saved designs land in Leads as Public Floor Visualizer. For a Visualizer Only setup, leave this on and turn off the other optional CRM and estimating tools.</p>
      {error ? <p className="mt-2 text-sm text-attention">{error}</p> : null}
      {message ? <p className="mt-2 text-sm">{message}</p> : null}
      {data ? (
        <div className="mt-3 grid gap-3">
          <div>
            <p className="text-[12px] font-semibold">Public URL</p>
            <p className="mt-1 break-all text-sm" data-testid="visualizer-public-url">{data.publicUrl}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className="rounded-lg border border-line px-3 py-1.5 text-[12px] font-semibold" data-testid="copy-visualizer-link" onClick={() => void copy(data.publicUrl, "Public URL")}>Copy Link</button>
              <a className="rounded-lg border border-line px-3 py-1.5 text-[12px] font-semibold" href={data.publicPath} target="_blank" rel="noreferrer" data-testid="open-visualizer-preview">Open Preview</a>
            </div>
          </div>
          <div>
            <p className="text-[12px] font-semibold">Website Embed Snippet</p>
            <textarea readOnly className="mt-1 min-h-20 w-full rounded-lg border border-line p-2 text-[11px]" value={data.embedSnippet} data-testid="visualizer-embed-snippet" />
            <button type="button" className="mt-2 rounded-lg border border-line px-3 py-1.5 text-[12px] font-semibold" data-testid="copy-visualizer-embed" onClick={() => void copy(data.embedSnippet, "Embed snippet")}>Copy embed code</button>
          </div>
          {data.quoteUrl ? (
            <div>
              <p className="text-[12px] font-semibold">Instant Quote Widget</p>
              <p className="mt-1 break-all text-sm" data-testid="quote-public-url">{data.quoteUrl}</p>
              <textarea readOnly className="mt-1 min-h-16 w-full rounded-lg border border-line p-2 text-[11px]" value={data.quoteEmbedSnippet ?? ""} data-testid="quote-embed-snippet" />
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className="rounded-lg border border-line px-3 py-1.5 text-[12px] font-semibold" onClick={() => void copy(data.quoteUrl!, "Quote URL")}>Copy quote link</button>
                <button type="button" className="rounded-lg border border-line px-3 py-1.5 text-[12px] font-semibold" onClick={() => void copy(data.quoteEmbedSnippet ?? "", "Quote embed")}>Copy quote embed</button>
              </div>
            </div>
          ) : null}
          <label className="grid gap-1 text-[12px] font-semibold">
            Custom Subdomain
            <input className="h-9 rounded-lg border border-line px-2 font-normal" value={host} onChange={(event) => setHost(event.target.value)} placeholder="visualizer.yourcompany.com" disabled={!data.canEdit} data-testid="visualizer-custom-host" />
            <span className="font-normal text-muted">Point this hostname at the SPL Field web app. Visitors on that host open this company's visualizer.</span>
          </label>
          {data.canEdit ? (
            <button
              type="button"
              className="w-fit rounded-lg bg-accent px-3 py-1.5 text-[12px] font-bold text-white"
              onClick={() => {
                setError("");
                void api<Settings>("/settings/visualizer", { method: "PATCH", body: JSON.stringify({ customHost: host }) })
                  .then((next) => {
                    setData(next);
                    setHost(next.customHost ?? "");
                    setMessage("Custom subdomain saved.");
                  })
                  .catch((err) => setError(err instanceof ApiError ? err.message : "The hostname didn't save."));
              }}
            >
              Save subdomain
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
