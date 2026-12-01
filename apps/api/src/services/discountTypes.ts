/**
 * Company discount types (Settings > Company) and the discount applied to one estimate.
 *
 * Each company keeps a list of types (name, percent or flat dollar, optional cap, on/off). The office picks one
 * (or types a custom label) on an estimate. The chosen label, kind and value are stored on the estimate, so a later
 * Settings change never rewrites an estimate a customer already has. One discount line per estimate.
 */
import { id, many, one, run, tx, type DB } from "../db";
import { ApiError } from "./errors";

export const DEFAULT_DISCOUNT_LABEL = "Military / First responder discount";
export const FORTRESS_DISCOUNT_TYPE_NAME = "Military / First responder";
export const MAX_DISCOUNT_TYPES = 20;
export const MAX_MONEY = 1_000_000;

export type DiscountKind = "percent" | "amount";

export type DiscountType = {
  id: string;
  name: string;
  kind: DiscountKind;
  value: number;
  cap: number | null;
  enabled: boolean;
  position: number;
};

export type LegacyDiscount = {
  enabled: boolean;
  label: string;
  percent: number | null;
  cap: number | null;
};

export type AppliedDiscount = {
  name: string | null;
  percent: number | null;
  cap: number | null;
  amount: number;
};

const money = (value: unknown, field: string, max: number, allowEmpty: boolean): number | null => {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) {
    if (allowEmpty) return null;
    throw new ApiError(400, "BAD_NUMBER", `${field} is required.`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > max) {
    throw new ApiError(400, "BAD_NUMBER", `${field} must be between 0 and ${max.toLocaleString("en-US")}.`);
  }
  return Math.round(n * 100) / 100;
};

export function parseKind(value: unknown): DiscountKind {
  const kind = String(value ?? "percent").trim().toLowerCase();
  if (kind === "percent" || kind === "%") return "percent";
  if (kind === "amount" || kind === "flat" || kind === "dollar" || kind === "$") return "amount";
  throw new ApiError(400, "BAD_DISCOUNT", "Discount type must be a percent or a dollar amount.");
}

export function parseDiscountTypeInput(input: Record<string, unknown>, index?: number): Omit<DiscountType, "id" | "position"> {
  const where = index === undefined ? "Discount" : `Discount type ${index + 1}`;
  const name = String(input.name ?? input.label ?? "").trim().slice(0, 80);
  if (!name) throw new ApiError(400, "BAD_DISCOUNT", `${where} needs a name.`);
  const kind = parseKind(input.kind);
  const value = money(input.value ?? (kind === "percent" ? input.percent : input.amount), `${where} value`, kind === "percent" ? 100 : MAX_MONEY, false) ?? 0;
  const cap = kind === "percent" ? money(input.cap, `${where} maximum`, MAX_MONEY, true) : null;
  const enabled = input.enabled === undefined ? true : Boolean(input.enabled);
  return { name, kind, value, cap, enabled };
}

/** Fields stored on one estimate. Percent at most 100; amounts are never negative. */
export function parseAppliedDiscount(input: Record<string, unknown> | null): AppliedDiscount | null {
  if (input === null) return null;
  const name = String(input.label ?? input.name ?? "").trim().slice(0, 80) || "Discount";
  const kind = parseKind(input.kind ?? (input.percent !== undefined && input.percent !== null && input.percent !== "" ? "percent" : "amount"));
  if (kind === "percent") {
    const percent = money(input.value ?? input.percent, "Discount percent", 100, false) ?? 0;
    const cap = money(input.cap, "Discount maximum", MAX_MONEY, true);
    return { name, percent, cap, amount: 0 };
  }
  const amount = money(input.value ?? input.amount, "Discount", MAX_MONEY, false) ?? 0;
  return { name, percent: null, cap: null, amount };
}

export function presentDiscountType(row: {
  id: string;
  name: string;
  kind: string;
  value: number;
  cap: number | null;
  enabled: number;
  position: number;
}): DiscountType {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind === "amount" ? "amount" : "percent",
    value: Number(row.value) || 0,
    cap: row.cap === null || row.cap === undefined ? null : Number(row.cap),
    enabled: Boolean(row.enabled),
    position: Number(row.position) || 1,
  };
}

export function listDiscountTypes(db: DB, companyId: string): DiscountType[] {
  migrateLegacyDiscountSettings(db, companyId);
  return many<{ id: string; name: string; kind: string; value: number; cap: number | null; enabled: number; position: number }>(
    db,
    `SELECT id, name, kind, value, cap, enabled, position FROM company_discount_types WHERE company_id = ? ORDER BY position, name`,
    companyId,
  ).map(presentDiscountType);
}

export function presentLegacyDiscount(types: DiscountType[], fallback?: { enabled?: number | null; label?: string | null; percent?: number | null; cap?: number | null }): LegacyDiscount {
  const type = types.find((item) => item.enabled) ?? types[0];
  if (type) {
    return {
      enabled: type.enabled,
      label: type.name,
      percent: type.kind === "percent" ? type.value : null,
      cap: type.cap,
    };
  }
  return {
    enabled: Boolean(fallback?.enabled),
    label: fallback?.label || DEFAULT_DISCOUNT_LABEL,
    percent: fallback?.percent ?? null,
    cap: fallback?.cap ?? null,
  };
}

function syncLegacyColumns(db: DB, companyId: string, types: DiscountType[]): void {
  const legacy = presentLegacyDiscount(types);
  run(
    db,
    `UPDATE companies SET estimate_discount_enabled = ?, estimate_discount_label = ?, estimate_discount_percent = ?, estimate_discount_cap = ? WHERE id = ?`,
    legacy.enabled && types.length ? 1 : 0,
    types.length ? legacy.label : null,
    types.length ? legacy.percent : null,
    types.length ? legacy.cap : null,
    companyId,
  );
}

export function replaceDiscountTypes(db: DB, companyId: string, input: unknown): DiscountType[] {
  if (!Array.isArray(input)) throw new ApiError(400, "BAD_DISCOUNT", "Discount types must be a list.");
  if (input.length > MAX_DISCOUNT_TYPES) throw new ApiError(400, "BAD_DISCOUNT", `A company can have up to ${MAX_DISCOUNT_TYPES} discount types.`);
  const parsed = input.map((item, index) => {
    if (!item || typeof item !== "object") throw new ApiError(400, "BAD_DISCOUNT", `Discount type ${index + 1} is not valid.`);
    const row = item as Record<string, unknown>;
    // Keep the client's id only when no other company owns it (a foreign id would hit the primary key after
    // this company's rows were already deleted, wiping its list and returning a 500).
    const keepId =
      typeof row.id === "string" &&
      /^[a-z0-9_]{4,40}$/i.test(row.id) &&
      !one(db, `SELECT 1 FROM company_discount_types WHERE id = ? AND company_id != ?`, row.id, companyId);
    return { id: keepId ? String(row.id) : id("cdt"), ...parseDiscountTypeInput(row, index) };
  });
  const seen = new Set<string>();
  for (const type of parsed) {
    // An id is only kept when it is already one of this company's types (never another company's id).
    const owned = one<{ company_id: string }>(db, `SELECT company_id FROM company_discount_types WHERE id = ?`, type.id);
    if (seen.has(type.id) || (owned && owned.company_id !== companyId)) type.id = id("cdt");
    seen.add(type.id);
  }
  tx(db, () => {
    run(db, `DELETE FROM company_discount_types WHERE company_id = ?`, companyId);
    parsed.forEach((type, index) => {
      run(
        db,
        `INSERT INTO company_discount_types (id, company_id, name, kind, value, cap, enabled, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        type.id,
        companyId,
        type.name,
        type.kind,
        type.value,
        type.cap,
        type.enabled ? 1 : 0,
        index + 1,
      );
    });
  });
  const types = listDiscountTypes(db, companyId);
  syncLegacyColumns(db, companyId, types);
  return types;
}

/** Keep the older single-discount Settings payload working by writing the first type (or creating one). */
export function upsertLegacyDiscount(db: DB, companyId: string, patch: Record<string, unknown>): DiscountType[] {
  const types = listDiscountTypes(db, companyId);
  const first = types[0];
  const enabled = patch.enabled === undefined ? (first ? first.enabled : true) : Boolean(patch.enabled);
  const name =
    patch.label === undefined ? (first?.name || DEFAULT_DISCOUNT_LABEL) : String(patch.label ?? "").trim().slice(0, 80) || DEFAULT_DISCOUNT_LABEL;
  const kind: DiscountKind = first?.kind === "amount" && patch.percent === undefined && patch.amount === undefined ? "amount" : parseKind(patch.kind ?? "percent");
  const value =
    kind === "percent"
      ? money(patch.percent !== undefined ? patch.percent : (first?.kind === "percent" ? first.value : null), "Discount percent", 100, true)
      : money(patch.amount !== undefined ? patch.amount : (first?.kind === "amount" ? first.value : null), "Discount", MAX_MONEY, true);
  const cap = kind === "percent" ? money(patch.cap !== undefined ? patch.cap : first?.cap, "Discount maximum", MAX_MONEY, true) : null;
  const next: DiscountType[] = [
    {
      id: first?.id ?? id("cdt"),
      name,
      kind,
      value: value ?? 0,
      cap,
      enabled,
      position: 1,
    },
    // "Turn off the discount" in the old payload means the company isn't offering it; leave any extra types in place but off.
    ...types.slice(1).map((type, index) => ({ ...type, enabled: patch.enabled === false ? false : type.enabled, position: index + 2 })),
  ];
  return replaceDiscountTypes(db, companyId, next);
}

export function typeToApply(types: DiscountType[], typeId?: string | null): DiscountType {
  if (typeId) {
    const match = types.find((type) => type.id === typeId);
    if (!match) throw new ApiError(400, "DISCOUNT_OFF", "That discount type isn't in Settings.");
    if (!match.enabled) throw new ApiError(400, "DISCOUNT_OFF", "That discount type is turned off in Settings.");
    if (!(match.value > 0) && match.kind === "percent" && (match.cap === null || match.cap <= 0)) {
      throw new ApiError(400, "DISCOUNT_OFF", "Set the discount value in Settings first.");
    }
    return match;
  }
  const enabled = types.find((type) => type.enabled && (type.value > 0 || (type.kind === "percent" && type.cap !== null && type.cap > 0)));
  if (!enabled) throw new ApiError(400, "DISCOUNT_OFF", "Turn on a discount type and set its value in Settings first.");
  return enabled;
}

export function appliedFromType(type: DiscountType): AppliedDiscount {
  if (type.kind === "percent") return { name: type.name, percent: type.value, cap: type.cap, amount: 0 };
  return { name: type.name, percent: null, cap: null, amount: type.value };
}

/**
 * Copy a company's pre-list Settings (the single military / first responder discount) into company_discount_types
 * when the company has no types yet, so nothing is lost on upgrade.
 */
export function migrateLegacyDiscountSettings(db: DB, companyId?: string): void {
  const clause = companyId ? `AND c.id = ?` : "";
  const params = companyId ? [companyId] : [];
  const rows = many<{
    id: string;
    estimate_discount_enabled: number | null;
    estimate_discount_label: string | null;
    estimate_discount_percent: number | null;
    estimate_discount_cap: number | null;
  }>(
    db,
    `SELECT c.id, c.estimate_discount_enabled, c.estimate_discount_label, c.estimate_discount_percent, c.estimate_discount_cap
       FROM companies c
      WHERE (c.estimate_discount_enabled = 1 OR c.estimate_discount_label IS NOT NULL OR c.estimate_discount_percent IS NOT NULL OR c.estimate_discount_cap IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM company_discount_types t WHERE t.company_id = c.id)
        ${clause}`,
    ...params,
  );
  for (const row of rows) {
    run(
      db,
      `INSERT INTO company_discount_types (id, company_id, name, kind, value, cap, enabled, position) VALUES (?, ?, ?, 'percent', ?, ?, ?, 1)`,
      id("cdt"),
      row.id,
      (row.estimate_discount_label || "").trim().slice(0, 80) || DEFAULT_DISCOUNT_LABEL,
      row.estimate_discount_percent ?? 0,
      row.estimate_discount_cap ?? null,
      row.estimate_discount_enabled ? 1 : 0,
    );
  }
}

/** Demo Fortress seed: one type, "Military / First responder", 10%, cap $500. */
export function seedFortressDiscountTypes(db: DB, companyId: string, defaults: { name: string; percent: number; cap: number }): void {
  migrateLegacyDiscountSettings(db, companyId);
  const types = many<{ id: string; name: string }>(db, `SELECT id, name FROM company_discount_types WHERE company_id = ? ORDER BY position`, companyId);
  const official = types.find((type) => type.id === "dtype_demo_military" || type.name === defaults.name);
  const military = official ?? types.find((type) => /military/i.test(type.name));
  if (military) {
    run(
      db,
      `UPDATE company_discount_types SET name = ?, kind = 'percent', value = ?, cap = ?, enabled = 1, position = 1 WHERE id = ?`,
      defaults.name,
      defaults.percent,
      defaults.cap,
      military.id,
    );
    syncLegacyColumns(db, companyId, listDiscountTypes(db, companyId));
    return;
  }
  if (types.length === 0) {
    run(
      db,
      `INSERT INTO company_discount_types (id, company_id, name, kind, value, cap, enabled, position) VALUES ('dtype_demo_military', ?, ?, 'percent', ?, ?, 1, 1)`,
      companyId,
      defaults.name,
      defaults.percent,
      defaults.cap,
    );
    syncLegacyColumns(db, companyId, listDiscountTypes(db, companyId));
  }
}

export function writeAppliedDiscount(db: DB, estimateId: string, discount: AppliedDiscount | null): void {
  if (!discount) {
    run(db, `UPDATE estimates SET discount_name = NULL, discount_percent = NULL, discount_cap = NULL, discount_amount = 0 WHERE id = ?`, estimateId);
    return;
  }
  run(
    db,
    `UPDATE estimates SET discount_name = ?, discount_percent = ?, discount_cap = ?, discount_amount = ? WHERE id = ?`,
    discount.name,
    discount.percent,
    discount.cap,
    discount.amount,
    estimateId,
  );
}

/** Largest option subtotal, using incoming lines for the option being saved when present. */
export function maxOptionSubtotal(db: DB, estimateId: string, input?: { optionId?: unknown; lines?: unknown }): number {
  const options = many<{ id: string }>(db, `SELECT id FROM estimate_options WHERE estimate_id = ?`, estimateId);
  let max = 0;
  for (const option of options) {
    let subtotal = 0;
    if (Array.isArray(input?.lines) && String(input?.optionId ?? "") === option.id) {
      subtotal = (input!.lines as { qty?: unknown; unitPrice?: unknown }[]).reduce((sum, line) => {
        const qty = Number(line.qty) || 0;
        const price = Number(line.unitPrice) || 0;
        return sum + Math.round(qty * price * 100) / 100;
      }, 0);
    } else {
      const lines = many<{ qty: number; unit_price: number }>(db, `SELECT qty, unit_price FROM estimate_lines WHERE option_id = ?`, option.id);
      subtotal = lines.reduce((sum, line) => sum + Math.round((Number(line.qty) || 0) * (Number(line.unit_price) || 0) * 100) / 100, 0);
    }
    if (subtotal > max) max = subtotal;
  }
  return Math.round(max * 100) / 100;
}

export function assertDiscountWithinSubtotal(amount: number, subtotal: number): void {
  if (subtotal > 0 && amount > subtotal) {
    throw new ApiError(400, "BAD_NUMBER", "The discount can't be more than the subtotal.");
  }
}
