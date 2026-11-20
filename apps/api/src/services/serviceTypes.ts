/** GB-9 service types used for "revenue by service type". A job's type is set on the job, or guessed from its title and estimate lines. */
export const SERVICE_TYPES = ["Garage floor", "Patio / porch", "Pool deck", "Driveway / walkway", "Commercial / shop", "Repair", "Other"] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

const RULES: [RegExp, ServiceType][] = [
  [/pool/i, "Pool deck"],
  [/garage|metallic|flake|epoxy floor/i, "Garage floor"],
  [/patio|porch|lanai|deck/i, "Patio / porch"],
  [/drive ?way|walkway|sidewalk/i, "Driveway / walkway"],
  [/shop|warehouse|commercial|showroom|restaurant|kitchen|hangar/i, "Commercial / shop"],
  [/crack|spall|repair|grind/i, "Repair"],
];

export function classifyService(text: string | null | undefined): ServiceType {
  const value = text ?? "";
  for (const [pattern, type] of RULES) if (pattern.test(value)) return type;
  return "Other";
}

export function cleanServiceType(value: unknown): ServiceType | null {
  if (value === null || value === undefined || value === "") return null;
  const match = SERVICE_TYPES.find((type) => type.toLowerCase() === String(value).trim().toLowerCase());
  return match ?? null;
}
