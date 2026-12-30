"use client";

import { useEffect, useMemo, useRef, useState } from "react";

export type PickerOption = { id: string; label: string; count?: number; dim?: boolean; swatch?: string };

function summary(options: PickerOption[], ids: string[], emptyLabel: string) {
  if (!ids.length) return emptyLabel;
  const names = ids.map((id) => options.find((option) => option.id === id)?.label).filter(Boolean) as string[];
  if (!names.length) return emptyLabel;
  if (names.length <= 2) return names.join(", ");
  return `${names[0]}, ${names[1]} +${names.length - 2}`;
}

export function OptionPicker({
  label,
  options,
  value,
  values,
  multiple = false,
  onChange,
  onChangeMany,
  emptyLabel = "Unassigned",
  allowEmpty = true,
  searchable,
  disabled,
  testId,
  className = "",
  footer,
  closedLabel,
}: {
  label?: string;
  options: PickerOption[];
  value?: string | null;
  values?: string[];
  multiple?: boolean;
  onChange?: (id: string) => void;
  onChangeMany?: (ids: string[]) => void;
  emptyLabel?: string;
  allowEmpty?: boolean;
  searchable?: boolean;
  disabled?: boolean;
  testId?: string;
  className?: string;
  footer?: React.ReactNode;
  closedLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const selected = multiple ? values ?? [] : value ? [value] : [];
  const searchOn = searchable ?? options.length > 6;

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      // The "+ Add team member" dialog is portaled to document.body, so it is outside this root.
      // A mousedown inside that dialog must not close the picker, which would unmount the dialog.
      if (target instanceof Element && target.closest('[data-testid="add-team-dialog"]')) return;
      if (!root.current?.contains(target)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", key);
    };
  }, [open]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = needle ? options.filter((option) => option.label.toLowerCase().includes(needle)) : options;
    return [...filtered.filter((option) => !option.dim), ...filtered.filter((option) => option.dim)];
  }, [options, query]);

  const closed = closedLabel ?? (multiple ? summary(options, selected, emptyLabel) : value ? options.find((option) => option.id === value)?.label ?? emptyLabel : emptyLabel);

  function pick(id: string | null) {
    if (multiple) {
      if (id === null) onChangeMany?.([]);
      else {
        const next = selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
        onChangeMany?.(next);
      }
      return;
    }
    onChange?.(id ?? "");
    setOpen(false);
    setQuery("");
  }

  return (
    <div ref={root} className={`relative ${className}`} data-testid={testId}>
      {label ? <span className="mb-1 block text-[12px] font-semibold">{label}</span> : null}
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label ?? "Choose"}
        data-testid={testId ? `${testId}-button` : undefined}
        onClick={() => { setQuery(""); setOpen((value) => !value); }}
        className="flex h-9 w-full items-center justify-between rounded-lg border border-line bg-white px-3 text-left text-[13px] disabled:opacity-50"
      >
        <span className="truncate">{closed}</span>
        <span className="ml-2 text-muted">▾</span>
      </button>
      {open ? (
        <div className="absolute z-30 mt-1 flex max-h-72 w-full min-w-[220px] flex-col rounded-lg border border-line bg-white p-2 shadow-lg" role="listbox">
          {searchOn ? (
            <input
              className="mb-2 h-8 w-full rounded border border-line px-2 text-[12px]"
              placeholder="Search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              data-testid={testId ? `${testId}-search` : undefined}
              autoFocus
            />
          ) : null}
          <div className="min-h-0 flex-1 overflow-auto">
          {allowEmpty ? (
            <button type="button" role="option" aria-selected={selected.length === 0} className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[13px] hover:bg-paper" onClick={() => pick(null)}>
              <span>{emptyLabel}</span>
              {selected.length === 0 ? <span className="text-accent">✓</span> : null}
            </button>
          ) : null}
          {shown.map((option) => {
            const on = selected.includes(option.id);
            return (
              <button
                key={option.id}
                type="button"
                role="option"
                aria-selected={on}
                data-testid={testId ? `${testId}-${option.id}` : undefined}
                className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] hover:bg-paper ${option.dim ? "opacity-45" : ""}`}
                onClick={() => pick(option.id)}
              >
                {option.swatch ? <span className="h-4 w-4 shrink-0 rounded border border-black/10" style={{ background: option.swatch }} /> : null}
                <span className="min-w-0 flex-1 truncate">{option.label}{typeof option.count === "number" ? ` · ${option.count}` : ""}</span>
                {on ? <span className="text-accent">✓</span> : null}
              </button>
            );
          })}
          {shown.length === 0 ? <p className="px-2 py-2 text-[12px] text-muted">No matches.</p> : null}
          </div>
          {footer ? <div className="border-t border-line pt-1">{footer}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

export function StatusFilter({
  stages,
  counts,
  value,
  onChange,
  testId = "status-filter",
}: {
  stages: readonly string[];
  counts: Record<string, number>;
  value: string;
  onChange: (stage: string) => void;
  testId?: string;
}) {
  const total = stages.reduce((sum, name) => sum + (counts[name] ?? 0), 0);
  const options: PickerOption[] = [
    { id: "__all__", label: "All", count: total },
    ...stages.map((name) => ({ id: name, label: name, count: counts[name] ?? 0, dim: (counts[name] ?? 0) === 0 })),
  ];
  const current = value || "__all__";
  const closedCount = value ? counts[value] ?? 0 : total;
  return (
    <OptionPicker
      options={options}
      value={current}
      onChange={(id) => onChange(!id || id === "__all__" ? "" : id)}
      allowEmpty={false}
      searchable={stages.length > 6}
      testId={testId}
      className="w-56"
      closedLabel={`${value || "All"} · ${closedCount}`}
    />
  );
}
