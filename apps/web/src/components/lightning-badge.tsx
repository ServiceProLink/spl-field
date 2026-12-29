"use client";

import { countdownLabel, type LightningJobStatus } from "@/lib/lightning";

const TONE: Record<LightningJobStatus["status"], string> = {
  clear: "bg-emerald-50 text-emerald-800",
  watch: "bg-amber-50 text-amber-900",
  stop_work: "bg-red-50 text-red-800",
};

export function LightningBadge({ status, compact = false }: { status: LightningJobStatus | null | undefined; compact?: boolean }) {
  if (!status) return null;
  const countdown = status.status === "stop_work" ? countdownLabel(status.countdownSeconds) : null;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold ${TONE[status.status]}`}
      data-testid={`lightning-badge-${status.jobId}`}
      title={status.watchReasons.join(" · ") || status.label}
    >
      {status.label}
      {countdown ? <span>· {countdown}</span> : null}
      {!compact && status.status === "watch" && status.nearestStrikeMiles != null ? <span>· {status.nearestStrikeMiles.toFixed(1)} mi</span> : null}
    </span>
  );
}

export function LightningDisclaimer({ text }: { text?: string }) {
  return (
    <p className="text-[11px] text-muted" data-testid="lightning-disclaimer">
      {text || 'Supplemental alerts only. NOAA GOES GLM lightning has about 8–14 km resolution and can miss strikes. Crews follow: "When thunder roars, go indoors." This feature does not guarantee detection.'}
    </p>
  );
}
