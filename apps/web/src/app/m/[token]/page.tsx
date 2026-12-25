"use client";

import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { geometrySqFt, localPerimeterFt, MEASURE_KINDS, type LocalPoint, type MeasureKind } from "@serviceprolink/shared";
import { API_URL } from "@/lib/api";
import { FloorPlanView } from "@/components/floor-plan";

export default function HomeownerMeasurePage() {
  const params = useParams<{ token: string }>();
  const token = params.token;
  const [company, setCompany] = useState<{ name: string; phone: string | null } | null>(null);
  const [status, setStatus] = useState("open");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [kind, setKind] = useState<MeasureKind>("garage");
  const [points, setPoints] = useState<LocalPoint[]>([]);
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
    setPoints((current) => [...current, { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 }]);
  }

  async function submit() {
    setError("");
    const areas = points.length >= 3
      ? [{ label: MEASURE_KINDS.find((item) => item.value === kind)?.label ?? "Area", kind, source: "manual", geometry, sqFt: geometrySqFt(geometry), linearFt: localPerimeterFt(points) }]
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
      <div className="mt-3 flex flex-wrap gap-2">
        {MEASURE_KINDS.map((item) => (
          <button key={item.value} type="button" className={`rounded-full px-2 py-1 text-[11px] ${kind === item.value ? "bg-accent text-white" : "border border-line bg-white"}`} onClick={() => setKind(item.value)}>{item.label}</button>
        ))}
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
      {points.length >= 3 ? <div className="mt-3"><FloorPlanView geometry={geometry} title="Your floor plan" /></div> : null}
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
