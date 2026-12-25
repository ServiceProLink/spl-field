import { FEATURES, featureGroups, isFeatureKey, resolveFeatures, type CompanyFeatures, type FeatureKey } from "@serviceprolink/shared";
import { one, run, type DB } from "../db";
import { ApiError } from "./errors";
import type { AppDeps, SessionUser } from "./types";

const VISUALIZER_FEATURES: FeatureKey[] = ["publicFloorVisualizer", "aiFloorVisualizer"];

export function floorVisualizerEntitled(db: DB, companyId: string): boolean {
  const row = one<{ floor_visualizer_access: number | null }>(db, `SELECT floor_visualizer_access FROM companies WHERE id = ?`, companyId);
  return Boolean(row?.floor_visualizer_access);
}

export function grantFloorVisualizer(db: DB, companyId: string, grant: "setup" | "admin"): void {
  run(db, `UPDATE companies SET floor_visualizer_access = 1, floor_visualizer_grant = ? WHERE id = ?`, grant, companyId);
  const current = companyFeaturesRaw(db, companyId);
  current.publicFloorVisualizer = true;
  current.aiFloorVisualizer = true;
  run(db, `UPDATE companies SET features_json = ? WHERE id = ?`, JSON.stringify(resolveFeatures(current)), companyId);
}

export function revokeFloorVisualizer(db: DB, companyId: string): void {
  run(db, `UPDATE companies SET floor_visualizer_access = 0, floor_visualizer_grant = NULL WHERE id = ?`, companyId);
}

export function syncFloorVisualizerForTrade(db: DB, companyId: string, trade: string): void {
  const row = one<{ floor_visualizer_grant: string | null }>(db, `SELECT floor_visualizer_grant FROM companies WHERE id = ?`, companyId);
  if (trade === "concrete_coatings") {
    grantFloorVisualizer(db, companyId, row?.floor_visualizer_grant === "admin" ? "admin" : "setup");
    return;
  }
  if (row?.floor_visualizer_grant !== "admin") revokeFloorVisualizer(db, companyId);
}

function companyFeaturesRaw(db: DB, companyId: string): CompanyFeatures {
  const row = one<{ features_json: string | null }>(db, `SELECT features_json FROM companies WHERE id = ?`, companyId);
  let stored: Record<string, unknown> | null = null;
  try {
    stored = row?.features_json ? (JSON.parse(row.features_json) as Record<string, unknown>) : null;
  } catch {
    stored = null;
  }
  return resolveFeatures(stored);
}

/** Company feature switches (Settings > Features). Stored per company; the API enforces them. */
export function companyFeatures(db: DB, companyId: string): CompanyFeatures {
  const resolved = companyFeaturesRaw(db, companyId);
  if (!floorVisualizerEntitled(db, companyId)) {
    resolved.publicFloorVisualizer = false;
    resolved.aiFloorVisualizer = false;
  }
  return resolved;
}

export function featureOn(db: DB, companyId: string, key: FeatureKey): boolean {
  return companyFeatures(db, companyId)[key];
}

export function requireFeature(db: DB, companyId: string, key: FeatureKey): void {
  if (featureOn(db, companyId, key)) return;
  const spec = FEATURES.find((item) => item.key === key);
  throw new ApiError(403, "FEATURE_OFF", `${spec?.label ?? "That feature"} is turned off for this company. The owner can turn it on in Settings > Features.`, { feature: key });
}

export function presentFeatures(db: DB, user: SessionUser) {
  const values = companyFeatures(db, user.companyId);
  const entitled = floorVisualizerEntitled(db, user.companyId);
  return {
    canEdit: user.role === "owner",
    features: values,
    floorVisualizerAccess: entitled,
    groups: featureGroups().map((group) => ({
      group: group.group,
      items: group.items
        .filter((item) => entitled || !VISUALIZER_FEATURES.includes(item.key as FeatureKey))
        .map((item) => ({ ...item, on: values[item.key as FeatureKey] })),
    })),
  };
}

export function updateFeatures(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  if (user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only the owner can turn features on or off.");
  const changes = (input.features && typeof input.features === "object" ? input.features : input) as Record<string, unknown>;
  const current = companyFeatures(deps.db, user.companyId);
  const next: Record<string, boolean> = { ...current };
  let touched = 0;
  for (const [key, value] of Object.entries(changes)) {
    if (!isFeatureKey(key)) throw new ApiError(400, "BAD_FEATURE", `Unknown feature: ${key}.`);
    if (typeof value !== "boolean") throw new ApiError(400, "BAD_FEATURE", `${key} must be on or off.`);
    if (VISUALIZER_FEATURES.includes(key) && value && !floorVisualizerEntitled(deps.db, user.companyId)) {
      throw new ApiError(403, "NOT_ENTITLED", "Floor Visualizer access is granted during company setup for concrete coating companies, or by ServiceProLink.");
    }
    next[key] = value;
    touched += 1;
  }
  if (!touched) throw new ApiError(400, "NO_CHANGES", "Nothing to change.");
  const resolved = resolveFeatures(next);
  run(deps.db, `UPDATE companies SET features_json = ? WHERE id = ?`, JSON.stringify(resolved), user.companyId);
  return presentFeatures(deps.db, user);
}
