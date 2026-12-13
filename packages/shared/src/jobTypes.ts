/** What kind of space the estimate is for. Chosen when setting up an estimate; shown on the estimate view, PDF and customer page.
 * This is the concrete-coatings list (the "concrete_coatings" trade preset). Each company can have its own list (see trades.ts). */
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

type Catalog = readonly { key: string; label: string }[];

/** Keeps only keys on the list (the company's job types; the coating list by default), in the list's order, without repeats. */
export function cleanJobTypes(input: unknown, catalog: Catalog = JOB_TYPES): string[] {
  const list = Array.isArray(input) ? input.map(String) : typeof input === "string" && input ? input.split(",").map((part) => part.trim()) : [];
  return catalog.filter((type) => list.includes(type.key)).map((type) => type.key);
}

/** "Garage, Patio, Misc / Other: Basement floor". Empty string when nothing is chosen.
 * Keys the list no longer has (a type the company removed) still show, with a readable label, so old estimates never lose them. */
export function jobTypeLabel(types: readonly string[], other: string | null | undefined, catalog: Catalog = JOB_TYPES): string {
  const known = catalog.filter((type) => types.includes(type.key));
  const extra = types.filter((key) => !catalog.some((type) => type.key === key)).map((key) => {
    const legacy = JOB_TYPES.find((type) => type.key === key);
    return { key, label: legacy?.label ?? (key.replace(/_/g, " ").trim().replace(/^./, (c) => c.toUpperCase()) || key) };
  });
  // The catch-all ("misc") always reads last.
  const ordered = [...known.filter((type) => type.key !== "misc"), ...extra, ...known.filter((type) => type.key === "misc")];
  const parts = ordered.map((type) => {
    if (type.key === "misc" && other?.trim()) return type.label + ": " + other.trim();
    return type.label;
  });
  return parts.join(", ");
}
