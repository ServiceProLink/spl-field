"use client";

import { useEffect, useId, useRef, useState } from "react";
import { api } from "@/lib/api";
import { Input, Label } from "@/components/ui/input";

export type AddressValue = { address1: string; city: string; state: string; postalCode: string };

type Suggestion = AddressValue & { label: string };

export function AddressFields({
  value,
  onChange,
  streetLabel = "Street address",
  required = false,
}: {
  value: AddressValue;
  onChange: (next: AddressValue) => void;
  streetLabel?: string;
  required?: boolean;
}) {
  const listId = useId();
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const query = value.address1.trim();
    if (query.length < 2) {
      setSuggestions([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void api<{ suggestions: Suggestion[] }>(`/geocode/suggest?q=${encodeURIComponent(query)}`)
        .then((data) => setSuggestions(data.suggestions))
        .catch(() => setSuggestions([]));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [value.address1]);

  useEffect(() => {
    function close(event: MouseEvent) {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    }
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, []);

  function choose(item: Suggestion) {
    onChange({ address1: item.address1, city: item.city, state: item.state, postalCode: item.postalCode });
    setOpen(false);
  }

  return (
    <div ref={box} className="grid gap-3 sm:col-span-2 sm:grid-cols-6">
      <div className="relative sm:col-span-6">
        <Label htmlFor={`${listId}-street`}>{streetLabel}</Label>
        <Input
          id={`${listId}-street`}
          name="address1"
          required={required}
          autoComplete="off"
          role="combobox"
          aria-expanded={open && suggestions.length > 0}
          aria-controls={`${listId}-list`}
          aria-autocomplete="list"
          value={value.address1}
          onChange={(event) => {
            onChange({ ...value, address1: event.target.value });
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
        />
        {open && suggestions.length > 0 ? (
          <ul id={`${listId}-list`} role="listbox" className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-md border border-line bg-white py-1 text-xs shadow-lg">
            {suggestions.map((item) => (
              <li key={item.label}>
                <button className="block w-full px-3 py-1.5 text-left hover:bg-tint" type="button" role="option" onClick={() => choose(item)}>
                  {item.label}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="sm:col-span-3">
        <Label htmlFor={`${listId}-city`}>City</Label>
        <Input id={`${listId}-city`} name="city" value={value.city} onChange={(event) => onChange({ ...value, city: event.target.value })} />
      </div>
      <div className="sm:col-span-1">
        <Label htmlFor={`${listId}-state`}>State</Label>
        <Input id={`${listId}-state`} name="state" value={value.state} maxLength={2} onChange={(event) => onChange({ ...value, state: event.target.value.toUpperCase() })} />
      </div>
      <div className="sm:col-span-2">
        <Label htmlFor={`${listId}-zip`}>ZIP</Label>
        <Input id={`${listId}-zip`} name="postalCode" value={value.postalCode} inputMode="numeric" onChange={(event) => onChange({ ...value, postalCode: event.target.value })} />
      </div>
    </div>
  );
}
