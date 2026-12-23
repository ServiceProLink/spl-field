import { initials, stageClass, titleCase } from "@/lib/format";

export function Avatar({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  const box = size === "sm" ? "h-8 w-8 text-[11px]" : "h-9 w-9 text-xs";
  return (
    <span className={`inline-flex shrink-0 items-center justify-center rounded-full bg-[#e7eeec] font-semibold text-[#0c5c52] ${box}`} aria-hidden>
      {initials(name)}
    </span>
  );
}

export function StageChip({ stage, label }: { stage: string; label?: string }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${stageClass(stage)}`}>
      {label ?? titleCase(stage)}
    </span>
  );
}

export function PageHeader({ title, detail }: { title: string; detail?: string }) {
  return (
    <header className="ds-page-header mb-5">
      <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-ink">{title}</h1>
      {detail ? <p className="mt-1 text-[13px] leading-5 text-muted">{detail}</p> : null}
    </header>
  );
}

export function SectionLabel({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-faint">{children}</h2>;
}

export function Panel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`overflow-hidden rounded-xl border border-line bg-panel shadow-[0_1px_2px_rgba(16,20,24,0.04)] ${className}`}>{children}</div>;
}

export function EmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="px-4 py-8 text-center">
      <p className="text-sm font-medium text-ink">{title}</p>
      <p className="mt-1 text-[13px] text-muted">{detail}</p>
    </div>
  );
}

export function SkeletonRows({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-3" aria-hidden>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex items-center gap-3">
          <div className="h-9 w-9 animate-pulse rounded-full bg-[#e7e9ee]" />
          <div className="flex-1 space-y-2">
            <div className="h-3 w-1/3 animate-pulse rounded bg-[#e7e9ee]" />
            <div className="h-3 w-2/3 animate-pulse rounded bg-[#eef0f3]" />
          </div>
        </div>
      ))}
    </div>
  );
}
