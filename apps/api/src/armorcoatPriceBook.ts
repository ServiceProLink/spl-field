import type { SeedItem } from "./services/priceBook";

/**
 * Fortress cost book: ArmorCoat materials, from the owner's verified price sheet (Nov 28, 2026) and the public
 * armorcoatordering.com product feed and data sheets. Costs are material COST, not sell prices. Sell prices are
 * left at 0 for new items; existing demo sell prices are kept. Cost per sq ft is a formula: unit cost / coverage.
 *
 * Costs: the site price is used where the sheet differs by cents (Final A/B $558.30 vs $559, Fix A/B $376.35 vs $377).
 * Coverage: the owner's sheet where it has one (flake system rows); the data sheet (TDS) for products that were
 * added from the site. Items with no public coverage are left blank on purpose: do not guess.
 */

const SITE = "https://armorcoatordering.com/product/";
const UP = "https://armorcoatordering.com/wp-content/uploads/";
export const TDS = {
  polyurea: UP + "2026/05/Polyurea-TDS.pdf",
  final: UP + "2026/05/Fortress-Final-TDS.pdf",
  fix: UP + "2026/05/Fix-TDS.pdf",
  fix2021: UP + "2026/10/final-tds-Final-TDS.pdf",
  nano: UP + "2026/10/nanoshield-pds-12726.pdf",
  urethane: UP + "2026/02/TDS-Water-Based-Urethane.docx",
  handbook: UP + "2026/10/ArmorCoat-Authorized-Installer-Handbook-2026.pdf",
} as const;

/** Crack repair assumption (Fix TDS gives no per-foot rate: "Coverage is dependent on depth and width"). */
export const CRACK_ASSUMPTION = { widthIn: 0.25, depthIn: 0.5, wastePct: 0, kitGallons: 10 };
const CUBIC_IN_PER_GAL = 231;
/** Linear feet one 10-gallon Fix kit (5 gal A + 5 gal B) fills at the assumed width and depth. */
export const FIX_KIT_LINEAR_FT = Math.round((CRACK_ASSUMPTION.kitGallons * CUBIC_IN_PER_GAL) / (CRACK_ASSUMPTION.widthIn * CRACK_ASSUMPTION.depthIn * 12) / (1 + CRACK_ASSUMPTION.wastePct / 100));

/** Armidex MCH (sold on armorcoatordering as "ArmorCoat Vapor Barrier", SKU SBIINT0037): tech sheet gives 150-250 sq ft per gallon; low end used. */
export const VB_SQFT_PER_GAL = 150;
export const ARMIDEX_TDS = "https://allsourcesupplyinc.com/wp-content/uploads/2026/04/Armidex-Tech-Sheet-5-7-2026.pdf";

/** Grind-and-Shine kit: posted TDS (NP521 water-based urethane, 2:1, 3 gal and 15 gal kits) gives 320-500 sq ft/gal per coat at 3-5 mils; low end used. */
export const GS_SQFT_PER_GAL = 320;

const m = (x: Omit<SeedItem, "kind" | "unit" | "unitPrice">): SeedItem => ({ kind: "material", unit: "each", unitPrice: 0, ...x });

export const ARMORCOAT_MATERIALS: SeedItem[] = [
  m({ category: "polyurea_basecoat", name: "Foundation A polyurea (any color/speed), 10 gal", unitCost: 850, unitSize: "10 gal (2 x 5-gal pails at $425)", coverage: 3000, coverageUnit: "sq ft", sourceUrl: SITE + "armorcoat-foundation-a-gray-medium/",
    sourceNote: "Cost: site lists $425 per unit; sheet assumes 2 units = 10 gal A (handbook p.11: 15-gal kit = 2 A pails + 1 B pail). Coverage 3,000 sq ft per 15-gal kit = owner sheet. TDS Polyurea-TDS p.1: 150-200 sq ft/gal at 8 mils = 2,250-3,000 per kit; handbook p.14 field 3,750-4,500." }),
  m({ category: "polyurea_basecoat", name: "Foundation B polyurea, 5 gal", unitCost: 425, unitSize: "5 gal pail", coverage: 3000, coverageUnit: "sq ft", sourceUrl: SITE + "armorcoat-foundation-b/",
    sourceNote: "Part B of the 15-gal kit (2:1). Coverage per kit as above." }),
  m({ category: "polyaspartic_topcoat", name: "Final A polyaspartic (medium/slow), 5 gal", unitCost: 558.3, unitSize: "5 gal pail", coverage: 1000, coverageUnit: "sq ft", sourceUrl: SITE + "armorcoat-final-a-medium/",
    sourceNote: "Cost = site price $558.30 (owner sheet had $559.00). Coverage 1,000 sq ft per 10-gal kit (A+B) = owner sheet. TDS Fortress-Final-TDS p.1: 200 sq ft/gal at 8 mils = 2,000 per 10-gal kit; handbook p.14 field over flake 140-175 sq ft/gal = 1,400-1,750 per kit. Owner's figure is more conservative than both: confirm." }),
  m({ category: "polyaspartic_topcoat", name: "Final B polyaspartic, 5 gal", unitCost: 558.3, unitSize: "5 gal pail", coverage: 1000, coverageUnit: "sq ft", sourceUrl: SITE + "armorcoat-final-b/",
    sourceNote: "Cost = site price $558.30 (sheet $559.00). Coverage per 10-gal kit as Final A." }),
  m({ category: "polyaspartic_topcoat", name: "Final A No Odor, 5 gal", unitCost: 650, unitSize: "5 gal pail (assumed, same as Final)", sourceUrl: SITE + "armorcoat-final-a-no-odor/",
    sourceNote: "Site price $650. No data sheet on file: handbook p.12 says to request the TDS. Coverage left blank." }),
  m({ category: "polyaspartic_topcoat", name: "Final B No Odor, 5 gal", unitCost: 650, unitSize: "5 gal pail (assumed, same as Final)", sourceUrl: SITE + "armorcoat-final-b-no-odor/",
    sourceNote: "Site price $650. No data sheet on file; coverage left blank." }),
  m({ category: "flake", name: "Flake, 40 lb box (any stock color, any size)", unitCost: 106, unitSize: "40 lb box", coverage: 200, coverageUnit: "sq ft", sourceUrl: SITE + "twilight/",
    sourceNote: "Same $106 for all 32 stock colors and 1/16, 1/8, 1/4 in. Coverage 200 sq ft per box full broadcast = owner sheet and handbook p.14." }),
  m({ category: "flake", name: "Custom Flake, 40 lb box", unitCost: 118, unitSize: "40 lb box", coverage: 200, coverageUnit: "sq ft", sourceUrl: SITE + "custom-flake/",
    sourceNote: "Site price $118. Coverage assumed the same as stock flake (no separate data)." }),
  m({ category: "polyaspartic_topcoat", name: "Nano Shield, 1/2 gal", unitCost: 229, unitSize: "1/2 gal", coverage: 800, coverageUnit: "sq ft", sourceUrl: SITE + "nano-shield/",
    sourceNote: "Coverage 800 sq ft per unit = owner sheet. Nano Shield PDS (nanoshield-pds-12726.pdf p.3) gives 2 mils per wet coat = about 802 sq ft/gal per coat, so about 401 sq ft per 1/2 gal per coat: owner's number is double; confirm (PDS packaging line reads 0.5 gal x 2)." }),
  m({ category: "other", name: "Acetone, 5 gal", unitCost: 85, unitSize: "5 gal pail", coverage: 4000, coverageUnit: "sq ft", sourceUrl: SITE + "acetone/",
    sourceNote: "Cleanup solvent. Coverage 4,000 sq ft per pail is the owner's sheet assumption (not a TDS value)." }),
  m({ category: "crack_repair", name: "Fix A (fast or slow), 5 gal", unitCost: 376.35, unitSize: "5 gal pail (10-gal kit with Fix B)", coverage: FIX_KIT_LINEAR_FT, coverageUnit: "linear ft", sourceUrl: SITE + "armorcoat-fix-a-fast/",
    sourceNote: `Cost = site price $376.35 (sheet $377.00); Fast and Slow same price. Coverage ${FIX_KIT_LINEAR_FT} linear ft per 10-gal kit (A+B) is a calculation: assumes a ${CRACK_ASSUMPTION.widthIn} in. wide x ${CRACK_ASSUMPTION.depthIn} in. deep crack, ${CRACK_ASSUMPTION.wastePct}% waste, 231 cu in per gal. Fix TDS p.1 gives no rate ("coverage is dependent on depth and width"; 1/2 in. max lift; 10-gal kits).` }),
  m({ category: "crack_repair", name: "Fix B, 5 gal", unitCost: 376.35, unitSize: "5 gal pail (10-gal kit with Fix A)", coverage: FIX_KIT_LINEAR_FT, coverageUnit: "linear ft", sourceUrl: SITE + "armorcoat-fix-b/",
    sourceNote: "Cost = site price $376.35 (sheet $377.00). Coverage per kit as Fix A." }),
  m({ category: "crack_repair", name: "Outdoor Fix A, 5 gal", unitCost: 376.35, unitSize: "5 gal pail (10-gal kit with Outdoor Fix B)", coverage: FIX_KIT_LINEAR_FT, coverageUnit: "linear ft", sourceUrl: SITE + "outdoor-armorcoat-fix-a/",
    sourceNote: "Site price $376.35. No separate outdoor TDS found; coverage assumed same as Fix." }),
  m({ category: "crack_repair", name: "Outdoor Fix B, 5 gal", unitCost: 376.35, unitSize: "5 gal pail (10-gal kit with Outdoor Fix A)", coverage: FIX_KIT_LINEAR_FT, coverageUnit: "linear ft", sourceUrl: SITE + "outdoor-armorcoat-fix-b/",
    sourceNote: "Site price $376.35. Coverage assumed same as Fix." }),
  m({ category: "moisture_mitigation", name: "Moisture Vapor Block, 5 gal", unitCost: 350, unitSize: "5 gal bucket", coverage: VB_SQFT_PER_GAL * 5, coverageUnit: "sq ft", sourceUrl: ARMIDEX_TDS,
    sourceNote: `Site price $350, sold in 5-gallon buckets (product page). ArmorCoat store SKU SBIINT0037 is listed as "ArmorCoat Vapor Barrier"; use that name when ordering. Bucket photo label reads ARMIDEX MCH (Allsource Supply), so coverage is from the Armidex MCH tech sheet p.1 (rev. 3/2024, posted 5-7-2026): 150-250 sq ft per gal on new or existing concrete, depending on porosity. Low end used: ${VB_SQFT_PER_GAL} x 5 = ${VB_SQFT_PER_GAL * 5} sq ft per bucket (high end ${250 * 5}). The tech sheet gives NO moisture limits (no MVER or RH): it says MCH controls moisture and hardens concrete, grind or shot blast to CSP-2 first, wait 24 hours before coating on existing concrete. Confirm that ArmorCoat Vapor Barrier is Armidex MCH.` }),
  m({ category: "other", name: "Shark Grip anti-slip additive, 19 lb unit", unitCost: 205, unitSize: "19 lb unit (20# grit)", sourceUrl: SITE + "shark-grip/",
    sourceNote: "Site price $205 per 19-lb unit. No TDS posted (handbook p.13: 'Request'). Dosage and coverage left blank." }),
  m({ category: "grind_and_shine", name: "Polishing Guard, 5 gal", unitCost: 300, unitSize: "5 gal pail", sourceUrl: SITE + "polishing-guard/",
    sourceNote: "Site price $300. NO COVERAGE FOUND: no TDS posted. Bucket photo label reads HARDBOND Polished Concrete Guard (Allsource Supply). Coverage left blank: ask ArmorCoat for the TDS." }),
  m({ category: "other", name: "ArmorCoat Fresh floor cleaner, 1 gal", unitCost: 75, unitSize: "1 gal", sourceUrl: SITE + "armorcoat-fresh/",
    sourceNote: "Site price $75. Customer handoff cleaner: no per-sq-ft coverage applies." }),
  m({ category: "grind_and_shine", name: "Grind-and-Shine kit, 3 gal (2 A + 1 B)", unitCost: 525, unitSize: "3 gal kit", coverage: 3 * GS_SQFT_PER_GAL, coverageUnit: "sq ft", sourceUrl: SITE + "grind-and-shine-3-gallon-kit/",
    sourceNote: `Site price $525. Coverage ${3 * GS_SQFT_PER_GAL} sq ft per coat = 3 gal x ${GS_SQFT_PER_GAL} sq ft/gal (low end of the posted NP521 water-based urethane TDS: 320-500 sq ft/gal at 3-5 mils per coat; the kit photo label says water based urethane 2 to 1 mix, same 3/15-gal kit sizes). The ArmorCoat site does not name the product or post a Grind-and-Shine TDS: confirm.` }),
  m({ category: "grind_and_shine", name: "Grind-and-Shine kit, 15 gal (10 A + 5 B)", unitCost: 2547, unitSize: "15 gal kit", coverage: 15 * GS_SQFT_PER_GAL, coverageUnit: "sq ft", sourceUrl: SITE + "grind-and-shine-15-gallon-kit/",
    sourceNote: `Site price $2,547. Coverage ${15 * GS_SQFT_PER_GAL} sq ft per coat = 15 gal x ${GS_SQFT_PER_GAL} (see 3-gal kit; at 500 sq ft/gal it is 7,500). Coats per job not stated in the TDS.` }),
  m({ category: "grind_and_shine", name: "Grind-and-Shine tint, quart", unitCost: 98, unitSize: "quart", sourceUrl: SITE + "grind-and-shine-tint-quarts/",
    sourceNote: "Site price $98 per quart. Optional tint: no coverage data posted." }),
  m({ category: "grind_and_shine", name: "Grind-and-Shine tint, 1/2 gal", unitCost: 182, unitSize: "1/2 gal", sourceUrl: SITE + "grind-and-shine-tint-1-2-gallons/",
    sourceNote: "Site price $182 per 1/2 gal. Optional tint: no coverage data posted." }),
];

const byName = (needle: string) => {
  const item = ARMORCOAT_MATERIALS.find((x) => x.name.startsWith(needle));
  if (!item) throw new Error(`Missing ArmorCoat material ${needle}`);
  return item;
};
const perSqft = (needle: string) => {
  const item = byName(needle);
  return item.unitCost / (item.coverage as number);
};
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** Flake system material cost per sq ft = the owner sheet's rows marked Y: Foundation A+B, Final A+B, Flake, Nano Shield, Acetone. */
export const FLAKE_SYSTEM_COST_PER_SQFT = round4(
  ["Foundation A", "Foundation B", "Final A polyaspartic", "Final B polyaspartic", "Flake, 40 lb", "Nano Shield", "Acetone"].reduce((sum, name) => sum + perSqft(name), 0),
);
/** Crack repair material cost per linear foot = Fix A + Fix B per kit coverage. */
export const CRACK_COST_PER_LINEAR_FT = round4(perSqft("Fix A (fast") + perSqft("Fix B"));
/** Grind and Shine material cost per sq ft per coat, 15-gal kit. Polishing Guard and densifier are not included (no coverage data). */
export const GRIND_SHINE_COST_PER_SQFT = round4(perSqft("Grind-and-Shine kit, 15 gal"));

/** Moisture vapor block material cost per sq ft = $350 bucket / (5 gal x sq ft per gal). Primer only; labor and grinding excluded. */
export const VAPOR_BARRIER_COST_PER_SQFT = round4(perSqft("Moisture Vapor Block, 5 gal"));

/** Sell prices from "Fortress Floor Coating Price List – 2026" (internal). Only these lines were loaded; other list items were left out on purpose. */
export const FORTRESS_SELL = {
  flake: 6.5,
  vapor: 1.5,
  crack: 150,
  grind: 5.25,
  grindStain: 5.5,
} as const;
export const FORTRESS_PRICE_LIST = "Fortress Floor Coating Price List – 2026 (internal)";

/** Service rows whose cost comes from the materials above. Sell prices are from the 2026 Fortress list. */
export const ARMORCOAT_SERVICE_COSTS = {
  flake: { name: "Full-broadcast flake system", unit: "sq ft" as const, unitPrice: FORTRESS_SELL.flake, unitCost: FLAKE_SYSTEM_COST_PER_SQFT, note: `Material cost per sq ft = Foundation A+B, Final A+B, Flake, Nano Shield and Acetone, each unit cost / coverage (owner sheet coverage), summed. Matches the owner's $2.38 (site costs: $2.3791; sheet costs: $2.3805). Sell price $${FORTRESS_SELL.flake}/sq ft from ${FORTRESS_PRICE_LIST} (Garage Floor Coating / Patio Concrete Coating).` },
  crack: { name: "Crack repair", unit: "each" as const, unitPrice: FORTRESS_SELL.crack, unitCost: 0, note: `Sell price $${FORTRESS_SELL.crack} per crack (flat, not per foot) from ${FORTRESS_PRICE_LIST}. Material cost is $${CRACK_COST_PER_LINEAR_FT} per linear ft = (Fix A + Fix B) / ${FIX_KIT_LINEAR_FT} linear ft per 10-gal kit, assuming a ${CRACK_ASSUMPTION.widthIn} in. wide x ${CRACK_ASSUMPTION.depthIn} in. deep crack and ${CRACK_ASSUMPTION.wastePct}% waste. Per-crack material cost = length in feet x $${CRACK_COST_PER_LINEAR_FT}; no typical length was given, so this row's unit cost is left at $0. Labor and grinding not included.` },
  crackLf: { name: "Crack repair, per linear ft", unit: "linear ft" as const, unitPrice: 0, unitCost: CRACK_COST_PER_LINEAR_FT, note: `Cost-book line only (no sell price). Material cost per linear ft at the assumed ${CRACK_ASSUMPTION.widthIn} in. x ${CRACK_ASSUMPTION.depthIn} in. crack. The customer-facing item is "Crack repair" at $${FORTRESS_SELL.crack} each.` },
  vapor: { name: "Moisture Vapor Block", unit: "sq ft" as const, unitPrice: FORTRESS_SELL.vapor, unitCost: VAPOR_BARRIER_COST_PER_SQFT, note: `Material cost per sq ft = Moisture Vapor Block $350 per 5-gal bucket / ${VB_SQFT_PER_GAL * 5} sq ft (150 sq ft/gal, low end of the Armidex MCH tech sheet range of 150-250; high end would be $${round4(350 / 1250)}). One coat. The tech sheet lists no moisture limits. Labor and grinding not included. Sell price $${FORTRESS_SELL.vapor}/sq ft from ${FORTRESS_PRICE_LIST} (listed there as "Moisture barrier"); a 2nd day is required. ArmorCoat store SKU SBIINT0037 is listed as "ArmorCoat Vapor Barrier"; use that name when ordering.` },
  grind: { name: "Grind and Shine", unit: "sq ft" as const, unitPrice: FORTRESS_SELL.grind, unitCost: GRIND_SHINE_COST_PER_SQFT, note: `Material cost per sq ft per coat = 15-gal Grind-and-Shine kit $2,547 / ${15 * GS_SQFT_PER_GAL} sq ft (low end of the NP521-type TDS, 1 coat). Excludes Polishing Guard and densifier (no coverage data), tint, diamonds, and labor. Sell price $${FORTRESS_SELL.grind}/sq ft from ${FORTRESS_PRICE_LIST}. "Polish concrete" at $8/sq ft is a separate line on that list and was not loaded.` },
  grindStain: { name: "Grind and Shine with stain", unit: "sq ft" as const, unitPrice: FORTRESS_SELL.grindStain, unitCost: GRIND_SHINE_COST_PER_SQFT, note: `Sell price $${FORTRESS_SELL.grindStain}/sq ft from ${FORTRESS_PRICE_LIST}. Material cost is the same as Grind and Shine ($${GRIND_SHINE_COST_PER_SQFT}/sq ft) because no published coverage or dosage was found for Grind-and-Shine tint (quart $98, 1/2 gal $182). Tint is therefore not included in the cost. Confirm dosage with ArmorCoat to add it.` },
} as const;
