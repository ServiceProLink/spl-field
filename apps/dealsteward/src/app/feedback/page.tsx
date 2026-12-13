"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { api, getToken } from "@/lib/api";

type Row = { id: string; from: string; brokerage: string | null; category: string; message: string; page: string | null; notifyTo: string; notifyStatus: string };

export default function FeedbackInboxPage() {
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    api<{ viewer: { key?: string } }>("/dealsteward/bootstrap").then((boot) => {
      if (boot.viewer.key !== "managing_broker") {
        setRows([]);
        setError("Only the managing broker can read feedback for this brokerage.");
        return;
      }
      return api<{ feedback: Row[] }>("/dealsteward/product-feedback").then((data) => setRows(data.feedback));
    }).catch((err: Error) => setError(err.message));
  }, [router]);

  return (
    <div className="mx-auto max-w-3xl" data-testid="feedback-inbox">
      <PageHeader title="App feedback" detail="Notes about DealSteward. This is not showing feedback. Notices are addressed to admin@serviceprolink.io." />
      {error ? <p className="text-sm text-coral">{error}</p> : null}
      <ul className="space-y-2">
        {(rows ?? []).map((row) => (
          <li key={row.id} className="rounded-xl border border-line bg-panel px-4 py-3 text-sm">
            <p className="font-medium capitalize">{row.category} · {row.from}</p>
            <p className="mt-1">{row.message}</p>
            <p className="mt-1 text-[12px] text-muted">{row.page || "No page"} · {row.notifyTo} · {row.notifyStatus.replaceAll("_", " ")}</p>
          </li>
        ))}
      </ul>
      {rows && rows.length === 0 && !error ? <p className="text-sm text-muted">No app feedback yet.</p> : null}
    </div>
  );
}
