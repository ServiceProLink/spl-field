"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DealNav } from "@/components/Shell";
import { TourViewer } from "@/components/TourViewer";
import { API_URL, api, fileToBase64, getToken } from "@/lib/api";

type Hotspot = { id: string; targetSceneId: string; label: string; xPct: number; yPct: number; yaw: number; pitch: number };
type Scene = { id: string; name: string; roomType: string; mode: string; imageUrl: string; initialYaw: number; initialPitch: number; hotspots: Hotspot[] };
type Tour = { id: string; title: string; status: string; publicSlug: string; externalEmbedUrl: string | null; scenes: Scene[] };

export default function TourBuilderPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [tour, setTour] = useState<Tour | null>(null);
  const [title, setTitle] = useState("Property tour");
  const [embed, setEmbed] = useState("");
  const [mode, setMode] = useState("photo_2d");
  const [target, setTarget] = useState("");
  const [error, setError] = useState("");

  async function load() {
    const data = await api<{ tours: Tour[] }>(`/dealsteward/deals/${params.id}/tours`);
    const current = data.tours[0];
    if (!current) return;
    setTour({ ...current, scenes: current.scenes.map((scene) => ({ ...scene, imageUrl: `${API_URL}${scene.imageUrl}` })) });
    setEmbed(current.externalEmbedUrl ?? "");
  }

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    load().catch((err: Error) => setError(err.message));
  }, [params.id, router]);

  return (
    <div>
      <h1 className="text-3xl">Virtual tour</h1>
      <p className="text-sm text-muted">Upload a 360° panorama or a room photo, then click the picture to drop a doorway into another room.</p>
      <DealNav id={params.id} />
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      {!tour ? (
        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); api(`/dealsteward/deals/${params.id}/tours`, { method: "POST", body: JSON.stringify({ title, externalEmbedUrl: embed }) }).then(load).catch((err: Error) => setError(err.message)); }}>
          <input className="rounded-lg border border-line px-3 py-2" value={title} onChange={(event) => setTitle(event.target.value)} />
          <input className="flex-1 rounded-lg border border-line px-3 py-2" placeholder="Optional Matterport or Zillow https embed" value={embed} onChange={(event) => setEmbed(event.target.value)} />
          <button className="rounded-full bg-teal px-4 py-2 text-panel">Create tour</button>
        </form>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="rounded-full bg-sand px-2 py-1">{tour.status}</span>
            <a className="underline" href={`/tour/${tour.publicSlug}`}>Public link</a>
            <button className="rounded-full border border-line px-3 py-1" onClick={() => api(`/dealsteward/tours/${tour.id}`, { method: "PATCH", body: JSON.stringify({ status: tour.status === "published" ? "draft" : "published", externalEmbedUrl: embed }) }).then(load).catch((err: Error) => setError(err.message))}>{tour.status === "published" ? "Unpublish" : "Publish"}</button>
            <select className="rounded-lg border border-line px-2 py-1" value={mode} onChange={(event) => setMode(event.target.value)}>
              <option value="photo_2d">2D room photo</option>
              <option value="equirectangular_360">360° panorama</option>
            </select>
            <input type="file" accept="image/jpeg,image/png,image/webp" onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              await api(`/dealsteward/tours/${tour.id}/scenes`, { method: "POST", body: JSON.stringify({ name: file.name, mode, roomType: "Room", contentType: file.type, fileBase64: await fileToBase64(file) }) });
              await load();
            }} />
          </div>
          <label className="block text-sm">Doorway target
            <select className="ml-2 rounded-lg border border-line px-2 py-1" value={target} onChange={(event) => setTarget(event.target.value)}>
              <option value="">Choose a room</option>
              {tour.scenes.map((scene) => <option key={scene.id} value={scene.id}>{scene.name}</option>)}
            </select>
          </label>
          <TourViewer
            scenes={tour.scenes}
            onPlace={(sceneId, point) => {
              if (!target || target === sceneId) {
                setError("Choose a different room before placing a doorway.");
                return;
              }
              api(`/dealsteward/tours/${tour.id}/scenes/${sceneId}/hotspots`, { method: "POST", body: JSON.stringify({ targetSceneId: target, label: "Door", ...point }) }).then(load).catch((err: Error) => setError(err.message));
            }}
          />
        </div>
      )}
    </div>
  );
}
