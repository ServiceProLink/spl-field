import { companyTz } from "./company-tz";

export const EMPLOYEE_COLORS = ["#0297A7", "#253239", "#E65100", "#388E3C", "#0D47A1", "#6A1B9A", "#E91E63", "#F9A825", "#00695C", "#5D4037"];

export function colorForName(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return EMPLOYEE_COLORS[hash % EMPLOYEE_COLORS.length];
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function money(value: number | null | undefined): string {
  return `$${Number(value ?? 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Calendar dates and stored ISO timestamps, shown as Nov 18, 2026. */
export function prettyDate(value: string | null | undefined): string {
  if (!value) return "";
  const key = value.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
    const [year, month, day] = key.split("-").map(Number);
    return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, day)));
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: companyTz() }).format(date);
}
