/**
 * Estimator and customer choices on an estimate: Good / Better / Best packages, optional add-ons,
 * flake swatches, and the company's consumer-financing prequalification link.
 */
import {
  DEFAULT_FINANCING,
  DEFAULT_FINANCING_MIN_AMOUNT,
  DEFAULT_FINANCING_PROVIDER,
  DEFAULT_FLAKE_SWATCHES,
  FINANCING_DISCLOSURE,
  TIER_PRESETS,
  companyFinancingReady,
  defaultIncludeFinancing,
  financingCopy,
  monthlyPayment,
  parseFlakeSwatches,
  parseHighlights,
  parseIdList,
  type FlakeSwatch,
} from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { priceOption, ruleFromRow, selectedAddonIds } from "./estimatePricing";
import { featureOn } from "./features";

export type FinancingOffer = {
  /** True when this estimate should show the customer-facing financing callout. */
  enabled: boolean;
  /** True when the company has financing on and a prequalification URL saved. */
  available: boolean;
  includeFinancing: boolean;
  apr: number;
  termMonths: number;
  applyUrl: string | null;
  url: string | null;
  provider: string;
  minAmount: number;
  extraNote: string | null;
  disclosure: string;
  heading: string;
  body: string;
  cta: string;
};

type CompanyFinanceRow = {
  financing_enabled?: number | null;
  financing_apr?: number | null;
  financing_term_months?: number | null;
  financing_apply_url?: string | null;
  financing_url?: string | null;
  financing_provider?: string | null;
  financing_min_amount?: number | null;
  financing_note?: string | null;
  flake_swatches_json?: string | null;
};

function financingUrlFromRow(row: CompanyFinanceRow): string | null {
  return row.financing_url?.trim() || row.financing_apply_url?.trim() || null;
}

export function companyFinancing(db: DB, companyId: string): FinancingOffer {
  const row = one<CompanyFinanceRow>(
    db,
    `SELECT financing_enabled, financing_apr, financing_term_months, financing_apply_url, financing_url, financing_provider, financing_min_amount, financing_note FROM companies WHERE id = ?`,
    companyId,
  ) ?? {};
  const apr = row.financing_apr == null || !Number.isFinite(Number(row.financing_apr)) ? DEFAULT_FINANCING.apr : Number(row.financing_apr);
  const termMonths = row.financing_term_months == null || !Number.isFinite(Number(row.financing_term_months)) ? DEFAULT_FINANCING.termMonths : Math.round(Number(row.financing_term_months));
  const url = financingUrlFromRow(row);
  const enabledFlag = featureOn(db, companyId, "financingCalculator") && (row.financing_enabled == null ? DEFAULT_FINANCING.enabled : Boolean(row.financing_enabled));
  const available = companyFinancingReady({ enabled: enabledFlag, url });
  const minAmount = row.financing_min_amount == null || !Number.isFinite(Number(row.financing_min_amount))
    ? DEFAULT_FINANCING_MIN_AMOUNT
    : Math.max(0, Math.round(Number(row.financing_min_amount) * 100) / 100);
  const copy = financingCopy(row.financing_note);
  return {
    enabled: available,
    available,
    includeFinancing: available,
    apr,
    termMonths: Math.min(Math.max(termMonths, 1), 120),
    applyUrl: url,
    url,
    provider: (row.financing_provider?.trim() || DEFAULT_FINANCING_PROVIDER).slice(0, 40),
    minAmount,
    extraNote: copy.note,
    disclosure: copy.disclaimer,
    heading: copy.heading,
    body: copy.body,
    cta: copy.cta,
  };
}

/** Resolve whether this estimate shows financing. `include_financing` NULL means use the company default. */
export function estimateFinancing(
  db: DB,
  companyId: string,
  includeFinancing: number | null | undefined,
  total: number,
): FinancingOffer {
  const company = companyFinancing(db, companyId);
  if (!company.available) {
    return { ...company, enabled: false, includeFinancing: false };
  }
  const include = includeFinancing == null ? defaultIncludeFinancing(true, total, company.minAmount) : Boolean(includeFinancing);
  return { ...company, enabled: include, includeFinancing: include };
}

export function companyFlakeSwatches(db: DB, companyId: string): FlakeSwatch[] {
  const row = one<{ flake_swatches_json: string | null }>(db, `SELECT flake_swatches_json FROM companies WHERE id = ?`, companyId);
  const parsed = parseFlakeSwatches(row?.flake_swatches_json);
  return parsed.length ? parsed : DEFAULT_FLAKE_SWATCHES.map((item) => ({ ...item }));
}

export function estimateFlakeSwatches(db: DB, companyId: string, estimateJson: string | null | undefined): FlakeSwatch[] {
  const parsed = parseFlakeSwatches(estimateJson);
  return parsed.length ? parsed : companyFlakeSwatches(db, companyId);
}

export function financingMonthly(offer: FinancingOffer, total: number): number | null {
  if (!offer.enabled) return null;
  const monthly = monthlyPayment(total, offer.apr, offer.termMonths);
  return monthly > 0 ? monthly : null;
}

function saveFinancingUrl(db: DB, companyId: string, rawValue: unknown): void {
  const raw = String(rawValue ?? "").trim();
  if (raw && !/^https:\/\//i.test(raw)) throw new ApiError(400, "BAD_FINANCING_URL", "The financing application link must start with https://.");
  if (raw.length > 400) throw new ApiError(400, "BAD_FINANCING_URL", "That financing link is too long.");
  run(db, `UPDATE companies SET financing_url = ?, financing_apply_url = ? WHERE id = ?`, raw || null, raw || null, companyId);
}

export function saveCompanyChoiceSettings(db: DB, companyId: string, input: Record<string, unknown>): void {
  if (input.financingEnabled !== undefined) {
    const on = input.financingEnabled === true || input.financingEnabled === "true" || input.financingEnabled === 1 || input.financingEnabled === "on";
    run(db, `UPDATE companies SET financing_enabled = ? WHERE id = ?`, on ? 1 : 0, companyId);
  }
  if (input.financingApr !== undefined) {
    const apr = Number(input.financingApr);
    if (!Number.isFinite(apr) || apr < 0 || apr > 36) throw new ApiError(400, "BAD_NUMBER", "APR must be between 0 and 36.");
    run(db, `UPDATE companies SET financing_apr = ? WHERE id = ?`, Math.round(apr * 100) / 100, companyId);
  }
  if (input.financingTermMonths !== undefined) {
    const months = Math.round(Number(input.financingTermMonths));
    if (!Number.isFinite(months) || months < 6 || months > 120) throw new ApiError(400, "BAD_NUMBER", "Term must be between 6 and 120 months.");
    run(db, `UPDATE companies SET financing_term_months = ? WHERE id = ?`, months, companyId);
  }
  if (input.financingUrl !== undefined) saveFinancingUrl(db, companyId, input.financingUrl);
  else if (input.financingApplyUrl !== undefined) saveFinancingUrl(db, companyId, input.financingApplyUrl);
  if (input.financingProvider !== undefined) {
    const provider = String(input.financingProvider ?? "").trim().slice(0, 40) || DEFAULT_FINANCING_PROVIDER;
    run(db, `UPDATE companies SET financing_provider = ? WHERE id = ?`, provider, companyId);
  }
  if (input.financingMinAmount !== undefined) {
    const raw = input.financingMinAmount;
    const amount = raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "") ? DEFAULT_FINANCING_MIN_AMOUNT : Number(raw);
    if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000) throw new ApiError(400, "BAD_NUMBER", "The financing minimum must be between 0 and 1,000,000.");
    run(db, `UPDATE companies SET financing_min_amount = ? WHERE id = ?`, Math.round(amount * 100) / 100, companyId);
  }
  if (input.financingNote !== undefined) {
    run(db, `UPDATE companies SET financing_note = ? WHERE id = ?`, String(input.financingNote ?? "").trim().slice(0, 400) || null, companyId);
  }
  if (input.flakeSwatches !== undefined) {
    const swatches = parseFlakeSwatches(input.flakeSwatches);
    if (!swatches.length) throw new ApiError(400, "BAD_SWATCHES", "Add at least one flake color.");
    run(db, `UPDATE companies SET flake_swatches_json = ? WHERE id = ?`, JSON.stringify(swatches), companyId);
  }
}

function copyLines(db: DB, fromOptionId: string, toOptionId: string) {
  const lines = many<{ kind: string; name: string; qty: number; unit_price: number; unit_cost: number; unit: string | null; item_id: string | null; description: string | null; color: string | null; notes: string | null; optional: number | null; optional_default: number | null }>(
    db,
    `SELECT kind, name, qty, unit_price, unit_cost, unit, item_id, description, color, notes, optional, optional_default FROM estimate_lines WHERE option_id = ? ORDER BY position`,
    fromOptionId,
  );
  lines.forEach((line, index) => {
    run(
      db,
      `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost, unit, item_id, description, color, notes, optional, optional_default)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id("line"),
      toOptionId,
      index + 1,
      line.kind,
      line.name,
      line.qty,
      line.unit_price,
      line.unit_cost,
      line.unit,
      line.item_id,
      line.description,
      line.color,
      line.notes,
      line.optional ? 1 : 0,
      line.optional_default ? 1 : 0,
    );
  });
}

/** Turn a single-option estimate into Good / Better / Best without dropping the current lines. */
export function enableTierPackages(db: DB, estimateId: string): void {
  const options = many<{ id: string; position: number; name: string }>(db, `SELECT id, position, name FROM estimate_options WHERE estimate_id = ? ORDER BY position`, estimateId);
  if (!options.length) throw new ApiError(400, "NO_OPTION", "Add an option before turning on packages.");
  const sourceId = options[0]!.id;
  TIER_PRESETS.forEach((preset, index) => {
    const existing = options[index];
    if (existing) {
      run(db, `UPDATE estimate_options SET name = ?, recommended = ?, highlights_json = ? WHERE id = ?`, preset.name, preset.recommended ? 1 : 0, JSON.stringify(preset.highlights), existing.id);
      return;
    }
    const optionId = id("opt");
    run(
      db,
      `INSERT INTO estimate_options (id, estimate_id, position, name, description, recommended, highlights_json) VALUES (?, ?, ?, ?, NULL, ?, ?)`,
      optionId,
      estimateId,
      index + 1,
      preset.name,
      preset.recommended ? 1 : 0,
      JSON.stringify(preset.highlights),
    );
    copyLines(db, sourceId, optionId);
  });
  run(db, `UPDATE estimates SET package_mode = 'tiers', layout = 'stacked', customer_can_approve = 'one' WHERE id = ?`, estimateId);
}

export function updateOptionPresentation(db: DB, estimateId: string, input: Record<string, unknown>): void {
  if (input.recommendedOptionId !== undefined) {
    const optionId = String(input.recommendedOptionId ?? "");
    if (optionId && !one(db, `SELECT id FROM estimate_options WHERE id = ? AND estimate_id = ?`, optionId, estimateId)) throw new ApiError(404, "NOT_FOUND", "Option not found.");
    run(db, `UPDATE estimate_options SET recommended = 0 WHERE estimate_id = ?`, estimateId);
    if (optionId) run(db, `UPDATE estimate_options SET recommended = 1 WHERE id = ?`, optionId);
  }
  if (input.optionHighlights && typeof input.optionHighlights === "object") {
    const body = input.optionHighlights as Record<string, unknown>;
    const optionId = String(body.id ?? "");
    if (!one(db, `SELECT id FROM estimate_options WHERE id = ? AND estimate_id = ?`, optionId, estimateId)) throw new ApiError(404, "NOT_FOUND", "Option not found.");
    run(db, `UPDATE estimate_options SET highlights_json = ? WHERE id = ?`, JSON.stringify(parseHighlights(body.highlights)), optionId);
  }
  if (typeof input.optionDescription === "object" && input.optionDescription) {
    const body = input.optionDescription as Record<string, unknown>;
    const optionId = String(body.id ?? "");
    if (!one(db, `SELECT id FROM estimate_options WHERE id = ? AND estimate_id = ?`, optionId, estimateId)) throw new ApiError(404, "NOT_FOUND", "Option not found.");
    const description = String(body.description ?? "").trim().slice(0, 400) || null;
    run(db, `UPDATE estimate_options SET description = ? WHERE id = ?`, description, optionId);
  }
}

export function resolveApprovalChoices(
  db: DB,
  estimate: { id: string; company_id: string; offer_flake_picker?: number | null; flake_swatches_json?: string | null },
  optionIds: string[],
  input: Record<string, unknown>,
) {
  const allowed = new Set(
    many<{ id: string }>(
      db,
      `SELECT id FROM estimate_lines WHERE optional = 1 AND option_id IN (${optionIds.map(() => "?").join(",")})`,
      ...optionIds,
    ).map((line) => line.id),
  );
  const requested = input.addonIds === undefined ? selectedAddonIds(db, estimate.id) : parseIdList(input.addonIds);
  const addonIds = requested.filter((value) => allowed.has(value));
  if (input.addonIds !== undefined && addonIds.length !== requested.length) throw new ApiError(400, "BAD_ADDON", "One of those add-ons isn't on this estimate.");
  const swatches = estimateFlakeSwatches(db, estimate.company_id, estimate.flake_swatches_json);
  const flakeColor = String(input.flakeColor ?? "").trim().slice(0, 80);
  if (estimate.offer_flake_picker) {
    if (!flakeColor) throw new ApiError(400, "FLAKE_REQUIRED", "Pick a flake color before approving.");
    if (!swatches.some((item) => item.name === flakeColor || item.id === flakeColor)) throw new ApiError(400, "BAD_FLAKE", "Pick one of the flake colors on this estimate.");
  }
  const chosenSwatch = swatches.find((item) => item.name === flakeColor || item.id === flakeColor);
  return { addonIds, flakeColor: chosenSwatch?.name ?? (flakeColor || null) };
}

export function lockApprovalChoices(
  db: DB,
  estimateId: string,
  optionIds: string[],
  choices: { addonIds: string[]; flakeColor: string | null },
  ruleRow: Parameters<typeof ruleFromRow>[0],
): { total: number; deposit: number } {
  const selected = new Set(choices.addonIds);
  const subtotal = optionIds.reduce((sum, optionId) => {
    const lines = many<{ id: string; qty: number; unit_price: number; optional: number | null }>(db, `SELECT id, qty, unit_price, optional FROM estimate_lines WHERE option_id = ?`, optionId);
    return sum + lines.reduce((lineSum, line) => (!line.optional || selected.has(line.id) ? lineSum + Math.round((Number(line.qty) || 0) * (Number(line.unit_price) || 0) * 100) / 100 : lineSum), 0);
  }, 0);
  const priced = priceOption(ruleFromRow(ruleRow), Math.round(subtotal * 100) / 100);
  if (choices.flakeColor) {
    for (const optionId of optionIds) {
      run(
        db,
        `UPDATE estimate_lines SET color = ? WHERE option_id = ? AND (color IS NOT NULL OR lower(name) LIKE '%flake%' OR lower(name) LIKE '%coating%' OR lower(name) LIKE '%broadcast%')`,
        choices.flakeColor,
        optionId,
      );
    }
  }
  run(
    db,
    `UPDATE estimates SET selected_addon_ids = ?, selected_flake_color = ?, approved_total = ?, approved_deposit = ? WHERE id = ?`,
    JSON.stringify(choices.addonIds),
    choices.flakeColor,
    priced.total,
    priced.deposit,
    estimateId,
  );
  return { total: priced.total, deposit: priced.deposit };
}

export function presentOptionHighlights(raw: string | null | undefined): string[] {
  return parseHighlights(raw);
}
