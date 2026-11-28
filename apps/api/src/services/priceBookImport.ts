import { inflateRawSync } from "node:zlib";
import { id, one, run, tx, type DB } from "../db";
import { ApiError } from "./errors";
import { canManage, canSeeCosts, COVERAGE_UNITS, listPriceBook, PRICE_BOOK_CATEGORIES, PRICE_BOOK_UNITS, type PriceBookUnit } from "./priceBook";
import type { SessionUser } from "./types";

export const SAMPLE_PRICE_BOOK_CSV = [
  "item,description,unit,price,color,category,type,cost",
  "Sample garage flake,Made-up full-broadcast flake coat,sq ft,6.50,Domino,Flake,service,2.10",
  "Sample patio coat,Made-up patio resurface,sq ft,7.25,Tan,Flake,service,2.40",
  "Sample crack repair,Made-up crack and spall fill,each,150,,Crack repair,service,40",
  "Sample flake broadcast,Made-up flake material,sq ft,1.25,,Flake,material,0.40",
].join("\n");

type ImportedRow = {
  name: string;
  description?: string;
  unit?: string;
  price?: number;
  color?: string;
  category?: string;
  kind?: "service" | "material";
  cost?: number;
  unitSize?: string;
  coverage?: number | null;
  coverageUnit?: string;
  sourceUrl?: string;
  sourceNote?: string;
};

export const MAX_IMPORT_ROWS = 2000;

function cell(value: string): string {
  return value.trim().replace(/^"|"$/g, "").replace(/""/g, "\"");
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let current = "";
  let quoted = false;
  const source = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === "\"" && source[i + 1] === "\"") {
        current += "\"";
        i += 1;
      } else if (char === "\"") quoted = false;
      else current += char;
      continue;
    }
    if (char === "\"") quoted = true;
    else if (char === ",") {
      row.push(current);
      current = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i += 1;
      row.push(current);
      if (row.some((item) => item.trim())) rows.push(row);
      row = [];
      current = "";
    } else current += char;
  }
  row.push(current);
  if (row.some((item) => item.trim())) rows.push(row);
  return rows;
}

function headerIndex(headers: string[], names: string[]): number {
  return headers.findIndex((header) => names.includes(header));
}

function colorOptions(color: string | undefined): string {
  return JSON.stringify([...new Set((color ?? "").split(";").map((part) => part.trim()).filter(Boolean))].slice(0, 40));
}

function money(text: string, label: string, name: string): number {
  const n = Number(text.replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n) || n < 0) throw new ApiError(400, "BAD_PRICE", `${label} for ${name} isn't a number.`);
  if (n > 1_000_000) throw new ApiError(400, "BAD_PRICE", `${label} for ${name} must be $1,000,000 or less.`);
  return Math.round(n * 10000) / 10000;
}

function categoryKey(text: string): string | undefined {
  const t = text.trim().toLowerCase();
  if (!t) return undefined;
  const hit = PRICE_BOOK_CATEGORIES.find((item) => item.key === t || item.label.toLowerCase() === t);
  return hit?.key ?? "other";
}

export function rowsFromTable(table: string[][]): ImportedRow[] {
  if (table.length < 2) throw new ApiError(400, "EMPTY_FILE", "The file needs a header row and at least one item.");
  const headers = table[0].map((header) => header.trim().toLowerCase());
  const nameAt = headerIndex(headers, ["item", "name", "item name"]);
  const descriptionAt = headerIndex(headers, ["description", "desc"]);
  const unitAt = headerIndex(headers, ["unit", "units"]);
  const priceAt = headerIndex(headers, ["price", "unit price", "unitprice", "customer price"]);
  const colorAt = headerIndex(headers, ["color", "colour", "options"]);
  const categoryAt = headerIndex(headers, ["category"]);
  const kindAt = headerIndex(headers, ["type", "kind"]);
  const costAt = headerIndex(headers, ["cost", "unit cost", "unitcost", "internal cost"]);
  const unitSizeAt = headerIndex(headers, ["unit size", "size", "package"]);
  const coverageAt = headerIndex(headers, ["coverage", "coverage per unit"]);
  const coverageUnitAt = headerIndex(headers, ["coverage unit"]);
  const sourceAt = headerIndex(headers, ["source", "source url"]);
  const notesAt = headerIndex(headers, ["notes", "source note"]);
  if (nameAt < 0 || (priceAt < 0 && costAt < 0)) {
    throw new ApiError(400, "BAD_COLUMNS", "The file needs an item column and a price or cost column. Description, unit, color, category, type, and cost are optional.");
  }
  const items: ImportedRow[] = [];
  for (const raw of table.slice(1)) {
    const name = cell(raw[nameAt] ?? "");
    if (!name) continue;
    const row: ImportedRow = { name: name.slice(0, 120) };
    if (descriptionAt >= 0) row.description = cell(raw[descriptionAt] ?? "").slice(0, 400);
    if (unitAt >= 0) {
      const unitText = cell(raw[unitAt] ?? "").toLowerCase();
      row.unit = (PRICE_BOOK_UNITS as readonly string[]).includes(unitText) ? unitText : unitText === "sqft" || unitText === "sf" ? "sq ft" : unitText === "lf" ? "linear ft" : "each";
    }
    if (priceAt >= 0) row.price = money(cell(raw[priceAt] ?? ""), "Price", name);
    if (costAt >= 0 && cell(raw[costAt] ?? "") !== "") row.cost = money(cell(raw[costAt] ?? ""), "Cost", name);
    if (colorAt >= 0) row.color = cell(raw[colorAt] ?? "").slice(0, 40);
    if (categoryAt >= 0) row.category = categoryKey(cell(raw[categoryAt] ?? ""));
    if (unitSizeAt >= 0) row.unitSize = cell(raw[unitSizeAt] ?? "").slice(0, 80);
    if (coverageAt >= 0) {
      const text = cell(raw[coverageAt] ?? "");
      row.coverage = text === "" ? null : money(text, "Coverage", name);
    }
    if (coverageUnitAt >= 0) {
      const u = cell(raw[coverageUnitAt] ?? "").toLowerCase();
      row.coverageUnit = u.startsWith("lin") || u === "lf" ? "linear ft" : "sq ft";
    }
    if (sourceAt >= 0) row.sourceUrl = cell(raw[sourceAt] ?? "").slice(0, 300);
    if (notesAt >= 0) row.sourceNote = cell(raw[notesAt] ?? "").slice(0, 1000);
    if (kindAt >= 0) {
      const k = cell(raw[kindAt] ?? "").toLowerCase();
      if (k) row.kind = k.startsWith("mat") ? "material" : "service";
    }
    items.push(row);
  }
  if (!items.length) throw new ApiError(400, "EMPTY_FILE", "No items were found under the header row.");
  if (items.length > MAX_IMPORT_ROWS) throw new ApiError(400, "TOO_MANY", `Import up to ${MAX_IMPORT_ROWS} items at a time.`);
  return items;
}

function zipEntries(buffer: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) break;
    const method = buffer.readUInt16LE(offset + 8);
    const compressed = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buffer.subarray(nameStart, nameStart + nameLength).toString("utf8");
    const dataStart = nameStart + nameLength + extraLength;
    const data = buffer.subarray(dataStart, dataStart + compressed);
    if (method === 0) files.set(name, Buffer.from(data));
    else if (method === 8) files.set(name, inflateRawSync(data));
    else throw new ApiError(400, "BAD_FILE", "That spreadsheet uses a compression this app can't read. Save it as CSV.");
    offset = dataStart + compressed;
  }
  return files;
}

function xmlText(value: string): string {
  return value
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
}

export function parseXlsx(buffer: Buffer): string[][] {
  let files: Map<string, Buffer>;
  try {
    files = zipEntries(buffer);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "BAD_FILE", "That spreadsheet couldn't be read. Save it as CSV.");
  }
  const shared = files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "";
  const strings = [...shared.matchAll(/<si[\s\S]*?<\/si>/g)].map((match) => xmlText(match[0].replace(/<rPh[\s\S]*?<\/rPh>/g, "")));
  const sheet = files.get("xl/worksheets/sheet1.xml")?.toString("utf8");
  if (!sheet) throw new ApiError(400, "BAD_FILE", "The spreadsheet has no first sheet. Save it as CSV.");
  const rows: string[][] = [];
  for (const rowMatch of sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const cell of rowMatch[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
      const ref = /r="([A-Z]+)\d+"/.exec(cell[1])?.[1] ?? "";
      const index = ref.split("").reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0) - 1;
      while (cells.length < index) cells.push("");
      const inline = /<is[\s\S]*?<\/is>/.exec(cell[2]);
      const value = /<v>([\s\S]*?)<\/v>/.exec(cell[2])?.[1] ?? "";
      const text = inline ? xmlText(inline[0]) : /t="s"/.test(cell[1]) ? strings[Number(value)] ?? "" : value;
      cells[index] = text;
    }
    rows.push(cells);
  }
  return rows;
}

export function importPriceBook(db: DB, user: SessionUser, input: { csv?: string; filename?: string; dataBase64?: string; dryRun?: boolean }) {
  if (!canManage(db, user)) throw new ApiError(403, "FORBIDDEN", "Only the office can import the price book.");
  const filename = String(input.filename ?? "").toLowerCase();
  let table: string[][];
  if (filename.endsWith(".xlsx") && input.dataBase64) {
    table = parseXlsx(Buffer.from(input.dataBase64, "base64"));
  } else if (input.csv?.trim()) {
    table = parseCsv(input.csv);
  } else throw new ApiError(400, "EMPTY_FILE", "Upload a CSV or XLSX price book.");
  const items = rowsFromTable(table);
  const seesCosts = canSeeCosts(db, user);
  const dryRun = Boolean(input.dryRun);
  const now = new Date().toISOString();
  let created = 0;
  let updated = 0;
  let costsUpdated = 0;
  let costIgnored = false;
  tx(db, () => {
    for (const item of items) {
      // Rows with the same name in the same file collapse onto one item (later rows win), like a re-import.
      const existing = item.kind
        ? one<{ id: string }>(db, `SELECT id FROM price_book_items WHERE company_id = ? AND lower(name) = lower(?) AND kind = ? AND archived = 0`, user.companyId, item.name, item.kind)
        : one<{ id: string }>(db, `SELECT id FROM price_book_items WHERE company_id = ? AND lower(name) = lower(?) AND archived = 0`, user.companyId, item.name);
      const hasCost = item.cost !== undefined;
      if (hasCost && !seesCosts) costIgnored = true;
      const writeCost = hasCost && seesCosts;
      if (existing) {
        updated += 1;
        if (writeCost) costsUpdated += 1;
        if (dryRun) continue;
        const sets: string[] = [];
        const values: (string | number | null)[] = [];
        if (item.description !== undefined) { sets.push("description = ?"); values.push(item.description || null); }
        if (item.unit !== undefined) { sets.push("unit = ?"); values.push(item.unit); }
        if (item.price !== undefined) { sets.push("unit_price = ?"); values.push(item.price); }
        if (item.color !== undefined) { sets.push("options_json = ?"); values.push(colorOptions(item.color)); }
        if (item.category !== undefined) { sets.push("category = ?"); values.push(item.category); }
        if (writeCost) { sets.push("unit_cost = ?"); values.push(item.cost as number); }
        if (item.unitSize !== undefined) { sets.push("unit_size = ?"); values.push(item.unitSize || null); }
        if (item.coverage !== undefined) { sets.push("coverage = ?"); values.push(item.coverage && item.coverage > 0 ? item.coverage : null); }
        if (item.coverageUnit !== undefined) { sets.push("coverage_unit = ?"); values.push((COVERAGE_UNITS as readonly string[]).includes(item.coverageUnit) ? item.coverageUnit : "sq ft"); }
        if (seesCosts && item.sourceUrl !== undefined) { sets.push("source_url = ?"); values.push(item.sourceUrl || null); }
        if (seesCosts && item.sourceNote !== undefined) { sets.push("source_note = ?"); values.push(item.sourceNote || null); }
        sets.push("updated_at = ?");
        values.push(now);
        run(db, `UPDATE price_book_items SET ${sets.join(", ")} WHERE id = ? AND company_id = ?`, ...values, existing.id, user.companyId);
      } else {
        created += 1;
        if (writeCost) costsUpdated += 1;
        if (dryRun) continue;
        const kind = item.kind ?? "service";
        const last = one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) AS n FROM price_book_items WHERE company_id = ? AND kind = ?`, user.companyId, kind);
        run(
          db,
          `INSERT INTO price_book_items (id, company_id, kind, category, name, description, unit, unit_price, unit_cost, options_json, position, archived, created_at, updated_at, unit_size, coverage, coverage_unit, source_url, source_note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
          id("pbi"),
          user.companyId,
          kind,
          item.category ?? "other",
          item.name,
          item.description || null,
          (item.unit ?? "each") as PriceBookUnit,
          item.price ?? 0,
          writeCost ? (item.cost as number) : 0,
          colorOptions(item.color),
          (last?.n ?? 0) + 1,
          now,
          now,
          item.unitSize || null,
          item.coverage && item.coverage > 0 ? item.coverage : null,
          item.coverage && item.coverage > 0 ? ((COVERAGE_UNITS as readonly string[]).includes(item.coverageUnit ?? "") ? (item.coverageUnit as string) : "sq ft") : null,
          seesCosts ? item.sourceUrl || null : null,
          seesCosts ? item.sourceNote || null : null,
        );
      }
    }
  });
  return { imported: items.length, created, updated, costsUpdated, costIgnored, dryRun, book: listPriceBook(db, user, false), canSeeCosts: seesCosts };
}
