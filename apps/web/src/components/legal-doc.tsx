import type { LegalSection } from "@serviceprolink/shared";

/** Renders one legal document from the shared legal text (packages/shared/src/legal.ts), so every copy says the same thing. */
export function LegalDoc({ title, intro, updated, sections, footer }: { title: string; intro?: string; updated: string; sections: (LegalSection & { conspicuous?: boolean })[]; footer?: React.ReactNode }) {
  return (
    <article className="mx-auto max-w-2xl px-6 py-12" data-testid="legal-doc">
      <p className="display text-4xl text-accent">ServiceProLink</p>
      <h1 className="display mt-2 text-4xl">{title}</h1>
      <p className="mt-2 text-xs text-muted">{updated}</p>
      {intro ? <p className="mt-4 text-sm text-muted">{intro}</p> : null}
      {sections.map((section) => (
        <section key={section.heading}>
          <h2 className="mt-8 text-xl font-semibold">{section.heading}</h2>
          {section.body.map((line, index) =>
            line.startsWith("• ") ? (
              <p key={index} className={`mt-1 pl-4 text-sm ${section.conspicuous ? "font-bold" : ""}`}>{line}</p>
            ) : (
              <p key={index} className={`mt-2 text-sm ${section.conspicuous ? "font-bold" : ""}`}>{line}</p>
            ),
          )}
        </section>
      ))}
      {footer ? <div className="mt-8 text-xs text-muted">{footer}</div> : null}
    </article>
  );
}
