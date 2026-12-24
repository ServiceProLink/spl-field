import { defaultMobilePermissions, mobileAccess, type MobileAccessInput } from "./mobileAccess";
import type { Role } from "./types";

function roleOf(input: WebAccessInput): Role | null {
  return (["owner", "dispatcher", "crew_lead", "crew_member"] as const).includes(input.role as Role) ? (input.role as Role) : null;
}

/**
 * Web page access (QA R20, Dec 9 2026): which web pages a signed-in person may open.
 * This only decides what the web app *shows* (sidebar, Settings menu, + Create, and a friendly "no access" view when a
 * URL is opened directly). The API still enforces every rule itself; nothing here loosens an API permission.
 *
 * Each rule mirrors the API guard on the data the page loads:
 * - office:   the API answers "Only the office ..." (requireDispatch) for field crew.
 * - finance:  job cost / profit and accounting connectors (see_margins: owners always, others per person).
 * - owner:    owner of the company, or a ServiceProLink admin (feedback inbox, data import).
 * - platform: ServiceProLink staff only (SPL admin).
 * Pages not listed are open to every signed-in role (they may still be read-only inside).
 */
export type WebPageNeed = "office" | "officeCreateCustomers" | "finance" | "owner" | "platform";

export type WebAccessInput = MobileAccessInput & {
  features?: (MobileAccessInput["features"] & { platformAdmin?: boolean }) | null;
};

/** Longest matching prefix wins, so "/settings/ai-rep" can differ from "/settings". */
const WEB_PAGE_RULES: { prefix: string; need: WebPageNeed }[] = [
  { prefix: "/ai-rep", need: "office" },
  { prefix: "/settings/ai-rep", need: "office" },
  { prefix: "/follow-ups", need: "office" },
  { prefix: "/onboarding", need: "office" },
  { prefix: "/reporting", need: "office" },
  { prefix: "/sync", need: "office" },
  { prefix: "/team", need: "office" },
  { prefix: "/settings/roles", need: "office" },
  { prefix: "/settings/billing", need: "office" },
  { prefix: "/settings/gohighlevel", need: "office" },
  { prefix: "/settings/integrations", need: "office" },
  { prefix: "/settings/late-fees", need: "office" },
  { prefix: "/settings/lead-sources", need: "office" },
  { prefix: "/settings/floor-swatches", need: "office" },
  { prefix: "/settings/notifications", need: "office" },
  // Dec 10 2026 (Michael): Features, Job fields and Recently deleted are hidden from field crew. Crews stays visible, view-only.
  { prefix: "/settings/features", need: "office" },
  { prefix: "/settings/job-fields", need: "office" },
  { prefix: "/settings/trash", need: "office" },
  { prefix: "/settings/outbox", need: "office" },
  { prefix: "/settings/payments", need: "office" },
  { prefix: "/settings/portal-requests", need: "office" },
  { prefix: "/settings/reminders", need: "office" },
  { prefix: "/jobs/new", need: "office" },
  { prefix: "/estimates/new", need: "office" },
  { prefix: "/events/new", need: "office" },
  { prefix: "/customers/new", need: "officeCreateCustomers" },
  { prefix: "/profit", need: "finance" },
  { prefix: "/settings/accounting", need: "finance" },
  { prefix: "/feedback", need: "owner" },
  { prefix: "/settings/feedback", need: "owner" },
  { prefix: "/settings/import", need: "owner" },
  { prefix: "/settings/ai-knowledge", need: "owner" },
  { prefix: "/platform", need: "platform" },
];

export type WebPageAccess = {
  allowed: boolean;
  need: WebPageNeed | null;
  /** Short reason for the "no access" view. */
  reason: string | null;
};

function matches(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix + "/");
}

export function webPageNeed(path: string): WebPageNeed | null {
  const clean = (path.split(/[?#]/)[0] || "/").replace(/\/+$/, "") || "/";
  let best: { prefix: string; need: WebPageNeed } | null = null;
  for (const rule of WEB_PAGE_RULES) {
    if (matches(clean, rule.prefix) && (!best || rule.prefix.length > best.prefix.length)) best = rule;
  }
  return best?.need ?? null;
}

export function webPageAccess(path: string, input: WebAccessInput): WebPageAccess {
  const need = webPageNeed(path);
  if (!need) return { allowed: true, need, reason: null };
  const access = mobileAccess(input);
  const office = access.view === "office";
  const owner = input.role === "owner";
  const platform = Boolean(input.features?.platformAdmin);
  // Field view in mobileAccess always reports canEditCustomers false, but the API lets a field tech with the
  // "Edit customers" switch create customers, so read the switch itself.
  const editCustomersSwitch = input.permissions?.edit_customers ?? defaultMobilePermissions(roleOf(input)).edit_customers;
  switch (need) {
    case "office":
      return office ? ok(need) : no(need, "This page is for the office (the owner and office staff).");
    case "officeCreateCustomers":
      // POST /customers: office, or a field tech with "Edit customers" turned on.
      return office || editCustomersSwitch ? ok(need) : no(need, "Adding customers is turned off for your account. Ask the office to add this customer.");
    case "finance":
      return access.canSeeCosts ? ok(need) : no(need, "Profit, job costs and accounting are only for the owner, or people the owner gave cost and profit access.");
    case "owner":
      return owner || platform ? ok(need) : no(need, "This page is only for the company owner.");
    case "platform":
      return platform ? ok(need) : no(need, "This page is only for the ServiceProLink team.");
  }
}

function ok(need: WebPageNeed): WebPageAccess {
  return { allowed: true, need, reason: null };
}
function no(need: WebPageNeed, reason: string): WebPageAccess {
  return { allowed: false, need, reason };
}
