"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { TourViewer } from "@/components/TourViewer";
import { API_URL } from "@/lib/api";

type Scene = { id: string; name: string; mode: string; imageUrl: string; initialYaw: number; initialPitch: number; hotspots: { id: string; targetSceneId: string; label: string; xPct: number; yPct: number; yaw: number; pitch: number }[] };

export default function PublicTourPage() {
  const params = useParams<{ slug: string }>();
  const [title, setTitle] = useState("");
  const [embed, setEmbed] = useState<string | null>(null);
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch(`${API_URL}/tour/${params.slug}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("This tour is not published.");
        return response.json() as Promise<{ title: string; externalEmbedUrl: string | null; scenes: Scene[] }>;
      })
      .then((data) => {
        setTitle(data.title);
        setEmbed(data.externalEmbedUrl);
        setScenes(data.scenes.map((scene) => ({ ...scene, imageUrl: `${API_URL}${scene.imageUrl}` })));
      })
      .catch((err: Error) => setError(err.message));
  }, [params.slug]);

  return (
    <main className="mx-auto min-h-screen max-w-5xl px-4 py-6">
      <p className="text-xs uppercase tracking-[0.18em] text-brass">DealSteward tour</p>
      <h1 className="text-3xl">{title || "Virtual tour"}</h1>
      {error ? <p className="mt-4 text-sm text-coral">{error}</p> : null}
      {embed ? <iframe title="External tour" src={embed} className="mt-4 h-[70vh] w-full rounded-2xl border border-line" allow="fullscreen" /> : null}
      {scenes.length ? <div className="mt-4"><TourViewer scenes={scenes} /></div> : null}
    </main>
  );
}
