import {
  calculateMaterials,
  canDispatch,
  materialLineDrafts,
  normalizeMeasureCalcSettings,
  totalLinearFt,
  totalSqFt,
  type MaterialCalcResult,
  type MeasuredArea,
  type MeasureCalcSettings,
} from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { getEstimate } from "./office";
import type { SessionUser } from "./types";

type AreaRow = { id: string; sq_ft: number; linear_ft: number | null; kind: string; geometry_json: string };

export function companyMeasureSettings(db: DB, companyId: string): MeasureCalcSettings {
  const row = one<{ measure_settings_json: string | null }>(db, `SELECT measure_settings_json FROM companies WHERE id = ?`, companyId);
  if (!row?.measure_settings_json) return normalizeMeasureCalcSettings(null);
  try {
    return normalizeMeasureCalcSettings(JSON.parse(row.measure_settings_json));
  } catch {
    return normalizeMeasureCalcSettings(null);
  }
}

export function saveCompanyMeasureSettings(db: DB, user: SessionUser, input: unknown): MeasureCalcSettings {
  if (user.role !== "owner" && user.role !== "dispatcher") throw new ApiError(403, "FORBIDDEN", "Only the office can change measurement settings.");
  const settings = normalizeMeasureCalcSettings(input);
  run(db, `UPDATE companies SET measure_settings_json = ? WHERE id = ?`, JSON.stringify(settings), user.companyId);
  return settings;
}

function areasFor(db: DB, companyId: string, estimateId: string) {
  return many<AreaRow>(db, `SELECT id, sq_ft, linear_ft, kind, geometry_json FROM measured_areas WHERE company_id = ? AND estimate_id = ? ORDER BY position`, companyId, estimateId).map((row) => ({
    id: row.id,
    sqFt: Number(row.sq_ft) || 0,
    linearFt: Number(row.linear_ft) || 0,
    kind: row.kind as MeasuredArea["kind"],
    geometry: JSON.parse(row.geometry_json) as MeasuredArea["geometry"],
  }));
}

export function estimateMaterialCalc(db: DB, user: SessionUser, estimateId: string, input: Record<string, unknown> = {}) {
  getEstimate(db, user, estimateId);
  const settings = companyMeasureSettings(db, user.companyId);
  const areas = areasFor(db, user.companyId, estimateId);
  const typed = Number(input.sqFt);
  const sqFt = Number.isFinite(typed) && typed > 0 ? typed : totalSqFt(areas);
  const linearFt = Number(input.linearFt) > 0 ? Number(input.linearFt) : totalLinearFt(areas);
  if (!(sqFt > 0)) throw new ApiError(400, "NO_AREAS", "Measure at least one area, or type the square footage, first.");
  const result = calculateMaterials(
    {
      sqFt,
      linearFt,
      includePrimer: input.includePrimer === undefined ? undefined : Boolean(input.includePrimer),
      wasteFactorPct: input.wasteFactorPct === undefined ? undefined : Number(input.wasteFactorPct),
    },
    settings,
  );
  const saved = one<{ measure_calc_json: string | null }>(db, `SELECT measure_calc_json FROM estimates WHERE id = ? AND company_id = ?`, estimateId, user.companyId);
  return { calc: result, saved: saved?.measure_calc_json ? safeParse(saved.measure_calc_json) : null, lines: materialLineDrafts(result) };
}

function safeParse(raw: string): MaterialCalcResult | null {
  try {
    return JSON.parse(raw) as MaterialCalcResult;
  } catch {
    return null;
  }
}

function matchBookItem(db: DB, companyId: string, draft: { name: string; category: string; kind: string }) {
  const byName = one<{ id: string; name: string; unit: string; unit_price: number; unit_cost: number; kind: string; description: string | null }>(
    db,
    `SELECT id, name, unit, unit_price, unit_cost, kind, description FROM price_book_items WHERE company_id = ? AND archived = 0 AND lower(name) = lower(?) LIMIT 1`,
    companyId,
    draft.name,
  );
  if (byName) return byName;
  return one<{ id: string; name: string; unit: string; unit_price: number; unit_cost: number; kind: string; description: string | null }>(
    db,
    `SELECT id, name, unit, unit_price, unit_cost, kind, description FROM price_book_items WHERE company_id = ? AND archived = 0 AND category = ? AND kind = ? ORDER BY position LIMIT 1`,
    companyId,
    draft.category,
    draft.kind,
  );
}

/**
 * Puts measured sq ft plus the material breakdown onto the estimate.
 * Existing lines with the same name keep their price; missing material lines are added from the price book when a match exists.
 */
export function applyMaterialCalc(db: DB, user: SessionUser, estimateId: string, input: Record<string, unknown>) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can change estimate lines.");
  const estimate = getEstimate(db, user, estimateId);
  if (estimate.status === "customer_approved" || estimate.status === "pro_approved") {
    throw new ApiError(409, "APPROVED", "The customer already approved this estimate, so its lines are locked.");
  }
  const preview = estimateMaterialCalc(db, user, estimateId, input);
  const optionId = String(input.optionId ?? "") || one<{ id: string }>(db, `SELECT id FROM estimate_options WHERE estimate_id = ? ORDER BY position LIMIT 1`, estimateId)?.id || "";
  if (!one(db, `SELECT id FROM estimate_options WHERE id = ? AND estimate_id = ?`, optionId, estimateId)) throw new ApiError(404, "NOT_FOUND", "Option not found.");
  const existing = many<{ id: string; name: string; kind: string; qty: number; unit: string | null }>(db, `SELECT id, name, kind, qty, unit FROM estimate_lines WHERE option_id = ? ORDER BY position`, optionId);
  const applied: { name: string; qty: number; unit: string }[] = [];
  const unitOf = (line: { unit: string | null }) => String(line.unit ?? "").toLowerCase();

  // Only rewrite a coating line that is already priced per sq ft. A flat "each" or job price must keep its qty.
  const coating = existing.find((line) => line.kind !== "material" && /sq/.test(unitOf(line)));
  const coatingQty = Math.ceil(preview.calc.billableSqFt);
  if (coating) {
    run(db, `UPDATE estimate_lines SET qty = ? WHERE id = ? AND company_id = ?`, coatingQty, coating.id, user.companyId);
    applied.push({ name: coating.name, qty: coatingQty, unit: "sq ft" });
  } else {
    const book = matchBookItem(db, user.companyId, { name: "Full-broadcast flake system", category: "flake", kind: "service" });
    const position = (one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) AS n FROM estimate_lines WHERE option_id = ?`, optionId)?.n ?? 0) + 1;
    run(
      db,
      `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost, unit, item_id, description, color) VALUES (?, ?, ?, 'service', ?, ?, ?, ?, 'sq ft', ?, ?, NULL)`,
      id("line"), optionId, position, book?.name ?? "Full-broadcast flake system", coatingQty, Number(book?.unit_price) || 0, Number(book?.unit_cost) || 0, book?.id ?? null, preview.calc.measuredSqFt + " sq ft measured",
    );
    applied.push({ name: book?.name ?? "Full-broadcast flake system", qty: coatingQty, unit: "sq ft" });
  }

  const used = new Set<string>(coating ? [coating.id] : []);
  for (const draft of preview.lines.filter((line) => line.kind === "material")) {
    const match = existing.find((line) => !used.has(line.id) && line.kind === "material" && unitOf(line) === draft.unit && (line.name.toLowerCase() === draft.name.toLowerCase() || line.name.toLowerCase().includes(draft.name.toLowerCase())));
    if (match) {
      used.add(match.id);
      run(db, `UPDATE estimate_lines SET qty = ? WHERE id = ? AND company_id = ?`, draft.qty, match.id, user.companyId);
      applied.push({ name: match.name, qty: draft.qty, unit: draft.unit });
      continue;
    }
    const book = matchBookItem(db, user.companyId, draft);
    const bookUnit = String(book?.unit ?? "").toLowerCase();
    const useBook = Boolean(book && bookUnit === draft.unit);
    const position = (one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) AS n FROM estimate_lines WHERE option_id = ?`, optionId)?.n ?? 0) + 1;
    run(
      db,
      `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost, unit, item_id, description, color) VALUES (?, ?, ?, 'material', ?, ?, ?, ?, ?, ?, ?, NULL)`,
      id("line"),
      optionId,
      position,
      useBook ? book!.name : draft.name,
      draft.qty,
      useBook ? Number(book?.unit_price) || 0 : 0,
      useBook ? Number(book?.unit_cost) || 0 : 0,
      draft.unit,
      useBook ? book!.id : null,
      draft.description,
    );
    applied.push({ name: useBook ? book!.name : draft.name, qty: draft.qty, unit: draft.unit });
  }

  const now = new Date().toISOString();
  run(db, `UPDATE estimates SET measure_calc_json = ?, updated_at = ? WHERE id = ? AND company_id = ?`, JSON.stringify(preview.calc), now, estimateId, user.companyId);
  return { applied, calc: preview.calc, estimate: getEstimate(db, user, estimateId) };
}
