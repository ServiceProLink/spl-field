/** What kind of space the estimate is for. Chosen when setting up an estimate; shown on the estimate view, PDF and customer page. */
export const JOB_TYPES = [
  { key: "garage", label: "Garage" },
  { key: "pool_deck", label: "Pool deck" },
  { key: "patio", label: "Patio" },
  { key: "driveway", label: "Driveway" },
  { key: "commercial", label: "Commercial" },
  { key: "misc", label: "Misc / Other" },
] as const;

export type JobTypeKey = (typeof JOB_TYPES)[number]["key"];

export const JOB_TYPE_KEYS: readonly string[] = JOB_TYPES.map((type) => type.key);

/** Keeps only known keys, in the standard order, without repeats. */
export function cleanJobTypes(input: unknown): JobTypeKey[] {
  const list = Array.isArray(input) ? input.map(String) : typeof input === "string" && input ? input.split(",").map((part) => part.trim()) : [];
  return JOB_TYPES.filter((type) => list.includes(type.key)).map((type) => type.key);
}

/** "Garage, Patio, Misc / Other: Basement floor". Empty string when nothing is chosen. */
export function jobTypeLabel(types: readonly string[], other: string | null | undefined): string {
  const parts = JOB_TYPES.filter((type) => types.includes(type.key)).map((type) => {
    if (type.key === "misc" && other?.trim()) return `Misc / Other: ${other.trim()}`;
    return type.label;
  });
  return parts.join(", ");
}
