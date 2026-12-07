import { canDispatch, type Role } from "./types";

/**
 * What the SPL Field phone app shows each role (Dec 2026, modeled on Housecall Pro's Admin / Office Staff / Field Tech).
 * This only decides what the app *shows*. The API enforces every rule on its own; hiding a tab is never the guard.
 *
 * - owner (HCP Admin): everything.
 * - dispatcher (HCP Office Staff): everything office-side except costs/margins unless the owner grants see_margins.
 * - crew_lead / crew_member (HCP Field Tech): their own jobs and schedule only. Unchanged from build 6.
 * Unknown roles, or a server that says "not office", fall back to the field view (fail closed).
 */
export type MobileTab = "jobs" | "schedule" | "estimates" | "customers" | "account";

export type MobileAccessInput = {
  role: Role | string | null | undefined;
  /** From GET /auth/me `features`. `office` and `finance` are computed by the server. */
  features?: { office?: boolean; finance?: boolean } | null;
};

export type MobileAccess = {
  view: "office" | "field";
  tabs: MobileTab[];
  canSeeCustomers: boolean;
  canCreateEstimates: boolean;
  canEditEstimates: boolean;
  canSendEstimates: boolean;
  canMarkWon: boolean;
  /** Line prices and totals on estimates. */
  canSeePrices: boolean;
  /** Unit cost, job cost and profit. Owner-only by default (see_margins); the API scrubs these anyway. */
  canSeeCosts: boolean;
};

export const FIELD_TABS: readonly MobileTab[] = ["jobs", "schedule", "account"];
export const OFFICE_TABS: readonly MobileTab[] = ["jobs", "schedule", "estimates", "customers", "account"];

const KNOWN_ROLES: readonly Role[] = ["owner", "dispatcher", "crew_lead", "crew_member"];

export function mobileAccess(input: MobileAccessInput): MobileAccess {
  const role = KNOWN_ROLES.includes(input.role as Role) ? (input.role as Role) : null;
  // Both the role and the server's own `office` flag must agree before the office tools show.
  const serverSaysOffice = input.features?.office !== false;
  const office = Boolean(role && canDispatch(role) && serverSaysOffice);
  if (!office) {
    return {
      view: "field",
      tabs: [...FIELD_TABS],
      canSeeCustomers: false,
      canCreateEstimates: false,
      canEditEstimates: false,
      canSendEstimates: false,
      canMarkWon: false,
      canSeePrices: false,
      canSeeCosts: false,
    };
  }
  return {
    view: "office",
    tabs: [...OFFICE_TABS],
    canSeeCustomers: true,
    canCreateEstimates: true,
    canEditEstimates: true,
    canSendEstimates: true,
    canMarkWon: true,
    canSeePrices: true,
    canSeeCosts: Boolean(input.features?.finance),
  };
}

export const MOBILE_TAB_LABEL: Record<MobileTab, string> = {
  jobs: "Jobs",
  schedule: "Schedule",
  estimates: "Estimates",
  customers: "Customers",
  account: "Account",
};

/** Estimate statuses grouped the way the phone list filters them. */
export const ESTIMATE_FILTERS = {
  open: ["unscheduled", "needs_scheduling", "scheduled", "on_my_way", "finished"],
  sent: ["awaiting_approval"],
  approved: ["customer_approved", "pro_approved"],
  closed: ["declined", "lost", "canceled"],
} as const;

export type EstimateFilter = "all" | keyof typeof ESTIMATE_FILTERS;

export function estimateMatchesFilter(status: string, filter: EstimateFilter): boolean {
  if (filter === "all") return true;
  return (ESTIMATE_FILTERS[filter] as readonly string[]).includes(status);
}

export const ESTIMATE_STATUS_LABEL: Record<string, string> = {
  unscheduled: "Unscheduled",
  needs_scheduling: "Needs scheduling",
  scheduled: "Scheduled",
  on_my_way: "On my way",
  finished: "Visit done",
  awaiting_approval: "Sent, awaiting approval",
  customer_approved: "Approved by customer",
  pro_approved: "Approved",
  declined: "Declined",
  lost: "Lost",
  canceled: "Canceled",
};

/** Whole dollars with cents only when needed, e.g. $2,450 or $2,450.50. */
export function formatMoney(value: number | null | undefined): string {
  const n = Number(value) || 0;
  const cents = Math.round(n * 100) % 100 !== 0;
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 });
}

export type EditableLine = { name: string; qty: number; unitPrice: number; itemId?: string | null; unit?: string | null; kind?: string; description?: string | null; color?: string | null; id?: string };

/** Subtotal of a line list, rounded to cents (matches the API's line math before tax/discount). */
export function linesSubtotal(lines: Pick<EditableLine, "qty" | "unitPrice">[]): number {
  return Math.round(lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.unitPrice) || 0), 0) * 100) / 100;
}
