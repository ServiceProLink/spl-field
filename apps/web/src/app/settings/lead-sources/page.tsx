"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { SettingsNav } from "@/components/settings-nav";

export default function LeadSourcesPage() {
  const [sources, setSources] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { api<{ sources: { id: string; name: string }[] }>("/lead-sources").then((data) => setSources(data.sources)).catch(() => setSources([])); }, []);
  return (
    <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
      <SettingsNav />
      <div>
        <h1 className="text-2xl font-medium">Lead sources</h1>
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line bg-white">{sources.map((source) => <li key={source.id} className="px-3 py-2 text-[12px]">{source.name}</li>)}</ul>
      </div>
    </div>
  );
}
