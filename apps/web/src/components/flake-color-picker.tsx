"use client";

import { useEffect, useMemo, useState } from "react";
import {
  FLAKE_CHIP_COLORS,
  FLAKE_COLOR_FAMILIES,
  flakeChipLabel,
  flakeChipsMatching,
  type FlakeChipColor,
  type FlakeColorFamily,
} from "@serviceprolink/shared";

export function FlakeColorPicker({
  open,
  title,
  selectedCode,
  onClose,
  onPick,
}: {
  open: boolean;
  title: string;
  selectedCode?: string | null;
  onClose: () => void;
  onPick: (chip: FlakeChipColor) => void;
}) {
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<FlakeColorFamily | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setFamily(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const matches = useMemo(() => flakeChipsMatching(query, family), [query, family]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" data-testid="flake-color-picker" onClick={onClose}>
      <div
        className="flex max-h-[92dvh] w-full max-w-3xl flex-col rounded-t-2xl bg-white shadow-xl sm:max-h-[86vh] sm:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div>
            <h2 className="font-display text-lg font-bold">{title}</h2>
            <p className="text-[12px] text-muted">{FLAKE_CHIP_COLORS.length} Torginol flake colors</p>
          </div>
          <button type="button" className="grid min-h-11 min-w-11 place-items-center rounded-lg px-3 text-sm font-semibold" data-testid="close-flake-picker" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="grid gap-2 border-b border-line px-4 py-3">
          <input
            className="h-11 rounded-lg border border-line px-3 text-sm"
            placeholder="Search name or code, e.g. F1090 or Charcoal"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            data-testid="flake-color-search"
            autoFocus
          />
          <div className="flex flex-wrap gap-1" data-testid="flake-family-filters">
            <button
              type="button"
              className={`shrink-0 rounded-full border px-3 py-1.5 text-[12px] font-semibold ${family == null ? "border-ink bg-ink text-white" : "border-line"}`}
              onClick={() => setFamily(null)}
            >
              All
            </button>
            {FLAKE_COLOR_FAMILIES.map((item) => (
              <button
                key={item}
                type="button"
                className={`shrink-0 rounded-full border px-3 py-1.5 text-[12px] font-semibold ${family === item ? "border-ink bg-ink text-white" : "border-line"}`}
                data-testid={`flake-family-${item.replace("/", "-")}`}
                onClick={() => setFamily(family === item ? null : item)}
              >
                {item}
              </button>
            ))}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {matches.length === 0 ? (
            <p className="px-2 py-8 text-center text-sm text-muted" data-testid="flake-color-empty">No matching flake colors</p>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
              {matches.map((chip) => {
                const selected = selectedCode === chip.code;
                return (
                  <button
                    key={chip.code}
                    type="button"
                    className={`flex min-h-14 items-center gap-2 rounded-xl border p-2 text-left ${selected ? "border-ink ring-2 ring-ink/15" : "border-line"}`}
                    data-testid={`flake-swatch-${chip.code}`}
                    onClick={() => onPick(chip)}
                  >
                    <span className="h-10 w-10 shrink-0 rounded-lg border border-black/10" style={{ background: chip.hex }} />
                    <span className="min-w-0">
                      <span className="block truncate text-[12px] font-bold">{chip.name}</span>
                      <span className="block text-[11px] text-muted">{chip.code}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <p className="sr-only">{flakeChipLabel(matches[0] ?? FLAKE_CHIP_COLORS[0]!)}</p>
      </div>
    </div>
  );
}
