"use client";

import { useEffect, useState } from "react";
import { PageHeader, Panel } from "@/components/ui";
import { api } from "@/lib/api";

export default function PrepPlannerAgentPage() {
  const [link, setLink] = useState<{ shareUrl: string; publicPath: string } | null>(null);
  const [plans, setPlans] = useState<{ id: string; propertyAddress: string; homeownerName: string | null; includesConcreteCoating: boolean; affiliatedDisclosureShown: boolean }[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ link: { shareUrl: string; publicPath: string }; plans: typeof plans }>("/dealsteward/seller-modules/prep-planner")
      .then((d) => {
        setLink(d.link);
        setPlans(d.plans);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Enable DEALSTEWARD_SELLER_MODULES=1 on the API."));
  }, []);

  return (
    <div className="space-y-6">
      <PageHeader title="Pre-Listing Prep Planner" detail="Prioritized pre-listing condition surveys and quote requests with mandatory ownership disclosure for affiliated coatings." />
      {error && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {link && (
        <Panel>
          <h2 className="mb-2 text-base font-semibold">Branded Share Link</h2>
          <p className="text-sm"><a href={link.publicPath} className="font-mono underline">{link.shareUrl}</a></p>
        </Panel>
      )}
      <Panel>
        <h2 className="mb-2 text-base font-semibold">Submitted Prep Plans ({plans.length})</h2>
        {plans.length === 0 ? <p className="text-sm opacity-70">No prep plans submitted yet.</p> : (
          <div className="space-y-2">
            {plans.map((p) => (
              <div key={p.id} className="rounded border p-3 text-sm">
                <p className="font-medium">{p.propertyAddress} — {p.homeownerName || "Homeowner"}</p>
                <p className="text-xs opacity-75">
                  Concrete coatings: {p.includesConcreteCoating ? "Yes" : "No"} • Ownership disclosure shown: {p.affiliatedDisclosureShown ? "Yes" : "N/A"}
                </p>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
