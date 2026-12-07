import { canDispatch, normalizeArea, totalSqFt, MAX_AREAS, type MeasuredArea } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB } from "../db";
import { ApiError } from "./errors";
import { getEstimate } from "./office";
import { getJobDetail } from "./jobs";
import type { SessionUser } from "./types";

/**
 * Measured areas (satellite trace now, AR from the store apps later) saved with an estimate,
 * and readable from the job the estimate became. One model for every source; see packages/shared/src/measure.ts.
 */

type AreaRow = { id: string; label: string; kind: string; source: string; geometry_json: string; sq_ft: number; accuracy_json: string | null; captured_with: string | null; created_at: string; updated_at: string };

function present(row: AreaRow): MeasuredArea {
  return {
    id: row.id,
    label: row.label,
    kind: row.kind as MeasuredArea["kind"],
    source: row.source as MeasuredArea["source"],
    geometry: JSON.parse(row.geometry_json),
    sqFt: Number(row.sq_ft) || 0,
    accuracy: row.accuracy_json ? JSON.parse(row.accuracy_json) : null,
    capturedWith: row.captured_with,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function areasFor(db: DB, companyId: string, estimateId: string): MeasuredArea[] {
  return many<AreaRow>(db, `SELECT * FROM measured_areas WHERE company_id = ? AND estimate_id = ? ORDER BY position, created_at`, companyId, estimateId).map(present);
}

export function measurePayload(areas: MeasuredArea[]) {
  return {
    areas,
    totalSqFt: totalSqFt(areas),
    note: "Satellite traces show the outside footprint. Confirm interior garage size on site before final pricing.",
  };
}

/** Anyone who can open the estimate (office, or the estimator it's assigned to) can read it. */
export function listMeasurements(db: DB, user: SessionUser, estimateId: string) {
  getEstimate(db, user, estimateId);
  return measurePayload(areasFor(db, user.companyId, estimateId));
}

/** Replaces the estimate's measured areas. Office or the assigned estimator. Server recomputes every sq ft. */
export function saveMeasurements(db: DB, user: SessionUser, estimateId: string, input: Record<string, unknown>) {
  getEstimate(db, user, estimateId); // 404 for other companies and unassigned crew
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
  const now = new Date().toISOString();
  const previous = new Map(many<{ id: string; created_at: string }>(db, `SELECT id, created_at FROM measured_areas WHERE company_id = ? AND estimate_id = ?`, user.companyId, estimateId).map((row) => [row.id, row.created_at]));
  tx(db, () => {
    run(db, `DELETE FROM measured_areas WHERE company_id = ? AND estimate_id = ?`, user.companyId, estimateId);
    clean.forEach((area, index) => {
      run(
        db,
        `INSERT INTO measured_areas (id, company_id, estimate_id, position, label, kind, source, geometry_json, sq_ft, accuracy_json, captured_with, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        // Ids are only reused inside the same estimate; a pasted id from another estimate gets a new one.
        previous.has(area.id) || !one(db, `SELECT id FROM measured_areas WHERE id = ?`, area.id) ? area.id : id("area"),
        user.companyId,
        estimateId,
        index + 1,
        area.label,
        area.kind,
        area.source,
        JSON.stringify(area.geometry),
        area.sqFt,
        area.accuracy ? JSON.stringify(area.accuracy) : null,
        area.capturedWith ?? null,
        user.id,
        previous.get(area.id) ?? now,
        now,
      );
    });
  });
  return measurePayload(areasFor(db, user.companyId, estimateId));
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
  const areas = areasFor(db, user.companyId, estimateId);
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
    // lineIndex is the row as shown (saving lines re-creates their ids, so the screen targets by row).
    const line = byIndex && !(typeof input.lineId === "string" && input.lineId)
      ? one<{ id: string; name: string }>(db, `SELECT id, name FROM estimate_lines WHERE option_id = ? ORDER BY position LIMIT 1 OFFSET ?`, optionId, input.lineIndex as number)
      : one<{ id: string; name: string }>(db, `SELECT id, name FROM estimate_lines WHERE id = ? AND option_id = ?`, String(input.lineId), optionId);
    if (!line) throw new ApiError(404, "NOT_FOUND", "That line isn't on this option. Reload and try again.");
    run(db, `UPDATE estimate_lines SET qty = ? WHERE id = ?`, qty, line.id);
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
  return measurePayload(estimates.flatMap((row) => areasFor(db, user.companyId, row.id)));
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
  // United States only (the app is US only): reject anything outside the US box so a bad drag can't send the map to the ocean.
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
