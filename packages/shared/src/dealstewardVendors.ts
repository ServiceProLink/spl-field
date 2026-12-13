export const VENDOR_CATEGORIES = [
  "title_escrow",
  "closing_attorney",
  "home_inspector",
  "wdo_termite",
  "wind_mitigation",
  "roofer",
  "appraiser",
  "lender",
  "surveyor",
  "insurance",
  "hvac",
  "plumber",
  "pool",
  "septic_well",
  "mold",
  "handyman",
  "stager",
  "photographer",
  "cleaner",
  "mover",
] as const;

export type VendorCategory = (typeof VENDOR_CATEGORIES)[number];

export const VENDOR_CATEGORY_LABEL: Record<VendorCategory, string> = {
  title_escrow: "Title / escrow",
  closing_attorney: "Closing attorney",
  home_inspector: "Home inspector",
  wdo_termite: "WDO / termite",
  wind_mitigation: "Wind mitigation / 4-point",
  roofer: "Roofer",
  appraiser: "Appraiser",
  lender: "Mortgage lender",
  surveyor: "Surveyor",
  insurance: "Insurance agent",
  hvac: "HVAC",
  plumber: "Plumber",
  pool: "Pool inspector",
  septic_well: "Septic / well",
  mold: "Mold",
  handyman: "Handyman",
  stager: "Stager",
  photographer: "Photographer",
  cleaner: "Cleaner",
  mover: "Moving company",
};

export function isVendorCategory(value: string): value is VendorCategory {
  return (VENDOR_CATEGORIES as readonly string[]).includes(value);
}

/** Categories that belong on an inspection appointment. */
export const INSPECTION_VENDOR_CATEGORIES: VendorCategory[] = ["home_inspector", "wdo_termite", "wind_mitigation", "mold", "pool", "septic_well"];
