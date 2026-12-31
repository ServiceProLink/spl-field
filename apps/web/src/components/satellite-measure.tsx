"use client";

/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useMemo, useRef, useState } from "react";
import { areaLinearFt, calculateMaterials, cutoutSqFt, geometrySqFt, MEASURE_KINDS, netCoatableSqFt, totalLinearFt, totalSqFt, type GeoPoint, type MeasureKind, type MeasuredArea } from "@serviceprolink/shared";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { addressLine, type MapAddress } from "@/components/address-map";
import { AR_MEASURE_FLAG, arMeasureAvailability, measureWithAr } from "@/lib/arMeasure";
import { ESRI_ATTRIBUTION, esriTileUrl } from "@/lib/esriImagery";

type Located = { found: true; lat: number; lng: number; precision: string; source?: string; confidence?: "high" | "medium" | "low"; interpolated?: boolean; warning?: string | null } | { found: false; reason: string };
type SavedPin = { lat: number; lng: number; status: "confirmed" | "moved" } | null;
type TargetLine = { name: string; unit?: string | null; qty: number };
type BookItem = { id: string; name: string; unit: string; unitPrice: number };
type DraftCutout = { id: string; label: string; points: GeoPoint[] };
type Draft = { id: string; label: string; kind: MeasureKind; points: GeoPoint[]; cutouts: DraftCutout[] };

const COLORS = ["#ffcc00", "#00e5ff", "#ff5cf0", "#7CFF4F", "#ff8a3d", "#b18cff"];
/** Esri World Imagery through the SPL Field API proxy. Tokens never reach the browser. */
const IMAGERY = {
  attribution: ESRI_ATTRIBUTION,
  name: "Esri World Imagery",
};

function fmt(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 1 });
}
function newId(): string {
  return `area_${Math.random().toString(36).slice(2, 10)}`;
}
function sq(points: GeoPoint[]): number {
  return points.length >= 3 ? geometrySqFt({ type: "geo", points }) : 0;
}
function netOf(area: Draft): number {
  const gross = sq(area.points);
  const holes = cutoutSqFt(area.cutouts.map((cutout) => ({ id: cutout.id, label: cutout.label, geometry: { type: "geo", points: cutout.points } })));
  return netCoatableSqFt(gross, holes);
}

export function SatelliteMeasure({
  estimateId,
  leadId,
  optionId,
  address,
  lines,
  items,
  canApply,
  beforeApply,
  onApplied,
  onClose,
}: {
  estimateId?: string;
  leadId?: string;
  optionId: string;
  address: MapAddress;
  lines: TargetLine[];
  items: BookItem[];
  canApply: boolean;
  /** Saves unsaved line edits first so row numbers match the server. Return false to stop. */
  beforeApply: () => Promise<boolean>;
  onApplied: (text: string) => void;
  onClose: () => void;
}) {
  const measurePath = leadId && !estimateId ? `/leads/${leadId}/measurements` : `/estimates/${estimateId}/measurements`;
  const pinPath = estimateId ? `/estimates/${estimateId}/pin` : null;
  const host = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const LRef = useRef<any>(null);
  const layerRef = useRef<any>(null);
  const [ready, setReady] = useState(false);
  const [mapNote, setMapNote] = useState("");
  // The pin: where the map thinks the house is (or where the estimator put it). Tracing waits until it is confirmed.
  const markerRef = useRef<any>(null);
  const pinPos = useRef<{ lat: number; lng: number } | null>(null);
  const [pinState, setPinState] = useState<"loading" | "confirm" | "saved">("loading");
  const [pinWarning, setPinWarning] = useState<{ strong: boolean; text: string } | null>(null);
  const [pinStatus, setPinStatus] = useState<"confirmed" | "moved" | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  const [areas, setAreas] = useState<Draft[]>([]);
  // AR / manual areas saved elsewhere: kept and counted, never dropped when satellite traces are saved.
  const [otherAreas, setOtherAreas] = useState<MeasuredArea[]>([]);
  const [history, setHistory] = useState<{ id: string; totalSqFt: number; totalLinearFt: number; areaCount: number; createdAt: string }[]>([]);
  const [includePrimer, setIncludePrimer] = useState(false);
  const [manualSqFt, setManualSqFt] = useState("");
  const [drawing, setDrawing] = useState<GeoPoint[] | null>(null);
  const [cutoutFor, setCutoutFor] = useState<string | null>(null);
  const [cutoutLabel, setCutoutLabel] = useState("Pool");
  const [newKind, setNewKind] = useState<MeasureKind>("driveway");
  const [editing, setEditing] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const sqftLineIndex = lines.findIndex((line) => (line.unit ?? "").toLowerCase().includes("sq"));
  const [target, setTarget] = useState<string>(sqftLineIndex >= 0 ? `line:${sqftLineIndex}` : items[0] ? `item:${items[0].id}` : "");
  const drawingRef = useRef<GeoPoint[] | null>(null);
  drawingRef.current = drawing;

  const draftAreas = useMemo(() => [
    ...areas.map((area) => ({ id: area.id, kind: area.kind, sqFt: netOf(area), geometry: { type: "geo" as const, points: area.points }, cutouts: area.cutouts.map((cutout) => ({ id: cutout.id, label: cutout.label, geometry: { type: "geo" as const, points: cutout.points } })) })),
    ...otherAreas,
  ], [areas, otherAreas]);
  const total = useMemo(() => totalSqFt(draftAreas), [draftAreas]);
  const linear = useMemo(() => totalLinearFt(draftAreas), [draftAreas]);
  const calc = useMemo(() => (total > 0 || Number(manualSqFt) > 0 ? calculateMaterials({ sqFt: total || Number(manualSqFt) || 0, linearFt: linear, includePrimer }) : null), [total, linear, includePrimer, manualSqFt]);
  const ar = useMemo(() => arMeasureAvailability(), []);
  const line = addressLine(address);

  // Load saved areas + center the map on the job address.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [saved, savedPin] = await Promise.all([
        api<{ areas: MeasuredArea[]; history?: { id: string; totalSqFt: number; totalLinearFt: number; areaCount: number; createdAt: string }[] }>(measurePath).catch(() => ({ areas: [] as MeasuredArea[], history: [] })),
        pinPath ? api<{ pin: SavedPin }>(pinPath).then((r) => r.pin).catch(() => null as SavedPin) : Promise.resolve(null as SavedPin),
      ]);
      // A saved pin always wins: the same house opens every time, with no address lookup.
      const spot: Located = savedPin
        ? { found: true, lat: savedPin.lat, lng: savedPin.lng, precision: "address", source: "saved", confidence: "high", interpolated: false, warning: null }
        : line ? await api<Located>(`/geocode/locate?q=${encodeURIComponent(line)}`).catch(() => ({ found: false, reason: "lookup_failed" }) as Located) : { found: false, reason: "no_address" };
      const drafts = saved.areas.filter((area) => area.geometry.type === "geo").map((area) => ({ id: area.id, label: area.label, kind: area.kind, points: (area.geometry as { points: GeoPoint[] }).points, cutouts: (area.cutouts ?? []).filter((cutout) => cutout.geometry.type === "geo").map((cutout) => ({ id: cutout.id, label: cutout.label, points: (cutout.geometry as { points: GeoPoint[] }).points })) }));
      setAreas(drafts);
      setOtherAreas(saved.areas.filter((area) => area.geometry.type !== "geo"));
      setHistory(saved.history ?? []);
      const L = await loadLeaflet().catch(() => null);
      if (cancelled || !host.current) return;
      if (!L) { setMapNote("The map didn't load. Check the connection and reopen."); return; }
      LRef.current = L;
      const map = L.map(host.current, { maxZoom: 21, zoomControl: true, doubleClickZoom: false });
      mapRef.current = map;
      let initialTiles = "";
      let initialLabels = "";
      try {
        [initialTiles, initialLabels] = await Promise.all([esriTileUrl("tile"), esriTileUrl("labels")]);
      } catch {
        setMapNote("Some imagery tiles didn't load. Zoom out a step or try again.");
      }
      if (cancelled) { map.remove(); return; }
      const tiles = L.tileLayer(initialTiles, { attribution: IMAGERY.attribution, maxZoom: 21, maxNativeZoom: 19 });
      tiles.on("tileerror", () => setMapNote("Some imagery tiles didn't load. Zoom out a step or try again."));
      if (initialTiles) tiles.addTo(map);
      const labels = L.tileLayer(initialLabels, { maxZoom: 21, maxNativeZoom: 19, opacity: 0.8 });
      if (initialLabels) labels.addTo(map);
      const refreshTiles = setInterval(() => {
        void Promise.all([esriTileUrl("tile"), esriTileUrl("labels")]).then(([tileUrl, labelUrl]) => {
          if (cancelled) return;
          tiles.setUrl(tileUrl);
          labels.setUrl(labelUrl);
          if (!map.hasLayer(tiles)) tiles.addTo(map);
          if (!map.hasLayer(labels)) labels.addTo(map);
        }).catch(() => undefined);
      }, 8 * 60_000);
      map.on("unload", () => clearInterval(refreshTiles));
      layerRef.current = L.layerGroup().addTo(map);
      // The dialog lays out after the map is created; keep Leaflet's size in step so every tile loads.
      const observer = new ResizeObserver(() => map.invalidateSize());
      observer.observe(host.current);
      map.on("unload", () => observer.disconnect());
      setTimeout(() => map.invalidateSize(), 50);
      let skipPinZoom = 0;
      const start = spot.found ? { lat: spot.lat, lng: spot.lng } : { lat: 30.4213, lng: -87.2169 };
      pinPos.current = start;
      const pinHtml = `<span data-testid="house-pin" class="spl-house-pin" title="${(line || "Job address").replace(/"/g, "&quot;")}"><svg viewBox="0 0 28 40" width="28" height="40" aria-hidden="true"><path d="M14 0C7.4 0 2 5.4 2 12.2 2 21.5 14 40 14 40s12-18.5 12-27.8C26 5.4 20.6 0 14 0z" fill="#c41e3a"/><circle cx="14" cy="13" r="5.5" fill="#fff"/></svg></span>`;
      const marker = L.marker([start.lat, start.lng], {
        draggable: true,
        keyboard: false,
        zIndexOffset: 1200,
        icon: L.divIcon({ className: "", html: pinHtml, iconSize: [28, 40], iconAnchor: [14, 40] }),
      }).addTo(map);
      markerRef.current = marker;
      // Dragging the pin onto the right roof saves it for this estimate straight away.
      marker.on("dragend", () => {
        const ll = marker.getLatLng();
        pinPos.current = { lat: ll.lat, lng: ll.lng };
        void persistPin(true);
      });
      // Zoom stays on the pin so the correct building remains in view.
      map.on("zoomend", () => {
        if (skipPinZoom > 0) {
          skipPinZoom -= 1;
          return;
        }
        if (pinPos.current) map.panTo([pinPos.current.lat, pinPos.current.lng], { animate: false });
      });
      skipPinZoom += 1;
      map.setView([start.lat, start.lng], spot.found && spot.precision === "address" ? 20 : spot.found ? 17 : 13);
      if (!pinPath) {
        setPinState("saved");
        setPinStatus("confirmed");
        setMapNote("Lead pre-quote. Drag the pin onto the right house if the lookup is off, then trace.");
      } else if (savedPin) {
        setPinState("saved");
        setPinStatus(savedPin.status);
        setMapNote("Saved pin for this estimate. Drag it if it's on the wrong house.");
      } else if (spot.found) {
        setPinState("confirm");
        const weak = spot.confidence !== "high" || spot.interpolated === true || spot.precision !== "address";
        setPinWarning({ strong: weak, text: weak ? (spot.warning || "This pin is only a best guess. Check it against the roof and drag it onto the right house.") : "Check the pin is on the right house, then confirm it. Drag it if it's off." });
        setMapNote(weak ? "Pin is an estimate. Confirm it or drag it to the right house before tracing." : "Confirm the pin is on the right house before tracing.");
      } else {
        setPinState("confirm");
        setPinWarning({ strong: true, text: line ? "We couldn't find that address on the map. Zoom to the property, drag the pin onto the house, then confirm." : "This estimate has no address yet. Zoom to the property, drag the pin onto the house, then confirm." });
        setMapNote(line ? "We couldn't find that address on the map. Pan and zoom to the property." : "This estimate has no address yet. Pan and zoom to the property.");
      }
      // Saved traces stay on the map; the view still opens on the house pin when we have one.
      map.on("click", (event: any) => {
        if (!drawingRef.current) return;
        setDrawing([...(drawingRef.current ?? []), { lat: event.latlng.lat, lng: event.latlng.lng }]);
      });
      setReady(true);
    })();
    return () => { cancelled = true; mapRef.current?.remove(); mapRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [estimateId, leadId]);

  useEffect(() => {
    const el = mapRef.current?.getContainer?.();
    if (el) el.style.cursor = drawing ? "crosshair" : "";
  }, [drawing, ready]);

  // Redraw shapes whenever they change.
  useEffect(() => {
    const L = LRef.current;
    const group = layerRef.current;
    if (!ready || !L || !group) return;
    group.clearLayers();
    areas.forEach((area, index) => {
      const color = COLORS[index % COLORS.length];
      const rings = [area.points.map((p) => [p.lat, p.lng]), ...area.cutouts.map((cutout) => cutout.points.map((p) => [p.lat, p.lng]))];
      const poly = L.polygon(rings, { color, weight: 3, fillOpacity: editing === area.id ? 0.35 : 0.22 });
      poly.bindTooltip(`${area.label}: ${fmt(netOf(area))} sq ft`, { permanent: true, direction: "center", className: "spl-measure-label" });
      area.cutouts.forEach((cutout) => {
        L.polygon(cutout.points.map((p) => [p.lat, p.lng]), { color: "#c41e3a", weight: 2, dashArray: "6 4", fillOpacity: 0 }).bindTooltip(`${cutout.label} −${fmt(sq(cutout.points))} sq ft`, { permanent: true, direction: "center", className: "spl-measure-label" }).addTo(group);
      });
      poly.on("click", () => { if (!drawingRef.current) setEditing(editing === area.id ? null : area.id); });
      poly.addTo(group);
      if (editing === area.id) {
        area.points.forEach((point, pointIndex) => {
          const handle = L.marker([point.lat, point.lng], { draggable: true, icon: L.divIcon({ className: "", html: `<span data-testid="measure-handle" style="display:block;width:14px;height:14px;border-radius:999px;background:#fff;border:3px solid ${color};box-shadow:0 1px 3px rgba(0,0,0,.5)"></span>`, iconSize: [14, 14], iconAnchor: [7, 7] }) });
          handle.on("dragend", (event: any) => {
            const ll = event.target.getLatLng();
            setAreas((list) => list.map((item) => item.id === area.id ? { ...item, points: item.points.map((p, i) => i === pointIndex ? { lat: ll.lat, lng: ll.lng } : p) } : item));
            setDirty(true);
          });
          handle.on("contextmenu", () => {
            setAreas((list) => list.map((item) => item.id === area.id && item.points.length > 3 ? { ...item, points: item.points.filter((_, i) => i !== pointIndex) } : item));
            setDirty(true);
          });
          handle.addTo(group);
        });
      }
    });
    if (drawing && drawing.length) {
      L.polyline(drawing.map((p) => [p.lat, p.lng]), { color: "#ffffff", weight: 2, dashArray: "6 4" }).addTo(group);
      if (drawing.length >= 3) L.polygon(drawing.map((p) => [p.lat, p.lng]), { color: "#ffffff", weight: 0, fillOpacity: 0.15 }).addTo(group);
      drawing.forEach((p, i) => {
        const dot = L.marker([p.lat, p.lng], { icon: L.divIcon({ className: "", html: `<span style="display:block;width:${i === 0 ? 16 : 10}px;height:${i === 0 ? 16 : 10}px;border-radius:999px;background:${i === 0 ? "#ffcc00" : "#fff"};border:2px solid #111"></span>`, iconSize: [i === 0 ? 16 : 10, i === 0 ? 16 : 10], iconAnchor: [i === 0 ? 8 : 5, i === 0 ? 8 : 5] }) });
        // Tapping the first corner closes the shape.
        if (i === 0) dot.on("click", () => finishDrawing());
        dot.addTo(group);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [areas, drawing, editing, ready]);

  /** Saves the pin where it is now. moved = the estimator dragged it (vs. confirmed as found). */
  async function persistPin(moved: boolean) {
    const pos = pinPos.current;
    if (!pos) return;
    if (!pinPath) {
      setPinState("saved");
      setPinStatus(moved ? "moved" : "confirmed");
      setPinWarning(null);
      setMapNote(moved ? "Pin moved. You can trace now." : "Pin confirmed. You can trace now.");
      return;
    }
    setPinBusy(true);
    try {
      const result = await api<{ pin: SavedPin }>(pinPath, { method: "PUT", body: JSON.stringify({ lat: pos.lat, lng: pos.lng, moved }) });
      setPinState("saved");
      setPinStatus(result.pin?.status ?? (moved ? "moved" : "confirmed"));
      setPinWarning(null);
      setMapNote(moved ? "Pin moved and saved for this estimate. You can trace now." : "Pin confirmed and saved for this estimate. You can trace now.");
    } catch (err) {
      setPinState("confirm");
      setPinWarning({ strong: true, text: err instanceof Error ? err.message : "The pin didn't save. Try again." });
    } finally {
      setPinBusy(false);
    }
  }

  function startDrawing() {
    if (pinState !== "saved") { setStatus({ ok: false, text: "Confirm the pin first so we trace the right house." }); return; }
    setEditing(null);
    setStatus(null);
    setDrawing([]);
  }
  function finishDrawing() {
    const pts = drawingRef.current;
    if (!pts || pts.length < 3) { setStatus({ ok: false, text: "Tap at least 3 corners on the map first." }); return; }
    const label = MEASURE_KINDS.find((k) => k.value === newKind)!.label.replace(/ \(.*\)$/, "");
    const count = areas.filter((a) => a.kind === newKind).length;
    if (cutoutFor) {
      setAreas((list) => list.map((area) => area.id === cutoutFor ? { ...area, cutouts: [...area.cutouts, { id: newId(), label: cutoutLabel.trim() || "Pool", points: pts }] } : area));
      setCutoutFor(null);
    } else {
      setAreas((list) => [...list, { id: newId(), label: count ? `${label} ${count + 1}` : label, kind: newKind, points: pts, cutouts: [] }]);
    }
    setDrawing(null);
    setDirty(true);
  }

  async function save(): Promise<boolean> {
    setBusy(true);
    try {
      const result = await api<{ areas: MeasuredArea[]; history?: typeof history }>(measurePath, {
        method: "PUT",
        body: JSON.stringify({ areas: [...areas.map((area) => ({ id: area.id, label: area.label, kind: area.kind, source: "satellite", geometry: { type: "geo", points: area.points }, cutouts: area.cutouts.map((cutout) => ({ id: cutout.id, label: cutout.label, geometry: { type: "geo", points: cutout.points } })), accuracy: { method: "imagery", estErrorPct: 8 }, capturedWith: IMAGERY.name })), ...otherAreas] }),
      });
      setOtherAreas(result.areas.filter((area) => area.geometry.type !== "geo"));
      setAreas(result.areas.filter((area) => area.geometry.type === "geo").map((area) => ({ id: area.id, label: area.label, kind: area.kind, points: (area.geometry as { points: GeoPoint[] }).points, cutouts: (area.cutouts ?? []).filter((cutout) => cutout.geometry.type === "geo").map((cutout) => ({ id: cutout.id, label: cutout.label, points: (cutout.geometry as { points: GeoPoint[] }).points })) })));
      setHistory(result.history ?? []);
      setDirty(false);
      setStatus({ ok: true, text: `Saved ${result.areas.length} area${result.areas.length === 1 ? "" : "s"} with this ${leadId && !estimateId ? "lead" : "estimate"}.` });
      return true;
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? `Didn't save: ${err.message}` : "Didn't save. Try again." });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!estimateId) { setStatus({ ok: false, text: "Convert this lead to an estimate to put the measurement on a line." }); return; }
    if (!target) { setStatus({ ok: false, text: "Pick the line to fill in." }); return; }
    if (!(total > 0)) { setStatus({ ok: false, text: "Trace at least one area first." }); return; }
    if (!(await beforeApply())) return;
    if (dirty && !(await save())) return;
    setBusy(true);
    try {
      const [kind, value] = target.split(":");
      const body = kind === "line" ? { optionId, lineIndex: Number(value) } : { optionId, itemId: value };
      const result = await api<{ applied: { qty: number; lineName: string } }>(`/estimates/${estimateId}/measurements/apply`, { method: "POST", body: JSON.stringify(body) });
      onApplied(`Measured ${fmt(result.applied.qty)} sq ft from satellite and put it on ${result.applied.lineName}. Confirm garage interiors on site. Nothing was sent to the customer.`);
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : "That didn't apply." });
    } finally {
      setBusy(false);
    }
  }

  async function applyMaterials() {
    if (!estimateId) { setStatus({ ok: false, text: "Convert this lead to an estimate before applying materials." }); return; }
    if (!(await beforeApply())) return;
    if (dirty && !(await save())) return;
    setBusy(true);
    try {
      const result = await api<{ calc: { billableSqFt: number; baseCoatGallons: number; topcoatGallons: number; flakeBoxes: number } }>(`/estimates/${estimateId}/measurements/apply-materials`, {
        method: "POST",
        body: JSON.stringify({ optionId, includePrimer, sqFt: total || Number(manualSqFt) || undefined }),
      });
      onApplied(`Applied ${fmt(result.calc.billableSqFt)} sq ft with ${fmt(result.calc.baseCoatGallons)} gal base coat, ${fmt(result.calc.topcoatGallons)} gal topcoat, and ${result.calc.flakeBoxes} flake box${result.calc.flakeBoxes === 1 ? "" : "es"}. Nothing was sent to the customer.`);
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : "Materials didn't apply." });
    } finally {
      setBusy(false);
    }
  }

  function addManualArea() {
    const sqFt = Number(manualSqFt);
    if (!(sqFt > 0)) { setStatus({ ok: false, text: "Type the square footage first." }); return; }
    const label = MEASURE_KINDS.find((k) => k.value === newKind)!.label.replace(/ \(.*\)$/, "");
    setOtherAreas((list) => [...list, { id: newId(), label, kind: newKind, source: "manual", geometry: { type: "none" }, sqFt, linearFt: 0 }]);
    setManualSqFt("");
    setDirty(true);
  }

  return (
    <div className="fixed inset-0 z-[1100] isolate flex flex-col bg-ink/60 p-2 sm:p-4" role="dialog" aria-modal="true" aria-label="Measure from satellite" data-testid="satellite-measure">
      <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
      <style>{`.spl-measure-label{background:rgba(17,17,17,.78);color:#fff;border:0;font-weight:700;font-size:12px;padding:2px 6px;border-radius:6px;box-shadow:none}.spl-measure-label:before{display:none}.spl-house-pin{display:block;width:28px;height:40px;filter:drop-shadow(0 2px 4px rgba(0,0,0,.45))}.spl-house-pin svg{display:block}`}</style>
      <div className="mx-auto flex h-full w-full max-w-6xl flex-col overflow-hidden rounded-lg bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">Measure from satellite</h2>
            <p className="truncate text-[11px] text-muted">{line || (leadId && !estimateId ? "No address on this lead" : "No address on this estimate")}</p>
          </div>
          <Button type="button" size="sm" variant="ghost" onClick={() => { if (!dirty || window.confirm("Close without saving these areas?")) onClose(); }}>Close</Button>
        </div>
        <div className="grid min-h-0 flex-1 lg:grid-cols-[1fr_320px]">
          <div className="relative min-h-[320px]">
            {/* Leaflet owns this element's classes, so React must never re-render its className. */}
            <div ref={host} className="absolute inset-0" data-testid="satellite-map" />
            {drawing ? (
              <div className="absolute left-1/2 top-2 z-[500] flex -translate-x-1/2 flex-wrap items-center gap-2 rounded-full bg-ink/85 px-3 py-1.5 text-[12px] text-white" data-testid="drawing-bar">
                <span>Tap each corner. {drawing.length} corner{drawing.length === 1 ? "" : "s"}{drawing.length >= 3 ? ` · ${fmt(sq(drawing))} sq ft` : ""}</span>
                <button type="button" className="rounded-full bg-white/20 px-2 py-0.5" disabled={!drawing.length} onClick={() => setDrawing(drawing.slice(0, -1))}>Undo corner</button>
                <button type="button" className="rounded-full bg-accent px-2 py-0.5 font-semibold" onClick={finishDrawing} data-testid="finish-area">Finish area</button>
                <button type="button" className="rounded-full bg-white/20 px-2 py-0.5" onClick={() => setDrawing(null)}>Cancel</button>
              </div>
            ) : null}
            {pinState === "confirm" ? (
              <div className={`absolute left-14 top-2 z-[500] max-w-[min(26rem,70%)] rounded-lg border px-3 py-2 text-[12px] shadow ${pinWarning?.strong ? "border-[#d9534f] bg-[#fff1f0] text-[#7a1f1a]" : "border-line bg-white text-ink"}`} data-testid="pin-banner" role="alert">
                <p className="font-semibold">{pinWarning?.strong ? "Check the pin before you trace" : "Confirm the pin"}</p>
                <p className="mt-0.5">{pinWarning?.text}</p>
                <p className="mt-0.5 text-[11px] opacity-80">Drag the red pin onto the roof of the right house. Dragging saves it.</p>
                <div className="mt-1.5 flex items-center gap-2">
                  <button type="button" className="rounded-full bg-accent px-3 py-1 font-semibold text-white disabled:opacity-60" disabled={pinBusy} onClick={() => void persistPin(false)} data-testid="confirm-pin">{pinBusy ? "Saving…" : "Confirm pin"}</button>
                </div>
              </div>
            ) : null}
            {pinState === "saved" ? (
              <div className="absolute left-14 top-2 z-[500] rounded-full bg-[#e8f5e9] px-3 py-1 text-[11px] font-medium text-[#1b5e20] shadow" data-testid="pin-confirmed">
                ✓ Pin {pinStatus === "moved" ? "moved and saved" : "confirmed"} · drag it to change
              </div>
            ) : null}
            {mapNote ? <p className="absolute bottom-6 left-2 z-[500] max-w-[80%] rounded bg-white/90 px-2 py-1 text-[11px]">{mapNote}</p> : null}
          </div>
          <aside className="flex min-h-0 flex-col gap-2 overflow-y-auto border-t border-line p-3 text-[12px] lg:border-l lg:border-t-0">
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="Area type" className="h-8 rounded-full border border-line bg-white px-2" value={newKind} onChange={(event) => setNewKind(event.target.value as MeasureKind)} disabled={Boolean(drawing)}>
                {MEASURE_KINDS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
              </select>
              <Button type="button" size="sm" onClick={startDrawing} disabled={!ready || Boolean(drawing) || pinState !== "saved"} data-testid="trace-area">+ Trace area</Button>
              {pinState !== "saved" && ready ? <span className="text-[11px] text-[#8a5a00]" data-testid="trace-locked">Confirm the pin to unlock tracing.</span> : null}
            </div>
            <ul className="space-y-1.5" data-testid="area-list">
              {areas.length === 0 ? <li className="rounded bg-paper px-2 py-2 text-muted">No areas yet. Pick a type, tap + Trace area, then tap each corner of the driveway, patio or pool deck on the map.</li> : null}
              {areas.map((area, index) => (
                <li key={area.id} className={`rounded border px-2 py-1.5 ${editing === area.id ? "border-accent bg-tint" : "border-line"}`} data-testid="area-row">
                  <div className="flex items-center gap-2">
                    <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: COLORS[index % COLORS.length] }} />
                    <input aria-label="Area name" className="h-7 min-w-0 flex-1 rounded border border-line px-2" value={area.label} maxLength={60} onChange={(event) => { setAreas(areas.map((item) => item.id === area.id ? { ...item, label: event.target.value } : item)); setDirty(true); }} />
                    <b className="whitespace-nowrap" data-testid="area-sqft">{fmt(netOf(area))} sq ft</b>
                  </div>
                  <p className="mt-0.5 pl-5 text-[11px] text-muted" data-testid="area-linear">{area.cutouts.length ? `Gross ${fmt(sq(area.points))} − Cutouts ${fmt(sq(area.points) - netOf(area))} = Net ${fmt(netOf(area))} sq ft · ` : ""}{fmt(areaLinearFt({ kind: area.kind, geometry: { type: "geo", points: area.points } }))} outer lf{area.cutouts.length ? ` · ${fmt(area.cutouts.reduce((sum, cutout) => sum + areaLinearFt({ kind: "other", geometry: { type: "geo", points: cutout.points } }), 0))} coping lf` : ""}</p>
                  <div className="mt-1 flex gap-3 pl-5 text-[11px]">
                    <button type="button" className="text-accent" onClick={() => setEditing(editing === area.id ? null : area.id)}>{editing === area.id ? "Done editing" : "Edit corners"}</button>
                    <button type="button" className="text-accent" onClick={() => { setCutoutFor(area.id); setDrawing([]); setStatus(null); }} data-testid="add-cutout">Add Cutout (Pool / Island)</button>
                    {area.cutouts.map((cutout) => <button key={cutout.id} type="button" className="text-attention" onClick={() => { setAreas(areas.map((item) => item.id === area.id ? { ...item, cutouts: item.cutouts.filter((hole) => hole.id !== cutout.id) } : item)); setDirty(true); }}>Remove {cutout.label}</button>)}
                    <button type="button" className="text-attention" onClick={() => { setAreas(areas.filter((item) => item.id !== area.id)); setEditing(null); setDirty(true); }}>Delete</button>
                    {area.kind === "garage" ? <span className="text-[#8a5a00]">Confirm inside size on site</span> : null}
                  </div>
                </li>
              ))}
            </ul>
            {otherAreas.map((area) => (
              <div key={area.id} className="flex items-center justify-between rounded border border-dashed border-line px-2 py-1.5" data-testid="other-area-row">
                <span>{area.label} <span className="text-muted">({area.source === "ar" ? "AR on site" : "typed in"})</span></span>
                <span className="flex items-center gap-2"><b>{fmt(area.sqFt)} sq ft · {fmt(area.linearFt || 0)} lf</b><button type="button" className="text-[11px] text-attention" onClick={() => { setOtherAreas(otherAreas.filter((item) => item.id !== area.id)); setDirty(true); }}>Delete</button></span>
              </div>
            ))}
            <div className="rounded border border-line px-2 py-1.5 text-[11px]" data-testid="manual-measure-entry">
              <p className="font-medium">Type sq ft or measure on site</p>
              <div className="mt-1 flex gap-1">
                <input aria-label="Typed square feet" data-testid="manual-sqft" className="h-8 min-w-0 flex-1 rounded border border-line px-2" inputMode="decimal" placeholder="Sq ft" value={manualSqFt} onChange={(event) => { if (/^\d*\.?\d*$/.test(event.target.value)) setManualSqFt(event.target.value); }} />
                <Button type="button" size="sm" variant="outline" onClick={addManualArea}>Add typed area</Button>
              </div>
              <p className="mt-1 text-muted">On a phone, use Measure on site for AR, LiDAR, or length × width when the camera can't lock a floor.</p>
            </div>
            {AR_MEASURE_FLAG ? (
              <div className="rounded border border-line px-2 py-1.5 text-[11px]" data-testid="ar-measure-entry">
                <Button type="button" size="sm" variant="outline" disabled={!ar.available || busy} onClick={() => void measureWithAr(MEASURE_KINDS.find((k) => k.value === newKind)!.label.replace(/ \(.*\)$/, ""), newKind).then((area) => { if (area) { setOtherAreas((list) => [...list, area]); setDirty(true); } })}>Measure with phone AR</Button>
                {!ar.available ? <p className="mt-1 text-muted">AR measuring works in the SPL Field phone app. In a browser, trace from satellite or type the sq ft.</p> : null}
              </div>
            ) : (
              <div className="rounded border border-line px-2 py-1.5 text-[11px]" data-testid="ar-measure-entry">
                <p className="text-muted">On-site AR / LiDAR lives in the SPL Field phone app, with a length × width fallback on phones without LiDAR.</p>
              </div>
            )}
            {editing ? <p className="text-[11px] text-muted">Drag the white handles to the true corners. Right-click a handle to remove that corner.</p> : null}
            <div className="flex items-center justify-between rounded bg-ink px-3 py-2 text-white" data-testid="measure-total">
              <span>Total</span><b className="text-base">{fmt(total)} sq ft · {fmt(linear)} linear ft</b>
            </div>
            {calc ? (
              <div className="rounded border border-line px-2 py-1.5 text-[11px]" data-testid="material-calc">
                <p className="font-medium">Material and crew</p>
                <p className="mt-1">{fmt(calc.billableSqFt)} sq ft with {calc.wasteFactorPct}% waste</p>
                <p>Base coat {fmt(calc.baseCoatGallons)} gal · Topcoat {fmt(calc.topcoatGallons)} gal</p>
                <p>Flake {fmt(calc.flakeLbs)} lb · {calc.flakeBoxes} box{calc.flakeBoxes === 1 ? "" : "es"}</p>
                <p>Crew {fmt(calc.crewHours)} hr · {fmt(calc.crewDays)} day{calc.crewDays === 1 ? "" : "s"} ({calc.crewSize}-person crew)</p>
                <label className="mt-1 flex items-center gap-1"><input type="checkbox" checked={includePrimer} onChange={(event) => setIncludePrimer(event.target.checked)} data-testid="include-primer" /> Include moisture barrier primer{includePrimer ? ` (${fmt(calc.primerGallons)} gal)` : ""}</label>
              </div>
            ) : null}
            {history.length ? (
              <div className="rounded border border-line px-2 py-1.5 text-[11px]" data-testid="measure-history">
                <p className="font-medium">Measurement history</p>
                <ul className="mt-1 space-y-0.5">
                  {history.slice(0, 5).map((row) => (
                    <li key={row.id}>{new Date(row.createdAt).toLocaleString()} · {fmt(row.totalSqFt)} sq ft · {row.areaCount} area{row.areaCount === 1 ? "" : "s"}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <p className="rounded border border-[#e7c66a] bg-[#fff8e1] px-2 py-1.5 text-[11px] text-[#5c4300]" data-testid="garage-note">
              Satellite shows the outside footprint only. Interior garage size (walls, steps, stem walls) must be confirmed on site, along with moisture testing, before final pricing.
            </p>
            <Button type="button" variant="outline" size="sm" disabled={busy || !dirty} onClick={() => void save()}>{dirty ? "Save areas" : "Areas saved"}</Button>
            {canApply ? (
              <div className="mt-1 space-y-1.5 border-t border-dashed border-line pt-2">
                <p className="font-medium">Put the total on the estimate</p>
                <select aria-label="Line to fill in" className="h-8 w-full rounded-full border border-line bg-white px-2" value={target} onChange={(event) => setTarget(event.target.value)} data-testid="apply-target">
                  <option value="">Pick a line…</option>
                  {lines.length ? <optgroup label="Set qty on a line in this option">
                    {lines.map((item, index) => <option key={`l${index}`} value={`line:${index}`}>{item.name} (now {fmt(Number(item.qty) || 0)} {item.unit || "unit"})</option>)}
                  </optgroup> : null}
                  {items.length ? <optgroup label="Add a new line from the price book">
                    {items.map((item) => <option key={item.id} value={`item:${item.id}`}>{item.name} (${item.unitPrice} / {item.unit})</option>)}
                  </optgroup> : null}
                </select>
                <Button type="button" className="w-full" disabled={busy || !(total > 0) || !target} onClick={() => void apply()} data-testid="apply-measure">Apply {fmt(total)} sq ft to estimate</Button>
                <Button type="button" className="w-full" variant="outline" disabled={busy || !(total > 0 || Number(manualSqFt) > 0)} onClick={() => void applyMaterials()} data-testid="apply-materials">Apply to Estimate</Button>
              </div>
            ) : <p className="text-[11px] text-muted">The office puts the total on the estimate.</p>}
            {status ? <p className={`rounded px-2 py-1 text-[11px] ${status.ok ? "bg-[#e8f5e9] text-[#1b5e20]" : "bg-[#fdecea] text-[#b3261e]"}`} role="status">{status.text}</p> : null}
            <p className="mt-auto text-[10px] text-muted">{IMAGERY.attribution}. Imagery dates vary; trees and roofs can hide edges.</p>
          </aside>
        </div>
      </div>
    </div>
  );
}

let leafletLoading: Promise<any> | null = null;
function loadLeaflet(): Promise<any> {
  const existing = (window as unknown as { L?: any }).L;
  if (existing) return Promise.resolve(existing);
  if (leafletLoading) return leafletLoading;
  leafletLoading = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
    script.onload = () => resolve((window as unknown as { L: any }).L);
    script.onerror = () => { leafletLoading = null; reject(new Error("leaflet")); };
    document.body.appendChild(script);
  });
  return leafletLoading;
}
