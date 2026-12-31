import { areaLinearFt, canDispatch, normalizeArea, totalLinearFt, totalSqFt, MAX_AREAS, type MeasuredArea } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB } from "../db";
import { ApiError } from "./errors";
import { getVisibleLead } from "./leads";
import { getEstimate } from "./office";
import { getJobDetail } from "./jobs";
import type { SessionUser } from "./types";

/**
 * Measured areas (satellite trace, AR / on-site, or typed) saved with an estimate or a lead,
 * and readable from the job the estimate became. One model for every source; see packages/shared/src/measure.ts.
 */

type AreaRow = {
  id: string;
  label: string;
  kind: string;
  source: string;
  geometry_json: string;
  sq_ft: number;
  linear_ft: number | null;
  height_ft: number | null;
  accuracy_json: string | null;
  captured_with: string | null;
  created_at: string;
  updated_at: string;
  cutouts_json?: string | null;
  gross_sq_ft?: number | null;
  cutout_sq_ft?: number | null;
  inner_linear_ft?: number | null;
};

type SaveRow = { id: string; areas_json: string; total_sq_ft: number; total_linear_ft: number; created_by: string | null; created_at: string };

function present(row: AreaRow): MeasuredArea {
  const geometry = JSON.parse(row.geometry_json) as MeasuredArea["geometry"];
  const area: MeasuredArea = {
    id: row.id,
    label: row.label,
    kind: row.kind as MeasuredArea["kind"],
    source: row.source as MeasuredArea["source"],
    geometry,
    sqFt: Number(row.sq_ft) || 0,
    linearFt: row.linear_ft != null ? Number(row.linear_ft) : undefined,
    heightFt: row.height_ft != null ? Number(row.height_ft) : null,
    accuracy: row.accuracy_json ? JSON.parse(row.accuracy_json) : null,
    capturedWith: row.captured_with,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    cutouts: row.cutouts_json ? JSON.parse(row.cutouts_json) : [],
    grossSqFt: row.gross_sq_ft != null ? Number(row.gross_sq_ft) : Number(row.sq_ft) || 0,
    cutoutSqFt: row.cutout_sq_ft != null ? Number(row.cutout_sq_ft) : 0,
    innerLinearFt: row.inner_linear_ft != null ? Number(row.inner_linear_ft) : 0,
  };
  if (!(area.linearFt && area.linearFt > 0)) area.linearFt = areaLinearFt(area);
  return area;
}

function areasForEstimate(db: DB, companyId: string, estimateId: string): MeasuredArea[] {
  return many<AreaRow>(db, `SELECT * FROM measured_areas WHERE company_id = ? AND estimate_id = ? ORDER BY position, created_at`, companyId, estimateId).map(present);
}

function areasForLead(db: DB, companyId: string, leadId: string): MeasuredArea[] {
  return many<AreaRow>(db, `SELECT * FROM measured_areas WHERE company_id = ? AND lead_id = ? AND (estimate_id = '' OR estimate_id IS NULL) ORDER BY position, created_at`, companyId, leadId).map(present);
}

function historyFor(db: DB, companyId: string, estimateId: string | null, leadId: string | null) {
  const rows = estimateId
    ? many<SaveRow>(db, `SELECT id, areas_json, total_sq_ft, total_linear_ft, created_by, created_at FROM measured_area_saves WHERE company_id = ? AND estimate_id = ? ORDER BY created_at DESC LIMIT 20`, companyId, estimateId)
    : many<SaveRow>(db, `SELECT id, areas_json, total_sq_ft, total_linear_ft, created_by, created_at FROM measured_area_saves WHERE company_id = ? AND lead_id = ? ORDER BY created_at DESC LIMIT 20`, companyId, leadId);
  return rows.map((row) => ({
    id: row.id,
    totalSqFt: Number(row.total_sq_ft) || 0,
    totalLinearFt: Number(row.total_linear_ft) || 0,
    areaCount: (() => { try { return (JSON.parse(row.areas_json) as unknown[]).length; } catch { return 0; } })(),
    createdAt: row.created_at,
    createdBy: row.created_by,
  }));
}

export function measurePayload(areas: MeasuredArea[], history: ReturnType<typeof historyFor> = []) {
  return {
    areas,
    totalSqFt: totalSqFt(areas),
    totalLinearFt: totalLinearFt(areas),
    history,
    note: "Satellite traces show the outside footprint. Confirm interior garage size, stem walls, and aprons on site before final pricing.",
  };
}

function recordSave(db: DB, user: SessionUser, estimateId: string | null, leadId: string | null, areas: MeasuredArea[]) {
  run(
    db,
    `INSERT INTO measured_area_saves (id, company_id, estimate_id, lead_id, areas_json, total_sq_ft, total_linear_ft, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id("msave"),
    user.companyId,
    estimateId,
    leadId,
    JSON.stringify(areas.map((area) => ({ id: area.id, label: area.label, kind: area.kind, source: area.source, sqFt: area.sqFt, linearFt: area.linearFt ?? 0 }))),
    totalSqFt(areas),
    totalLinearFt(areas),
    user.id,
    new Date().toISOString(),
  );
}

function cleanAreas(input: Record<string, unknown>): MeasuredArea[] {
  const list = Array.isArray(input.areas) ? input.areas : null;
  if (!list) throw new ApiError(400, "BAD_AREAS", "Send an areas list (it can be empty).");
  if (list.length > MAX_AREAS) throw new ApiError(400, "TOO_MANY_AREAS", `Up to ${MAX_AREAS} areas per estimate.`);
  const clean: MeasuredArea[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of list.entries()) {
    const result = normalizeArea(raw, () => id("area"));
    if (!result.ok) throw new ApiError(400, "BAD_AREA", `Area ${index + 1}: ${result.error}`);
    if (seen.has(result.area.id)) result.area.id = id("area");
    seen.add(result.area.id);
    clean.push(result.area);
  }
  return clean;
}

function replaceAreas(db: DB, user: SessionUser, estimateId: string, leadId: string | null, clean: MeasuredArea[]) {
  const now = new Date().toISOString();
  const previous = new Map(
    many<{ id: string; created_at: string }>(
      db,
      estimateId
        ? `SELECT id, created_at FROM measured_areas WHERE company_id = ? AND estimate_id = ?`
        : `SELECT id, created_at FROM measured_areas WHERE company_id = ? AND lead_id = ? AND (estimate_id = '' OR estimate_id IS NULL)`,
      user.companyId,
      estimateId || leadId,
    ).map((row) => [row.id, row.created_at]),
  );
  tx(db, () => {
    if (estimateId) run(db, `DELETE FROM measured_areas WHERE company_id = ? AND estimate_id = ?`, user.companyId, estimateId);
    else run(db, `DELETE FROM measured_areas WHERE company_id = ? AND lead_id = ? AND (estimate_id = '' OR estimate_id IS NULL)`, user.companyId, leadId);
    clean.forEach((area, index) => {
      run(
        db,
        `INSERT INTO measured_areas (id, company_id, estimate_id, lead_id, position, label, kind, source, geometry_json, sq_ft, linear_ft, height_ft, accuracy_json, captured_with, created_by, created_at, updated_at, cutouts_json, gross_sq_ft, cutout_sq_ft, inner_linear_ft)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        previous.has(area.id) || !one(db, `SELECT id FROM measured_areas WHERE id = ?`, area.id) ? area.id : id("area"),
        user.companyId,
        estimateId,
        leadId,
        index + 1,
        area.label,
        area.kind,
        area.source,
        JSON.stringify(area.geometry),
        area.sqFt,
        area.linearFt ?? areaLinearFt(area),
        area.heightFt ?? null,
        area.accuracy ? JSON.stringify(area.accuracy) : null,
        area.capturedWith ?? null,
        user.id,
        previous.get(area.id) ?? now,
        now,
        JSON.stringify(area.cutouts ?? []),
        area.grossSqFt ?? area.sqFt,
        area.cutoutSqFt ?? 0,
        area.innerLinearFt ?? 0,
      );
    });
    recordSave(db, user, estimateId || null, leadId, clean);
  });
}

/** Anyone who can open the estimate (office, or the estimator it's assigned to) can read it. */
export function listMeasurements(db: DB, user: SessionUser, estimateId: string) {
  getEstimate(db, user, estimateId);
  return measurePayload(areasForEstimate(db, user.companyId, estimateId), historyFor(db, user.companyId, estimateId, null));
}

/** Replaces the estimate's measured areas. Office or the assigned estimator. Server recomputes every sq ft. */
export function saveMeasurements(db: DB, user: SessionUser, estimateId: string, input: Record<string, unknown>) {
  getEstimate(db, user, estimateId); // 404 for other companies and unassigned crew
  const clean = cleanAreas(input);
  replaceAreas(db, user, estimateId, null, clean);
  return measurePayload(areasForEstimate(db, user.companyId, estimateId), historyFor(db, user.companyId, estimateId, null));
}

export function listLeadMeasurements(db: DB, user: SessionUser, leadId: string) {
  getVisibleLead(db, user, leadId);
  return measurePayload(areasForLead(db, user.companyId, leadId), historyFor(db, user.companyId, null, leadId));
}

export function saveLeadMeasurements(db: DB, user: SessionUser, leadId: string, input: Record<string, unknown>) {
  getVisibleLead(db, user, leadId);
  const clean = cleanAreas(input);
  replaceAreas(db, user, "", leadId, clean);
  return measurePayload(areasForLead(db, user.companyId, leadId), historyFor(db, user.companyId, null, leadId));
}

/** After a lead becomes an estimate, copy any lead-only traces onto that estimate. */
export function attachLeadMeasurementsToEstimate(db: DB, companyId: string, leadId: string, estimateId: string) {
  run(db, `UPDATE measured_areas SET estimate_id = ? WHERE company_id = ? AND lead_id = ? AND (estimate_id = '' OR estimate_id IS NULL)`, estimateId, companyId, leadId);
  run(db, `UPDATE measured_area_saves SET estimate_id = ? WHERE company_id = ? AND lead_id = ? AND (estimate_id IS NULL OR estimate_id = '')`, estimateId, companyId, leadId);
}

/**
 * Puts the measured total into one line's quantity, or adds a price-book line with that quantity.
 * Only the qty changes on an existing line; price, cost, color and description stay as they are.
 */
export function applyMeasurements(db: DB, user: SessionUser, estimateId: string, input: Record<string, unknown>) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can change estimate lines.");
  const estimate = getEstimate(db, user, estimateId);
  if (estimate.status === "customer_approved" || estimate.status === "pro_approved") {
    throw new ApiError(409, "APPROVED", "The customer already approved this estimate, so its lines are locked.");
  }
  const areas = areasForEstimate(db, user.companyId, estimateId);
  const areaIds = Array.isArray(input.areaIds) ? input.areaIds.filter((value): value is string => typeof value === "string") : null;
  if (areaIds?.some((areaId) => !areas.some((area) => area.id === areaId))) throw new ApiError(400, "BAD_AREA", "One of those areas isn't on this estimate.");
  const qty = totalSqFt(areas, areaIds);
  if (!(qty > 0)) throw new ApiError(400, "NO_AREAS", "Measure at least one area first.");
  const optionId = String(input.optionId ?? "") || one<{ id: string }>(db, `SELECT id FROM estimate_options WHERE estimate_id = ? ORDER BY position LIMIT 1`, estimateId)?.id || "";
  if (!one(db, `SELECT id FROM estimate_options WHERE id = ? AND estimate_id = ?`, optionId, estimateId)) throw new ApiError(404, "NOT_FOUND", "Option not found.");
  const now = new Date().toISOString();
  let lineName = "";
  const byIndex = typeof input.lineIndex === "number" && Number.isInteger(input.lineIndex) && input.lineIndex >= 0;
  if ((typeof input.lineId === "string" && input.lineId) || byIndex) {
    const line = byIndex && !(typeof input.lineId === "string" && input.lineId)
      ? one<{ id: string; name: string }>(db, `SELECT id, name FROM estimate_lines WHERE option_id = ? ORDER BY position LIMIT 1 OFFSET ?`, optionId, input.lineIndex as number)
      : one<{ id: string; name: string }>(db, `SELECT id, name FROM estimate_lines WHERE id = ? AND option_id = ?`, String(input.lineId), optionId);
    if (!line) throw new ApiError(404, "NOT_FOUND", "That line isn't on this option. Reload and try again.");
    run(db, `UPDATE estimate_lines SET qty = ? WHERE id = ? AND company_id = ?`, qty, line.id, user.companyId);
    lineName = line.name;
  } else if (typeof input.itemId === "string" && input.itemId) {
    const item = one<{ kind: string; name: string; unit: string; unit_price: number; unit_cost: number; description: string | null }>(db, `SELECT kind, name, unit, unit_price, unit_cost, description FROM price_book_items WHERE id = ? AND company_id = ? AND archived = 0`, input.itemId, user.companyId);
    if (!item) throw new ApiError(404, "NOT_FOUND", "That price book item isn't available.");
    const position = (one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) AS n FROM estimate_lines WHERE option_id = ?`, optionId)?.n ?? 0) + 1;
    run(
      db,
      `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost, unit, item_id, description, color) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      id("line"), optionId, position, item.kind === "material" ? "material" : "service", item.name, qty, Number(item.unit_price) || 0, Number(item.unit_cost) || 0, item.unit || "sq ft", input.itemId, item.description ?? null,
    );
    lineName = item.name;
  } else {
    throw new ApiError(400, "NO_TARGET", "Pick the line to fill in, or a price book item to add.");
  }
  run(db, `UPDATE estimates SET updated_at = ? WHERE id = ? AND company_id = ?`, now, estimateId, user.companyId);
  return { applied: { qty, lineName, optionId, areaCount: areaIds?.length || areas.length }, estimate: getEstimate(db, user, estimateId) };
}

/** Areas measured on the estimate a job came from (the job page and the crew app read these). */
export function jobMeasurements(db: DB, user: SessionUser, jobId: string) {
  getJobDetail(db, user, jobId);
  const estimates = many<{ id: string }>(db, `SELECT id FROM estimates WHERE company_id = ? AND job_id = ?`, user.companyId, jobId);
  const areas = estimates.flatMap((row) => areasForEstimate(db, user.companyId, row.id));
  const history = estimates.flatMap((row) => historyFor(db, user.companyId, row.id, null));
  return measurePayload(areas, history);
}

/**
 * The satellite pin for an estimate: the spot the estimator confirmed ("confirmed") or dragged onto the right roof ("moved").
 * Once saved it is used instead of the address lookup, so the same house opens every time.
 */
export function getPin(db: DB, user: SessionUser, estimateId: string) {
  const estimate = getEstimate(db, user, estimateId);
  return { pin: estimate.pin };
}

export function savePin(db: DB, user: SessionUser, estimateId: string, input: Record<string, unknown>) {
  getEstimate(db, user, estimateId); // 404 for other companies and unassigned crew
  const lat = Number(input.lat);
  const lng = Number(input.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 17 || lat > 72 || lng < -180 || lng > -64) throw new ApiError(400, "BAD_PIN", "That pin isn't on a US map. Drag it back onto the property.");
  const status = input.moved === true ? "moved" : "confirmed";
  const now = new Date().toISOString();
  run(db, `UPDATE estimates SET pin_lat = ?, pin_lng = ?, pin_status = ?, pin_at = ?, pin_by = ?, updated_at = ? WHERE id = ? AND company_id = ?`, Math.round(lat * 1e7) / 1e7, Math.round(lng * 1e7) / 1e7, status, now, user.id, now, estimateId, user.companyId);
  return getPin(db, user, estimateId);
}

export function clearPin(db: DB, user: SessionUser, estimateId: string) {
  getEstimate(db, user, estimateId);
  run(db, `UPDATE estimates SET pin_lat = NULL, pin_lng = NULL, pin_status = NULL, pin_at = NULL, pin_by = NULL WHERE id = ? AND company_id = ?`, estimateId, user.companyId);
  return getPin(db, user, estimateId);
}
