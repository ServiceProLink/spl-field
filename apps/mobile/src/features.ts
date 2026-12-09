import { defaultFeatures, resolveFeatures, type CompanyFeatures, type FeatureKey } from "@serviceprolink/shared";
import { useSyncExternalStore } from "react";

/**
 * Settings > Features (owner turns these on or off per company). The phone hides what's off; the API refuses it anyway.
 * Filled from /auth/me (companyFeatures) and updated when the owner saves the Features screen.
 */
let current: CompanyFeatures = defaultFeatures();
const listeners = new Set<() => void>();

export function setCompanyFeatures(next: Partial<Record<string, boolean>> | null | undefined): void {
  current = next ? resolveFeatures(next) : defaultFeatures();
  for (const listener of listeners) listener();
}

export function featureOn(key: FeatureKey): boolean {
  return current[key] !== false;
}

export function useFeatures(): CompanyFeatures {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
