"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  COLOR_FILTERS,
  FLAKE_CHIP_SIZES,
  MAX_CUSTOM_BLEND_CHIPS,
  blendMatchesQuery,
  customBlendLabel,
  defaultCustomBlendChips,
  flakeChipLabel,
  DEFAULT_SAMPLE_ROOM_ID,
  flakeBlendsInTier,
  normalizeCustomBlend,
  stockedFlakesHeading,
  type CustomBlendChip,
  type CustomBlendRecipe,
  type FlakeChipColor,
  type FloorBlend,
  type FloorSystemId,
  type SampleRoom,
  floridaCallConsentDisclosure,
  smsConsentDisclosure,
  emailConsentDisclosure,
} from "@serviceprolink/shared";
import { FlakeColorPicker } from "@/components/flake-color-picker";
import { API_URL } from "@/lib/api";
import { detectUploadScene, estimateFloorQuad, type UploadScene } from "@/lib/public-visualizer-render";
import { prepareVisualizerPhoto, requestFloorSegment, sceneFromSegment } from "@/lib/public-visualizer-segment";
import { downloadBrandedSnapshot, type SnapshotFinish } from "@/lib/public-visualizer-snapshot";
import { validateVisualizerPhoto } from "@/lib/public-visualizer-upload";
import { FloorVisualizerEngine, webglAvailable } from "@/lib/visualizer-engine/engine";
import { InstantQuoteWidget } from "@/components/instant-quote-widget";
import { buildFlakeTile, recipeFromBlend, type FlakeSwatch } from "@/lib/visualizer-engine/flake-tile";

type Config = {
  company: { name: string; slug: string; phone: string | null; logoUrl: string | null; accent: string };
  systems: { id: FloorSystemId; label: string }[];
  blends: FloorBlend[];
  rooms: SampleRoom[];
  mode: "openai" | "mock";
  stockedHeading?: string;
};

type Tab = "blends" | "customize";

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("That photo couldn't be loaded."));
    image.src = src;
  });
}

async function loadSwatch(src: string | undefined): Promise<FlakeSwatch | null> {
  if (!src) return null;
  try {
    const image = await loadImage(src);
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx || !width || !height) return null;
    ctx.drawImage(image, 0, 0, width, height);
    return { data: ctx.getImageData(0, 0, width, height).data, width, height };
  } catch {
    return null;
  }
}

export function PublicFloorVisualizer({ slug, embed }: { slug: string; embed?: boolean }) {
  const [config, setConfig] = useState<Config | null>(null);
  const [error, setError] = useState("");
  const [webglError, setWebglError] = useState("");
  const [roomOpen, setRoomOpen] = useState(false);
  const [room, setRoom] = useState<SampleRoom | null>(null);
  const [uploadSrc, setUploadSrc] = useState<string | null>(null);
  const [uploadFile, setUploadFile] = useState<string | null>(null);
  const [system, setSystem] = useState<FloorSystemId>("flake");
  const [blendId, setBlendId] = useState("");
  const [tab, setTab] = useState<Tab>("blends");
  const [filter, setFilter] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [chipSize, setChipSize] = useState<(typeof FLAKE_CHIP_SIZES)[number]>('1/4"');
  const [chips, setChips] = useState<CustomBlendChip[]>(defaultCustomBlendChips);
  const [picker, setPicker] = useState<null | { mode: "add" } | { mode: "swap"; index: number }>(null);
  const [split, setSplit] = useState(0);
  const [leadOpen, setLeadOpen] = useState(false);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [done, setDone] = useState<{ leadNumber: string; blendName: string; roomLabel: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [uploadError, setUploadError] = useState("");
  const [detectingFloor, setDetectingFloor] = useState(false);
  const [hintVisible, setHintVisible] = useState(true);
  const [stageReady, setStageReady] = useState(false);
  const [engineReady, setEngineReady] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [photoSize, setPhotoSize] = useState({ width: 0, height: 0 });
  const [leadPreview, setLeadPreview] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const beforeRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<FloorVisualizerEngine | null>(null);
  const uploadSceneRef = useRef<UploadScene | null>(null);
  const dragRef = useRef(false);
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);
  const lastTapRef = useRef(0);
  const paintSeq = useRef(0);
  const compareDragRef = useRef(false);
  const [refineOpen, setRefineOpen] = useState(false);
  const [refineMode, setRefineMode] = useState<"add" | "erase" | "quad">("add");
  const quadDragRef = useRef<number | null>(null);

  const recipe = useMemo(() => (tab === "customize" ? normalizeCustomBlend({ chipSize, chips }) : null), [tab, chipSize, chips]);
  const blends = useMemo(() => (config?.blends ?? []).filter((item) => item.system === system && blendMatchesQuery(item, query, filter)), [config, system, query, filter]);
  const stockedHeading = config?.stockedHeading || stockedFlakesHeading(config?.company.name ?? "", config?.company.slug);
  const flakeSections = useMemo(() => {
    if (system !== "flake") return [];
    return [
      { id: "stocked", title: stockedHeading, items: flakeBlendsInTier(blends, "stocked") },
      { id: "premium", title: "Premium Flakes", items: flakeBlendsInTier(blends, "premium") },
      { id: "catalog", title: "All Torginol Blends", items: flakeBlendsInTier(blends, "catalog") },
    ].filter((section) => section.items.length > 0);
  }, [blends, stockedHeading, system]);
  const selected = useMemo(() => {
    if (tab === "customize" && recipe) {
      return { id: "custom", name: customBlendLabel(recipe), system: "flake" as const, colors: recipe.chips.map((chip) => chip.hex), filters: ["Neutral" as const], preset: false };
    }
    return blends.find((item) => item.id === blendId) ?? blends[0] ?? config?.blends.find((item) => item.system === system) ?? null;
  }, [tab, recipe, blends, blendId, config, system]);
  const photoCompare = Boolean(room || uploadFile);

  useEffect(() => {
    if (config?.company.name) document.title = `${config.company.name} Floor Visualizer`;
  }, [config]);

  useEffect(() => {
    if (!notice.startsWith("Floor detected")) return;
    const timer = window.setTimeout(() => setNotice(""), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    fetch(`${API_URL}/public/visualizer/${encodeURIComponent(slug)}`)
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error?.message || "This visualizer isn't available.");
        const next = data as Config;
        setConfig(next);
        const first = next.blends.find((item) => item.system === "flake");
        if (first) setBlendId(first.id);
        const hero = next.rooms.find((item) => item.id === DEFAULT_SAMPLE_ROOM_ID) ?? next.rooms[0] ?? null;
        setRoom(hero);
      })
      .catch((err: Error) => setError(err.message));
  }, [slug]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!webglAvailable()) {
      setWebglError("This browser cannot draw the floor visualizer. Try a current version of Chrome, Safari, or Edge.");
      return;
    }
    try {
      engineRef.current = new FloorVisualizerEngine(canvas);
      setEngineReady(true);
    } catch {
      setWebglError("This browser cannot draw the floor visualizer. Try a current version of Chrome, Safari, or Edge.");
    }
    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, [webglError, config]);

  useEffect(() => {
    const stage = stageRef.current;
    const engine = engineRef.current;
    if (!stage || !engine) return;
    const resize = () => {
      const rect = stage.getBoundingClientRect();
      engine.resize(rect.width, rect.height);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(stage);
    window.addEventListener("resize", resize);
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      engineRef.current?.zoomBy(event.deltaY > 0 ? -0.08 : 0.08);
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      stage.removeEventListener("wheel", onWheel);
    };
  }, [engineReady, room, uploadFile]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !selected) return;
    const flake = system === "flake" || tab === "customize" || Boolean(recipe);
    let cancelled = false;
    void (async () => {
      if (flake) {
        const swatch = recipe ? null : await loadSwatch(selected.image);
        if (cancelled) return;
        const tile = buildFlakeTile(recipeFromBlend(selected, chipSize, recipe, swatch));
        engine.setFlakeTexture(tile.data, tile.width, tile.height);
      } else {
        engine.setSolidColor(selected.colors[0] ?? "#888888");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selected, recipe, chipSize, system, tab, engineReady]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !engineReady) return;
    const token = ++paintSeq.current;
    canvasRef.current?.setAttribute("data-ready", "0");
    setStageReady(false);
    void (async () => {
      try {
        if (uploadFile) {
          const image = await loadImage(uploadFile);
          if (token !== paintSeq.current) return;
          if (beforeRef.current) {
            beforeRef.current.width = image.naturalWidth;
            beforeRef.current.height = image.naturalHeight;
            beforeRef.current.getContext("2d")?.drawImage(image, 0, 0);
          }
          setPhotoSize({ width: image.naturalWidth || image.width, height: image.naturalHeight || image.height });
          setStageReady(true);
          const scene = uploadSceneRef.current ?? detectUploadScene(image);
          uploadSceneRef.current = scene;
          await engine.showPhoto({
            image,
            mask: scene.mask,
            quad: scene.quad,
            width: scene.width,
            height: scene.height,
            contactAo: scene.contactAo,
            horizonY: scene.horizonY,
          });
        } else if (room) {
          const image = await loadImage(room.image);
          if (token !== paintSeq.current) return;
          if (beforeRef.current) {
            beforeRef.current.width = image.naturalWidth;
            beforeRef.current.height = image.naturalHeight;
            beforeRef.current.getContext("2d")?.drawImage(image, 0, 0);
          }
          setPhotoSize({ width: image.naturalWidth || image.width, height: image.naturalHeight || image.height });
          setStageReady(true);
          await engine.showPhotoRoom(room);
          setHintVisible(true);
        }
        canvasRef.current?.setAttribute("data-ready", "1");
        setStageReady(true);
        canvasRef.current?.setAttribute("data-room", uploadFile ? "upload" : room?.id ?? "");
        canvasRef.current?.setAttribute("data-blend", selected?.id ?? "");
      } catch (err) {
        setNotice(err instanceof Error ? err.message : "The floor preview couldn't be drawn.");
      }
    })();
  }, [room, uploadFile, engineReady, detectingFloor, selected]);

  async function onUpload(fileList: FileList | null, input?: HTMLInputElement | null) {
    const file = fileList?.[0];
    if (input) input.value = "";
    if (!file) return;
    const problem = validateVisualizerPhoto(file);
    if (problem) {
      setUploadError(problem);
      setNotice("");
      return;
    }
    setUploadError("");
    const rawUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error("That photo couldn't be read."));
      reader.readAsDataURL(file);
    });
    const dataUrl = await prepareVisualizerPhoto(rawUrl);
    uploadSceneRef.current = null;
    setDetectingFloor(true);
    setUploadFile(dataUrl);
    setUploadSrc(dataUrl);
    setRoom(null);
    setRoomOpen(false);
    setRefineOpen(false);
    setNotice("Detecting floor...");
    try {
      const image = await loadImage(dataUrl);
      const result = await requestFloorSegment(dataUrl, slug);
      uploadSceneRef.current = await sceneFromSegment(image, result);
      setNotice("Floor detected. Switch colors instantly, or refine the mask if an edge was missed.");
    } catch {
      const image = await loadImage(dataUrl);
      uploadSceneRef.current = detectUploadScene(image);
      setNotice("Floor detected. Switch colors instantly, or refine the mask if an edge was missed.");
    } finally {
      setDetectingFloor(false);
    }
  }

  function imagePoint(clientX: number, clientY: number) {
    const canvas = canvasRef.current;
    const scene = uploadSceneRef.current;
    const engine = engineRef.current;
    if (!canvas || !scene || !engine) return null;
    const rect = canvas.getBoundingClientRect();
    return engine.clientToPhoto(clientX - rect.left, clientY - rect.top);
  }

  function dragQuad(clientX: number, clientY: number, start: boolean) {
    const scene = uploadSceneRef.current;
    const point = imagePoint(clientX, clientY);
    if (!scene || !point) return;
    if (start) {
      let best = 0;
      let bestDist = Infinity;
      scene.quad.quadImage.forEach((corner, index) => {
        const dist = (corner[0] - point.x) ** 2 + (corner[1] - point.y) ** 2;
        if (dist < bestDist) {
          best = index;
          bestDist = dist;
        }
      });
      quadDragRef.current = bestDist < 40 ** 2 ? best : null;
    }
    const index = quadDragRef.current;
    if (index == null) return;
    const next = scene.quad.quadImage.map((corner) => [...corner] as [number, number]) as typeof scene.quad.quadImage;
    next[index] = [point.x, point.y];
    scene.quad = { ...scene.quad, quadImage: next };
    const image = canvasRef.current;
    void image;
    void engineRef.current?.showPhoto({
      image: beforeRef.current ?? document.createElement("canvas"),
      mask: scene.mask,
      quad: scene.quad,
      width: scene.width,
      height: scene.height,
      contactAo: scene.contactAo,
      horizonY: scene.horizonY,
    });
  }

  function paintBrush(clientX: number, clientY: number) {
    const scene = uploadSceneRef.current;
    const canvas = canvasRef.current;
    if (!scene || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    const point = engineRef.current?.clientToPhoto(clientX - rect.left, clientY - rect.top);
    if (!point) return;
    const x = Math.round(point.x);
    const y = Math.round(point.y);
    const radius = Math.max(8, Math.round(scene.width * 0.018));
    const value = refineMode === "add" ? 1 : 0;
    for (let oy = -radius; oy <= radius; oy += 1) {
      for (let ox = -radius; ox <= radius; ox += 1) {
        if (ox * ox + oy * oy > radius * radius) continue;
        const px = x + ox;
        const py = y + oy;
        if (px < 0 || py < 0 || px >= scene.width || py >= scene.height) continue;
        scene.mask[py * scene.width + px] = value;
      }
    }
    void engineRef.current?.showPhoto({
      image: beforeRef.current ?? document.createElement("canvas"),
      mask: scene.mask,
      quad: scene.quad ?? estimateFloorQuad(scene.mask, scene.width, scene.height),
      width: scene.width,
      height: scene.height,
      contactAo: scene.contactAo,
      horizonY: scene.horizonY,
    });
  }

  function snapshotFinish(): SnapshotFinish {
    if (tab === "customize" && recipe) {
      return { kind: "custom", blendName: "Custom Blend", blendId: "custom", system: "flake", chipSize: recipe.chipSize, chips: recipe.chips };
    }
    return {
      kind: "preset",
      blendName: selected?.name ?? "Floor",
      blendId: selected?.id ?? null,
      system: selected?.system ?? system,
      chipSize: (selected?.system ?? system) === "flake" ? chipSize : null,
    };
  }

  async function download() {
    const engine = engineRef.current;
    if (!engine || !config || downloading) return;
    setDownloading(true);
    try {
      await downloadBrandedSnapshot({ source: engine.capturePhotoCanvas(), company: config.company, finish: snapshotFinish() });
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Couldn't download the snapshot.");
    } finally {
      setDownloading(false);
    }
  }

  function splitFromClientX(clientX: number) {
    const stage = stageRef.current;
    const engine = engineRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const box = engine?.containRect() ?? { x: 0, y: 0, w: rect.width, h: rect.height };
    const x = clientX - rect.left - box.x;
    setSplit(Math.max(0, Math.min(100, (x / Math.max(1, box.w)) * 100)));
  }

  function rebalance(next: CustomBlendChip[]) {
    const total = next.reduce((sum, chip) => sum + chip.percent, 0) || 1;
    setChips(next.map((chip) => ({ ...chip, percent: Math.round((chip.percent / total) * 1000) / 10 })));
  }

  function applyPickedColor(chip: FlakeChipColor) {
    const nextChip = { name: flakeChipLabel(chip), hex: chip.hex };
    if (picker?.mode === "swap") {
      const index = picker.index;
      setChips((current) => current.map((item, i) => (i === index ? { ...item, ...nextChip } : item)));
    } else {
      setChips((current) => {
        if (current.length >= MAX_CUSTOM_BLEND_CHIPS) return current;
        const next = [...current, { ...nextChip, percent: 10 }];
        const total = next.reduce((sum, item) => sum + item.percent, 0) || 1;
        return next.map((item) => ({ ...item, percent: Math.round((item.percent / total) * 1000) / 10 }));
      });
    }
    setPicker(null);
  }

  const accent = config?.company.accent || "#ff7a1a";
  const roomLabel = room?.label ?? (uploadSrc ? "Your floor" : "Choose a room");

  if (error) {
    return (
      <main className="grid min-h-screen place-items-center bg-[#f4f5f7] p-6 text-center">
        <div>
          <h1 className="font-display text-2xl font-bold">Visualizer unavailable</h1>
          <p className="mt-2 text-sm text-muted">{error}</p>
        </div>
      </main>
    );
  }
  if (!config) return <main className="grid min-h-screen place-items-center text-sm text-muted">Loading visualizer…</main>;

  return (
    <div className="flex h-dvh flex-col overflow-y-auto bg-[#eef1f4] text-ink lg:overflow-hidden" data-testid="public-visualizer">
      <header className="border-b border-line bg-white px-3 py-2">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-start gap-2 lg:items-center">
            {config.company.logoUrl ? <img alt="" src={config.company.logoUrl} className="h-9 w-9 shrink-0 rounded object-contain" /> : <div className="grid h-9 w-9 shrink-0 place-items-center rounded bg-ink text-[11px] font-bold text-white">{config.company.name.slice(0, 2)}</div>}
            <div className="min-w-0">
              <p className="font-display text-base font-bold leading-snug break-words">{config.company.name}</p>
              {config.company.phone ? <a className="text-[11px] text-muted" href={`tel:${config.company.phone}`}>{config.company.phone}</a> : <p className="text-[11px] text-muted">Floor visualizer</p>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {uploadFile ? (
              <button type="button" className="min-h-11 rounded-lg border border-line px-2 py-2 text-[12px] font-semibold" data-testid="refine-floor" onClick={() => setRefineOpen((open) => !open)}>
                {refineOpen ? "Done refining" : "Refine floor"}
              </button>
            ) : null}
            <button type="button" className="min-h-11 flex-1 rounded-lg border border-line px-2 py-2 text-[12px] font-semibold lg:flex-none lg:px-3" data-testid="change-room" onClick={() => setRoomOpen(true)}>Change Room</button>
            <button type="button" className="min-h-11 flex-1 rounded-lg border border-line px-2 py-2 text-[12px] font-semibold disabled:opacity-60 lg:flex-none lg:px-3" data-testid="download-snapshot" disabled={downloading} onClick={() => void download()}>
              <span className="lg:hidden">{downloading ? "Saving…" : "Download"}</span>
              <span className="hidden lg:inline">{downloading ? "Saving snapshot…" : "Download snapshot"}</span>
            </button>
            <button type="button" className="min-h-11 flex-1 rounded-lg border border-line px-2 py-2 text-[12px] font-semibold lg:flex-none lg:px-3" data-testid="open-instant-quote" onClick={() => setQuoteOpen(true)}>Instant quote</button>
            <button type="button" className="min-h-11 flex-1 rounded-lg px-2 py-2 text-[12px] font-bold text-white lg:flex-none lg:px-3" style={{ background: accent }} data-testid="save-design" onClick={() => { setLeadPreview(engineRef.current?.captureRaw() ?? ""); setLeadOpen(true); }}>
              <span className="lg:hidden">Free Estimate</span>
              <span className="hidden lg:inline">Save Design & Get Free Estimate</span>
            </button>
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        <section
          className="relative h-[42vh] min-h-[220px] w-full shrink-0 bg-[#2b3138] max-lg:h-auto max-lg:max-h-[58dvh] max-lg:[aspect-ratio:var(--viz-aspect)] md:h-[46vh] lg:h-auto lg:min-h-0 lg:max-h-none lg:flex-1"
          style={photoSize.width && photoSize.height ? ({ ["--viz-aspect"]: `${photoSize.width} / ${photoSize.height}` } as React.CSSProperties) : undefined}
          data-testid="visualizer-stage"
        >
          <div
            ref={stageRef}
            className={`absolute inset-0 ${refineOpen && uploadFile ? "touch-none" : "touch-pan-y"}`}
            onPointerDown={(event) => {
              if (compareDragRef.current) return;
              setHintVisible(false);
              if (refineOpen && uploadFile) {
                dragRef.current = true;
                event.currentTarget.setPointerCapture(event.pointerId);
                if (refineMode === "quad") dragQuad(event.clientX, event.clientY, true);
                else paintBrush(event.clientX, event.clientY);
                return;
              }
              dragRef.current = true;
              event.currentTarget.setPointerCapture(event.pointerId);
              engineRef.current?.pointerDown(event.clientX, event.clientY);
              const now = Date.now();
              if (photoCompare && now - lastTapRef.current < 280) {
                engineRef.current?.setPhotoZoom(engineRef.current ? 2 : 2);
              }
              lastTapRef.current = now;
            }}
            onPointerMove={(event) => {
              if (!dragRef.current) return;
              if (refineOpen && uploadFile) {
                if (refineMode === "quad") dragQuad(event.clientX, event.clientY, false);
                else paintBrush(event.clientX, event.clientY);
              } else engineRef.current?.pointerMove(event.clientX, event.clientY);
            }}
            onPointerUp={() => {
              dragRef.current = false;
              engineRef.current?.pointerUp();
            }}
            onTouchStart={(event) => {
              if (event.touches.length === 2) {
                const dx = event.touches[0]!.clientX - event.touches[1]!.clientX;
                const dy = event.touches[0]!.clientY - event.touches[1]!.clientY;
                pinchRef.current = { dist: Math.hypot(dx, dy), zoom: 1 };
              }
            }}
            onTouchMove={(event) => {
              if (event.touches.length === 2 && pinchRef.current) {
                const dx = event.touches[0]!.clientX - event.touches[1]!.clientX;
                const dy = event.touches[0]!.clientY - event.touches[1]!.clientY;
                const dist = Math.hypot(dx, dy);
                engineRef.current?.zoomBy((dist - pinchRef.current.dist) / 240);
                pinchRef.current.dist = dist;
              }
            }}
          >
            {webglError ? (
              <div className="grid h-full place-items-center p-6 text-center text-sm text-white" data-testid="webgl-fallback">{webglError}</div>
            ) : (
              <canvas ref={canvasRef} className="h-full w-full" data-testid="after-canvas" />
            )}
            {photoCompare ? (
              <>
                <div className="pointer-events-none absolute inset-0 overflow-hidden bg-[#1b2026]" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>
                  <canvas ref={beforeRef} className="h-full w-full object-contain" />
                </div>
                <div
                  className="absolute inset-y-0 z-10 w-11 -translate-x-1/2 cursor-ew-resize touch-none"
                  style={{ left: `clamp(1rem, ${split}%, calc(100% - 1rem))` }}
                  data-testid="before-after-handle"
                  onPointerDown={(event) => {
                    if (refineOpen && uploadFile) return;
                    event.stopPropagation();
                    compareDragRef.current = true;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    splitFromClientX(event.clientX);
                  }}
                  onPointerMove={(event) => {
                    if (!compareDragRef.current) return;
                    splitFromClientX(event.clientX);
                  }}
                  onPointerUp={() => {
                    compareDragRef.current = false;
                  }}
                  onPointerCancel={() => {
                    compareDragRef.current = false;
                  }}
                >
                  <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white shadow" />
                  <span className="absolute left-1/2 top-1/2 grid h-8 w-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-white bg-white/95 text-[11px] font-bold text-ink shadow">↔</span>
                </div>
                <input
                  aria-label="Compare before and after"
                  className="absolute inset-x-6 bottom-4 z-10"
                  type="range"
                  min={0}
                  max={100}
                  value={split}
                  onChange={(event) => setSplit(Number(event.target.value))}
                  onPointerDown={(event) => event.stopPropagation()}
                  data-testid="before-after-range"
                />
                <span className="absolute left-3 top-3 rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-bold text-white">Before</span>
                <span className="absolute right-3 top-3 rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-bold text-white">After</span>
              </>
            ) : null}
            {photoCompare && hintVisible ? (
              <p className="pointer-events-none absolute bottom-12 left-1/2 z-10 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-[12px] font-semibold text-white" data-testid="look-around-hint">
                Click & drag to pan
              </p>
            ) : null}
            {!stageReady && !webglError ? (
              <p className="pointer-events-none absolute inset-0 z-20 grid place-items-center text-sm font-semibold text-white" data-testid="stage-loading">Loading floor…</p>
            ) : null}
          </div>
          {notice ? (
            <p className="absolute left-3 top-10 flex max-w-[min(100%-1.5rem,28rem)] items-start gap-2 rounded bg-white/90 px-2 py-1 text-[11px]" data-testid={detectingFloor ? "detecting-floor" : "floor-notice"}>
              <span>{notice}</span>
              <button type="button" className="ml-auto grid h-5 w-5 shrink-0 place-items-center rounded text-[13px] font-bold leading-none text-muted" aria-label="Dismiss notice" data-testid="dismiss-floor-notice" onClick={() => setNotice("")}>×</button>
            </p>
          ) : null}
          {refineOpen && uploadFile ? (
            <div className="absolute bottom-14 left-3 z-20 flex gap-2">
              <button type="button" className={`rounded-lg px-2 py-1 text-[11px] font-semibold ${refineMode === "add" ? "bg-white text-ink" : "bg-black/55 text-white"}`} onClick={() => setRefineMode("add")}>Add floor</button>
              <button type="button" className={`rounded-lg px-2 py-1 text-[11px] font-semibold ${refineMode === "erase" ? "bg-white text-ink" : "bg-black/55 text-white"}`} onClick={() => setRefineMode("erase")}>Erase</button>
              <button type="button" className={`rounded-lg px-2 py-1 text-[11px] font-semibold ${refineMode === "quad" ? "bg-white text-ink" : "bg-black/55 text-white"}`} onClick={() => setRefineMode("quad")}>Perspective</button>
            </div>
          ) : null}
        </section>

        <aside className="flex min-h-0 w-full flex-1 flex-col border-t border-line bg-white lg:h-full lg:w-[360px] lg:flex-none lg:overflow-y-auto lg:border-l lg:border-t-0" data-testid="visualizer-sidebar">
          <div className="shrink-0 border-b border-line px-3 py-2 lg:hidden" data-testid="mobile-swatch-strip">
            <button type="button" className="flex w-full items-center gap-2 rounded-lg border border-line bg-white px-2 py-1.5 text-left" data-testid="mobile-swatch-open" onClick={() => { setTab("blends"); document.querySelector("[data-testid=blend-search]")?.scrollIntoView({ behavior: "smooth", block: "center" }); }}>
              <span className="block h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-line">
                {selected?.image ? <img alt="" src={selected.image} className="h-full w-full object-cover" /> : <span className="block h-full w-full" style={{ background: selected?.colors[0] ?? "#ccc" }} />}
              </span>
              <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{selected?.name ?? "Pick a color"}</span>
              <span className="text-muted">▾</span>
            </button>
          </div>
          <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto p-3">
            <label className="grid gap-1 text-[12px] font-semibold">
              Floor type
              <select className="h-9 rounded-lg border border-line px-2" value={system} onChange={(event) => { setSystem(event.target.value as FloorSystemId); setTab("blends"); }} data-testid="floor-system">
                {config.systems.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            {system === "flake" || tab === "customize" ? (
              <label className="grid gap-1 text-[12px] font-semibold">
                Chip size
                <select className="h-9 rounded-lg border border-line px-2" value={chipSize} onChange={(event) => setChipSize(event.target.value as typeof chipSize)} data-testid="chip-size">
                  {FLAKE_CHIP_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
                </select>
              </label>
            ) : null}
            <label className="grid gap-1 text-[12px] font-semibold">
              Color family
              <select className="h-9 rounded-lg border border-line px-2" value={filter ?? ""} onChange={(event) => setFilter((event.target.value || null) as typeof filter)} data-testid="color-family">
                <option value="">All colors</option>
                {COLOR_FILTERS.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            <input className="h-9 rounded-lg border border-line px-2 text-sm" placeholder="Search blends" value={query} onChange={(event) => setQuery(event.target.value)} data-testid="blend-search" />
            <div className="flex gap-2">
              <button type="button" className={`flex-1 rounded-lg border px-2 py-1.5 text-[12px] font-bold ${tab === "blends" ? "border-ink" : "border-line"}`} onClick={() => setTab("blends")}>Blends</button>
              <button type="button" className={`flex-1 rounded-lg border px-2 py-1.5 text-[12px] font-bold ${tab === "customize" ? "border-ink" : "border-line"}`} data-testid="customize-tab" onClick={() => { setSystem("flake"); setTab("customize"); }}>Custom</button>
            </div>
            {tab === "blends" ? (
              <>
                {selected ? (
                  <div className="overflow-hidden rounded-xl border border-line" data-testid="active-blend">
                    {selected.image ? <img alt="" src={selected.image} className="h-28 w-full object-cover" /> : selected.system === "flake" ? <div className="grid h-28 place-items-center bg-[#eceff2] text-[11px] text-muted">Flake preview</div> : <div className="flex h-28">{selected.colors.map((color) => <span key={color} className="flex-1" style={{ background: color }} />)}</div>}
                    <p className="px-3 py-2 text-sm font-bold">{selected.name}</p>
                  </div>
                ) : null}
                {blends.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-line px-3 py-6 text-center" data-testid="blend-search-empty">
                    <p className="text-sm font-semibold">No matching floors found</p>
                    <button type="button" className="mt-3 min-h-11 rounded-lg border border-line px-3 py-2 text-[12px] font-semibold" data-testid="clear-blend-search" onClick={() => { setQuery(""); setFilter(null); }}>Clear search</button>
                  </div>
                ) : (
                  system === "flake" ? (
                  <div className="grid gap-4" data-testid="flake-sections">
                    {flakeSections.map((section) => (
                      <section key={section.id} data-testid={`flake-section-${section.id}`}>
                        <h3 className="mb-2 text-[12px] font-bold uppercase tracking-wide text-ink">{section.title}</h3>
                        <div className="grid grid-cols-2 gap-2">
                          {section.items.map((blend) => (
                            <button key={blend.id} type="button" className={`rounded-lg border p-1.5 text-left ${blend.id === selected?.id ? "border-ink ring-2 ring-ink/15" : "border-line"}`} data-testid={`blend-${blend.id}`} onClick={() => setBlendId(blend.id)}>
                              {blend.image ? <img alt="" src={blend.image} className="h-16 w-full rounded object-cover" /> : <span className="grid h-16 place-items-center rounded bg-[#eceff2] text-[10px] text-muted">Flake</span>}
                              <span className="mt-1 block text-[11px] font-semibold">{blend.name}</span>
                            </button>
                          ))}
                        </div>
                      </section>
                    ))}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    {blends.map((blend) => (
                      <button key={blend.id} type="button" className={`rounded-lg border p-1.5 text-left ${blend.id === selected?.id ? "border-ink ring-2 ring-ink/15" : "border-line"}`} data-testid={`blend-${blend.id}`} onClick={() => setBlendId(blend.id)}>
                        {blend.image ? <img alt="" src={blend.image} className="h-16 w-full rounded object-cover" /> : <span className="flex h-16 overflow-hidden rounded">{blend.colors.map((color) => <span key={color} className="flex-1" style={{ background: color }} />)}</span>}
                        <span className="mt-1 block text-[11px] font-semibold">{blend.name}</span>
                      </button>
                    ))}
                  </div>
                )
                )}
              </>
            ) : (
              <div className="grid gap-3" data-testid="custom-blend-builder">
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="flex-1 rounded-lg border border-line px-3 py-2 text-[12px] font-bold disabled:opacity-50"
                    data-testid="add-chip-color"
                    disabled={chips.length >= MAX_CUSTOM_BLEND_CHIPS}
                    onClick={() => setPicker({ mode: "add" })}
                  >
                    + Add Color
                  </button>
                  <button
                    type="button"
                    className="rounded-lg border border-line px-3 py-2 text-[12px] font-bold"
                    data-testid="reset-custom-blend"
                    onClick={() => {
                      setChipSize('1/4"');
                      setChips(defaultCustomBlendChips());
                    }}
                  >
                    Reset
                  </button>
                </div>
                <p className="text-[11px] text-muted">{chips.length} of {MAX_CUSTOM_BLEND_CHIPS} colors · 124 Torginol flake colors</p>
                {chips.map((chip, index) => (
                  <div key={`${chip.hex}-${chip.name}-${index}`} className="grid grid-cols-[auto_1fr_auto] items-center gap-2" data-testid={`custom-chip-row-${index}`} data-chip-name={chip.name} data-chip-hex={chip.hex}>
                    <button
                      type="button"
                      className="h-11 w-11 rounded-lg border border-line"
                      style={{ background: chip.hex }}
                      aria-label={`Change ${chip.name}`}
                      data-testid={`custom-chip-swatch-${index}`}
                      onClick={() => setPicker({ mode: "swap", index })}
                    />
                    <div>
                      <button
                        type="button"
                        className="mb-1 flex h-9 w-full items-center justify-between rounded border border-line px-2 text-left text-[12px] font-semibold"
                        data-testid={`custom-chip-select-${index}`}
                        onClick={() => setPicker({ mode: "swap", index })}
                      >
                        <span className="truncate">{chip.name}</span>
                        <span className="text-muted">Change</span>
                      </button>
                      <input
                        type="range"
                        min={1}
                        max={100}
                        value={chip.percent}
                        aria-label={`${chip.name} percentage`}
                        data-testid={`custom-chip-slider-${index}`}
                        onChange={(event) => {
                          const percent = Number(event.target.value);
                          rebalance(chips.map((item, i) => (i === index ? { ...item, percent } : item)));
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      className="text-[12px] text-attention disabled:opacity-40"
                      data-testid={`custom-chip-delete-${index}`}
                      disabled={chips.length <= 1}
                      onClick={() => {
                        if (chips.length <= 1) return;
                        rebalance(chips.filter((_, i) => i !== index));
                      }}
                    >
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>

      {roomOpen ? (
        <div className="fixed inset-0 z-40 grid place-items-center bg-black/45 p-4" role="dialog" aria-modal="true" data-testid="room-picker">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-bold">Choose a Room</h2>
              {room || uploadSrc ? <button type="button" onClick={() => setRoomOpen(false)}>Close</button> : null}
            </div>
            <p className="mt-1 text-sm text-muted">Try a sample photo, or upload a picture of your own concrete.</p>
            <h3 className="mt-4 text-sm font-bold">Try a Sample Room</h3>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {config.rooms.map((item) => (
                <button key={item.id} type="button" className="relative overflow-hidden rounded-xl border border-line text-left" data-testid={`room-${item.id}`} onClick={() => { setRoom(item); setUploadSrc(null); setUploadFile(null); uploadSceneRef.current = null; setRefineOpen(false); setNotice(""); setRoomOpen(false); setSplit(0); }}>
                  <img alt="" src={item.image} className="h-24 w-full object-cover bg-[#d9dee3]" />
                  <span className="block px-2 py-1.5 text-[12px] font-semibold">{item.label}</span>
                </button>
              ))}
            </div>
            <h3 className="mt-4 text-sm font-bold">Upload Your Floor</h3>
            {uploadError ? <p className="mt-2 rounded-lg bg-[#fff1f0] px-3 py-2 text-sm font-semibold text-attention" data-testid="upload-error" role="alert">{uploadError}</p> : null}
            <label className="mt-2 flex min-h-11 cursor-pointer items-center justify-center rounded-xl border border-dashed border-line px-3 py-6 text-sm">
              Upload a garage, patio, or concrete photo
              <input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" data-testid="upload-floor" onChange={(event) => void onUpload(event.target.files, event.target)} />
            </label>
          </div>
        </div>
      ) : null}

      <FlakeColorPicker
        open={picker != null}
        title={picker?.mode === "swap" ? "Change flake color" : "Add flake color"}
        selectedCode={picker?.mode === "swap" ? chips[picker.index]?.name.split(" ")[0] ?? null : null}
        onClose={() => setPicker(null)}
        onPick={applyPickedColor}
      />

      {quoteOpen ? (
        <div className="fixed inset-0 z-40 overflow-auto bg-ink/70 p-4 pt-6" role="dialog" aria-modal="true" data-testid="instant-quote-dialog">
          <div className="mx-auto max-w-3xl rounded-2xl bg-white p-3 shadow-xl">
            <div className="mb-2 flex justify-end">
              <button type="button" className="min-h-11 rounded-lg border border-line px-3 text-sm font-semibold text-ink" data-testid="close-instant-quote" onClick={() => setQuoteOpen(false)}>Close quote</button>
            </div>
            <InstantQuoteWidget slug={slug} blendName={selected?.name} system={tab === "customize" ? "flake" : system} />
          </div>
        </div>
      ) : null}

      {leadOpen ? (
        <LeadModal
          accent={accent}
          preview={leadPreview}
          blendName={selected?.name ?? "Floor"}
          roomLabel={roomLabel}
          onClose={() => setLeadOpen(false)}
          onSaved={(result) => { setLeadOpen(false); setDone(result); }}
          slug={slug}
          companyName={config.company.name}
          payload={{
            roomId: room?.id ?? null,
            roomLabel,
            roomType: roomLabel,
            floorSystem: tab === "customize" ? "flake" : system,
            blendId: tab === "customize" ? undefined : selected?.id,
            ...(recipe ? { customBlend: recipe } : {}),
            previewBase64: leadPreview || undefined,
            photoBase64: uploadFile,
          }}
        />
      ) : null}

      {done ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4" data-testid="lead-confirmation">
          <div className="w-full max-w-md rounded-2xl bg-white p-5">
            <h2 className="font-display text-xl font-bold">Design saved</h2>
            <p className="mt-2 text-sm">{config.company.name} received your request as lead {done.leadNumber}.</p>
            <p className="mt-2 text-sm text-muted">{done.roomLabel} · {done.blendName}</p>
            <div className="mt-4 flex gap-2">
              <button type="button" className="rounded-lg border border-line px-3 py-2 text-sm font-semibold" onClick={download}>Download Design</button>
              <button type="button" className="rounded-lg px-3 py-2 text-sm font-bold text-white" style={{ background: accent }} onClick={() => setDone(null)}>Close</button>
            </div>
          </div>
        </div>
      ) : null}
      {embed ? <p className="sr-only">Embedded floor visualizer</p> : null}
    </div>
  );
}

function LeadModal({
  accent, preview, blendName, roomLabel, onClose, onSaved, slug, payload, companyName,
}: {
  accent: string;
  preview: string;
  blendName: string;
  roomLabel: string;
  slug: string;
  companyName: string;
  payload: Record<string, unknown>;
  onClose: () => void;
  onSaved: (result: { leadNumber: string; blendName: string; roomLabel: string }) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4" data-testid="lead-modal" onClick={onClose}>
      <form
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-4"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          setBusy(true);
          setError("");
          void fetch(`${API_URL}/public/visualizer/${encodeURIComponent(slug)}/leads`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              ...payload,
              name: form.get("name"),
              phone: form.get("phone"),
              email: form.get("email"),
              address1: form.get("address1"),
              squareFeet: form.get("squareFeet"),
              roomType: form.get("roomType"),
              sharePhoto: form.get("sharePhoto") === "on",
              smsConsent: form.get("smsConsent") === "on",
              callConsent: form.get("callConsent") === "on",
              emailConsent: form.get("emailConsent") === "on",
            }),
          }).then(async (response) => {
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error?.message || "The request didn't send.");
            onSaved({ leadNumber: data.leadNumber, blendName, roomLabel });
          }).catch((err: Error) => setError(err.message)).finally(() => setBusy(false));
        }}
      >
        <div className="flex items-start justify-between gap-2">
          <h2 className="font-display text-xl font-bold">Save Design & Get Free Estimate</h2>
          <button type="button" className="grid min-h-11 min-w-11 place-items-center rounded-lg px-3 text-sm font-semibold" onClick={onClose}>Close</button>
        </div>
        {preview ? <img alt="Your floor preview" src={preview} className="mt-3 h-36 w-full rounded-lg object-cover" /> : null}
        <p className="mt-2 text-sm text-muted">{roomLabel} · {blendName}</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <label className="grid gap-1 text-[12px] font-semibold sm:col-span-2">Name<input required name="name" className="h-9 rounded-lg border border-line px-2" data-testid="lead-name" /></label>
          <label className="grid gap-1 text-[12px] font-semibold">Phone<input required name="phone" className="h-9 rounded-lg border border-line px-2" data-testid="lead-phone" /></label>
          <label className="grid gap-1 text-[12px] font-semibold">Email<input required type="email" name="email" className="h-9 rounded-lg border border-line px-2" data-testid="lead-email" /></label>
          <label className="grid gap-1 text-[12px] font-semibold sm:col-span-2">Property address or city<input name="address1" className="h-11 rounded-lg border border-line px-2" /></label>
          <label className="grid gap-1 text-[12px] font-semibold">Approximate sq ft<input name="squareFeet" inputMode="decimal" className="h-11 rounded-lg border border-line px-2" /></label>
          <label className="grid gap-1 text-[12px] font-semibold sm:col-span-2">Room type<input name="roomType" defaultValue={roomLabel} className="h-9 rounded-lg border border-line px-2" /></label>
        </div>
        <label className="mt-3 flex min-h-11 items-center gap-3 text-[12px] leading-snug"><input type="checkbox" name="sharePhoto" className="h-5 w-5 shrink-0" /> Share floor photo for estimate prep</label>
        <label className="mt-2 flex items-start gap-2 text-[12px] leading-snug"><input type="checkbox" name="smsConsent" className="mt-0.5 h-5 w-5 shrink-0" /> {smsConsentDisclosure(companyName)}</label>
        <label className="mt-2 flex items-start gap-2 text-[12px] leading-snug"><input type="checkbox" name="callConsent" className="mt-0.5 h-5 w-5 shrink-0" /> {floridaCallConsentDisclosure(companyName)}</label>
        <label className="mt-2 flex items-start gap-2 text-[12px] leading-snug"><input type="checkbox" name="emailConsent" className="mt-0.5 h-5 w-5 shrink-0" /> {emailConsentDisclosure(companyName)}</label>
        {error ? <p className="mt-2 text-sm text-attention">{error}</p> : null}
        <button type="submit" disabled={busy} className="mt-4 w-full rounded-lg py-2 text-sm font-bold text-white" style={{ background: accent }} data-testid="submit-lead">{busy ? "Sending…" : "Get my free estimate"}</button>
      </form>
    </div>
  );
}
