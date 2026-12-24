/**
 * Customer estimate choices: Good / Better / Best packages, optional add-ons, flake swatches,
 * and the monthly financing estimate shown on the public estimate.
 */

export const FINANCING_DISCLOSURE = "All financing is subject to credit approval. Terms may vary.";

export const FINANCING_HEADING = "Monthly Payments Available";
export const FINANCING_BODY =
  "Check your financing options in about 60 seconds with no impact to your credit score, or ask us about our 3-month 0% APR option.";
export const FINANCING_CTA = "Check Financing Options";
export const DEFAULT_FINANCING_PROVIDER = "wisetack";
export const DEFAULT_FINANCING_MIN_AMOUNT = 500;
/** Fortress Floor Coatings of NWFL Wisetack prequalification link. Seeded only when that company has no URL yet. */
export const FORTRESS_WISETACK_PREQUAL_URL = "https://wisetack.us/#/iww35cws7zz9bw2z/prequalify";

export const DEFAULT_FINANCING = {
  enabled: true,
  apr: 9.99,
  termMonths: 60,
} as const;

export function financingCopy(note?: string | null): { heading: string; body: string; cta: string; disclaimer: string; note: string | null } {
  const extra = String(note ?? "").trim();
  return {
    heading: FINANCING_HEADING,
    body: FINANCING_BODY,
    cta: FINANCING_CTA,
    disclaimer: FINANCING_DISCLOSURE,
    note: extra || null,
  };
}

/** Customer-facing financing shows only when the company turned it on and saved a prequalification URL. */
export function companyFinancingReady(input: { enabled?: boolean | null; url?: string | null }): boolean {
  return Boolean(input.enabled) && Boolean(String(input.url ?? "").trim());
}

/** Default the per-estimate toggle on when the company is ready and the total meets the minimum. */
export function defaultIncludeFinancing(ready: boolean, total: number, minAmount: number): boolean {
  if (!ready) return false;
  const min = Number.isFinite(minAmount) ? minAmount : DEFAULT_FINANCING_MIN_AMOUNT;
  return (Number(total) || 0) >= min;
}

export type FlakeSwatch = { id: string; name: string; hex: string };

/** Clean default flake blends contractors can offer. Names match common stock colors; hex is a display swatch only. */
export const DEFAULT_FLAKE_SWATCHES: FlakeSwatch[] = [
  { id: "domino", name: "Domino", hex: "#4a4f55" },
  { id: "nightfall", name: "Nightfall", hex: "#1f2933" },
  { id: "gravel-blend", name: "Gravel Blend", hex: "#8a8175" },
  { id: "shoreline", name: "Shoreline", hex: "#c2b8a3" },
  { id: "cabin-fever", name: "Cabin Fever", hex: "#6b4f3a" },
  { id: "slate", name: "Slate", hex: "#5c6b73" },
  { id: "autumn", name: "Autumn", hex: "#8c4a32" },
  { id: "bluejay", name: "Bluejay", hex: "#3d5a80" },
];

export const TIER_PRESETS = [
  {
    key: "good",
    name: "Good",
    recommended: false,
    highlights: ["Full-broadcast flake floor", "Standard surface prep", "Solid color topcoat"],
  },
  {
    key: "better",
    name: "Better",
    recommended: true,
    highlights: ["Everything in Good", "Crack and pit repair", "Moisture-tolerant primer"],
  },
  {
    key: "best",
    name: "Best",
    recommended: false,
    highlights: ["Everything in Better", "Cove base", "Premium flake blend"],
  },
] as const;

const round2 = (value: number) => Math.round((Number(value) || 0) * 100) / 100;

/** Standard amortizing monthly payment. APR 0 splits the principal evenly across the term. */
export function monthlyPayment(principal: number, aprPercent: number, termMonths: number): number {
  const amount = Math.max(Number(principal) || 0, 0);
  const months = Math.max(Math.round(Number(termMonths) || 0), 0);
  if (amount <= 0 || months <= 0) return 0;
  const apr = Math.max(Number(aprPercent) || 0, 0);
  if (apr === 0) return round2(amount / months);
  const rate = apr / 100 / 12;
  const factor = (1 + rate) ** months;
  return round2((amount * rate * factor) / (factor - 1));
}

export function parseHighlights(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item ?? "").trim()).filter(Boolean).slice(0, 8);
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    return parseHighlights(JSON.parse(value));
  } catch {
    return value.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 8);
  }
}

export function parseFlakeSwatches(value: unknown): FlakeSwatch[] {
  let list: unknown = value;
  if (typeof value === "string") {
    if (!value.trim()) return [];
    try { list = JSON.parse(value); } catch { return []; }
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: FlakeSwatch[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const name = String(row.name ?? "").trim().slice(0, 60);
    if (!name) continue;
    const id = String(row.id ?? name).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || `swatch-${out.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const hex = /^#[0-9a-fA-F]{6}$/.test(String(row.hex ?? "")) ? String(row.hex) : "#8a8175";
    out.push({ id, name, hex });
    if (out.length >= 32) break;
  }
  return out;
}

export function parseIdList(value: unknown): string[] {
  if (Array.isArray(value)) return [...new Set(value.map((item) => String(item ?? "").trim()).filter(Boolean))].slice(0, 50);
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    return parseIdList(JSON.parse(value));
  } catch {
    return value.split(",").map((item) => item.trim()).filter(Boolean).slice(0, 50);
  }
}
