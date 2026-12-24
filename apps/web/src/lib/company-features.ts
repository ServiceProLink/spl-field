"use client";

import { useEffect, useState } from "react";
import { defaultFeatures, resolveFeatures, type CompanyFeatures, type FeatureKey } from "@serviceprolink/shared";
import { api } from "@/lib/api";

let cached: Promise<CompanyFeatures> | null = null;

function load(): Promise<CompanyFeatures> {
  if (!cached) {
    cached = api<{ companyFeatures?: Partial<Record<string, boolean>> }>("/auth/me")
      .then((me) => resolveFeatures(me.companyFeatures ?? null))
      .catch(() => {
        cached = null;
        return defaultFeatures();
      });
  }
  return cached;
}

/** Drop the cached /auth/me feature map after the owner saves Settings > Features. */
export function resetCompanyFeaturesCache(): void {
  cached = null;
}

/** Company feature switches from /auth/me. Null until the first load finishes. */
export function useCompanyFeatures(): CompanyFeatures | null {
  const [features, setFeatures] = useState<CompanyFeatures | null>(null);
  useEffect(() => {
    let live = true;
    void load().then((next) => {
      if (live) setFeatures(next);
    });
    return () => {
      live = false;
    };
  }, []);
  return features;
}

export function companyFeatureOn(features: CompanyFeatures | null, key: FeatureKey): boolean {
  if (!features) return false;
  return features[key] !== false;
}
