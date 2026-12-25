"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type Area = { id: string; label: string; source: string; sqFt: number; linearFt?: number; grossSqFt?: number; cutoutSqFt?: number; innerLinearFt?: number };
type History = { id: string; totalSqFt: number; totalLinearFt: number; areaCount: number; createdAt: string };
type Payload = { areas: Area[]; totalSqFt: number; totalLinearFt?: number; history?: History[]; note?: string };

function fmt(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 1 });
}

/** Saved satellite / AR / typed areas on an estimate, job, or lead. */
export function MeasureHistory({ path, title = "Saved measurements", emptyText }: { path: string; title?: string; emptyText?: string }) {
  const [data, setData] = useState<Payload | null>(null);
  useEffect(() => {
    let live = true;
    api<Payload>(path).then((body) => { if (live) setData(body); }).catch(() => { if (live) setData({ areas: [], totalSqFt: 0 }); });
    return () => { live = false; };
  }, [path]);
  if (!data) return null;
  if (!data.areas.length && !(data.history ?? []).length) return emptyText ? <p className="text-muted">{emptyText}</p> : null;
  return (
    <section className="rounded-lg border border-line bg-white p-3 text-xs" data-testid="saved-measurements">
      <p className="font-semibold">{title}</p>
      <p className="mt-1 text-muted">{fmt(data.totalSqFt)} sq ft · {fmt(data.totalLinearFt ?? 0)} linear ft</p>
      <ul className="mt-2 space-y-1">
        {data.areas.map((area) => (
          <li key={area.id} className="flex justify-between gap-2">
            <span>{area.label} <span className="text-muted">({area.source === "ar" ? "AR on site" : area.source === "manual" ? "typed in" : "satellite"})</span></span>
            <b>{area.cutoutSqFt ? `Gross ${fmt(area.grossSqFt ?? area.sqFt)} − Cutouts ${fmt(area.cutoutSqFt)} = Net ${fmt(area.sqFt)} sq ft` : `${fmt(area.sqFt)} sq ft`}</b>
          </li>
        ))}
      </ul>
      {(data.history ?? []).length ? (
        <ul className="mt-2 space-y-0.5 text-[11px] text-muted" data-testid="measure-history-list">
          {(data.history ?? []).slice(0, 5).map((row) => (
            <li key={row.id}>{new Date(row.createdAt).toLocaleString()} · {fmt(row.totalSqFt)} sq ft</li>
          ))}
        </ul>
      ) : null}
      {data.note ? <p className="mt-2 text-[11px] text-muted">{data.note}</p> : null}
    </section>
  );
}
