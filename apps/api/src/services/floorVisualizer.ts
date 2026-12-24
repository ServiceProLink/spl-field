/**
 * AI Floor / Job Visualizer for SPL Field.
 *
 * Estimators upload a bare-concrete photo, pick a surface and flake blend, and get a
 * before/after preview. Attach to Estimate puts that pair on the customer estimate link
 * with an "Illustrative preview" caption. Every row is scoped by company_id.
 *
 * Live generation uses OpenAI image edits when OPENAI_API_KEY is set (and the process is
 * not a test or DEMO_MODE). Otherwise a local mock coats the photo so UI and tests work
 * without a key. OPENAI_IMAGE_MODEL overrides the default gpt-image-1 model.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { assertJobAccess } from "./access";
import { ApiError } from "./errors";
import { mockAfterPng, openAiCoatFloor, sniffImage, visualizerLiveEnabled } from "./floorVisualizerImage";
import { getVisibleLead } from "./leads";
import { getEstimate } from "./office";
import type { AppDeps, SessionUser } from "./types";

export const FLOOR_SURFACES = [
  { id: "garage", label: "Garage" },
  { id: "patio", label: "Patio" },
  { id: "pool_deck", label: "Pool deck" },
  { id: "porch", label: "Porch" },
  { id: "commercial", label: "Commercial floor" },
] as const;

export type FloorSurfaceId = (typeof FLOOR_SURFACES)[number]["id"];

export const PRESET_SWATCHES = [
  { id: "preset_saddle_tan", name: "Saddle Tan", colors: ["#c4a574", "#8d6b45", "#e6d3b0", "#5c4632", "#d9c4a0"] },
  { id: "preset_cappuccino", name: "Cappuccino", colors: ["#6f4e37", "#c4a484", "#3e2a1f", "#a67c52", "#e8d5c4"] },
  { id: "preset_gravel_gray", name: "Gravel/Gray", colors: ["#8b8f93", "#5c6166", "#c5c8cb", "#3f4347", "#a7adb2"] },
  { id: "preset_granite", name: "Granite", colors: ["#4a4e52", "#d8d6d1", "#2b2e31", "#9aa0a6", "#6d7278"] },
  { id: "preset_midnight", name: "Midnight/Charcoal", colors: ["#1f2328", "#3a4048", "#0e1114", "#5a616a", "#2c3138"] },
  { id: "preset_coastal_blue", name: "Coastal Blue", colors: ["#3d6f8c", "#d7e4ea", "#1f3f54", "#7aa0b5", "#eef4f6"] },
] as const;

const MAX_BYTES = 8_000_000;
const ILLUSTRATIVE_CAPTION = "Illustrative preview";

type SwatchRow = { id: string; company_id: string; name: string; colors_json: string; archived: number; position: number; created_at: string; updated_at: string; system?: string | null };
type VizRow = {
  id: string;
  company_id: string;
  estimate_id: string | null;
  lead_id: string | null;
  job_id: string | null;
  surface_type: string;
  swatch_id: string;
  swatch_name: string;
  before_path: string;
  after_path: string;
  before_type: string;
  after_type: string;
  mode: string;
  attached: number;
  created_by: string | null;
  created_at: string;
};

export type FloorSwatch = { id: string; name: string; colors: string[]; preset: boolean; archived: boolean; system: string };

function parseColors(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const colors = raw
    .map((item) => String(item ?? "").trim())
    .map((item) => (item.startsWith("#") ? item : `#${item}`))
    .filter((item) => /^#[0-9a-fA-F]{6}$/.test(item))
    .slice(0, 8);
  if (colors.length < 2) throw new ApiError(400, "BAD_SWATCH", "Add at least two hex colors for the flake blend, like #C4A574.");
  return colors.map((item) => item.toUpperCase());
}

function cleanName(value: unknown): string {
  const name = String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (name.length < 2) throw new ApiError(400, "NAME_REQUIRED", "Give the swatch a name.");
  return name;
}

function surfaceOf(value: unknown): FloorSurfaceId {
  const idValue = String(value ?? "").trim();
  if ((FLOOR_SURFACES as readonly { id: string }[]).some((item) => item.id === idValue)) return idValue as FloorSurfaceId;
  throw new ApiError(400, "BAD_SURFACE", "Pick a surface: garage, patio, pool deck, porch, or commercial floor.");
}

function presentSwatch(row: SwatchRow): FloorSwatch {
  let colors: string[] = [];
  try {
    colors = parseColors(JSON.parse(row.colors_json));
  } catch {
    colors = ["#888888", "#CCCCCC"];
  }
  return { id: row.id, name: row.name, colors, preset: false, archived: row.archived === 1, system: row.system || "flake" };
}

export function listFloorSwatches(db: DB, user: SessionUser, includeArchived = false): { swatches: FloorSwatch[]; surfaces: typeof FLOOR_SURFACES; mode: "openai" | "mock"; maxBytes: number } {
  const custom = many<SwatchRow>(
    db,
    `SELECT * FROM floor_swatches WHERE company_id = ? ${includeArchived ? "" : "AND archived = 0"} ORDER BY position, name`,
    user.companyId,
  ).map(presentSwatch);
  return {
    swatches: [...PRESET_SWATCHES.map((item) => ({ id: item.id, name: item.name, colors: [...item.colors], preset: true, archived: false, system: "flake" })), ...custom],
    surfaces: FLOOR_SURFACES,
    mode: visualizerLiveEnabled() ? "openai" : "mock",
    maxBytes: MAX_BYTES,
  };
}

function requireOffice(user: SessionUser): void {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can change floor swatches.");
}

export function createFloorSwatch(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireOffice(user);
  const name = cleanName(input.name);
  const colors = parseColors(input.colors);
  const now = deps.now().toISOString();
  const swatchId = id("fswatch");
  const position = (one<{ n: number }>(deps.db, `SELECT COALESCE(MAX(position), 0) AS n FROM floor_swatches WHERE company_id = ?`, user.companyId)?.n ?? 0) + 1;
  const system = ["flake", "quartz", "metallic", "solid", "stain"].includes(String(input.system ?? "flake")) ? String(input.system ?? "flake") : "flake";
  run(deps.db, `INSERT INTO floor_swatches (id, company_id, name, colors_json, archived, position, created_at, updated_at, system) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`, swatchId, user.companyId, name, JSON.stringify(colors), position, now, now, system);
  return { swatch: presentSwatch(one<SwatchRow>(deps.db, `SELECT * FROM floor_swatches WHERE id = ? AND company_id = ?`, swatchId, user.companyId)!) };
}

export function updateFloorSwatch(deps: AppDeps, user: SessionUser, swatchId: string, input: Record<string, unknown>) {
  requireOffice(user);
  if (swatchId.startsWith("preset_")) throw new ApiError(400, "PRESET", "Built-in flake blends stay as they are. Add a company swatch to customize.");
  const row = one<SwatchRow>(deps.db, `SELECT * FROM floor_swatches WHERE id = ? AND company_id = ?`, swatchId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Swatch not found.");
  const name = input.name !== undefined ? cleanName(input.name) : row.name;
  const colors = input.colors !== undefined ? parseColors(input.colors) : (JSON.parse(row.colors_json) as string[]);
  const archived = input.archived === undefined ? row.archived : input.archived ? 1 : 0;
  const now = deps.now().toISOString();
  run(deps.db, `UPDATE floor_swatches SET name = ?, colors_json = ?, archived = ?, updated_at = ? WHERE id = ? AND company_id = ?`, name, JSON.stringify(colors), archived, now, swatchId, user.companyId);
  return { swatch: presentSwatch(one<SwatchRow>(deps.db, `SELECT * FROM floor_swatches WHERE id = ? AND company_id = ?`, swatchId, user.companyId)!) };
}

function resolveSwatch(db: DB, companyId: string, swatchId: string): FloorSwatch {
  const preset = PRESET_SWATCHES.find((item) => item.id === swatchId);
  if (preset) return { id: preset.id, name: preset.name, colors: [...preset.colors], preset: true, archived: false, system: "flake" };
  const row = one<SwatchRow>(db, `SELECT * FROM floor_swatches WHERE id = ? AND company_id = ? AND archived = 0`, swatchId, companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Swatch not found.");
  return presentSwatch(row);
}

function assertTarget(deps: AppDeps, user: SessionUser, input: { estimateId?: string | null; leadId?: string | null; jobId?: string | null }) {
  const estimateId = input.estimateId ? String(input.estimateId) : null;
  const leadId = input.leadId ? String(input.leadId) : null;
  const jobId = input.jobId ? String(input.jobId) : null;
  if (!estimateId && !leadId && !jobId) throw new ApiError(400, "TARGET_REQUIRED", "Open Visualize Floor from an estimate, lead, or job.");
  if (estimateId) getEstimate(deps.db, user, estimateId);
  if (leadId) getVisibleLead(deps.db, user, leadId);
  if (jobId) assertJobAccess(deps.db, user, jobId);
  return { estimateId, leadId, jobId };
}

function presentViz(row: VizRow) {
  return {
    id: row.id,
    estimateId: row.estimate_id,
    leadId: row.lead_id,
    jobId: row.job_id,
    surfaceType: row.surface_type,
    surfaceLabel: FLOOR_SURFACES.find((item) => item.id === row.surface_type)?.label ?? row.surface_type,
    swatchId: row.swatch_id,
    swatchName: row.swatch_name,
    mode: row.mode,
    attached: row.attached === 1,
    caption: ILLUSTRATIVE_CAPTION,
    createdAt: row.created_at,
  };
}

function loadViz(db: DB, user: SessionUser, vizId: string): VizRow {
  const row = one<VizRow>(db, `SELECT * FROM floor_visualizations WHERE id = ? AND company_id = ?`, vizId, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Floor preview not found.");
  if (row.estimate_id) getEstimate(db, user, row.estimate_id);
  else if (row.lead_id) getVisibleLead(db, user, row.lead_id);
  else if (row.job_id) assertJobAccess(db, user, row.job_id);
  return row;
}

function decodeUpload(input: Record<string, unknown>): { bytes: Buffer; contentType: string; ext: string } {
  const bytes = Buffer.from(String(input.dataBase64 ?? "").replace(/^data:[^;]+;base64,/, ""), "base64");
  if (!bytes.length) throw new ApiError(400, "BAD_FILE", "Add a photo of the bare concrete.");
  if (bytes.length > MAX_BYTES) throw new ApiError(413, "FILE_TOO_LARGE", "Photos need to be under 8 MB.");
  const sniffed = sniffImage(bytes);
  if (!sniffed) throw new ApiError(400, "BAD_FILE", "Use a JPEG, PNG, or WebP photo of the bare concrete.");
  return { bytes, ...sniffed };
}

function coatPrompt(surface: FloorSurfaceId, swatch: FloorSwatch): string {
  const surfaceLabel = FLOOR_SURFACES.find((item) => item.id === surface)?.label ?? "floor";
  return [
    `Edit this photo of a bare concrete ${surfaceLabel.toLowerCase()}.`,
    "Keep the same camera angle, walls, edges, and objects.",
    `Coat only the concrete with a realistic full-broadcast vinyl flake floor in the ${swatch.name} blend (${swatch.colors.join(", ")}).`,
    "Keep existing expansion joints and control joints visible in the coated floor.",
    "Photorealistic, even flake coverage, slight satin sheen.",
    "Do not add people, text, logos, or extra objects.",
  ].join(" ");
}

export async function generateFloorPreview(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  const target = assertTarget(deps, user, {
    estimateId: input.estimateId ? String(input.estimateId) : null,
    leadId: input.leadId ? String(input.leadId) : null,
    jobId: input.jobId ? String(input.jobId) : null,
  });
  const surface = surfaceOf(input.surfaceType);
  const swatch = resolveSwatch(deps.db, user.companyId, String(input.swatchId ?? ""));
  const upload = decodeUpload(input);
  const vizId = id("fviz");
  const dir = path.join(deps.uploadDir, user.companyId, "visualizer");
  mkdirSync(dir, { recursive: true });
  const beforePath = path.join(dir, `${vizId}-before.${upload.ext}`);
  writeFileSync(beforePath, upload.bytes);

  let afterBytes: Buffer;
  let mode: "openai" | "mock" = "mock";
  if (visualizerLiveEnabled()) {
    try {
      afterBytes = await openAiCoatFloor({ bytes: upload.bytes, contentType: upload.contentType, prompt: coatPrompt(surface, swatch) });
      mode = "openai";
    } catch {
      afterBytes = mockAfterPng(upload.bytes, upload.contentType, swatch.colors, `${swatch.id}:${surface}`);
      mode = "mock";
    }
  } else {
    afterBytes = mockAfterPng(upload.bytes, upload.contentType, swatch.colors, `${swatch.id}:${surface}`);
  }
  const afterSniff = sniffImage(afterBytes);
  const afterExt = afterSniff?.ext ?? "png";
  const afterType = afterSniff?.contentType ?? "image/png";
  const afterPath = path.join(dir, `${vizId}-after.${afterExt}`);
  writeFileSync(afterPath, afterBytes);

  const now = deps.now().toISOString();
  run(
    deps.db,
    `INSERT INTO floor_visualizations (id, company_id, estimate_id, lead_id, job_id, surface_type, swatch_id, swatch_name, before_path, after_path, before_type, after_type, mode, attached, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    vizId,
    user.companyId,
    target.estimateId,
    target.leadId,
    target.jobId,
    surface,
    swatch.id,
    swatch.name,
    beforePath,
    afterPath,
    upload.contentType,
    afterType,
    mode,
    user.id,
    now,
  );
  return { visualization: presentViz(one<VizRow>(deps.db, `SELECT * FROM floor_visualizations WHERE id = ?`, vizId)!) };
}

export function listVisualizations(db: DB, user: SessionUser, filter: { estimateId?: string; leadId?: string; jobId?: string }) {
  if (filter.estimateId) getEstimate(db, user, filter.estimateId);
  if (filter.leadId) getVisibleLead(db, user, filter.leadId);
  if (filter.jobId) assertJobAccess(db, user, filter.jobId);
  const clauses = ["company_id = ?"];
  const params: string[] = [user.companyId];
  if (filter.estimateId) {
    clauses.push("estimate_id = ?");
    params.push(filter.estimateId);
  }
  if (filter.leadId) {
    clauses.push("lead_id = ?");
    params.push(filter.leadId);
  }
  if (filter.jobId) {
    clauses.push("job_id = ?");
    params.push(filter.jobId);
  }
  return {
    visualizations: many<VizRow>(db, `SELECT * FROM floor_visualizations WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT 40`, ...params).map(presentViz),
  };
}

export function getVisualization(db: DB, user: SessionUser, vizId: string) {
  return { visualization: presentViz(loadViz(db, user, vizId)) };
}

export function readVisualizationImage(db: DB, user: SessionUser, vizId: string, side: string): { path: string; contentType: string } {
  const row = loadViz(db, user, vizId);
  if (side !== "before" && side !== "after") throw new ApiError(404, "NOT_FOUND", "Floor preview not found.");
  const filePath = side === "before" ? row.before_path : row.after_path;
  const contentType = side === "before" ? row.before_type : row.after_type;
  return { path: filePath, contentType };
}

function estimateForAttach(db: DB, user: SessionUser, row: VizRow, requested?: string | null): string {
  if (requested) {
    getEstimate(db, user, requested);
    return requested;
  }
  if (row.estimate_id) {
    getEstimate(db, user, row.estimate_id);
    return row.estimate_id;
  }
  if (row.job_id) {
    const linked = one<{ id: string }>(db, `SELECT id FROM estimates WHERE company_id = ? AND job_id = ? ORDER BY created_at DESC LIMIT 1`, user.companyId, row.job_id);
    if (linked) {
      getEstimate(db, user, linked.id);
      return linked.id;
    }
  }
  if (row.lead_id) {
    const lead = one<{ customer_id: string | null }>(db, `SELECT customer_id FROM leads WHERE id = ? AND company_id = ?`, row.lead_id, user.companyId);
    if (lead?.customer_id) {
      const linked = one<{ id: string }>(db, `SELECT id FROM estimates WHERE company_id = ? AND customer_id = ? ORDER BY created_at DESC LIMIT 1`, user.companyId, lead.customer_id);
      if (linked) {
        getEstimate(db, user, linked.id);
        return linked.id;
      }
    }
  }
  throw new ApiError(400, "ESTIMATE_REQUIRED", "Open or create an estimate for this customer first, then attach the preview.");
}

export function attachVisualization(deps: AppDeps, user: SessionUser, vizId: string, input: Record<string, unknown>) {
  const row = loadViz(deps.db, user, vizId);
  const estimateId = estimateForAttach(deps.db, user, row, input.estimateId ? String(input.estimateId) : null);
  run(deps.db, `UPDATE floor_visualizations SET attached = 1, estimate_id = ? WHERE id = ? AND company_id = ?`, estimateId, vizId, user.companyId);
  run(deps.db, `UPDATE estimates SET updated_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), estimateId, user.companyId);
  return { visualization: presentViz(one<VizRow>(deps.db, `SELECT * FROM floor_visualizations WHERE id = ? AND company_id = ?`, vizId, user.companyId)!) };
}

export function detachVisualization(deps: AppDeps, user: SessionUser, vizId: string) {
  loadViz(deps.db, user, vizId);
  run(deps.db, `UPDATE floor_visualizations SET attached = 0 WHERE id = ? AND company_id = ?`, vizId, user.companyId);
  return { visualization: presentViz(one<VizRow>(deps.db, `SELECT * FROM floor_visualizations WHERE id = ? AND company_id = ?`, vizId, user.companyId)!) };
}

export function customerVisualizations(db: DB, estimateId: string) {
  return many<VizRow>(db, `SELECT * FROM floor_visualizations WHERE estimate_id = ? AND attached = 1 ORDER BY created_at`, estimateId).map((row) => ({
    id: row.id,
    swatchName: row.swatch_name,
    surfaceType: row.surface_type,
    surfaceLabel: FLOOR_SURFACES.find((item) => item.id === row.surface_type)?.label ?? row.surface_type,
    caption: ILLUSTRATIVE_CAPTION,
  }));
}

export function readPublicVisualizationImage(db: DB, token: string, vizId: string, side: string): { bytes: Buffer; contentType: string } {
  const estimate = one<{ id: string; company_id: string }>(db, `SELECT id, company_id FROM estimates WHERE public_token = ?`, token);
  if (!estimate) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  const row = one<VizRow>(db, `SELECT * FROM floor_visualizations WHERE id = ? AND estimate_id = ? AND company_id = ? AND attached = 1`, vizId, estimate.id, estimate.company_id);
  if (!row || (side !== "before" && side !== "after")) throw new ApiError(404, "NOT_FOUND", "Floor preview not found.");
  const filePath = side === "before" ? row.before_path : row.after_path;
  return { bytes: readFileSync(filePath), contentType: side === "before" ? row.before_type : row.after_type };
}
