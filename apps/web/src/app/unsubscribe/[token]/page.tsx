"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { API_URL } from "@/lib/api";

export default function UnsubscribePage() {
  const params = useParams<{ token: string }>();
  const [info, setInfo] = useState<{ companyName: string; email: string } | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(`${API_URL}/public/unsubscribe/${encodeURIComponent(params.token)}`)
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error?.message || "This unsubscribe link is invalid or has expired.");
        setInfo({ companyName: data.companyName, email: data.email });
      })
      .catch((err: Error) => setError(err.message));
  }, [params.token]);

  return (
    <main className="mx-auto max-w-lg px-4 py-10">
      <h1 className="text-2xl font-medium">Unsubscribe</h1>
      {error ? <p className="mt-3 text-sm text-attention" role="alert">{error}</p> : null}
      {!info && !error ? <p className="mt-3 text-sm text-muted">Checking this link…</p> : null}
      {info && !done ? (
        <>
          <p className="mt-3 text-sm">Stop commercial emails from {info.companyName} to {info.email}? This link works for 30 days.</p>
          <button
            type="button"
            className="mt-4 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void fetch(`${API_URL}/public/unsubscribe/${encodeURIComponent(params.token)}`, { method: "POST" })
                .then(async (response) => {
                  const data = await response.json().catch(() => ({}));
                  if (!response.ok) throw new Error(data.error?.message || "Unsubscribe didn't go through.");
                  setDone(true);
                })
                .catch((err: Error) => setError(err.message))
                .finally(() => setBusy(false));
            }}
          >
            {busy ? "Saving…" : "Unsubscribe"}
          </button>
        </>
      ) : null}
      {done ? <p className="mt-3 text-sm">You are unsubscribed from commercial emails from {info?.companyName}. Transactional messages about an estimate or invoice you asked for may still be sent when the law allows.</p> : null}
    </main>
  );
}
