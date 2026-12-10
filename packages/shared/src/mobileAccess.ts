import { canDispatch, type Role } from "./types";

/**
 * What the SPL Field phone app shows each role (Dec 2026, modeled on Housecall Pro's Admin / Office Staff / Field Tech).
 * This only decides what the app *shows*. The API enforces every rule on its own; hiding a tab is never the guard.
 *
 * Defaults (Michael, Dec 6, 2026); each can be changed per person on the web Team page:
 * - owner (HCP Admin): everything, always, including job cost/profit.
 * - dispatcher (HCP Office Staff): everything office-side, including price book and company settings, sending
 *   estimates and marking won. Job cost/profit only if turned on for that person (see_margins).
 * - crew_lead / crew_member (HCP Field Tech): their own jobs and schedule, prices, signatures, customer contact
 *   info and texting. Unchanged screens from build 6.
 * Unknown roles, or a server that says "not office", fall back to the field view (fail closed).
 */
export type MobileTab = "home" | "jobs" | "schedule" | "inbox" | "pipeline" | "estimates" | "customers" | "more" | "account";

export type MobilePermissionKey =
  | "add_edit_jobs"
  | "delete_jobs"
  | "see_prices"
  | "see_contact"
  | "chat_customers"
  | "edit_customers"
  | "update_company"
  | "see_full_schedule"
  | "edit_footer"
  | "see_margins"
  | "manage_price_book"
  | "see_all_estimates";

export type MobileAccessInput = {
  role: Role | string | null | undefined;
  /** From GET /auth/me `features`. `office` and `finance` are computed by the server. */
  features?: { office?: boolean; finance?: boolean } | null;
  /** From GET /auth/me `permissions` (the person's effective Team-page switches). Missing keys fall back to role defaults. */
  permissions?: Partial<Record<MobilePermissionKey, boolean>> | null;
};

export type MobileAccess = {
  view: "office" | "field";
  tabs: MobileTab[];
  canSeeCustomers: boolean;
  canEditCustomers: boolean;
  canCreateEstimates: boolean;
  canEditEstimates: boolean;
  canSendEstimates: boolean;
  canMarkWon: boolean;
  canUsePipeline: boolean;
  /** Line prices and totals; also taking payments. Fortress has no field signatures: customers approve the estimate themselves. */
  canSeePrices: boolean;
  canSeeContact: boolean;
  canChat: boolean;
  canEditPriceBook: boolean;
  canEditSettings: boolean;
  /** Dispatch from the phone: assign / reassign, move date and time, day route (office only). */
  canDispatch: boolean;
  /** Team screen: change roles and per-person switches (office with "Update company settings"). */
  canEditTeam: boolean;
  /** Only an owner makes owners or grants cost/profit and company settings. */
  canGrantOwnerOnly: boolean;
  /** Invoices list / send / edit (office with prices on). */
  canManageInvoices: boolean;
  /** Collect a payment on a job's invoice: office, or a field tech on their own job ("Take payments and see prices"). */
  canTakePayments: boolean;
  /** Unit cost, job cost and profit. Owner always; others only when turned on per person. */
  canSeeCosts: boolean;
  /** Delete customers, estimates, jobs and invoices (office with "Delete and cancel jobs"). Dec 10 2026. */
  canDeleteJobs: boolean;
};

export const FIELD_TABS: readonly MobileTab[] = ["jobs", "schedule", "account"];
/**
 * Five tabs fit a phone; Customers and Account live under More. Office starts on Home (like HCP: Home first, with
 * the Estimates / Jobs / Invoices cards and today's schedule); the full Jobs list opens from Home and from More.
 */
export const OFFICE_TABS: readonly MobileTab[] = ["home", "schedule", "pipeline", "estimates", "more"];
/**
 * Customer texting Inbox (Dec 8 2026, like Housecall Pro's bottom-bar Inbox): added next to Schedule for anyone allowed
 * to text customers ("Chat with customers" switch). Turning the switch off drops the tab.
 */
export function withInboxTab(tabs: readonly MobileTab[], canChat: boolean): MobileTab[] {
  if (!canChat) return [...tabs];
  const list: MobileTab[] = tabs.filter((tab) => tab !== "inbox");
  const at = list.indexOf("schedule");
  list.splice(at >= 0 ? at + 1 : list.length - 1, 0, "inbox");
  return list;
}

const KNOWN_ROLES: readonly Role[] = ["owner", "dispatcher", "crew_lead", "crew_member"];

/** Same defaults as the API's defaultPermissions (apps/api/src/services/office.ts). */
export function defaultMobilePermissions(role: Role | null): Record<MobilePermissionKey, boolean> {
  const keys: MobilePermissionKey[] = ["add_edit_jobs", "delete_jobs", "see_prices", "see_contact", "chat_customers", "edit_customers", "update_company", "see_full_schedule", "edit_footer", "see_margins", "manage_price_book", "see_all_estimates"];
  const all = Object.fromEntries(keys.map((key) => [key, role === "owner"])) as Record<MobilePermissionKey, boolean>;
  if (role === "owner") return all;
  if (role === "dispatcher") return { ...all, add_edit_jobs: true, delete_jobs: true, see_prices: true, see_contact: true, chat_customers: true, edit_customers: true, update_company: true, see_full_schedule: true, edit_footer: true, manage_price_book: true, see_all_estimates: true };
  if (role === "crew_lead" || role === "crew_member") return { ...all, add_edit_jobs: true, see_prices: true, see_contact: true, chat_customers: true, see_full_schedule: true };
  return all;
}

export function mobileAccess(input: MobileAccessInput): MobileAccess {
  const role = KNOWN_ROLES.includes(input.role as Role) ? (input.role as Role) : null;
  const p = { ...defaultMobilePermissions(role), ...(role === "owner" ? {} : input.permissions ?? {}) };
  // Both the role and the server's own `office` flag must agree before the office tools show.
  const serverSaysOffice = input.features?.office !== false;
  const office = Boolean(role && canDispatch(role) && serverSaysOffice);
  const owner = role === "owner";
  if (!office) {
    return {
      view: "field",
      tabs: withInboxTab(FIELD_TABS, Boolean(role) && p.chat_customers),
      canSeeCustomers: false,
      canEditCustomers: false,
      canCreateEstimates: false,
      canEditEstimates: false,
      canSendEstimates: false,
      canMarkWon: false,
      canUsePipeline: false,
      canSeePrices: Boolean(role) && p.see_prices,
      canSeeContact: Boolean(role) && p.see_contact,
      canChat: Boolean(role) && p.chat_customers,
      canEditPriceBook: false,
      canEditSettings: false,
      canDispatch: false,
      canEditTeam: false,
      canGrantOwnerOnly: false,
      canManageInvoices: false,
      canTakePayments: Boolean(role) && p.see_prices,
      canSeeCosts: false,
      canDeleteJobs: false,
    };
  }
  return {
    view: "office",
    tabs: withInboxTab(OFFICE_TABS, p.chat_customers),
    canSeeCustomers: true,
    canEditCustomers: p.edit_customers,
    canCreateEstimates: p.add_edit_jobs,
    canEditEstimates: p.add_edit_jobs,
    canSendEstimates: true,
    canMarkWon: true,
    canUsePipeline: true,
    canSeePrices: p.see_prices,
    canSeeContact: p.see_contact,
    canChat: p.chat_customers,
    canEditPriceBook: p.manage_price_book,
    canEditSettings: p.update_company,
    canDispatch: true,
    canEditTeam: p.update_company,
    canGrantOwnerOnly: owner,
    canManageInvoices: p.see_prices,
    canTakePayments: p.see_prices,
    canSeeCosts: owner || Boolean(input.features?.finance),
    canDeleteJobs: p.delete_jobs,
  };
}

export const MOBILE_TAB_LABEL: Record<MobileTab, string> = {
  home: "Home",
  jobs: "Jobs",
  schedule: "Schedule",
  inbox: "Inbox",
  pipeline: "Pipeline",
  estimates: "Estimates",
  customers: "Customers",
  more: "More",
  account: "Account",
};

/** Pipeline boards and columns: the same names and order as the web board and the API (services/pipelineStages.ts). */
export const PIPELINE_STAGES = {
  leads: ["New Lead", "First Contact", "Second Contact", "Third Contact", "On Hold", "Won", "Lost"],
  estimates: ["Unscheduled", "Scheduled", "In Progress", "Completed", "Sent", "Awaiting approval", "Customer approved", "Pro approved", "Won Job", "Lost"],
  jobs: ["Unscheduled", "Scheduled", "On my way", "In Progress", "Completed", "Invoice Sent", "Paid", "On Hold", "Canceled"],
} as const;
export type PipelineBoard = keyof typeof PIPELINE_STAGES;
export const WON_JOB_STAGE = "Won Job";

/** The column an estimate card sits in (same rules as the web pipeline). */
export function estimateBoardStage(item: { jobId?: string | null; status: string; scheduledStart?: string | null; pipelineStage?: string | null }): string {
  if (item.jobId) return WON_JOB_STAGE;
  if (item.pipelineStage && (PIPELINE_STAGES.estimates as readonly string[]).includes(item.pipelineStage)) return item.pipelineStage;
  if (item.status === "declined") return "Lost";
  if (item.status === "pro_approved") return "Pro approved";
  if (item.status === "awaiting_approval") return "Awaiting approval";
  if (item.status === "customer_approved") return "Customer approved";
  if (item.status === "unscheduled") return "Unscheduled";
  if (item.scheduledStart) return "Scheduled";
  return "Unscheduled";
}

/** The column a job card sits in (same rules as the web pipeline). */
export function jobBoardStage(job: { pipelineStage?: string | null; scheduledStart?: string | null; status: string }): string {
  if (job.pipelineStage && (PIPELINE_STAGES.jobs as readonly string[]).includes(job.pipelineStage)) return job.pipelineStage;
  if (!job.scheduledStart && job.status !== "complete") return "Unscheduled";
  if (job.status === "en_route") return "On my way";
  if (job.status === "in_progress") return "In Progress";
  if (job.status === "complete") return "Completed";
  return "Scheduled";
}

/**
 * Estimate statuses grouped the way the phone list filters them (tabs modeled on HCP: All / Open / Draft / Sent /
 * Approved / Declined / Expired). Draft = not sent to the customer yet. Open = draft or sent, and not expired.
 * Expired = sent, still waiting, and past its expiration date (pass `expired` from isEstimateExpired).
 */
export const ESTIMATE_FILTERS = {
  open: ["unscheduled", "needs_scheduling", "scheduled", "on_my_way", "finished", "awaiting_approval"],
  draft: ["unscheduled", "needs_scheduling", "scheduled", "on_my_way", "finished"],
  sent: ["awaiting_approval"],
  approved: ["customer_approved", "pro_approved"],
  closed: ["declined", "lost", "canceled"],
  expired: ["awaiting_approval"],
} as const;

export type EstimateFilter = "all" | keyof typeof ESTIMATE_FILTERS;

/** Sent, still waiting on the customer, and the expiration date (YYYY-MM-DD…) is before `todayKey` (company time zone). */
export function isEstimateExpired(estimate: { status: string; expirationDate?: string | null }, todayKey: string): boolean {
  return estimate.status === "awaiting_approval" && Boolean(estimate.expirationDate) && String(estimate.expirationDate).slice(0, 10) < todayKey;
}

export function estimateMatchesFilter(status: string, filter: EstimateFilter, expired = false): boolean {
  if (filter === "all") return true;
  if (filter === "expired") return expired;
  if ((filter === "open" || filter === "sent") && expired) return false;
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

/** Team screen labels, in the web Team page's order (apps/web/src/app/settings/roles/page.tsx). */
export const MOBILE_PERMISSION_LABELS: readonly (readonly [MobilePermissionKey, string])[] = [
  ["add_edit_jobs", "Add and edit jobs"],
  ["delete_jobs", "Delete and cancel jobs"],
  ["see_prices", "Take payments and see prices"],
  ["see_contact", "See customer phone and email"],
  ["chat_customers", "Chat with customers"],
  ["edit_customers", "See and edit the customer list"],
  ["update_company", "Update company account info"],
  ["see_full_schedule", "Show the full schedule"],
  ["edit_footer", "Edit the message on an invoice"],
  ["see_margins", "See job costing margins"],
  ["manage_price_book", "View and manage the price book"],
  ["see_all_estimates", "See all estimates (sales estimators)"],
];
/** Only an owner can turn these on (the API enforces it). */
export const OWNER_ONLY_PERMISSIONS: readonly MobilePermissionKey[] = ["see_margins", "update_company"];

export type TeamRoleChoice = "owner" | "dispatcher" | "field";
export const TEAM_ROLE_CHOICES: readonly { key: TeamRoleChoice; label: string }[] = [
  { key: "owner", label: "Admin / Owner" },
  { key: "dispatcher", label: "Office staff" },
  { key: "field", label: "Field tech" },
];
export function teamRoleChoice(role: string): TeamRoleChoice {
  return role === "owner" ? "owner" : role === "dispatcher" ? "dispatcher" : "field";
}
/** "Field tech" keeps a crew lead a crew lead (the web Team page bug fixed Dec 6). */
export function roleForChoice(choice: TeamRoleChoice, currentRole: string): Role {
  if (choice === "field") return currentRole === "crew_lead" ? "crew_lead" : "crew_member";
  return choice;
}

/** Red badge text for a tab or row: only real counts. Zero, missing or invalid shows nothing; 100 and up shows "99+". */
export function badgeText(count: number | null | undefined): string | null {
  if (typeof count !== "number" || !Number.isFinite(count) || count < 1) return null;
  return count > 99 ? "99+" : String(Math.floor(count));
}

/** HCP-style job list tabs (All / Scheduled / Not scheduled / In progress / Completed) plus our own Today and All open. */
export type JobListTab = "today" | "open" | "all" | "scheduled" | "unscheduled" | "in_progress" | "completed";
export const JOB_LIST_TABS: { key: JobListTab; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "open", label: "All open" },
  { key: "all", label: "All" },
  { key: "scheduled", label: "Scheduled" },
  { key: "unscheduled", label: "Not scheduled" },
  { key: "in_progress", label: "In progress" },
  { key: "completed", label: "Completed" },
];
export function jobMatchesTab(job: { status: string; scheduledStart?: string | null }, tab: JobListTab): boolean {
  switch (tab) {
    case "today":
    case "all":
      return true;
    case "open":
      return job.status !== "complete";
    case "scheduled":
      return job.status === "scheduled" && Boolean(job.scheduledStart);
    case "unscheduled":
      return !job.scheduledStart && job.status !== "complete";
    case "in_progress":
      return job.status === "in_progress" || job.status === "en_route";
    case "completed":
      return job.status === "complete";
  }
}

/** The job progress stepper (SCHEDULE, OMW, START, FINISH, INVOICE, PAY). Steps are done from the job's status and its invoice, never guessed. */
export type JobStep = { key: "schedule" | "omw" | "start" | "finish" | "invoice" | "pay"; label: string; done: boolean };
export function jobProgressSteps(job: { status: string; scheduledStart?: string | null }, invoice?: { status: string; sentAt?: string | null } | null, showMoney = true): JobStep[] {
  const started = job.status === "in_progress" || job.status === "complete";
  const steps: JobStep[] = [
    { key: "schedule", label: "Schedule", done: Boolean(job.scheduledStart) },
    { key: "omw", label: "OMW", done: job.status === "en_route" || started },
    { key: "start", label: "Start", done: started },
    { key: "finish", label: "Finish", done: job.status === "complete" },
  ];
  if (showMoney) {
    steps.push({ key: "invoice", label: "Invoice", done: Boolean(invoice && (invoice.sentAt || invoice.status === "paid" || invoice.status === "partial")) });
    steps.push({ key: "pay", label: "Pay", done: invoice?.status === "paid" });
  }
  return steps;
}

/** Invoice list tab "Past due": unpaid or partly paid with a due date before today (dates are YYYY-MM-DD or ISO). */
export function invoiceIsPastDue(invoice: { status: string; dueDate?: string | null }, todayKey: string): boolean {
  if (invoice.status === "paid" || !invoice.dueDate) return false;
  return invoice.dueDate.slice(0, 10) < todayKey;
}

/**
 * Pipeline search (Dec 8, 2026): one box over every card on the board. Matches customer name, phone (digits, any formatting),
 * email, address, estimate/job/lead number, title/summary. Every word must match somewhere.
 */
export function pipelineSearchText(parts: unknown[]): { text: string; digits: string } {
  const text = parts.filter((part) => part !== null && part !== undefined && part !== "").map(String).join(" | ").toLowerCase().replace(/[.,#]/g, " ").replace(/\s+/g, " ");
  return { text, digits: text.replace(/\D/g, "") };
}
export function pipelineMatches(query: string, parts: unknown[]): boolean {
  const q = query.trim().toLowerCase().replace(/[.,#]/g, " ").replace(/\s+/g, " ").trim();
  if (!q) return true;
  const { text, digits } = pipelineSearchText(parts);
  if (/^[\d\s().+\-]+$/.test(q) && q.replace(/\D/g, "").length >= 3) {
    const d = q.replace(/\D/g, "");
    return digits.includes(d) || (d.length === 11 && d.startsWith("1") && digits.includes(d.slice(1))) || text.includes(q);
  }
  return q.split(" ").every((word) => text.includes(word));
}

/**
 * Quick-add "+" (Dec 9, 2026): what a person may start from the global + button or from tapping an empty schedule slot.
 * Same rules the API enforces: jobs and estimates need "add / edit jobs", customers need "edit customers", events (blocked
 * time) are office dispatch only. Field crew get none, so the + is hidden for them.
 */
export type QuickAddKind = "job" | "estimate" | "event" | "customer";
export const QUICK_ADD_LABEL: Record<QuickAddKind, string> = { job: "New Job", estimate: "New Estimate", event: "New Event", customer: "New Customer" };
export function quickAddKinds(access: Pick<MobileAccess, "canCreateEstimates" | "canDispatch" | "canEditCustomers">, scheduleOnly = false): QuickAddKind[] {
  const kinds: QuickAddKind[] = [];
  if (access.canCreateEstimates) kinds.push("job", "estimate");
  if (access.canDispatch) kinds.push("event");
  // A customer record has no date or person, so the schedule-slot chooser leaves it out.
  if (!scheduleOnly && access.canEditCustomers) kinds.push("customer");
  return kinds;
}
