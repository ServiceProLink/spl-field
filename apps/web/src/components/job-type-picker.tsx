"use client";

import { JOB_TYPES } from "@serviceprolink/shared";

/**
 * Job / area type for an estimate: Garage, Pool deck, Patio, Driveway, Commercial,
 * or Misc / Other (with a short free-text description). More than one can be picked.
 */
export function JobTypePicker({
  types,
  other,
  onChange,
  onCommit,
  disabled = false,
}: {
  types: string[];
  other: string;
  onChange: (types: string[], other: string) => void;
  /** Called when a chip is toggled or the Other text loses focus, so the parent can save. */
  onCommit?: (types: string[], other: string) => void;
  disabled?: boolean;
}) {
  const hasMisc = types.includes("misc");
  function toggle(key: string) {
    const next = types.includes(key) ? types.filter((item) => item !== key) : [...types, key];
    const nextOther = next.includes("misc") ? other : "";
    onChange(next, nextOther);
    onCommit?.(next, nextOther);
  }
  return (
    <div data-testid="job-type-picker" className="text-[12px]">
      <p className="font-medium">Job type</p>
      <div className="mt-1 flex flex-wrap items-center gap-1.5" role="group" aria-label="Job type">
        {JOB_TYPES.map((type) => {
          const on = types.includes(type.key);
          return (
            <button
              key={type.key}
              type="button"
              disabled={disabled}
              aria-pressed={on}
              data-testid={`job-type-${type.key}`}
              onClick={() => toggle(type.key)}
              className={`rounded-full border px-3 py-1 text-[12px] ${on ? "border-accent bg-accent text-white" : "border-line bg-white text-ink hover:bg-stone-50"} disabled:opacity-60`}
            >
              {type.label}
            </button>
          );
        })}
      </div>
      {hasMisc ? (
        <input
          aria-label="Describe the other job type"
          data-testid="job-type-other"
          className="mt-2 h-8 w-full max-w-sm rounded-full border border-accent bg-white px-3"
          placeholder="What kind of job? (for example, basement floor)"
          maxLength={80}
          value={other}
          disabled={disabled}
          onChange={(event) => onChange(types, event.target.value)}
          onBlur={() => onCommit?.(types, other)}
        />
      ) : null}
    </div>
  );
}
