"use client";

type Financing = {
  enabled?: boolean;
  url?: string | null;
  applyUrl?: string | null;
  heading?: string;
  body?: string;
  cta?: string;
  disclosure?: string;
  extraNote?: string | null;
};

export function FinancingCallout({ financing }: { financing?: Financing | null }) {
  const url = financing?.url?.trim() || financing?.applyUrl?.trim() || "";
  if (!financing?.enabled || !url) return null;
  return (
    <section className="mt-4 rounded-2xl border border-line bg-white p-5 shadow-[0_8px_30px_rgba(13,43,78,0.06)]" data-testid="financing-callout">
      <h2 className="text-lg font-semibold">{financing.heading || "Monthly Payments Available"}</h2>
      <p className="mt-2 text-[13.5px] leading-6 text-muted">{financing.body || "Check your financing options in about 60 seconds with no impact to your credit score, or ask us about our 3-month 0% APR option."}</p>
      {financing.extraNote ? <p className="mt-2 text-[13px] text-muted">{financing.extraNote}</p> : null}
      <a
        className="mt-4 inline-flex rounded-full bg-accent px-5 py-2.5 text-[14px] font-bold text-white"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="financing-cta"
      >
        {financing.cta || "Check Financing Options"}
      </a>
      <p className="mt-3 text-[12px] text-muted">{financing.disclosure || "All financing is subject to credit approval. Terms may vary."}</p>
    </section>
  );
}
