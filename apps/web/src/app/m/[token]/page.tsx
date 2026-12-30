"use client";

import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { areaBreakdown, geometrySqFt, localPerimeterFt, MEASURE_KINDS, type LocalPoint, type MeasureCutout, type MeasureKind } from "@serviceprolink/shared";
import { API_URL } from "@/lib/api";
import { FloorPlanView } from "@/components/floor-plan";
import { OptionPicker } from "@/components/option-picker";

export default function HomeownerMeasurePage() {
  const params = useParams<{ token: string }>();
  const token = params.token;
  const [company, setCompany] = useState<{ name: string; phone: string | null } | null>(null);
  const [status, setStatus] = useState("open");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [kind, setKind] = useState<MeasureKind>("garage");
  const [points, setPoints] = useState<LocalPoint[]>([]);
  const [cutouts, setCutouts] = useState<MeasureCutout[]>([]);
  const [drawingCutout, setDrawingCutout] = useState<LocalPoint[] | null>(null);
  const [cutoutLabel, setCutoutLabel] = useState("Pool");
  const [lengthFt, setLengthFt] = useState("");
  const [widthFt, setWidthFt] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const geometry = useMemo(() => ({ type: "local" as const, units: "m" as const, points }), [points]);

  useEffect(() => {
    fetch(`${API_URL}/public/measure/${token}`)
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error?.message || "This measure link isn't available.");
        setCompany(data.company);
        setStatus(data.status ?? "open");
      })
      .catch((err: Error) => setError(err.message));
  }, [token]);

  function addPoint(event: React.MouseEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * 40 * 0.3048;
    const y = ((box.bottom - event.clientY) / box.height) * 28 * 0.3048;
    const point = { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
    if (drawingCutout) setDrawingCutout((current) => [...(current ?? []), point]);
    else setPoints((current) => [...current, point]);
  }

  async function submit() {
    setError("");
    const areas = points.length >= 3
      ? [{ label: MEASURE_KINDS.find((item) => item.value === kind)?.label ?? "Area", kind, source: "manual", geometry, sqFt: geometrySqFt(geometry), linearFt: localPerimeterFt(points), cutouts }]
      : undefined;
    const response = await fetch(`${API_URL}/public/measure/${token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        areas,
        kind,
        lengthFt: Number(lengthFt) || undefined,
        widthFt: Number(widthFt) || undefined,
        photoBase64: photo,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      setError(data.error?.message || "Couldn't send the measurements.");
      return;
    }
    setStatus("submitted");
    setDone(`Sent ${data.totalSqFt} sq ft to ${company?.name ?? "the contractor"}.`);
  }

  if (error && !company) return <main className="grid min-h-screen place-items-center p-6 text-center"><p>{error}</p></main>;
  if (!company) return <main className="grid min-h-screen place-items-center text-sm text-muted">Loading…</main>;

  return (
    <main className="mx-auto min-h-screen max-w-lg bg-[#f4f5f7] p-4" data-testid="homeowner-measure">
      <h1 className="font-display text-2xl font-bold">{company.name}</h1>
      <p className="text-sm text-muted">Trace your garage, patio, or room, or type the dimensions. {company.phone ? `Questions: ${company.phone}` : ""}</p>
      {status === "submitted" ? <p className="mt-3 rounded-lg bg-white p-3 text-sm" data-testid="measure-already-sent">These measurements were already sent. Ask the contractor for a new link if you need to change them.</p> : (
      <>
      <div className="mt-3">
        <OptionPicker label="Area type" options={MEASURE_KINDS.map((item) => ({ id: item.value, label: item.label }))} value={kind} onChange={(id) => { if (id) setKind(id as MeasureKind); }} allowEmpty={false} emptyLabel="Area type" testId="homeowner-measure-kind" />
      </div>
      <p className="mt-3 text-xs text-muted">Tap each corner of the space on the grid (about 40 ft by 28 ft), or type length and width below.</p>
      <svg viewBox="0 0 320 224" className="mt-2 h-56 w-full cursor-crosshair rounded-xl border border-line bg-white" onClick={addPoint} data-testid="homeowner-trace">
        {Array.from({ length: 9 }, (_, i) => <line key={`v${i}`} x1={(i * 320) / 8} y1={0} x2={(i * 320) / 8} y2={224} stroke="#d5e0ec" />)}
        {Array.from({ length: 8 }, (_, i) => <line key={`h${i}`} x1={0} y1={(i * 224) / 7} x2={320} y2={(i * 224) / 7} stroke="#d5e0ec" />)}
        {points.map((point, index) => {
          const next = points[index + 1];
          const x = (point.x / 0.3048) * 8;
          const y = 224 - (point.y / 0.3048) * 8;
          return (
            <g key={index}>
              {next ? <line x1={x} y1={y} x2={(next.x / 0.3048) * 8} y2={224 - (next.y / 0.3048) * 8} stroke="#0d2b4e" strokeWidth="2" /> : null}
              <circle cx={x} cy={y} r="4" fill="#0d2b4e" />
            </g>
          );
        })}
      </svg>
      {points.length >= 3 ? <div className="mt-3"><FloorPlanView geometry={geometry} title="Your floor plan" area={{ geometry, cutouts, kind, sqFt: geometrySqFt(geometry), linearFt: localPerimeterFt(points) }} /></div> : null}
      {points.length >= 3 ? <p className="mt-2 text-xs text-muted">{(() => { const b = areaBreakdown({ geometry, cutouts, kind, sqFt: geometrySqFt(geometry), linearFt: localPerimeterFt(points) }); return `Gross ${b.grossSqFt} − Cutouts ${b.cutoutSqFt} = Net ${b.netSqFt} sq ft · ${b.outerLinearFt} outer lf · ${b.innerLinearFt} coping lf`; })()}</p> : null}
      {points.length >= 3 && !drawingCutout ? <button type="button" className="mt-2 text-sm text-accent" data-testid="add-cutout" onClick={() => setDrawingCutout([])}>Add Cutout (Pool / Island)</button> : null}
      {drawingCutout ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <input className="h-9 w-28 rounded border border-line px-2 text-sm" value={cutoutLabel} onChange={(event) => setCutoutLabel(event.target.value)} aria-label="Cutout label" />
          <button type="button" className="text-sm" onClick={() => setDrawingCutout((current) => (current ?? []).slice(0, -1))}>Undo cutout point</button>
          <button type="button" className="text-sm text-accent" data-testid="close-cutout" onClick={() => { if ((drawingCutout ?? []).length < 3) return; setCutouts((list) => [...list, { id: `cut_${Date.now().toString(36)}`, label: cutoutLabel.trim() || "Pool", geometry: { type: "local", units: "m", points: drawingCutout } }]); setDrawingCutout(null); }}>Close cutout</button>
        </div>
      ) : null}
      {cutouts.map((cutout) => <p key={cutout.id} className="text-xs">{cutout.label} cutout <button type="button" className="text-attention" onClick={() => setCutouts((list) => list.filter((item) => item.id !== cutout.id))}>Remove cutout</button></p>)}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <input className="h-10 rounded-lg border border-line px-2" placeholder="Length (ft)" value={lengthFt} onChange={(event) => setLengthFt(event.target.value)} />
        <input className="h-10 rounded-lg border border-line px-2" placeholder="Width (ft)" value={widthFt} onChange={(event) => setWidthFt(event.target.value)} />
      </div>
      <label className="mt-3 block text-sm font-semibold">Or upload a photo
        <input className="mt-1 block w-full text-sm" type="file" accept="image/*" onChange={(event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => setPhoto(String(reader.result ?? ""));
          reader.readAsDataURL(file);
        }} />
      </label>
      {error ? <p className="mt-2 text-sm text-attention">{error}</p> : null}
      <button type="button" className="mt-4 h-11 w-full rounded-lg bg-accent text-sm font-bold text-white" data-testid="submit-homeowner-measure" onClick={() => void submit()}>Send measurements</button>
      </>
      )}
      {done ? <p className="mt-3 rounded-lg bg-white p-3 text-sm" data-testid="measure-thanks">{done}</p> : null}
    </main>
  );
}
