"use client";

import { useEffect, useState } from "react";
import { PageHeader, Panel } from "@/components/ui";
import { api } from "@/lib/api";

export default function InheritedHomeAgentPage() {
  const [link, setLink] = useState<{ shareUrl: string; publicPath: string; qrSvg: string } | null>(null);
  const [shared, setShared] = useState<{ id: string; propertyAddress: string; familyLabel: string; preferredOption: string; contactName: string | null; dealId: string | null }[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ link: { shareUrl: string; publicPath: string; qrSvg: string }; sharedWorkspaces: typeof shared }>("/dealsteward/seller-modules/inherited-home")
      .then((d) => {
        setLink(d.link);
        setShared(d.sharedWorkspaces);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Enable DEALSTEWARD_SELLER_MODULES=1 on the API."));
  }, []);

  return (
    <div className="space-y-6">
      <PageHeader title="Inherited Home Navigator" detail="Share an educational Florida probate & homestead workspace link. Only workspaces a family explicitly shares appear here." />
      {error && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {link && (
        <Panel>
          <h2 className="mb-2 text-base font-semibold">Branded Share Link</h2>
          <p className="text-sm"><a href={link.publicPath} className="font-mono underline">{link.shareUrl}</a></p>
        </Panel>
      )}
      <Panel>
        <h2 className="mb-2 text-base font-semibold">Family Workspaces Shared With You ({shared.length})</h2>
        {shared.length === 0 ? <p className="text-sm opacity-70">No shared workspaces yet.</p> : (
          <div className="space-y-2">
            {shared.map((w) => (
              <div key={w.id} className="rounded border p-3 text-sm">
                <p className="font-medium">{w.familyLabel} — {w.propertyAddress}</p>
                <p className="text-xs opacity-75">Option: {w.preferredOption} • Contact: {w.contactName || "N/A"}</p>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
