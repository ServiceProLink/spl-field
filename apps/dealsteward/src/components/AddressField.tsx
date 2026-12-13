"use client";

import { useEffect, useId, useRef, useState } from "react";
import { api } from "@/lib/api";

type Suggestion = { label: string; address1: string; city: string; state: string; postalCode: string; placeId?: string };

function newSession(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Same address suggestions SPL Field uses. One Places session per address, ended when a Google row is picked. */
export function AddressField({ value, onChange, required, testId, label }: { value: string; onChange: (value: string) => void; required?: boolean; testId?: string; label: string }) {
  const listId = useId();
  const [options, setOptions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const session = useRef("");

  useEffect(() => {
    const query = value.trim();
    if (query.length < 3) {
      setOptions([]);
      return;
    }
    const timer = window.setTimeout(() => {
      if (!session.current) session.current = newSession();
      api<{ suggestions: Suggestion[] }>(`/geocode/suggest?q=${encodeURIComponent(query)}&session=${encodeURIComponent(session.current)}`)
        .then((data) => setOptions(data.suggestions.slice(0, 6)))
        .catch(() => setOptions([]));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [value]);

  function choose(option: Suggestion) {
    const token = session.current;
    session.current = "";
    onChange(option.label);
    setOpen(false);
    setOptions([]);
    if (!option.placeId) return;
    api<{ address: { address1: string; city: string; state: string; postalCode: string; label: string } | null }>(`/geocode/place?id=${encodeURIComponent(option.placeId)}&session=${encodeURIComponent(token)}`)
      .then(({ address }) => {
        if (!address?.label) return;
        onChange(address.label);
      })
      .catch(() => undefined);
  }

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
            <li key={option.placeId || option.label}>
              <button
                type="button"
                className="block w-full px-3 py-2 text-left text-[13px] hover:bg-paper"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(option)}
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
