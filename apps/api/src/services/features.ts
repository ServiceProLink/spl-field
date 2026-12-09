import { FEATURES, featureGroups, isFeatureKey, resolveFeatures, type CompanyFeatures, type FeatureKey } from "@serviceprolink/shared";
import { one, run, type DB } from "../db";
import { ApiError } from "./errors";
import type { AppDeps, SessionUser } from "./types";

/** Company feature switches (Settings > Features). Stored per company; the API enforces them. */
export function companyFeatures(db: DB, companyId: string): CompanyFeatures {
  const row = one<{ features_json: string | null }>(db, `SELECT features_json FROM companies WHERE id = ?`, companyId);
  let stored: Record<string, unknown> | null = null;
  try {
    stored = row?.features_json ? (JSON.parse(row.features_json) as Record<string, unknown>) : null;
  } catch {
    stored = null;
  }
  return resolveFeatures(stored);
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
  return {
    canEdit: user.role === "owner",
    features: values,
    groups: featureGroups().map((group) => ({ group: group.group, items: group.items.map((item) => ({ ...item, on: values[item.key as FeatureKey] })) })),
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
    next[key] = value;
    touched += 1;
  }
  if (!touched) throw new ApiError(400, "NO_CHANGES", "Nothing to change.");
  const resolved = resolveFeatures(next);
  run(deps.db, `UPDATE companies SET features_json = ? WHERE id = ?`, JSON.stringify(resolved), user.companyId);
  return presentFeatures(deps.db, user);
}
