"use client";

import { useParams, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { PublicFloorVisualizer } from "@/components/public-floor-visualizer";

function VisualizerRoute() {
  const params = useParams<{ slug: string }>();
  const search = useSearchParams();
  return <PublicFloorVisualizer slug={params.slug} embed={search.get("embed") === "1"} />;
}

export default function PublicVisualizerPage() {
  return (
    <Suspense fallback={<main className="grid min-h-screen place-items-center text-sm text-muted">Loading visualizer…</main>}>
      <VisualizerRoute />
    </Suspense>
  );
}
