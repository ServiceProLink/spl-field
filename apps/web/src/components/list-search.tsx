"use client";

import { useEffect, useState } from "react";

/** Search box text plus a debounced copy (for the server query). Starts from ?q= in the URL and keeps it there. */
export function useListSearch(delayMs = 250) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const initial = new URLSearchParams(window.location.search).get("q") ?? "";
    if (initial) { setText(initial); setQuery(initial.trim()); }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = text.trim();
      setQuery(next);
      const url = new URL(window.location.href);
      if (next) url.searchParams.set("q", next);
      else url.searchParams.delete("q");
      window.history.replaceState(null, "", url.toString());
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [text, delayMs]);
  return { text, setText, query };
}

export function ListSearchBox({ value, onChange, placeholder, label, testId }: { value: string; onChange: (value: string) => void; placeholder: string; label: string; testId: string }) {
  return (
    <div className="relative mt-3 w-full max-w-md">
      <input
        type="text"
        role="searchbox"
        inputMode="search"
        aria-label={label}
        data-testid={testId}
        className="h-9 w-full rounded-full border border-line bg-white px-4 pr-9 text-[13px]"
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape") onChange(""); }}
        autoComplete="off"
      />
      {value ? (
        <button type="button" aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full px-2 text-[14px] text-muted hover:text-ink" onClick={() => onChange("")}>×</button>
      ) : null}
    </div>
  );
}
