"use client";

import { useEffect, useId, useState } from "react";
import { api } from "@/lib/api";

type Suggestion = { label: string; address1: string; city: string; state: string; postalCode: string };

/** Same address suggestions SPL Field uses: Google Places when the API has a key, otherwise the keyless lookup. */
export function AddressField({ value, onChange, required, testId, label }: { value: string; onChange: (value: string) => void; required?: boolean; testId?: string; label: string }) {
  const listId = useId();
  const [options, setOptions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const query = value.trim();
    if (query.length < 3) {
      setOptions([]);
      return;
    }
    const timer = window.setTimeout(() => {
      api<{ suggestions: Suggestion[] }>(`/geocode/suggest?q=${encodeURIComponent(query)}`)
        .then((data) => setOptions(data.suggestions.slice(0, 6)))
        .catch(() => setOptions([]));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [value]);

  return (
    <label className="relative block text-sm">
      {label}
      <input
        className="mt-1 h-10 w-full rounded-lg border border-line bg-white px-3 text-sm"
        data-testid={testId}
        value={value}
        required={required}
        placeholder="Street, city"
        role="combobox"
        aria-expanded={open && options.length > 0}
        aria-controls={listId}
        autoComplete="off"
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        onChange={(event) => { onChange(event.target.value); setOpen(true); }}
      />
      {open && options.length > 0 ? (
        <ul id={listId} role="listbox" className="absolute z-20 mt-1 max-h-48 w-full overflow-auto rounded-lg border border-line bg-panel py-1 shadow-[var(--shadow-pop)]">
          {options.map((option) => (
            <li key={option.label}>
              <button
                type="button"
                className="block w-full px-3 py-2 text-left text-[13px] hover:bg-paper"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => { onChange(option.label); setOpen(false); }}
              >
                {option.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </label>
  );
}
