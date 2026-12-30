"use client";

import { useMemo, useState } from "react";
import { areaBreakdown, floorPlanFromArea, geometrySqFt, localPerimeterFt, MEASURE_KINDS, type LocalPoint, type MeasureCutout, type MeasureKind, type MeasuredArea } from "@serviceprolink/shared";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { FloorPlanView } from "@/components/floor-plan";
import { OptionPicker } from "@/components/option-picker";

const SCALE = 8;
const GRID_FT = { width: 40, height: 28 };

function toSvg(point: LocalPoint) {
  return { x: (point.x / 0.3048) * SCALE, y: 224 - (point.y / 0.3048) * SCALE };
}

export function WalkAroundMeasure({ estimateId, leadId, onSaved, onClose }: { estimateId?: string; leadId?: string; onSaved: () => void; onClose: () => void }) {
  const [kind, setKind] = useState<MeasureKind>("garage");
  const [label, setLabel] = useState("Garage");
  const [points, setPoints] = useState<LocalPoint[]>([]);
  const [closed, setClosed] = useState(false);
  const [cutouts, setCutouts] = useState<MeasureCutout[]>([]);
  const [drawingCutout, setDrawingCutout] = useState<LocalPoint[] | null>(null);
  const [cutoutLabel, setCutoutLabel] = useState("Pool");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const geometry = useMemo(() => ({ type: "local" as const, units: "m" as const, points }), [points]);
  const draftArea = useMemo(() => ({ geometry, cutouts, kind, sqFt: geometrySqFt(geometry), linearFt: localPerimeterFt(points) }), [geometry, cutouts, kind, points]);
  const plan = closed && points.length >= 3 ? floorPlanFromArea(draftArea) : null;
  const breakdown = plan ? areaBreakdown(draftArea) : null;

  function addPoint(event: React.MouseEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const xFt = ((event.clientX - box.left) / box.width) * GRID_FT.width;
    const yFt = ((box.bottom - event.clientY) / box.height) * GRID_FT.height;
    const point = { x: Math.round(xFt * 0.3048 * 1000) / 1000, y: Math.round(yFt * 0.3048 * 1000) / 1000 };
    if (drawingCutout) setDrawingCutout((current) => [...(current ?? []), point]);
    else if (!closed) setPoints((current) => [...current, point]);
  }

  function closeCutout() {
    if (!drawingCutout || drawingCutout.length < 3) { setError("Tap at least 3 corners around the pool, island, or planter."); return; }
    setCutouts((list) => [...list, { id: `cut_${Date.now().toString(36)}`, label: cutoutLabel.trim() || "Pool", geometry: { type: "local", units: "m", points: drawingCutout } }]);
    setDrawingCutout(null);
    setError("");
  }

  async function save() {
    if (!plan) return;
    setBusy(true);
    setError("");
    try {
      const path = estimateId ? `/estimates/${estimateId}/measurements` : `/leads/${leadId}/measurements`;
      const current = await api<{ areas: MeasuredArea[] }>(path);
      const area: MeasuredArea = {
        id: `area_walk_${Date.now().toString(36)}`,
        label: label.trim() || "Walk-around",
        kind,
        source: "ar",
        geometry,
        sqFt: breakdown?.netSqFt ?? geometrySqFt(geometry),
        linearFt: localPerimeterFt(points),
        cutouts,
        accuracy: { method: "walk_around", estErrorPct: 5 },
        capturedWith: "Walk-around perimeter",
      };
      await api(path, { method: "PUT", body: JSON.stringify({ areas: [...current.areas, area] }) });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Didn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[2000] grid place-items-center bg-ink/50 p-4" role="dialog" aria-modal="true" data-testid="walk-around-measure">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-4 shadow-xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-bold">Walk-around perimeter</h2>
            <p className="text-xs text-muted">Tap the outside corners first. For a pool deck, add a cutout around the pool, island, or planter so the inner water sq ft is subtracted.</p>
          </div>
          <button type="button" className="text-sm text-muted" onClick={onClose}>Close</button>
        </div>
        <div className="mt-3">
          <OptionPicker label="Area type" options={MEASURE_KINDS.map((item) => ({ id: item.value, label: item.label }))} value={kind} onChange={(id) => { const item = MEASURE_KINDS.find((row) => row.value === id); if (!item) return; setKind(item.value); setLabel(item.label.replace(/ \(.*\)$/, "")); }} allowEmpty={false} emptyLabel="Area type" testId="walk-around-kind" />
        </div>
        <input className="mt-2 h-9 w-full rounded border border-line px-2 text-sm" value={label} onChange={(event) => setLabel(event.target.value)} />
        <svg viewBox="0 0 320 224" className="mt-3 h-56 w-full cursor-crosshair rounded border border-line bg-[#f4f7fb]" onClick={addPoint} data-testid="walk-around-canvas">
          {Array.from({ length: 9 }, (_, i) => <line key={`v${i}`} x1={i * 40} y1={0} x2={i * 40} y2={224} stroke="#d5e0ec" />)}
          {Array.from({ length: 7 }, (_, i) => <line key={`h${i}`} x1={0} y1={i * 37.3} x2={320} y2={i * 37.3} stroke="#d5e0ec" />)}
          {points.map((point, index) => {
            const next = points[index + 1];
            const a = toSvg(point);
            const b = toSvg(next ?? points[0]!);
            return (
              <g key={index}>
                {next || closed ? <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#0d2b4e" strokeWidth="2" /> : null}
                <circle cx={a.x} cy={a.y} r="4" fill="#0d2b4e" />
              </g>
            );
          })}
          {cutouts.map((cutout) => cutout.geometry.type === "local" ? (
            <polygon key={cutout.id} points={cutout.geometry.points.map((point) => { const p = toSvg(point); return `${p.x},${p.y}`; }).join(" ")} fill="#fdecee" stroke="#c41e3a" strokeDasharray="5 3" strokeWidth="2" />
          ) : null)}
          {(drawingCutout ?? []).map((point, index) => {
            const next = drawingCutout?.[index + 1];
            const a = toSvg(point);
            return (
              <g key={`cut-${index}`}>
                {next ? <line x1={a.x} y1={a.y} x2={toSvg(next).x} y2={toSvg(next).y} stroke="#c41e3a" strokeDasharray="4 3" strokeWidth="2" /> : null}
                <circle cx={a.x} cy={a.y} r="4" fill="#c41e3a" />
              </g>
            );
          })}
        </svg>
        <p className="mt-2 text-xs text-muted">
          {drawingCutout ? `${drawingCutout.length} cutout corners` : `${points.length} corners`}
          {breakdown ? ` · Gross ${breakdown.grossSqFt} − Cutouts ${breakdown.cutoutSqFt} = Net ${breakdown.netSqFt} sq ft · ${breakdown.outerLinearFt} outer lf · ${breakdown.innerLinearFt} coping lf` : ""}
        </p>
        {plan ? <div className="mt-2"><FloorPlanView geometry={geometry} area={draftArea} /></div> : null}
        {cutouts.length ? (
          <ul className="mt-2 space-y-1 text-xs">
            {cutouts.map((cutout) => (
              <li key={cutout.id} className="flex justify-between">
                <span>{cutout.label} cutout</span>
                <button type="button" className="text-attention" onClick={() => setCutouts((list) => list.filter((item) => item.id !== cutout.id))}>Remove cutout</button>
              </li>
            ))}
          </ul>
        ) : null}
        {error ? <p className="mt-2 text-xs text-attention">{error}</p> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => { if (drawingCutout) setDrawingCutout((current) => (current ?? []).slice(0, -1)); else { setPoints((current) => current.slice(0, -1)); setClosed(false); } }}>Undo</Button>
          <Button type="button" variant="outline" disabled={points.length < 3 || Boolean(drawingCutout)} onClick={() => setClosed(true)} data-testid="close-walk-around">Close shape</Button>
          {closed && !drawingCutout ? <Button type="button" variant="outline" onClick={() => setDrawingCutout([])} data-testid="add-cutout">Add Cutout (Pool / Island)</Button> : null}
          {drawingCutout ? (
            <>
              <input className="h-9 w-28 rounded border border-line px-2 text-sm" value={cutoutLabel} onChange={(event) => setCutoutLabel(event.target.value)} aria-label="Cutout label" />
              <Button type="button" variant="outline" onClick={closeCutout} data-testid="close-cutout">Close cutout</Button>
            </>
          ) : null}
          <Button type="button" disabled={!plan || busy || Boolean(drawingCutout)} onClick={() => void save()} data-testid="save-walk-around">{busy ? "Saving…" : "Save to estimate"}</Button>
        </div>
      </div>
    </div>
  );
}
