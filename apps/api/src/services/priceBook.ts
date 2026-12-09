import { ARMORCOAT_FLAKE_COLORS, canDispatch } from "@serviceprolink/shared";
import { id, many, one, run, tx, type DB } from "../db";
import { ApiError } from "./errors";
import { effectivePermissions } from "./office";
import type { SessionUser } from "./types";

/**
 * GB-3: per-company price book. Every contractor login reads and edits only its
 * own company's rows. unit_cost is internal: it is returned only to roles with
 * the see_margins permission (owners by default) and never on customer pages.
 */

export const PRICE_BOOK_UNITS = ["sq ft", "linear ft", "each", "hour"] as const;
export const COVERAGE_UNITS = ["sq ft", "linear ft"] as const;
export type PriceBookUnit = (typeof PRICE_BOOK_UNITS)[number];

export const PRICE_BOOK_CATEGORIES = [
  { key: "flake", label: "Flake" },
  { key: "metallic", label: "Metallic" },
  { key: "quartz", label: "Quartz" },
  { key: "polyaspartic_topcoat", label: "Polyaspartic topcoat" },
  { key: "crack_repair", label: "Crack repair" },
  { key: "polyurea_basecoat", label: "Polyurea basecoat" },
  { key: "grind_and_shine", label: "Grind and shine" },
  { key: "moisture_mitigation", label: "Moisture mitigation" },
  { key: "stairs", label: "Stairs" },
  { key: "cove_base", label: "Cove base" },
  { key: "prep", label: "Surface prep" },
  { key: "other", label: "Other" },
] as const;

const CATEGORY_KEYS = new Set<string>(PRICE_BOOK_CATEGORIES.map((item) => item.key));

type ItemRow = {
  id: string;
  company_id: string;
  kind: string;
  category: string;
  name: string;
  description: string | null;
  unit: string;
  unit_price: number;
  unit_cost: number;
  options_json: string;
  position: number;
  archived: number;
  created_at: string;
  updated_at: string;
  unit_size: string | null;
  coverage: number | null;
  coverage_unit: string | null;
  source_url: string | null;
  source_note: string | null;
};

export type SeedItem = {
  kind: "service" | "material";
  category: string;
  name: string;
  description?: string;
  unit: PriceBookUnit;
  unitPrice: number;
  unitCost: number;
  options?: string[];
  unitSize?: string;
  coverage?: number;
  coverageUnit?: "sq ft" | "linear ft";
  sourceUrl?: string;
  sourceNote?: string;
};

/** Starter rows for a company with an empty price book (same prices the old fixed list used). */
export const DEFAULT_PRICE_BOOK: SeedItem[] = [
  { kind: "service", category: "flake", name: "Garage floor coating", unit: "sq ft", unitPrice: 6.5, unitCost: 2.1, options: [...ARMORCOAT_FLAKE_COLORS] },
  { kind: "service", category: "flake", name: "Patio coating", unit: "sq ft", unitPrice: 7, unitCost: 2.4, options: [...ARMORCOAT_FLAKE_COLORS] },
  { kind: "service", category: "flake", name: "Pool deck coating", unit: "sq ft", unitPrice: 8, unitCost: 2.8, options: [...ARMORCOAT_FLAKE_COLORS] },
  { kind: "service", category: "crack_repair", name: "Crack and spall repair", unit: "each", unitPrice: 150, unitCost: 40 },
  { kind: "material", category: "flake", name: "Flake broadcast", unit: "sq ft", unitPrice: 1.25, unitCost: 0.4 },
  { kind: "material", category: "polyaspartic_topcoat", name: "Topcoat", unit: "sq ft", unitPrice: 1.75, unitCost: 0.55 },
];

export function canSeeCosts(db: DB, user: SessionUser): boolean {
  // Owners always; everyone else only when turned on for them (Team page). Off by default for dispatchers.
  return effectivePermissions(db, user).see_margins;
}

export function canManage(db: DB, user: SessionUser): boolean {
  if (!canDispatch(user.role)) return false;
  return effectivePermissions(db, user).manage_price_book;
}

export function seedPriceBook(db: DB, companyId: string, items: SeedItem[], now = new Date().toISOString()): void {
  const counts: Record<string, number> = {};
  for (const item of items) {
    counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    run(
      db,
      `INSERT INTO price_book_items (id, company_id, kind, category, name, description, unit, unit_price, unit_cost, options_json, position, archived, created_at, updated_at, unit_size, coverage, coverage_unit, source_url, source_note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
      id("pbi"),
      companyId,
      item.kind,
      item.category,
      item.name,
      item.description ?? null,
      item.unit,
      item.unitPrice,
      item.unitCost,
      JSON.stringify(item.options ?? []),
      counts[item.kind],
      now,
      now,
      item.unitSize ?? null,
      item.coverage ?? null,
      item.coverage ? item.coverageUnit ?? "sq ft" : null,
      item.sourceUrl ?? null,
      item.sourceNote ?? null,
    );
  }
}

export function ensurePriceBook(db: DB, companyId: string): void {
  const existing = one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM price_book_items WHERE company_id = ?`, companyId);
  if ((existing?.n ?? 0) > 0) return;
  seedPriceBook(db, companyId, DEFAULT_PRICE_BOOK);
}

function present(row: ItemRow, withCost: boolean) {
  let options: string[] = [];
  try {
    const parsed = JSON.parse(row.options_json || "[]");
    if (Array.isArray(parsed)) options = parsed.map(String).filter(Boolean);
  } catch {
    options = [];
  }
  return {
    id: row.id,
    kind: row.kind === "material" ? "material" : row.kind === "labor" ? "labor" : "service",
    category: row.category,
    categoryLabel: PRICE_BOOK_CATEGORIES.find((item) => item.key === row.category)?.label ?? "Other",
    name: row.name,
    description: row.description,
    unit: row.unit,
    unitPrice: Number(row.unit_price) || 0,
    ...(withCost ? { unitCost: Number(row.unit_cost) || 0 } : {}),
    unitSize: row.unit_size,
    coverage: row.coverage && row.coverage > 0 ? Number(row.coverage) : null,
    coverageUnit: row.coverage && row.coverage > 0 ? row.coverage_unit || "sq ft" : null,
    // Cost per sq ft (or per linear ft) is a formula: unit cost / coverage. Cost-only fields never reach roles without see_margins.
    ...(withCost
      ? {
          costPerCoverage: row.coverage && row.coverage > 0 ? Math.round((Number(row.unit_cost) / row.coverage) * 10000) / 10000 : null,
          sourceUrl: row.source_url,
          sourceNote: row.source_note,
        }
      : {}),
    options,
    position: row.position,
    archived: Boolean(row.archived),
  };
}

export function listPriceBook(db: DB, user: SessionUser, includeArchived = false) {
  ensurePriceBook(db, user.companyId);
  const withCost = canSeeCosts(db, user);
  const rows = many<ItemRow>(
    db,
    `SELECT * FROM price_book_items WHERE company_id = ? ${includeArchived ? "" : "AND archived = 0"} ORDER BY kind DESC, position, created_at`,
    user.companyId,
  );
  const items = rows.map((row) => present(row, withCost));
  return {
    items,
    services: items.filter((item) => item.kind === "service" && !item.archived),
    materials: items.filter((item) => item.kind === "material" && !item.archived),
    // HCP labor rates: hourly items (e.g. "Tech labor $95/hr") added to jobs and estimates like any line.
    labor: items.filter((item) => item.kind === "labor" && !item.archived),
    categories: PRICE_BOOK_CATEGORIES,
    units: PRICE_BOOK_UNITS,
    coverageUnits: COVERAGE_UNITS,
    canSeeCosts: withCost,
    canManage: canManage(db, user),
  };
}

function loadItem(db: DB, companyId: string, itemId: string): ItemRow {
  const row = one<ItemRow>(db, `SELECT * FROM price_book_items WHERE id = ? AND company_id = ?`, itemId, companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Price book item not found.");
  return row;
}

function money(value: unknown, field: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new ApiError(400, "BAD_PRICE", `${field} must be zero or more.`);
  if (n > 1_000_000) throw new ApiError(400, "BAD_PRICE", `${field} must be $1,000,000 or less.`);
  return Math.round(n * 10000) / 10000;
}

function cleanText(value: unknown, max: number): string | null {
  const text = String(value ?? "").trim().slice(0, max);
  return text || null;
}

function coverageValue(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new ApiError(400, "BAD_COVERAGE", "Coverage must be zero or more.");
  if (n > 10_000_000) throw new ApiError(400, "BAD_COVERAGE", "Coverage is too large.");
  return n === 0 ? null : Math.round(n * 100) / 100;
}

function coverageUnitOf(value: unknown): string {
  return (COVERAGE_UNITS as readonly string[]).includes(String(value)) ? String(value) : "sq ft";
}

function cleanOptions(value: unknown): string {
  if (value === undefined || value === null) return "[]";
  const list = Array.isArray(value) ? value : String(value).split(",");
  return JSON.stringify([...new Set(list.map((item) => String(item).trim()).filter(Boolean))].slice(0, 40));
}

export function createPriceBookItem(db: DB, user: SessionUser, input: Record<string, unknown>) {
  if (!canManage(db, user)) throw new ApiError(403, "FORBIDDEN", "Your role can't edit the price book.");
  ensurePriceBook(db, user.companyId);
  const name = String(input.name ?? "").trim();
  if (!name) throw new ApiError(400, "NAME_REQUIRED", "Give the item a name.");
  const kind = input.kind === "material" ? "material" : input.kind === "labor" ? "labor" : "service";
  const unit = PRICE_BOOK_UNITS.includes(String(input.unit) as PriceBookUnit) ? String(input.unit) : kind === "labor" && PRICE_BOOK_UNITS.includes("hour" as PriceBookUnit) ? "hour" : "sq ft";
  const category = CATEGORY_KEYS.has(String(input.category)) ? String(input.category) : "other";
  const withCost = canSeeCosts(db, user);
  const last = one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) AS n FROM price_book_items WHERE company_id = ? AND kind = ?`, user.companyId, kind);
  const now = new Date().toISOString();
  const itemId = id("pbi");
  const coverage = coverageValue(input.coverage);
  run(
    db,
    `INSERT INTO price_book_items (id, company_id, kind, category, name, description, unit, unit_price, unit_cost, options_json, position, archived, created_at, updated_at, unit_size, coverage, coverage_unit, source_url, source_note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
    itemId,
    user.companyId,
    kind,
    category,
    name,
    String(input.description ?? "").trim() || null,
    unit,
    money(input.unitPrice ?? 0, "Customer price"),
    withCost ? money(input.unitCost ?? 0, "Unit cost") : 0,
    cleanOptions(input.options),
    (last?.n ?? 0) + 1,
    now,
    now,
    cleanText(input.unitSize, 80),
    coverage,
    coverage ? coverageUnitOf(input.coverageUnit) : null,
    withCost ? cleanText(input.sourceUrl, 300) : null,
    withCost ? cleanText(input.sourceNote, 1000) : null,
  );
  return present(loadItem(db, user.companyId, itemId), withCost);
}

export function updatePriceBookItem(db: DB, user: SessionUser, itemId: string, input: Record<string, unknown>) {
  if (!canManage(db, user)) throw new ApiError(403, "FORBIDDEN", "Your role can't edit the price book.");
  const row = loadItem(db, user.companyId, itemId);
  const withCost = canSeeCosts(db, user);
  const name = input.name === undefined ? row.name : String(input.name).trim();
  if (!name) throw new ApiError(400, "NAME_REQUIRED", "Give the item a name.");
  const unit = input.unit !== undefined && PRICE_BOOK_UNITS.includes(String(input.unit) as PriceBookUnit) ? String(input.unit) : row.unit;
  const category = input.category !== undefined && CATEGORY_KEYS.has(String(input.category)) ? String(input.category) : row.category;
  const kind = input.kind === "material" || input.kind === "service" || input.kind === "labor" ? String(input.kind) : row.kind;
  run(
    db,
    `UPDATE price_book_items SET kind = ?, category = ?, name = ?, description = ?, unit = ?, unit_price = ?, unit_cost = ?, options_json = ?, archived = ?, updated_at = ?,
       unit_size = ?, coverage = ?, coverage_unit = ?, source_url = ?, source_note = ?
     WHERE id = ? AND company_id = ?`,
    kind,
    category,
    name,
    input.description === undefined ? row.description : String(input.description ?? "").trim() || null,
    unit,
    input.unitPrice === undefined ? row.unit_price : money(input.unitPrice, "Customer price"),
    // Roles without see_margins never read or overwrite the internal cost.
    withCost && input.unitCost !== undefined ? money(input.unitCost, "Unit cost") : row.unit_cost,
    input.options === undefined ? row.options_json : cleanOptions(input.options),
    input.archived === undefined ? row.archived : input.archived ? 1 : 0,
    new Date().toISOString(),
    input.unitSize === undefined ? row.unit_size : cleanText(input.unitSize, 80),
    input.coverage === undefined ? row.coverage : coverageValue(input.coverage),
    input.coverage === undefined && input.coverageUnit === undefined ? row.coverage_unit : coverageUnitOf(input.coverageUnit ?? row.coverage_unit),
    // Source and notes are cost-side data: only roles that see costs read or change them.
    withCost && input.sourceUrl !== undefined ? cleanText(input.sourceUrl, 300) : row.source_url,
    withCost && input.sourceNote !== undefined ? cleanText(input.sourceNote, 1000) : row.source_note,
    row.id,
    user.companyId,
  );
  return present(loadItem(db, user.companyId, row.id), withCost);
}

export function reorderPriceBook(db: DB, user: SessionUser, input: Record<string, unknown>) {
  if (!canManage(db, user)) throw new ApiError(403, "FORBIDDEN", "Your role can't edit the price book.");
  const ids = Array.isArray(input.ids) ? input.ids.map(String) : [];
  if (ids.length === 0) throw new ApiError(400, "IDS_REQUIRED", "Send the item ids in the new order.");
  const owned = many<{ id: string }>(db, `SELECT id FROM price_book_items WHERE company_id = ?`, user.companyId).map((row) => row.id);
  const ownedSet = new Set(owned);
  if (ids.some((itemId) => !ownedSet.has(itemId))) throw new ApiError(404, "NOT_FOUND", "One of those items is not in this price book.");
  tx(db, () => {
    ids.forEach((itemId, index) => run(db, `UPDATE price_book_items SET position = ? WHERE id = ? AND company_id = ?`, index + 1, itemId, user.companyId));
  });
  return listPriceBook(db, user, true);
}

/** Internal cost and unit for an estimate line picked from this company's price book. */
export function priceBookLookup(db: DB, companyId: string, itemId: string | null | undefined): { unit: string; unitCost: number } | null {
  if (!itemId) return null;
  const row = one<{ unit: string; unit_cost: number }>(db, `SELECT unit, unit_cost FROM price_book_items WHERE id = ? AND company_id = ?`, itemId, companyId);
  return row ? { unit: row.unit, unitCost: Number(row.unit_cost) || 0 } : null;
}

export function priceBookUnitByName(db: DB, companyId: string, name: string): string | undefined {
  const exact = one<{ unit: string }>(db, `SELECT unit FROM price_book_items WHERE company_id = ? AND name = ? ORDER BY archived LIMIT 1`, companyId, name);
  if (exact) return exact.unit;
  return DEFAULT_PRICE_BOOK.find((item) => item.name === name)?.unit;
}

function csvCell(value: string | number, text = true): string {
  let out = String(value ?? "");
  // Spreadsheet formula guard for text cells.
  if (text && /^[=+\-@\t\r]/.test(out)) out = `'${out}`;
  return /[",\n\r]/.test(out) ? `"${out.replace(/"/g, '""')}"` : out;
}

/**
 * CSV of this company's active price book. The cost column is included only for roles with see_margins.
 * The columns match what Import reads, so an export can be edited and imported back.
 */
export function exportPriceBookCsv(db: DB, user: SessionUser): string {
  if (!canManage(db, user)) throw new ApiError(403, "FORBIDDEN", "Your role can't export the price book.");
  ensurePriceBook(db, user.companyId);
  const withCost = canSeeCosts(db, user);
  const rows = many<ItemRow>(db, `SELECT * FROM price_book_items WHERE company_id = ? AND archived = 0 ORDER BY kind DESC, position, created_at`, user.companyId);
  const header = ["item", "description", "unit", "price", ...(withCost ? ["cost"] : []), "category", "type", "color", "unit size", "coverage", "coverage unit", ...(withCost ? ["cost per coverage unit", "source", "notes"] : [])];
  const lines = [header.join(",")];
  for (const row of rows) {
    const options = (() => {
      try {
        const parsed = JSON.parse(row.options_json || "[]");
        return Array.isArray(parsed) ? parsed.map(String).filter(Boolean).join("; ") : "";
      } catch {
        return "";
      }
    })();
    lines.push(
      [
        csvCell(row.name),
        csvCell(row.description ?? ""),
        csvCell(row.unit),
        csvCell(Number(row.unit_price) || 0, false),
        ...(withCost ? [csvCell(Number(row.unit_cost) || 0, false)] : []),
        csvCell(PRICE_BOOK_CATEGORIES.find((item) => item.key === row.category)?.label ?? "Other"),
        csvCell(row.kind === "material" ? "material" : "service"),
        csvCell(options),
        csvCell(row.unit_size ?? ""),
        csvCell(row.coverage && row.coverage > 0 ? row.coverage : "", false),
        csvCell(row.coverage && row.coverage > 0 ? row.coverage_unit || "sq ft" : ""),
        ...(withCost
          ? [
              csvCell(row.coverage && row.coverage > 0 ? Math.round((Number(row.unit_cost) / row.coverage) * 10000) / 10000 : "", false),
              csvCell(row.source_url ?? ""),
              csvCell(row.source_note ?? ""),
            ]
          : []),
      ].join(","),
    );
  }
  return lines.join("\n") + "\n";
}

/** Archive or restore several of this company's items at once. */
export function bulkPriceBook(db: DB, user: SessionUser, input: Record<string, unknown>) {
  if (!canManage(db, user)) throw new ApiError(403, "FORBIDDEN", "Your role can't edit the price book.");
  const ids = Array.isArray(input.ids) ? [...new Set(input.ids.map(String))] : [];
  if (ids.length === 0) throw new ApiError(400, "IDS_REQUIRED", "Pick at least one item.");
  if (ids.length > 500) throw new ApiError(400, "TOO_MANY", "Pick up to 500 items at a time.");
  const action = input.action === "archive" ? 1 : input.action === "restore" ? 0 : null;
  if (action === null) throw new ApiError(400, "BAD_ACTION", "Action must be archive or restore.");
  const owned = new Set(many<{ id: string }>(db, `SELECT id FROM price_book_items WHERE company_id = ?`, user.companyId).map((row) => row.id));
  if (ids.some((itemId) => !owned.has(itemId))) throw new ApiError(404, "NOT_FOUND", "One of those items is not in this price book.");
  const now = new Date().toISOString();
  tx(db, () => {
    for (const itemId of ids) run(db, `UPDATE price_book_items SET archived = ?, updated_at = ? WHERE id = ? AND company_id = ?`, action, now, itemId, user.companyId);
  });
  return { changed: ids.length, book: listPriceBook(db, user, true) };
}
