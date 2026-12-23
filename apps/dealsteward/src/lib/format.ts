const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dayDate(value: string): Date | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** "Nov 26". Falls back to the original string when it is not a date. */
export function formatDay(value: string): string {
  const date = dayDate(value);
  if (!date) return value;
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

/** "Thu, Dec 10 · 8:42 AM". */
export function formatMessageTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const day = date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${day} · ${time}`;
}

export function messageDayLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
}

/** "Nov 26 · 9:00 AM" for a timestamp. */
export function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return formatDay(value);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${MONTHS[date.getMonth()]} ${date.getDate()} · ${time}`;
}

let brokerageTodayKey: string | null = null;

/** The API's civil "today" in the brokerage or user time zone, so the browser clock is not the source. */
export function rememberBrokerageToday(key: string | null | undefined): void {
  brokerageTodayKey = key && /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : null;
}

function brokerageTodayDate(): Date {
  if (!brokerageTodayKey) return new Date();
  const [year, month, day] = brokerageTodayKey.split("-").map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

/** Spoken due date. Overdue counts are days, not ISO strings. */
export function duePhrase(value: string, today = brokerageTodayDate()): { text: string; overdue: boolean } {
  const date = dayDate(value);
  if (!date) return { text: value, overdue: false };
  const days = Math.round((startOfDay(today).getTime() - startOfDay(date).getTime()) / 86_400_000);
  if (days > 1) return { text: `Overdue ${days} days`, overdue: true };
  if (days === 1) return { text: "Overdue 1 day", overdue: true };
  if (days === 0) return { text: "Due today", overdue: false };
  if (days === -1) return { text: "Due tomorrow", overdue: false };
  return { text: formatDay(value), overdue: false };
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean).slice(0, 2);
  const letters = parts.map((part) => part[0]?.toUpperCase() ?? "").join("");
  return letters || "?";
}

export function titleCase(value: string): string {
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

const ADDRESS_PLACEHOLDERS = new Set(["", "address not set yet", "address tbd", "buy", "sell", "both"]);

/** Blank addresses stay blank in the database. The screen says Address TBD. */
export function displayAddress(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  if (ADDRESS_PLACEHOLDERS.has(trimmed.toLowerCase())) return "Address TBD";
  return trimmed;
}

const STAGE_CLASS: Record<string, string> = {
  lead: "bg-[#eef1f4] text-[#3c4654]",
  showing: "bg-[#e6f4f1] text-[#0c5c52]",
  offer: "bg-[#f8f1e3] text-[#7a5410]",
  under_contract: "bg-[#e7eef8] text-[#1c4b86]",
  inspection_financing: "bg-[#f3eef8] text-[#5a3d84]",
  clear_to_close: "bg-[#e6f6ee] text-[#0d6b3c]",
  closed: "bg-[#f1f2f4] text-[#5e6772]",
};

export function stageClass(stage: string): string {
  return STAGE_CLASS[stage] ?? "bg-[#f1f2f4] text-[#5e6772]";
}

const LISTING_STATUS_LABEL: Record<string, string> = {
  coming_soon: "Coming Soon",
  active: "Active",
  pending: "Pending / Under Contract",
  closed: "Closed",
  expired: "Expired",
  withdrawn: "Withdrawn",
};

const LISTING_STATUS_CLASS: Record<string, string> = {
  coming_soon: "bg-[#f8f1e3] text-[#7a5410]",
  active: "bg-[#e6f4f1] text-[#0c5c52]",
  pending: "bg-[#e7eef8] text-[#1c4b86]",
  closed: "bg-[#f1f2f4] text-[#5e6772]",
  expired: "bg-[#f8eceb] text-[#b42318]",
  withdrawn: "bg-[#f8eceb] text-[#b42318]",
};

export function listingStatusLabel(status: string): string {
  return LISTING_STATUS_LABEL[status] ?? titleCase(status);
}

export function listingStatusClass(status: string): string {
  return LISTING_STATUS_CLASS[status] ?? "bg-[#f1f2f4] text-[#5e6772]";
}

export function formatMoney(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "Price TBD";
  return `$${Math.round(value).toLocaleString("en-US")}`;
}
