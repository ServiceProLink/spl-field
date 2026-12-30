"use client";

import { MISC_JOB_TYPE_KEY, humanizeJobTypeKey } from "@serviceprolink/shared";
import { useTradeSettings } from "@/components/trade-settings";
import { OptionPicker } from "@/components/option-picker";

/**
 * Job / area type for an estimate: the company's job types (Settings > Company > Trade and job types),
 * ending with the catch-all type (with a short free-text description). More than one can be picked.
 * A type already on this estimate that the company later removed still shows, so it can be kept or cleared.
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
  /** Called when a type is toggled or the Other text loses focus, so the parent can save. */
  onCommit?: (types: string[], other: string) => void;
  disabled?: boolean;
}) {
  const { jobTypes } = useTradeSettings();
  const legacy = types.filter((key) => !jobTypes.some((type) => type.key === key)).map((key) => ({ key, label: humanizeJobTypeKey(key) }));
  const shown = [...jobTypes.filter((type) => type.key !== MISC_JOB_TYPE_KEY), ...legacy, ...jobTypes.filter((type) => type.key === MISC_JOB_TYPE_KEY)];
  const hasMisc = types.includes(MISC_JOB_TYPE_KEY);
  function commit(next: string[]) {
    const nextOther = next.includes(MISC_JOB_TYPE_KEY) ? other : "";
    onChange(next, nextOther);
    onCommit?.(next, nextOther);
  }
  return (
    <div data-testid="job-type-picker" className="text-[12px]">
      {shown.length > 4 ? (
        <OptionPicker
          label="Job type"
          multiple
          options={shown.map((type) => ({ id: type.key, label: type.label }))}
          values={types}
          onChangeMany={commit}
          emptyLabel="No job type"
          disabled={disabled}
          searchable
          testId="job-type"
        />
      ) : (
        <>
          <p className="font-medium">Job type</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5" role="group" aria-label="Job type">
            {shown.map((type) => {
              const on = types.includes(type.key);
              return (
                <button
                  key={type.key}
                  type="button"
                  disabled={disabled}
                  aria-pressed={on}
                  data-testid={"job-type-" + type.key}
                  onClick={() => commit(on ? types.filter((item) => item !== type.key) : [...types, type.key])}
                  className={"rounded-full border px-3 py-1 text-[12px] " + (on ? "border-accent bg-accent text-white" : "border-line bg-white text-ink hover:bg-stone-50") + " disabled:opacity-60"}
                >
                  {type.label}
                </button>
              );
            })}
          </div>
        </>
      )}
      {hasMisc ? (
        <input
          aria-label="Describe the other job type"
          data-testid="job-type-other"
          className="mt-2 h-8 w-full max-w-sm rounded-full border border-accent bg-white px-3"
          placeholder="What kind of job?"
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
