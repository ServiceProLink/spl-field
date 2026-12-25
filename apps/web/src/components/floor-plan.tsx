"use client";

import { floorPlanFromArea, floorPlanFromGeometry, type MeasureGeometry, type MeasuredArea } from "@serviceprolink/shared";

export function FloorPlanView({ geometry, title = "Floor plan", area }: { geometry: MeasureGeometry; title?: string; area?: Pick<MeasuredArea, "geometry" | "cutouts" | "kind" | "sqFt" | "grossSqFt" | "cutoutSqFt" | "linearFt" | "innerLinearFt"> }) {
  const plan = area ? floorPlanFromArea(area) : floorPlanFromGeometry(geometry);
  if (!plan) return null;
  const allPoints = [...plan.points, ...(plan.cutouts ?? []).flatMap((cutout) => cutout.points)];
  const xs = allPoints.map((point) => point.x);
  const ys = allPoints.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const pad = 28;
  const width = 280;
  const height = 200;
  const spanX = Math.max(maxX - minX, 0.1);
  const spanY = Math.max(maxY - minY, 0.1);
  const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
  const map = (point: { x: number; y: number }) => ({
    x: pad + (point.x - minX) * scale,
    y: height - pad - (point.y - minY) * scale,
  });
  const mapped = plan.points.map(map);
  const cx = mapped.reduce((sum, point) => sum + point.x, 0) / mapped.length;
  const cy = mapped.reduce((sum, point) => sum + point.y, 0) / mapped.length;
  const ring = (points: { x: number; y: number }[]) => points.map((point, index) => `${index ? "L" : "M"}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ") + " Z";
  const holePaths = (plan.cutouts ?? []).map((cutout) => ring(cutout.points.map(map)));
  const d = [ring(mapped), ...holePaths].join(" ");
  return (
    <section className="rounded-lg border border-line bg-white p-3 text-xs" data-testid="floor-plan">
      <p className="font-semibold">{title}</p>
      {plan.cutoutSqFt ? (
        <p className="mt-1 text-muted" data-testid="cutout-breakdown">Gross {plan.grossSqFt} − Cutouts {plan.cutoutSqFt} = Net {plan.sqFt} sq ft · {plan.perimeterFt} outer lf · {plan.innerLinearFt ?? 0} coping lf</p>
      ) : (
        <p className="mt-1 text-muted">{plan.sqFt} sq ft · {plan.perimeterFt} linear ft</p>
      )}
      <svg viewBox={`0 0 ${width} ${height}`} className="mt-2 h-40 w-full rounded bg-[#f4f7fb]" role="img" aria-label={title}>
        <path d={d} fill="#dbe7f5" fillRule="evenodd" stroke="#0d2b4e" strokeWidth="2" />
        {(plan.cutouts ?? []).map((cutout, cutoutIndex) => {
          const hole = cutout.points.map(map);
          const hx = hole.reduce((sum, point) => sum + point.x, 0) / hole.length;
          const hy = hole.reduce((sum, point) => sum + point.y, 0) / hole.length;
          return (
            <g key={cutoutIndex}>
              <path d={ring(hole)} fill="none" stroke="#c41e3a" strokeWidth="2" strokeDasharray="5 3" />
              <text x={hx} y={hy} textAnchor="middle" fontSize="10" fill="#c41e3a">{cutout.label} −{cutout.sqFt}</text>
            </g>
          );
        })}
        {mapped.map((point, index) => {
          const next = mapped[(index + 1) % mapped.length]!;
          const midX = (point.x + next.x) / 2;
          const midY = (point.y + next.y) / 2;
          const dx = midX - cx;
          const dy = midY - cy;
          const len = Math.hypot(dx, dy) || 1;
          return (
            <g key={index}>
              <circle cx={point.x} cy={point.y} r="3" fill="#0d2b4e" />
              <text x={midX + (dx / len) * 18} y={midY + (dy / len) * 18} textAnchor="middle" fontSize="10" fill="#0d2b4e">{plan.sides[index]?.lengthFt} ft</text>
            </g>
          );
        })}
      </svg>
      <ul className="mt-2 grid grid-cols-2 gap-1">
        {plan.sides.map((side) => <li key={side.index}>{side.label}: <b>{side.lengthFt} ft</b></li>)}
      </ul>
    </section>
  );
}
