"use client";

import { useEffect, useId, useRef, useState } from "react";
import { api } from "@/lib/api";
import { HousePhoto } from "@/components/house-photo";
import { Input, Label } from "@/components/ui/input";

export type AddressValue = { address1: string; city: string; state: string; postalCode: string };

type Suggestion = AddressValue & { label: string; placeId?: string };

function newSession(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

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
  const [searching, setSearching] = useState(false);
  const [noMatch, setNoMatch] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const chosen = useRef<string | null>(null);
  // One Google billing session per address typed, ended by the pick.
  const session = useRef<string>("");

  useEffect(() => {
    const query = value.address1.trim();
    const ticket = ++seq.current;
    // Don't search again for the line the user just picked.
    setNoMatch(false);
    if (query.length < 2 || chosen.current === value.address1) {
      setSuggestions([]);
      setSearching(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setSearching(true);
      if (!session.current) session.current = newSession();
      void api<{ suggestions: Suggestion[] }>(`/geocode/suggest?q=${encodeURIComponent(query)}&session=${session.current}`)
        .then((data) => {
          if (ticket === seq.current) {
            setSuggestions(data.suggestions);
            setNoMatch(data.suggestions.length === 0 && query.length >= 5);
          }
        })
        .catch(() => {
          if (ticket === seq.current) {
            setSuggestions([]);
            setNoMatch(query.length >= 5);
          }
        })
        .finally(() => {
          if (ticket === seq.current) setSearching(false);
        });
    }, 300);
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
    chosen.current = item.address1;
    onChange({ address1: item.address1, city: item.city, state: item.state, postalCode: item.postalCode });
    setSuggestions([]);
    setOpen(false);
    const token = session.current;
    session.current = "";
    if (item.placeId) {
      // Google rows carry no ZIP until picked; fill it (and the exact street) in.
      void api<{ address: AddressValue | null }>(`/geocode/place?id=${encodeURIComponent(item.placeId)}&session=${token}`)
        .then(({ address }) => {
          if (!address) return;
          chosen.current = address.address1;
          onChange({ address1: address.address1, city: address.city || item.city, state: address.state || item.state, postalCode: address.postalCode });
        })
        .catch(() => undefined);
    }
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
            chosen.current = null;
            onChange({ ...value, address1: event.target.value });
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setOpen(false);
          }}
        />
        {open && searching && suggestions.length === 0 ? <p className="absolute z-20 mt-1 w-full rounded-md border border-line bg-white px-3 py-1.5 text-xs text-muted shadow-lg">Looking up addresses…</p> : null}
        {open && !searching && noMatch && suggestions.length === 0 ? (
          <p data-testid="address-no-match" className="absolute z-20 mt-1 w-full rounded-md border border-line bg-white px-3 py-1.5 text-xs text-muted shadow-lg">
            No match yet. Keep typing the street name, or just fill in City, State and ZIP below — the address saves as typed.
          </p>
        ) : null}
        {open && suggestions.length > 0 ? (
          <ul id={`${listId}-list`} role="listbox" data-testid="address-suggestions" className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-md border border-line bg-white py-1 text-xs shadow-lg">
            {suggestions.map((item) => (
              <li key={item.label}>
                <button className="block w-full px-3 py-1.5 text-left hover:bg-tint" type="button" role="option" aria-selected={false} onClick={() => choose(item)}>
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
      {value.address1.trim() && value.city.trim() ? <HousePhoto className="sm:col-span-6" address={[value.address1, value.city, value.state, value.postalCode].filter(Boolean).join(", ")} /> : null}
    </div>
  );
}

/** Same fields for plain FormData forms: keeps its own state and posts address1, city, state and postalCode. */
export function AddressFieldsState({ initial, streetLabel, required }: { initial?: Partial<AddressValue>; streetLabel?: string; required?: boolean }) {
  const [value, setValue] = useState<AddressValue>({
    address1: initial?.address1 ?? "",
    city: initial?.city ?? "",
    state: initial?.state ?? "",
    postalCode: initial?.postalCode ?? "",
  });
  return <AddressFields value={value} onChange={setValue} streetLabel={streetLabel} required={required} />;
}
