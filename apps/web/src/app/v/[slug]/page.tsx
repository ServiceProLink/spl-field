"use client";

import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { PublicFloorVisualizer } from "@/components/public-floor-visualizer";
import { API_URL } from "@/lib/api";
import { isCustomVisualizerHostname } from "@/lib/public-visualizer-host";

function VisualizerRoute() {
  const params = useParams<{ slug?: string }>();
  const search = useSearchParams();
  const paramSlug = typeof params.slug === "string" ? params.slug : "";
  const [slug, setSlug] = useState(paramSlug);
  const [resolveError, setResolveError] = useState("");

  useEffect(() => {
    if (paramSlug) {
      setSlug(paramSlug);
      setResolveError("");
      return;
    }
    const host = window.location.hostname;
    if (!isCustomVisualizerHostname(host)) {
      setResolveError("This visualizer isn't available.");
      return;
    }
    let cancelled = false;
    fetch(`${API_URL}/public/visualizer/resolve?host=${encodeURIComponent(host)}`)
      .then(async (response) => {
        const data = (await response.json().catch(() => ({}))) as { slug?: string; error?: { message?: string } };
        if (!response.ok || !data.slug) throw new Error(data.error?.message || "This visualizer isn't available.");
        if (!cancelled) setSlug(data.slug);
      })
      .catch((err: Error) => {
        if (!cancelled) setResolveError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [paramSlug]);

  if (resolveError) {
    return (
      <main className="grid min-h-screen place-items-center bg-[#f4f5f7] p-6 text-center">
        <div>
          <h1 className="font-display text-2xl font-bold">Visualizer unavailable</h1>
          <p className="mt-2 text-sm text-muted">{resolveError}</p>
        </div>
      </main>
    );
  }
  if (!slug) return <main className="grid min-h-screen place-items-center text-sm text-muted">Loading visualizer…</main>;
  return <PublicFloorVisualizer slug={slug} embed={search.get("embed") === "1"} />;
}

export default function PublicVisualizerPage() {
  return (
    <Suspense fallback={<main className="grid min-h-screen place-items-center text-sm text-muted">Loading visualizer…</main>}>
      <VisualizerRoute />
    </Suspense>
  );
}
