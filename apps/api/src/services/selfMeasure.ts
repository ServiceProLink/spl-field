/**
 * Homeowner self-measure links. A contractor shares /m/<token>; the homeowner traces or types
 * a garage/patio and the areas land on the lead or estimate.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { areaLinearFt, canDispatch, normalizeArea, totalLinearFt, totalSqFt, MAX_AREAS, type MeasuredArea } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB } from "../db";
import { ApiError } from "./errors";
import { featureOn } from "./features";
import { getVisibleLead } from "./leads";
import { getEstimate } from "./office";
import { publicWebUrl } from "./payments";
import type { AppDeps, SessionUser } from "./types";

const hits = new Map<string, number[]>();

type ShareRow = {
  id: string;
  company_id: string;
  token: string;
  lead_id: string | null;
  estimate_id: string | null;
  status: string;
  created_at: string;
  submitted_at: string | null;
  revoked_at: string | null;
};

function rateLimit(key: string, max: number, windowMs: number, now: Date): void {
  const list = (hits.get(key) ?? []).filter((at) => now.getTime() - at < windowMs);
  if (list.length >= max) {
    hits.set(key, list);
    throw new ApiError(429, "SLOW_DOWN", "Too many measure requests. Please wait a few minutes and try again.");
  }
  list.push(now.getTime());
  hits.set(key, list);
}

export function resetSelfMeasureRateLimits(): void {
  hits.clear();
}

function requireMeasureFeature(db: DB, companyId: string): void {
  if (!featureOn(db, companyId, "satelliteArMeasuring")) {
    throw new ApiError(404, "NOT_FOUND", "This measure link isn't available.");
  }
}

function shareUrl(deps: AppDeps, token: string): string {
  return `${publicWebUrl(deps)}/m/${token}`;
}

function presentShare(deps: AppDeps, row: ShareRow) {
  return {
    id: row.id,
    token: row.token,
    url: shareUrl(deps, row.token),
    leadId: row.lead_id,
    estimateId: row.estimate_id,
    status: row.revoked_at ? "revoked" : row.status,
    createdAt: row.created_at,
    submittedAt: row.submitted_at,
  };
}

function loadShare(db: DB, token: string): ShareRow {
  const row = one<ShareRow>(db, `SELECT * FROM measure_shares WHERE token = ?`, token);
  if (!row || row.revoked_at) throw new ApiError(404, "NOT_FOUND", "This measure link isn't available.");
  requireMeasureFeature(db, row.company_id);
  return row;
}

function cleanAreas(input: unknown): MeasuredArea[] {
  const list = Array.isArray(input) ? input : null;
  if (!list || !list.length) throw new ApiError(400, "BAD_AREAS", "Add at least one measured area.");
  if (list.length > MAX_AREAS) throw new ApiError(400, "TOO_MANY_AREAS", `Up to ${MAX_AREAS} areas.`);
  const clean: MeasuredArea[] = [];
  for (const [index, raw] of list.entries()) {
    const result = normalizeArea(raw, () => id("area"));
    if (!result.ok) throw new ApiError(400, "BAD_AREA", `Area ${index + 1}: ${result.error}`);
    clean.push(result.area);
  }
  return clean;
}

function insertAreas(db: DB, companyId: string, estimateId: string, leadId: string | null, areas: MeasuredArea[], capturedWith: string) {
  const now = new Date().toISOString();
  const start = one<{ n: number }>(
    db,
    estimateId
      ? `SELECT COALESCE(MAX(position), 0) AS n FROM measured_areas WHERE company_id = ? AND estimate_id = ?`
      : `SELECT COALESCE(MAX(position), 0) AS n FROM measured_areas WHERE company_id = ? AND lead_id = ? AND (estimate_id = '' OR estimate_id IS NULL)`,
    companyId,
    estimateId || leadId,
  )?.n ?? 0;
  tx(db, () => {
    areas.forEach((area, index) => {
      run(
        db,
        `INSERT INTO measured_areas (id, company_id, estimate_id, lead_id, position, label, kind, source, geometry_json, sq_ft, linear_ft, height_ft, accuracy_json, captured_with, created_by, created_at, updated_at, cutouts_json, gross_sq_ft, cutout_sq_ft, inner_linear_ft)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        area.id,
        companyId,
        estimateId,
        leadId,
        start + index + 1,
        area.label,
        area.kind,
        area.source,
        JSON.stringify(area.geometry),
        area.sqFt,
        area.linearFt ?? areaLinearFt(area),
        area.heightFt ?? null,
        area.accuracy ? JSON.stringify(area.accuracy) : JSON.stringify({ method: "homeowner", estErrorPct: 10 }),
        capturedWith,
        "homeowner",
        now,
        now,
        JSON.stringify(area.cutouts ?? []),
        area.grossSqFt ?? area.sqFt,
        area.cutoutSqFt ?? 0,
        area.innerLinearFt ?? 0,
      );
    });
    run(
      db,
      `INSERT INTO measured_area_saves (id, company_id, estimate_id, lead_id, areas_json, total_sq_ft, total_linear_ft, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id("msave"),
      companyId,
      estimateId || null,
      leadId,
      JSON.stringify(areas.map((area) => ({ id: area.id, label: area.label, kind: area.kind, source: area.source, sqFt: area.sqFt, linearFt: area.linearFt ?? 0 }))),
      totalSqFt(areas),
      totalLinearFt(areas),
      "homeowner",
      now,
    );
  });
}

export function createMeasureShare(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can send a self-measure link.");
  requireMeasureFeature(deps.db, user.companyId);
  const leadId = typeof input.leadId === "string" ? input.leadId.trim() : "";
  const estimateId = typeof input.estimateId === "string" ? input.estimateId.trim() : "";
  if (!leadId && !estimateId) throw new ApiError(400, "NO_TARGET", "Pick a lead or an estimate for this measure link.");
  if (leadId) getVisibleLead(deps.db, user, leadId);
  if (estimateId) getEstimate(deps.db, user, estimateId);
  const token = randomBytes(18).toString("base64url");
  const row: ShareRow = {
    id: id("mshare"),
    company_id: user.companyId,
    token,
    lead_id: leadId || null,
    estimate_id: estimateId || null,
    status: "open",
    created_at: deps.now().toISOString(),
    submitted_at: null,
    revoked_at: null,
  };
  run(
    deps.db,
    `INSERT INTO measure_shares (id, company_id, token, lead_id, estimate_id, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`,
    row.id, row.company_id, row.token, row.lead_id, row.estimate_id, user.id, row.created_at,
  );
  return { share: presentShare(deps, row) };
}

export function listMeasureShares(deps: AppDeps, user: SessionUser, query: { leadId?: string; estimateId?: string }) {
  requireMeasureFeature(deps.db, user.companyId);
  const rows = query.estimateId
    ? many<ShareRow>(deps.db, `SELECT * FROM measure_shares WHERE company_id = ? AND estimate_id = ? ORDER BY created_at DESC`, user.companyId, query.estimateId)
    : query.leadId
      ? many<ShareRow>(deps.db, `SELECT * FROM measure_shares WHERE company_id = ? AND lead_id = ? ORDER BY created_at DESC`, user.companyId, query.leadId)
      : many<ShareRow>(deps.db, `SELECT * FROM measure_shares WHERE company_id = ? ORDER BY created_at DESC LIMIT 50`, user.companyId);
  return { shares: rows.map((row) => presentShare(deps, row)) };
}

export function publicMeasureShare(deps: AppDeps, token: string) {
  const share = loadShare(deps.db, token);
  const company = one<{ name: string; slug: string; shop_phone: string | null; logo_data_url: string | null }>(
    deps.db,
    `SELECT name, slug, shop_phone, logo_data_url FROM companies WHERE id = ?`,
    share.company_id,
  );
  if (!company) throw new ApiError(404, "NOT_FOUND", "This measure link isn't available.");
  return {
    company: { name: company.name, slug: company.slug, phone: company.shop_phone, logoUrl: company.logo_data_url ? `${deps.publicApiUrl ?? ""}/public/companies/${company.slug}/logo` : null },
    status: share.status,
    submittedAt: share.submitted_at,
    leadId: share.lead_id,
    estimateId: share.estimate_id,
  };
}

export function submitPublicMeasure(deps: AppDeps, token: string, input: Record<string, unknown>, ip: string) {
  const share = loadShare(deps.db, token);
  rateLimit(`measure:${ip}`, process.env.NODE_ENV === "test" ? 1000 : 12, 60 * 60_000, deps.now());
  if (share.status === "submitted") throw new ApiError(409, "ALREADY_SUBMITTED", "These measurements were already sent. Ask the contractor for a new link if you need to change them.");
  let areas: MeasuredArea[];
  if (Array.isArray(input.areas) && input.areas.length) {
    areas = cleanAreas(input.areas);
  } else {
    const lengthFt = Number(input.lengthFt);
    const widthFt = Number(input.widthFt);
    const sqFt = Number(input.squareFeet);
    if (lengthFt > 0 && widthFt > 0) {
      const result = normalizeArea({
        label: String(input.label ?? "Homeowner area"),
        kind: input.kind ?? "garage",
        source: "manual",
        geometry: { type: "none" },
        sqFt: Math.round(lengthFt * widthFt * 10) / 10,
        linearFt: Math.round((lengthFt + widthFt) * 2 * 10) / 10,
      }, () => id("area"));
      if (!result.ok) throw new ApiError(400, "BAD_AREA", result.error);
      areas = [result.area];
    } else if (sqFt > 0) {
      const result = normalizeArea({
        label: String(input.label ?? "Homeowner area"),
        kind: input.kind ?? "other",
        source: "manual",
        geometry: { type: "none" },
        sqFt,
      }, () => id("area"));
      if (!result.ok) throw new ApiError(400, "BAD_AREA", result.error);
      areas = [result.area];
    } else {
      throw new ApiError(400, "BAD_AREAS", "Trace the area, or type length and width, or square feet.");
    }
  }
  const estimateId = share.estimate_id ?? "";
  const leadId = share.lead_id;
  insertAreas(deps.db, share.company_id, estimateId, leadId, areas, "Homeowner self-measure");
  if (typeof input.photoBase64 === "string" && input.photoBase64.length > 40 && leadId) {
    const bytes = Buffer.from(input.photoBase64.replace(/^data:[^;]+;base64,/, ""), "base64");
    if (bytes.length > 0 && bytes.length <= 8_000_000) {
      const dir = path.join(deps.uploadDir, share.company_id, "self-measure");
      mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, `${share.id}.jpg`);
      writeFileSync(filePath, bytes);
      run(
        deps.db,
        `INSERT INTO lead_attachments (id, company_id, lead_id, caption, storage_path, content_type, taken_by, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
        id("latt"), share.company_id, leadId, "Homeowner measure photo", filePath, "image/jpeg", deps.now().toISOString(),
      );
    }
  }
  const now = deps.now().toISOString();
  run(deps.db, `UPDATE measure_shares SET status = 'submitted', submitted_at = ? WHERE id = ? AND company_id = ?`, now, share.id, share.company_id);
  if (leadId) {
    const note = `Homeowner self-measure: ${totalSqFt(areas)} sq ft, ${totalLinearFt(areas)} linear ft.`;
    const lead = one<{ notes: string | null }>(deps.db, `SELECT notes FROM leads WHERE id = ? AND company_id = ?`, leadId, share.company_id);
    run(deps.db, `UPDATE leads SET notes = ?, updated_at = ?, last_activity_at = ? WHERE id = ? AND company_id = ?`, [lead?.notes, note].filter(Boolean).join("\n"), now, now, leadId, share.company_id);
  }
  return { ok: true, totalSqFt: totalSqFt(areas), totalLinearFt: totalLinearFt(areas), areaCount: areas.length };
}
