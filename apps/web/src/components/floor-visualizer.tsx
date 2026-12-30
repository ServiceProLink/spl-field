"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { BeforeAfterSlider } from "@/components/before-after-slider";
import { Button } from "@/components/ui/button";
import { OptionPicker } from "@/components/option-picker";
import { API_URL, api, getToken } from "@/lib/api";
import { detectUploadScene, renderVisualizerCanvas, type UploadScene } from "@/lib/public-visualizer-render";
import { prepareVisualizerPhoto, requestFloorSegment, sceneFromSegment } from "@/lib/public-visualizer-segment";
import type { FloorBlend } from "@serviceprolink/shared";

type Swatch = { id: string; name: string; colors: string[]; preset: boolean; image?: string };
type Surface = { id: string; label: string };
type Visualization = {
  id: string;
  surfaceLabel: string;
  swatchName: string;
  mode: string;
  attached: boolean;
  caption: string;
};

function imageUrl(id: string, side: "before" | "after") {
  return `${API_URL}/visualizer/${id}/${side}/content?access_token=${encodeURIComponent(getToken() ?? "")}`;
}

function SwatchChip({ swatch, selected, onSelect }: { swatch: Swatch; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`rounded-lg border p-2 text-left ${selected ? "border-accent ring-2 ring-accent/30" : "border-line"}`}
      data-testid={`swatch-${swatch.id}`}
    >
      {swatch.image ? (
        <img alt="" src={swatch.image} className="h-10 w-full rounded object-cover" />
      ) : (
        <span className="flex h-10 overflow-hidden rounded">
          {swatch.colors.map((color) => (
            <span key={color} className="flex-1" style={{ background: color }} />
          ))}
        </span>
      )}
      <span className="mt-1 block text-[11px] font-semibold">{swatch.name}</span>
    </button>
  );
}

export function FloorVisualizer({
  estimateId,
  leadId,
  jobId,
  onAttached,
}: {
  estimateId?: string;
  leadId?: string;
  jobId?: string;
  onAttached?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [swatches, setSwatches] = useState<Swatch[]>([]);
  const [surfaces, setSurfaces] = useState<Surface[]>([]);
  const [surfaceType, setSurfaceType] = useState("garage");
  const [swatchId, setSwatchId] = useState("stock_fortress");
  const [file, setFile] = useState<{ name: string; contentType: string; dataBase64: string } | null>(null);
  const [preview, setPreview] = useState<Visualization | null>(null);
  const [history, setHistory] = useState<Visualization[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [detectingFloor, setDetectingFloor] = useState(false);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const uploadSceneRef = useRef<UploadScene | null>(null);
  const photoImageRef = useRef<HTMLImageElement | null>(null);

  const listPath = estimateId ? `/estimates/${estimateId}/visualizations` : leadId ? `/leads/${leadId}/visualizations` : jobId ? `/jobs/${jobId}/visualizations` : "";

  async function load() {
    const catalog = await api<{ swatches: Swatch[]; surfaces: Surface[] }>("/visualizer/swatches");
    setSwatches(catalog.swatches);
    setSurfaces(catalog.surfaces);
    if (catalog.swatches[0] && !catalog.swatches.some((item) => item.id === swatchId)) setSwatchId(catalog.swatches[0].id);
    if (listPath) {
      const listed = await api<{ visualizations: Visualization[] }>(listPath);
      setHistory(listed.visualizations);
    }
  }

  useEffect(() => {
    if (!open) return;
    void load().catch((err: Error) => setError(err.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, listPath]);

  const selected = useMemo(() => swatches.find((item) => item.id === swatchId) ?? swatches[0], [swatches, swatchId]);

  async function onPick(fileList: FileList | null) {
    const next = fileList?.[0];
    if (!next) return;
    if (next.size > 8_000_000) {
      setError("Photos need to be under 8 MB.");
      return;
    }
    const rawUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error("That photo couldn't be read."));
      reader.readAsDataURL(next);
    });
    const dataBase64 = await prepareVisualizerPhoto(rawUrl);
    setFile({ name: next.name, contentType: "image/jpeg", dataBase64 });
    uploadSceneRef.current = null;
    photoImageRef.current = null;
    setPreview(null);
    setError("");
    setDetectingFloor(true);
    setNotice("Detecting floor...");
    try {
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const loaded = new Image();
        loaded.onload = () => resolve(loaded);
        loaded.onerror = () => reject(new Error("That photo couldn't be loaded."));
        loaded.src = dataBase64;
      });
      photoImageRef.current = image;
      const result = await requestFloorSegment(dataBase64);
      uploadSceneRef.current = await sceneFromSegment(image, result);
      setNotice("Floor detected. Switch flake colors instantly.");
    } catch {
      if (photoImageRef.current) uploadSceneRef.current = detectUploadScene(photoImageRef.current);
      setNotice("Floor detected. Switch flake colors instantly.");
    } finally {
      setDetectingFloor(false);
    }
  }

  useEffect(() => {
    if (!open || !file || !selected) return;
    let cancelled = false;
    void (async () => {
      const image = photoImageRef.current ?? await new Promise<HTMLImageElement>((resolve, reject) => {
        const next = new Image();
        next.onload = () => resolve(next);
        next.onerror = () => reject(new Error("That photo couldn't be loaded."));
        next.src = file.dataBase64;
      });
      if (cancelled) return;
      photoImageRef.current = image;
      if (!uploadSceneRef.current) {
        if (detectingFloor) return;
        uploadSceneRef.current = detectUploadScene(image);
      }
      const canvas = previewCanvasRef.current;
      if (!canvas) return;
      const blend: FloorBlend = {
        id: selected.id,
        name: selected.name,
        system: "flake",
        colors: selected.colors,
        filters: ["Neutral"],
        image: selected.image,
        preset: selected.preset,
      };
      const offscreen = document.createElement("canvas");
      await renderVisualizerCanvas(offscreen, { image, blend, system: "flake", uploadScene: uploadSceneRef.current });
      if (cancelled) return;
      canvas.width = offscreen.width;
      canvas.height = offscreen.height;
      canvas.getContext("2d")?.drawImage(offscreen, 0, 0);
    })().catch((err: Error) => setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [open, file, selected, detectingFloor]);

  async function generate() {
    if (!file) {
      setError("Upload or snap a photo of the bare concrete first.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await api<{ visualization: Visualization }>("/visualizer/generate", {
        method: "POST",
        body: JSON.stringify({ estimateId, leadId, jobId, surfaceType, swatchId: selected?.id ?? swatchId, contentType: file.contentType, dataBase64: file.dataBase64 }),
      });
      setPreview(data.visualization);
      setNotice(data.visualization.mode === "mock" ? "Preview ready. This server is using the local mock coating because no OpenAI image key is set." : "Preview ready.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The preview didn't generate.");
    } finally {
      setBusy(false);
    }
  }

  async function attach(id: string) {
    setBusy(true);
    setError("");
    try {
      await api(`/visualizer/${id}/attach`, { method: "POST", body: JSON.stringify(estimateId ? { estimateId } : {}) });
      setNotice("Attached to the estimate. The customer link shows the before/after pair with an Illustrative preview caption.");
      setPreview((current) => (current && current.id === id ? { ...current, attached: true } : current));
      await load();
      onAttached?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The preview wasn't attached.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button type="button" size="sm" variant="outline" data-testid="visualize-floor" onClick={() => setOpen(true)}>
        Visualize Floor
      </Button>
      {open ? (
        <div className="fixed inset-0 z-[2000] grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" data-testid="floor-visualizer">
          <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-xl bg-white p-4 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-medium">Visualize Floor</h2>
                <p className="text-[12px] text-muted">Snap or upload bare concrete, then switch Torginol 1/4&quot; flake blends instantly. Generate preview saves the coated photo to this estimate or job.</p>
              </div>
              <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
                Close
              </Button>
            </div>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <label className="grid gap-1 text-[12px]">
                Surface type
                <select className="h-9 rounded-lg border border-line px-2" value={surfaceType} onChange={(event) => setSurfaceType(event.target.value)}>
                  {(surfaces.length ? surfaces : [{ id: "garage", label: "Garage" }]).map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-[12px]">
                Bare concrete photo
                <input className="text-[12px]" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(event) => void onPick(event.target.files)} />
                {file ? <span className="text-muted">{file.name}</span> : <span className="text-muted">JPEG, PNG, or WebP under 8 MB.</span>}
              </label>
            </div>
            <div className="mt-3">
              <OptionPicker
                label="Flake blend"
                options={swatches.map((swatch) => ({ id: swatch.id, label: swatch.name, swatch: swatch.colors[0] }))}
                value={selected?.id ?? swatchId}
                onChange={(id) => { if (id) setSwatchId(id); }}
                allowEmpty={false}
                emptyLabel="Flake blend"
                searchable
                testId="field-visualizer-swatch"
              />
              {selected ? <div className="mt-2"><SwatchChip swatch={selected} selected onSelect={() => undefined} /></div> : null}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" disabled={busy} onClick={() => void generate()}>
                {busy ? "Generating…" : "Generate preview"}
              </Button>
              {preview ? (
                <Button type="button" variant="outline" disabled={busy || preview.attached} onClick={() => void attach(preview.id)}>
                  {preview.attached ? "Attached" : "Attach to Estimate"}
                </Button>
              ) : null}
            </div>
            {error ? <p className="mt-2 text-[12px] text-attention">{error}</p> : null}
            {notice ? <p className="mt-2 text-[12px]" data-testid={detectingFloor ? "detecting-floor" : "floor-notice"}>{notice}</p> : null}
            {file ? (
              <div className="mt-3">
                <canvas ref={previewCanvasRef} className="h-auto w-full rounded-lg border border-line" data-testid="field-visualizer-canvas" />
                <p className="mt-1 text-[11px] text-muted">Illustrative preview · {selected?.name ?? "Flake"} · {surfaces.find((item) => item.id === surfaceType)?.label ?? "Floor"}. Existing expansion and control joints stay visible.</p>
              </div>
            ) : null}
            {preview ? (
              <div className="mt-3">
                <BeforeAfterSlider beforeSrc={imageUrl(preview.id, "before")} afterSrc={imageUrl(preview.id, "after")} beforeAlt="Bare concrete" afterAlt={`${preview.swatchName} coated floor`} />
              </div>
            ) : null}
            {history.length ? (
              <div className="mt-4">
                <p className="text-[12px] font-medium">Recent previews</p>
                <ul className="mt-2 space-y-3">
                  {history.map((item) => (
                    <li key={item.id} className="rounded-lg border border-line p-2">
                      <BeforeAfterSlider beforeSrc={imageUrl(item.id, "before")} afterSrc={imageUrl(item.id, "after")} />
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span>
                          {item.swatchName} · {item.surfaceLabel}
                          {item.attached ? " · on the customer estimate" : ""}
                        </span>
                        {!item.attached ? (
                          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void attach(item.id)}>
                            Attach to Estimate
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
