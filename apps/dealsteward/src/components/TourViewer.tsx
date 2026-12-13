"use client";

import { useEffect, useRef, useState } from "react";

type Hotspot = { id: string; targetSceneId: string; label: string; xPct: number; yPct: number; yaw: number; pitch: number };
type Scene = { id: string; name: string; mode: string; imageUrl: string; initialYaw: number; initialPitch: number; hotspots: Hotspot[] };

export function TourViewer({ scenes, onPlace }: { scenes: Scene[]; onPlace?: (sceneId: string, point: { xPct: number; yPct: number; yaw: number; pitch: number }) => void }) {
  const [sceneId, setSceneId] = useState(scenes[0]?.id ?? "");
  const scene = scenes.find((item) => item.id === sceneId) ?? scenes[0];
  const canvas = useRef<HTMLCanvasElement>(null);
  const yaw = useRef(scene?.initialYaw ?? 0);
  const pitch = useRef(scene?.initialPitch ?? 0);
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);

  useEffect(() => {
    yaw.current = scene?.initialYaw ?? 0;
    pitch.current = scene?.initialPitch ?? 0;
  }, [scene?.id, scene?.initialPitch, scene?.initialYaw]);

  useEffect(() => {
    if (!scene || scene.mode !== "equirectangular_360") return;
    const node = canvas.current;
    if (!node) return;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = scene.imageUrl;
    let frame = 0;
    const draw = () => {
      const ctx = node.getContext("2d");
      if (!ctx || !image.complete || !image.naturalWidth) {
        frame = requestAnimationFrame(draw);
        return;
      }
      const fov = 80;
      const width = (image.naturalWidth * fov) / 360;
      let x = ((yaw.current % 360) + 360) % 360;
      x = (x / 360) * image.naturalWidth - width / 2;
      const height = (image.naturalHeight * fov) / 180;
      const y = image.naturalHeight / 2 - (pitch.current / 90) * (image.naturalHeight / 4) - height / 2;
      ctx.clearRect(0, 0, node.width, node.height);
      if (x < 0) {
        ctx.drawImage(image, image.naturalWidth + x, y, -x, height, 0, 0, (-x / width) * node.width, node.height);
        ctx.drawImage(image, 0, y, width + x, height, ((-x) / width) * node.width, 0, ((width + x) / width) * node.width, node.height);
      } else {
        ctx.drawImage(image, x, y, width, height, 0, 0, node.width, node.height);
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [scene]);

  if (!scene) return <p className="text-sm text-muted">No scenes yet.</p>;

  function pointer(event: React.MouseEvent<HTMLDivElement>) {
    if (!onPlace || !scene) return;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const xPct = ((event.clientX - rect.left) / rect.width) * 100;
    const yPct = ((event.clientY - rect.top) / rect.height) * 100;
    onPlace(scene.id, { xPct, yPct, yaw: yaw.current + (xPct - 50) * 0.8, pitch: pitch.current + (50 - yPct) * 0.4 });
  }

  return (
    <div>
      <div className="mb-2 flex gap-2 overflow-x-auto text-sm">
        {scenes.map((item) => (
          <button key={item.id} className={`shrink-0 rounded-full px-3 py-1 ${item.id === scene.id ? "bg-teal text-panel" : "border border-line bg-panel"}`} onClick={() => setSceneId(item.id)}>{item.name}</button>
        ))}
      </div>
      <div className="relative overflow-hidden rounded-2xl border border-line bg-ink" onClick={pointer}>
        {scene.mode === "equirectangular_360" ? (
          <canvas
            ref={canvas}
            width={960}
            height={540}
            className="h-auto w-full cursor-grab"
            onPointerDown={(event) => { drag.current = { x: event.clientX, y: event.clientY, yaw: yaw.current, pitch: pitch.current }; }}
            onPointerMove={(event) => {
              if (!drag.current) return;
              yaw.current = drag.current.yaw + (event.clientX - drag.current.x) * 0.3;
              pitch.current = Math.max(-60, Math.min(60, drag.current.pitch + (drag.current.y - event.clientY) * 0.2));
            }}
            onPointerUp={() => { drag.current = null; }}
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={scene.imageUrl} alt={scene.name} className="max-h-[70vh] w-full object-contain" />
        )}
        {scene.hotspots.map((hotspot) => (
          <button
            key={hotspot.id}
            className="absolute rounded-full bg-panel px-2 py-1 text-xs text-ink shadow"
            style={{ left: `${hotspot.xPct}%`, top: `${hotspot.yPct}%`, transform: "translate(-50%, -50%)" }}
            onClick={(event) => { event.stopPropagation(); setSceneId(hotspot.targetSceneId); }}
          >
            {hotspot.label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted">{scene.mode === "equirectangular_360" ? "Drag to look around. Doorway buttons walk to the next room." : "Tap a doorway button to walk into that room."}</p>
    </div>
  );
}
