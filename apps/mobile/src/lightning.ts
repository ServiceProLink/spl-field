import { useEffect, useState } from "react";
import { api } from "./api";
import { featureOn } from "./features";

export type StormStatus = "clear" | "watch" | "stop_work";
export type LightningJobStatus = {
  jobId: string;
  status: StormStatus;
  label: string;
  countdownSeconds: number | null;
  watchReasons: string[];
  nearestStrikeMiles: number | null;
};

type Board = { enabled: boolean; disclaimer?: string; jobs: LightningJobStatus[] };

export function useLightningBoard(): Board | null {
  const on = featureOn("lightningStormSafety");
  const [board, setBoard] = useState<Board | null>(null);
  useEffect(() => {
    if (!on) {
      setBoard({ enabled: false, jobs: [] });
      return;
    }
    let live = true;
    const load = () => {
      api<Board>("/lightning/status")
        .then((data) => {
          if (live) setBoard(data);
        })
        .catch(() => {
          if (live) setBoard({ enabled: false, jobs: [] });
        });
    };
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [on]);
  return board;
}

export function statusForJob(board: Board | null, jobId: string): LightningJobStatus | null {
  if (!board?.enabled) return null;
  const id = jobId.split("~")[0] ?? jobId;
  return board.jobs.find((job) => job.jobId === id) ?? null;
}

export function countdownLabel(seconds: number | null | undefined): string | null {
  if (seconds == null || seconds <= 0) return null;
  return `${Math.max(1, Math.ceil(seconds / 60))} min`;
}
