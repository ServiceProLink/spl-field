"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ARMORCOAT_FLAKE_COLORS, filterFlakeColors, formatOtherFlake, OTHER_FLAKE_LABEL, parseOtherFlake } from "@serviceprolink/shared";

/**
 * Color / flake picker with type-ahead. Suggestions come from the price-book
 * item's options when it has them, otherwise the ArmorCoat stock flake list.
 * A value that isn't on the list can still be typed (custom blend), and
 * "Other (special flake)" is always the last choice: pick it and a box opens
 * for the custom color name, saved on the line as "Other (special flake): Name".
 */
export function ColorTypeahead({
  value,
  onChange,
  options,
  ariaLabel,
  placeholder = "Color / flake (optional)",
  className = "",
}: {
  value: string;
  onChange: (value: string) => void;
  options?: readonly string[] | null;
  ariaLabel: string;
  placeholder?: string;
  className?: string;
}) {
  const list = options && options.length > 0 ? options : ARMORCOAT_FLAKE_COLORS;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();
  const other = parseOtherFlake(value);
  // The catch-all entry is always last, even when nothing else matches what was typed.
  const matches = useMemo(() => [...filterFlakeColors(other.isOther ? "" : value, list).filter((color) => color !== OTHER_FLAKE_LABEL), OTHER_FLAKE_LABEL], [value, list, other.isOther]);

  useEffect(() => {
    if (active >= matches.length) setActive(0);
  }, [matches.length, active]);

  useEffect(() => {
    function close(event: MouseEvent) {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  function pick(color: string) {
    onChange(color === OTHER_FLAKE_LABEL ? formatOtherFlake(other.isOther ? other.custom : "") : color);
    setOpen(false);
  }

  function onKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setActive((index) => (matches.length ? (index + 1) % matches.length : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setActive((index) => (matches.length ? (index - 1 + matches.length) % matches.length : 0));
    } else if (event.key === "Enter" && open && matches[active]) {
      event.preventDefault();
      pick(matches[active]);
    } else if (event.key === "Escape") {
      setOpen(false);
    }
  }

  return (
    <div ref={root} className={`relative ${className}`}>
      <input
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        role="combobox"
        data-testid="color-typeahead"
        className="h-8 w-52 rounded-full border border-line bg-white px-3"
        placeholder={placeholder}
        value={other.isOther ? OTHER_FLAKE_LABEL : value}
        autoComplete="off"
        onChange={(event) => {
          onChange(other.isOther ? event.target.value.replace(OTHER_FLAKE_LABEL, "") : event.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKey}
      />
      {other.isOther ? (
        <input
          aria-label={`${ariaLabel}: custom flake or color name`}
          data-testid="other-flake-name"
          className="mt-1 h-8 w-52 rounded-full border border-accent bg-white px-3"
          placeholder="Custom flake / color name"
          maxLength={80}
          value={other.custom}
          autoComplete="off"
          onChange={(event) => onChange(formatOtherFlake(event.target.value))}
        />
      ) : null}
      {open && matches.length > 0 ? (
        <ul
          id={listId}
          role="listbox"
          data-testid="color-typeahead-list"
          className="absolute z-30 mt-1 max-h-56 w-full overflow-auto rounded-md border border-line bg-white py-1 text-[12px] shadow-lg"
        >
          {matches.map((color, index) => (
            <li
              key={color}
              role="option"
              aria-selected={index === active}
              className={`cursor-pointer px-3 py-1.5 ${index === active ? "bg-accent/10 font-medium text-accent" : "text-ink hover:bg-stone-50"}`}
              onMouseEnter={() => setActive(index)}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(color);
              }}
            >
              {color === OTHER_FLAKE_LABEL ? <span data-testid="other-flake-option">{color}…</span> : color}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
