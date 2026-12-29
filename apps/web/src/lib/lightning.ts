"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { companyFeatureOn, useCompanyFeatures } from "@/lib/company-features";

export type StormStatus = "clear" | "watch" | "stop_work";

export type LightningJobStatus = {
  jobId: string;
  status: StormStatus;
  label: string;
  countdownSeconds: number | null;
  allClearAt: string | null;
  lastStrikeAt: string | null;
  nearestStrikeMiles: number | null;
  watchReasons: string[];
  radiusMiles: number;
  watchRadiusMiles: number;
  allClearMinutes: number;
  lat: number | null;
  lng: number | null;
};

export type LightningBoard = {
  enabled: boolean;
  disclaimer?: string;
  safetyLine?: string;
  radiusMiles?: number;
  allClearMinutes?: number;
  jobs: LightningJobStatus[];
};

export function useLightningBoard(): LightningBoard | null {
  const features = useCompanyFeatures();
  const on = companyFeatureOn(features, "lightningStormSafety");
  const [board, setBoard] = useState<LightningBoard | null>(null);
  useEffect(() => {
    if (!features || !on) return;
    let live = true;
    const load = () => {
      api<LightningBoard>("/lightning/status")
        .then((data) => {
          if (live) setBoard(data);
        })
        .catch(() => {
          if (live) setBoard({ enabled: false, jobs: [] });
        });
    };
    load();
    const timer = window.setInterval(load, 30_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [features, on]);
  if (!features) return null;
  if (!on) return { enabled: false, jobs: [] };
  return board;
}

export function statusForJob(board: LightningBoard | null, jobId: string): LightningJobStatus | null {
  if (!board?.enabled) return null;
  const id = jobId.split("~")[0] ?? jobId;
  return board.jobs.find((job) => job.jobId === id) ?? null;
}

export function countdownLabel(seconds: number | null | undefined): string | null {
  if (seconds == null || seconds <= 0) return null;
  const mins = Math.max(1, Math.ceil(seconds / 60));
  return `${mins} min`;
}
