"use client";

import { useEffect, useState } from "react";

function parseDecimal(value: string): number {
  if (value.trim() === "") return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function formatDecimal(value: number, places?: number): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  if (places === undefined) return String(n);
  return n.toFixed(places);
}

export function DecimalInput({
  value,
  onChange,
  places,
  className,
  "aria-label": ariaLabel,
}: {
  value: number;
  onChange: (value: number) => void;
  places?: number;
  className?: string;
  "aria-label": string;
}) {
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState(() => formatDecimal(value, places));
  useEffect(() => {
    if (!focused) setText(formatDecimal(value, places));
  }, [value, places, focused]);
  return (
    <input
      className={className}
      inputMode="decimal"
      aria-label={ariaLabel}
      value={focused ? text : formatDecimal(value, places)}
      onFocus={(event) => {
        setFocused(true);
        setText(event.target.value);
        event.target.select();
      }}
      onBlur={() => setFocused(false)}
      onChange={(event) => {
        const next = event.target.value;
        if (!/^\d*\.?\d*$/.test(next)) return;
        setText(next);
        onChange(parseDecimal(next));
      }}
    />
  );
}
