"use client";

import { useMemo, useState } from "react";
import { floorPlanFromGeometry, geometrySqFt, localPerimeterFt, MEASURE_KINDS, type LocalPoint, type MeasureKind, type MeasuredArea } from "@serviceprolink/shared";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { FloorPlanView } from "@/components/floor-plan";

const SCALE = 8;
const GRID_FT = { width: 40, height: 28 };

export function WalkAroundMeasure({ estimateId, leadId, onSaved, onClose }: { estimateId?: string; leadId?: string; onSaved: () => void; onClose: () => void }) {
  const [kind, setKind] = useState<MeasureKind>("garage");
  const [label, setLabel] = useState("Garage");
  const [points, setPoints] = useState<LocalPoint[]>([]);
  const [closed, setClosed] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const geometry = useMemo(() => ({ type: "local" as const, units: "m" as const, points }), [points]);
  const plan = closed && points.length >= 3 ? floorPlanFromGeometry(geometry) : null;

  function addPoint(event: React.MouseEvent<SVGSVGElement>) {
    if (closed) return;
    const box = event.currentTarget.getBoundingClientRect();
    const xFt = ((event.clientX - box.left) / box.width) * GRID_FT.width;
    const yFt = ((box.bottom - event.clientY) / box.height) * GRID_FT.height;
    setPoints((current) => [...current, { x: Math.round(xFt * 0.3048 * 1000) / 1000, y: Math.round(yFt * 0.3048 * 1000) / 1000 }]);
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
        sqFt: geometrySqFt(geometry),
        linearFt: localPerimeterFt(points),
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
            <p className="text-xs text-muted">Tap each corner as you walk the space, then close the shape. SPL Field builds a 2D floor plan with side lengths, sq ft, and perimeter.</p>
          </div>
          <button type="button" className="text-sm text-muted" onClick={onClose}>Close</button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {MEASURE_KINDS.map((item) => (
            <button key={item.value} type="button" className={`rounded-full px-2 py-1 text-[11px] ${kind === item.value ? "bg-accent text-white" : "border border-line"}`} onClick={() => { setKind(item.value); setLabel(item.label.replace(/ \(.*\)$/, "")); }}>{item.label}</button>
          ))}
        </div>
        <input className="mt-2 h-9 w-full rounded border border-line px-2 text-sm" value={label} onChange={(event) => setLabel(event.target.value)} />
        <svg viewBox="0 0 320 224" className="mt-3 h-56 w-full cursor-crosshair rounded border border-line bg-[#f4f7fb]" onClick={addPoint} data-testid="walk-around-canvas">
          {Array.from({ length: 9 }, (_, i) => <line key={`v${i}`} x1={i * 40} y1={0} x2={i * 40} y2={224} stroke="#d5e0ec" />)}
          {Array.from({ length: 7 }, (_, i) => <line key={`h${i}`} x1={0} y1={i * 37.3} x2={320} y2={i * 37.3} stroke="#d5e0ec" />)}
          {points.map((point, index) => {
            const next = points[index + 1];
            const x = (point.x / 0.3048) * SCALE;
            const y = 224 - (point.y / 0.3048) * SCALE;
            return (
              <g key={index}>
                {next || closed ? <line x1={x} y1={y} x2={((next ?? points[0]!).x / 0.3048) * SCALE} y2={224 - ((next ?? points[0]!).y / 0.3048) * SCALE} stroke="#0d2b4e" strokeWidth="2" /> : null}
                <circle cx={x} cy={y} r="4" fill="#0d2b4e" />
              </g>
            );
          })}
        </svg>
        <p className="mt-2 text-xs text-muted">{points.length} corners{plan ? ` · ${plan.sqFt} sq ft · ${plan.perimeterFt} linear ft` : ""}</p>
        {plan ? <div className="mt-2"><FloorPlanView geometry={geometry} /></div> : null}
        {error ? <p className="mt-2 text-xs text-attention">{error}</p> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => { setPoints((current) => current.slice(0, -1)); setClosed(false); }}>Undo</Button>
          <Button type="button" variant="outline" disabled={points.length < 3} onClick={() => setClosed(true)} data-testid="close-walk-around">Close shape</Button>
          <Button type="button" disabled={!plan || busy} onClick={() => void save()} data-testid="save-walk-around">{busy ? "Saving…" : "Save to estimate"}</Button>
        </div>
      </div>
    </div>
  );
}
