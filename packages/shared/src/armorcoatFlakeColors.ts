/**
 * Stock flake color names from the ArmorCoat dealer catalog at armorcoatordering.com
 * (category Flakes, the $106 stock SKUs). Names are the product titles as listed on
 * the site (Bluejay, Slatestone, Madras Without White, and so on).
 *
 * Source: the public product catalog (WooCommerce Flakes category). Custom Flake is a
 * custom-blend SKU, not a stock color, and is omitted. Do not add names that are not
 * on the ordering site.
 */
export const ARMORCOAT_FLAKE_COLORS = [
  "Basil",
  "Bluejay",
  "Cabin Fever",
  "Cardinal",
  "Chestnut",
  "Cinnamon",
  "Coffee Bean",
  "Cyberspace",
  "Denim",
  "Domino",
  "Driftwood",
  "Fog",
  "Fortress",
  "Granite",
  "Graphite",
  "Hog",
  "Latte",
  "Madras",
  "Madras Without White",
  "Nightfall",
  "Nutmeg",
  "Olive Grove",
  "Pebble Beach",
  "Pecan",
  "River Rock",
  "Sandstone",
  "Sea Serpent",
  "Slatestone",
  "Smoke",
  "Stone",
  "Tidal Wave",
  "Twilight",
] as const;

export type ArmorcoatFlakeColor = (typeof ARMORCOAT_FLAKE_COLORS)[number];

/** Type-ahead: names that start with the query first, then names that contain it. */
export function filterFlakeColors(query: string, colors: readonly string[] = ARMORCOAT_FLAKE_COLORS): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...colors];
  const starts: string[] = [];
  const contains: string[] = [];
  for (const color of colors) {
    const lower = color.toLowerCase();
    if (lower.startsWith(needle)) starts.push(color);
    else if (lower.includes(needle)) contains.push(color);
  }
  return [...starts, ...contains];
}
