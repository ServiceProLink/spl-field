"use client";

import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { InstantQuoteWidget } from "@/components/instant-quote-widget";
import { API_URL } from "@/lib/api";

function QuoteRoute() {
  const params = useParams<{ slug?: string }>();
  const search = useSearchParams();
  const slug = typeof params.slug === "string" ? params.slug : "";
  const [company, setCompany] = useState<{ name: string; phone: string | null } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!slug) return;
    fetch(`${API_URL}/public/visualizer/${slug}`)
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error?.message || "This quote page isn't available.");
        setCompany(data.company);
      })
      .catch((err: Error) => setError(err.message));
  }, [slug]);

  if (error) return <main className="grid min-h-screen place-items-center p-6">{error}</main>;
  if (!company) return <main className="grid min-h-screen place-items-center text-sm text-muted">Loading quote…</main>;
  return (
    <main className="mx-auto min-h-screen max-w-3xl bg-[#f4f5f7] p-4" data-testid="instant-quote-page">
      {search.get("embed") === "1" ? null : (
        <header className="mb-4">
          <h1 className="font-display text-2xl font-bold">{company.name}</h1>
          {company.phone ? <p className="text-sm text-muted">{company.phone}</p> : null}
          <p className="mt-1 text-sm"><a className="font-semibold text-accent" href={`/v/${slug}`}>Open the floor visualizer</a></p>
        </header>
      )}
      <InstantQuoteWidget slug={slug} embed={search.get("embed") === "1"} />
    </main>
  );
}

export default function InstantQuotePage() {
  return (
    <Suspense fallback={<main className="grid min-h-screen place-items-center text-sm text-muted">Loading quote…</main>}>
      <QuoteRoute />
    </Suspense>
  );
}
