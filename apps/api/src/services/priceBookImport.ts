import { inflateRawSync } from "node:zlib";
import { id, one, run, tx, type DB } from "../db";
import { ApiError } from "./errors";
import { canManage, canSeeCosts, listPriceBook, PRICE_BOOK_UNITS, type PriceBookUnit } from "./priceBook";
import type { SessionUser } from "./types";

export const SAMPLE_PRICE_BOOK_CSV = [
  "item,description,unit,price,color",
  "Sample garage flake,Made-up full-broadcast flake coat,sq ft,6.50,Domino",
  "Sample patio coat,Made-up patio resurface,sq ft,7.25,Tan",
  "Sample crack repair,Made-up crack and spall fill,each,150,",
].join("\n");

type ImportedRow = { name: string; description: string; unit: string; price: number; color: string };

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

export function rowsFromTable(table: string[][]): ImportedRow[] {
  if (table.length < 2) throw new ApiError(400, "EMPTY_FILE", "The file needs a header row and at least one item.");
  const headers = table[0].map((header) => header.trim().toLowerCase());
  const nameAt = headerIndex(headers, ["item", "name", "item name"]);
  const descriptionAt = headerIndex(headers, ["description", "desc"]);
  const unitAt = headerIndex(headers, ["unit", "units"]);
  const priceAt = headerIndex(headers, ["price", "unit price", "unitprice"]);
  const colorAt = headerIndex(headers, ["color", "colour"]);
  if (nameAt < 0 || priceAt < 0) throw new ApiError(400, "BAD_COLUMNS", "The file needs item and price columns. Description, unit, and color are optional.");
  const items: ImportedRow[] = [];
  for (const raw of table.slice(1)) {
    const name = cell(raw[nameAt] ?? "");
    if (!name) continue;
    const unitText = cell(raw[unitAt] ?? "").toLowerCase();
    const unit = (PRICE_BOOK_UNITS as readonly string[]).includes(unitText) ? unitText : unitText === "sqft" || unitText === "sf" ? "sq ft" : unitText === "lf" ? "linear ft" : "each";
    const price = Number(cell(raw[priceAt] ?? "").replace(/[$,]/g, ""));
    if (!Number.isFinite(price) || price < 0) throw new ApiError(400, "BAD_PRICE", `Price for ${name} isn't a number.`);
    items.push({
      name: name.slice(0, 120),
      description: cell(raw[descriptionAt] ?? "").slice(0, 400),
      unit,
      price,
      color: cell(raw[colorAt] ?? "").slice(0, 40),
    });
  }
  if (!items.length) throw new ApiError(400, "EMPTY_FILE", "No items were found under the header row.");
  if (items.length > 500) throw new ApiError(400, "TOO_MANY", "Import up to 500 items at a time.");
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

export function importPriceBook(db: DB, user: SessionUser, input: { csv?: string; filename?: string; dataBase64?: string }) {
  if (!canManage(db, user)) throw new ApiError(403, "FORBIDDEN", "Only the office can import the price book.");
  const filename = String(input.filename ?? "").toLowerCase();
  let table: string[][];
  if (filename.endsWith(".xlsx") && input.dataBase64) {
    table = parseXlsx(Buffer.from(input.dataBase64, "base64"));
  } else if (input.csv?.trim()) {
    table = parseCsv(input.csv);
  } else throw new ApiError(400, "EMPTY_FILE", "Upload a CSV or XLSX price book.");
  const items = rowsFromTable(table);
  const now = new Date().toISOString();
  tx(db, () => {
    for (const item of items) {
      const existing = one<{ id: string }>(db, `SELECT id FROM price_book_items WHERE company_id = ? AND lower(name) = lower(?) AND archived = 0`, user.companyId, item.name);
      const options = item.color ? JSON.stringify([item.color]) : "[]";
      const unit = item.unit as PriceBookUnit;
      if (existing) {
        run(
          db,
          `UPDATE price_book_items SET description = ?, unit = ?, unit_price = ?, options_json = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
          item.description || null,
          unit,
          item.price,
          options,
          now,
          existing.id,
          user.companyId,
        );
      } else {
        const last = one<{ n: number }>(db, `SELECT COALESCE(MAX(position), 0) AS n FROM price_book_items WHERE company_id = ? AND kind = 'service'`, user.companyId);
        run(
          db,
          `INSERT INTO price_book_items (id, company_id, kind, category, name, description, unit, unit_price, unit_cost, options_json, position, archived, created_at, updated_at)
           VALUES (?, ?, 'service', 'other', ?, ?, ?, ?, 0, ?, ?, 0, ?, ?)`,
          id("pbi"),
          user.companyId,
          item.name,
          item.description || null,
          unit,
          item.price,
          options,
          (last?.n ?? 0) + 1,
          now,
          now,
        );
      }
    }
  });
  return { imported: items.length, book: listPriceBook(db, user, false), canSeeCosts: canSeeCosts(db, user) };
}
