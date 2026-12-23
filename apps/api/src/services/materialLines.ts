import type { DB } from "../db";
import { featureOn } from "./features";

/**
 * Settings > Features "Hide material lines from customers" (Dec 9 2026). Customer-facing estimates, invoices and PDFs
 * show one "Materials" line with the combined total instead of each material. Totals don't change. Office views keep
 * every line.
 */
type Line = { name: string; qty: number; unitPrice: number; total: number; kind?: string | null; description?: string | null; unit?: string | null; optional?: boolean | number | null };

export function foldMaterialLines<T extends Line>(lines: T[], idHint = "materials"): T[] {
  const materials = lines.filter((line) => line.kind === "material" && !line.optional);
  if (materials.length === 0) return lines;
  const total = Math.round(materials.reduce((sum, line) => sum + (Number(line.total) || 0), 0) * 100) / 100;
  const firstIndex = lines.findIndex((line) => line.kind === "material" && !line.optional);
  const folded = { ...materials[0]!, id: `${idHint}`, name: "Materials", description: null, qty: 1, unit: null, unitPrice: total, total, color: null, kind: "material" } as T;
  const out = lines.filter((line) => line.kind !== "material" || Boolean(line.optional));
  out.splice(Math.min(Math.max(firstIndex, 0), out.length), 0, folded);
  return out;
}

export function customerLines<T extends Line>(db: DB, companyId: string, lines: T[], idHint?: string): T[] {
  return featureOn(db, companyId, "hide_material_lines") ? foldMaterialLines(lines, idHint) : lines;
}
