/**
 * HCP-style checklist items (Dec 9 2026): checkbox, text, pass/flag/fail, single select, multi select, photo.
 * Items are required or optional; required items block Finish when Settings > Features "Required checklist items" is on.
 */
export const CHECKLIST_TYPES = ["check", "text", "pass_fail", "single", "multi", "photo"] as const;
export type ChecklistType = (typeof CHECKLIST_TYPES)[number];

export function checklistType(value: unknown): ChecklistType {
  return CHECKLIST_TYPES.includes(value as ChecklistType) ? (value as ChecklistType) : "check";
}

export function parseOptions(raw: unknown): string[] {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      list = raw.split(/[\n,]/);
    }
  }
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((item) => String(item ?? "").trim()).filter(Boolean))].slice(0, 20).map((item) => item.slice(0, 80));
}

export function parseValue(raw: string | null | undefined): string | string[] | null {
  if (raw == null) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (Array.isArray(value)) return value.map(String);
    if (typeof value === "string") return value;
  } catch {
    /* plain text */
  }
  return raw;
}

/** Validates an answer for a type; returns the JSON to store (or null to clear). */
export function cleanAnswer(type: ChecklistType, options: string[], value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (type === "text") return JSON.stringify(String(value).slice(0, 2000));
  if (type === "pass_fail") {
    const v = String(value);
    if (!["pass", "flag", "fail"].includes(v)) throw new Error("Choose Pass, Flag or Fail.");
    return JSON.stringify(v);
  }
  if (type === "single") {
    const v = String(value);
    if (options.length && !options.includes(v)) throw new Error("Pick one of the listed options.");
    return JSON.stringify(v);
  }
  if (type === "multi") {
    const list = (Array.isArray(value) ? value : [value]).map(String).filter((item) => !options.length || options.includes(item));
    return list.length ? JSON.stringify([...new Set(list)]) : null;
  }
  return null;
}

/** Whether an item counts as done for its type. */
export function itemDone(item: { item_type?: string | null; completed: number; value_json?: string | null }, photoCount: number): boolean {
  const type = checklistType(item.item_type);
  const value = parseValue(item.value_json ?? null);
  if (type === "check") return Boolean(item.completed);
  if (type === "photo") return photoCount > 0 || Boolean(item.completed);
  if (type === "multi") return Array.isArray(value) && value.length > 0;
  return typeof value === "string" ? value.trim().length > 0 : Boolean(item.completed);
}
