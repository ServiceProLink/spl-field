import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { JobStatus } from "@serviceprolink/shared";

const tones: Record<JobStatus, string> = {
  scheduled: "bg-scheduled/10 text-scheduled",
  en_route: "bg-enroute/10 text-enroute",
  in_progress: "bg-progress/10 text-progress",
  complete: "bg-complete/10 text-complete",
  needs_attention: "bg-attention/10 text-attention",
};

export function Badge({ className, status, children }: { className?: string; status?: JobStatus; children: ReactNode }) {
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold", status ? tones[status] : "bg-paper text-muted", className)}>
      {children}
    </span>
  );
}
