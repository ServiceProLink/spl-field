import type { ReactNode } from "react";
import Link from "next/link";

export function EqualHousingMark({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 text-[12px] text-muted ${className}`}>
      <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
        <path d="M4 13 L14 5 L24 13 V24 H4 Z" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M11 24 V16 H17 V24" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 12 H12 M16 12 H20" stroke="currentColor" strokeWidth="1.4" />
      </svg>
      <span>Equal Housing Opportunity</span>
    </span>
  );
}

export function LegalChrome({ title, lede, children }: { title: string; lede: string; children: ReactNode }) {
  return (
    <article className="mx-auto max-w-2xl px-6 py-12" data-testid="legal-page">
      <p className="text-xs uppercase tracking-[0.2em] text-brass">DealSteward</p>
      <h1 className="mt-2 text-4xl">{title}</h1>
      <p className="mt-4 text-sm text-muted">{lede}</p>
      <p className="mt-3 rounded-lg border border-line bg-sand px-3 py-2 text-xs text-ink">Draft for attorney review. Last updated December 13, 2026. This is not legal advice.</p>
      <div className="mt-6 space-y-6 text-sm">{children}</div>
      <EqualHousingMark className="mt-8" />
      <p className="mt-3 text-xs text-muted">
        Service Pro Link LLC · admin@serviceprolink.io · (844) 484-3800
      </p>
      <p className="mt-4 text-xs text-muted">
        <Link href="/terms">Terms</Link>
        {" · "}
        <Link href="/privacy">Privacy</Link>
        {" · "}
        <Link href="/sms-terms">SMS terms</Link>
        {" · "}
        <Link href="/data-deletion">Delete an account</Link>
        {" · "}
        <Link href="/login">Sign in</Link>
      </p>
    </article>
  );
}
