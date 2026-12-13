"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { API_URL } from "@/lib/api";

type Page = {
  address: string;
  stage: string;
  brokerage: string;
  agent: { name: string; email: string; phone: string | null } | null;
  nextSteps: string[];
  dates: { label: string; due: string }[];
  documents: string[];
  wireWarning: string;
};

export default function ClientStatusPage() {
  const params = useParams<{ token: string }>();
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch(`${API_URL}/client/${params.token}`).then(async (response) => {
      if (!response.ok) throw new Error("This link is not active.");
      return response.json() as Promise<Page>;
    }).then(setPage).catch((err: Error) => setError(err.message));
  }, [params.token]);

  if (!page) return <main className="mx-auto max-w-lg px-4 py-10"><p>{error || "Opening your file…"}</p></main>;
  return (
    <main className="mx-auto max-w-lg px-4 py-8" data-testid="client-status">
      <p className="text-xs uppercase tracking-[0.18em] text-brass">{page.brokerage}</p>
      <h1 className="mt-2 text-3xl">{page.address}</h1>
      <p className="mt-2 text-sm text-muted">Stage: {page.stage.replaceAll("_", " ")}</p>
      {page.agent ? <p className="mt-3 text-sm" data-testid="client-agent">{page.agent.name} · {page.agent.phone || "No phone"} · {page.agent.email}</p> : null}
      <h2 className="mt-6 text-lg">Next steps</h2>
      <ul className="mt-1 list-disc pl-5 text-sm">{page.nextSteps.map((step) => <li key={step}>{step}</li>)}</ul>
      <h2 className="mt-6 text-lg">Upcoming dates</h2>
      <ul className="mt-1 text-sm">{page.dates.map((date) => <li key={date.label}>{date.label} · {date.due}</li>)}</ul>
      <h2 className="mt-6 text-lg">Documents shared with you</h2>
      <ul className="mt-1 text-sm">{page.documents.length === 0 ? <li>None yet.</li> : page.documents.map((name) => <li key={name}>{name}</li>)}</ul>
      <p className="mt-6 rounded-xl border border-line bg-sand px-3 py-2 text-sm" data-testid="wire-banner">{page.wireWarning}</p>
    </main>
  );
}
