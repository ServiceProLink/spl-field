"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";

/** Password field with a show/hide eye. Hidden by default. */
export function PasswordInput({
  id,
  value,
  onChange,
  autoComplete = "current-password",
  required,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
  required?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <Input
        id={id}
        type={visible ? "text" : "password"}
        autoComplete={autoComplete}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        required={required}
        className="pr-12"
      />
      <button
        type="button"
        className="absolute inset-y-0 right-0 px-3 text-[12px] font-semibold text-accent"
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        data-testid={`${id}-toggle`}
        onClick={() => setVisible((on) => !on)}
      >
        {visible ? "Hide" : "Show"}
      </button>
    </div>
  );
}
