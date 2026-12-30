/**
 * Instant-quote ranges for the public Floor Visualizer widget.
 * Customer-facing only: unit prices, never unit cost.
 */
import { TIER_PRESETS } from "./estimateChoices";
import type { FloorSystemId } from "./publicVisualizer";

export const INSTANT_QUOTE_SOURCE = "Instant Quote Widget";

export type QuoteSpace = "garage" | "patio" | "pool_deck" | "porch" | "commercial" | "other";

export const QUOTE_SPACES: { value: QuoteSpace; label: string; roomHint: string }[] = [
  { value: "garage", label: "Garage", roomHint: "garage" },
  { value: "patio", label: "Patio", roomHint: "patio" },
  { value: "pool_deck", label: "Pool deck", roomHint: "pool" },
  { value: "porch", label: "Porch", roomHint: "porch" },
  { value: "commercial", label: "Commercial", roomHint: "commercial" },
  { value: "other", label: "Other area", roomHint: "" },
];

export type QuotePriceItem = {
  id: string;
  name: string;
  unit: string | null;
  unitPrice: number;
  kind?: string | null;
  category?: string | null;
};

export type InstantQuoteTier = {
  key: "good" | "better" | "best";
  name: string;
  recommended: boolean;
  highlights: string[];
  unitPrice: number;
  low: number;
  high: number;
  itemName: string;
};

export type InstantQuote = {
  squareFeet: number;
  space: QuoteSpace;
  system: FloorSystemId;
  blendName: string | null;
  tiers: InstantQuoteTier[];
  low: number;
  high: number;
  note: string;
};

const SYSTEM_HINTS: Record<FloorSystemId, string[]> = {
  flake: ["flake", "broadcast"],
  quartz: ["quartz"],
  metallic: ["metallic"],
  solid: ["solid"],
  stain: ["stain"],
};

const SPACE_HINTS: Record<QuoteSpace, string[]> = {
  garage: ["garage"],
  patio: ["patio"],
  pool_deck: ["pool"],
  porch: ["porch"],
  commercial: ["commercial"],
  other: [],
};

const roundMoney = (value: number) => Math.round(value * 100) / 100;

function isSqFt(unit: string | null | undefined): boolean {
  return /sq\.?\s*ft|sqft|square/i.test(String(unit ?? ""));
}

function haystack(item: QuotePriceItem): string {
  return `${item.name} ${item.category ?? ""}`.toLowerCase();
}

function scoreItem(item: QuotePriceItem, space: QuoteSpace, system: FloorSystemId): number {
  const text = haystack(item);
  let score = 0;
  for (const hint of SYSTEM_HINTS[system]) if (text.includes(hint)) score += 4;
  for (const hint of SPACE_HINTS[space]) if (text.includes(hint)) score += 3;
  if (item.kind === "service" || !item.kind) score += 1;
  return score;
}

/** Pick up to 3 sq-ft coating prices and turn them into Good / Better / Best ranges. */
export function buildInstantQuote(input: {
  squareFeet: number;
  space: QuoteSpace;
  system: FloorSystemId;
  blendName?: string | null;
  items: QuotePriceItem[];
  showTiers?: boolean;
}): InstantQuote {
  const squareFeet = Math.max(0, Math.round((Number(input.squareFeet) || 0) * 10) / 10);
  const ranked = input.items
    .filter((item) => item.kind !== "material" && isSqFt(item.unit) && Number(item.unitPrice) > 0)
    .map((item) => ({ item, score: scoreItem(item, input.space, input.system) }))
    .sort((a, b) => b.score - a.score || a.item.unitPrice - b.item.unitPrice);
  const spaceHint = SPACE_HINTS[input.space];
  const systemHint = SYSTEM_HINTS[input.system];
  const matchesSpace = (item: QuotePriceItem) => !spaceHint.length || spaceHint.some((hint) => haystack(item).includes(hint));
  const matchesSystem = (item: QuotePriceItem) => systemHint.some((hint) => haystack(item).includes(hint));
  // The chosen floor system wins. A cheaper item that only matches the space must not replace it.
  const systemMatched = ranked.filter((row) => matchesSystem(row.item)).map((row) => row.item);
  const systemAndSpace = systemMatched.filter((item) => matchesSpace(item));
  const spaceMatched = spaceHint
    ? ranked.filter((row) => matchesSpace(row.item)).map((row) => row.item)
    : [];
  const matched = ranked.filter((row) => row.score >= 4).map((row) => row.item);
  const pool = (systemAndSpace.length ? systemAndSpace : systemMatched.length ? systemMatched : spaceMatched.length ? spaceMatched : matched.length ? matched : ranked.map((row) => row.item)).slice().sort((a, b) => a.unitPrice - b.unitPrice);
  const unique: QuotePriceItem[] = [];
  for (const item of pool) {
    if (!unique.some((row) => row.id === item.id)) unique.push(item);
    if (unique.length >= 3) break;
  }
  const fallback = unique[0]?.unitPrice || 6.5;
  while (unique.length < 3) {
    const last = unique[unique.length - 1];
    unique.push({
      id: `tier-${unique.length + 1}`,
      name: TIER_PRESETS[unique.length]?.name ?? "Package",
      unit: "sq ft",
      unitPrice: roundMoney((last?.unitPrice || fallback) * (unique.length === 1 ? 1.15 : 1.3)),
    });
  }
  const showTiers = input.showTiers !== false;
  const chosen = showTiers ? unique.slice(0, 3) : [unique[1] ?? unique[0]!];
  const tiers: InstantQuoteTier[] = chosen.map((item, index) => {
    const preset = TIER_PRESETS[showTiers ? index : 1] ?? TIER_PRESETS[0]!;
    const unitPrice = roundMoney(item.unitPrice);
    const base = roundMoney(unitPrice * squareFeet);
    return {
      key: preset.key,
      name: preset.name,
      recommended: preset.recommended,
      highlights: [...preset.highlights],
      unitPrice,
      low: roundMoney(base * 0.95),
      high: roundMoney(base * 1.12),
      itemName: item.name,
    };
  });
  const low = Math.min(...tiers.map((tier) => tier.low));
  const high = Math.max(...tiers.map((tier) => tier.high));
  return {
    squareFeet,
    space: input.space,
    system: input.system,
    blendName: input.blendName ?? null,
    tiers,
    low,
    high,
    note: "These are planning ranges from this company's price book. The estimator confirms the final price after measuring.",
  };
}
