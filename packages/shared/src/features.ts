/**
 * Company feature switches (Dec 9 2026, Michael: "items that the company using the app can just turn on or off").
 * One list, used by the API (stored per company, enforced on the server), the web settings page and the phone.
 * Core field workflow defaults on; payment and automation features default off until the owner turns them on.
 */
export type FeatureGroup = "Payments" | "Estimates" | "Jobs and scheduling" | "Team and time" | "Customers" | "Communication" | "Tools" | "Optional tools";

export type FeatureSpec = { key: string; label: string; description: string; group: FeatureGroup; defaultOn: boolean };

export const FEATURES = [
  { key: "card_on_file", label: "Save card on file", description: "Save a customer's card (with their OK) and charge it later from the phone.", group: "Payments", defaultOn: false },
  { key: "in_app_card", label: "Type a card in the app", description: "Techs enter the customer's card on the phone instead of sending a pay link.", group: "Payments", defaultOn: false },
  { key: "tap_to_pay", label: "Tap to Pay / card reader", description: "Take a contactless card on the phone or a Bluetooth reader (needs Stripe Terminal).", group: "Payments", defaultOn: false },
  { key: "tips", label: "Tips", description: "Offer 10 / 15 / 20% or a custom tip when a customer pays a card in the field.", group: "Payments", defaultOn: false },
  { key: "payment_signature", label: "Signature on card payments", description: "Customer signs on the phone before a card payment goes through.", group: "Payments", defaultOn: false },
  { key: "refunds", label: "Refunds from the phone", description: "Owners and office staff can refund a payment from the invoice.", group: "Payments", defaultOn: true },
  { key: "auto_invoice", label: "Auto-send invoice on Finish", description: "When a job is finished, create the invoice and send it to the customer.", group: "Payments", defaultOn: false },
  { key: "estimate_signature", label: "Finger signature on estimates", description: "Customer signs with a finger on the phone to approve an estimate in person.", group: "Estimates", defaultOn: true },
  { key: "require_estimate_signature", label: "Require a signature to approve", description: "In-person approvals can't be saved without the customer's signature.", group: "Estimates", defaultOn: false },
  { key: "required_checklists", label: "Techs must finish the checklist", description: "On: required steps must be done before Finish. Off: the checklist is optional for techs.", group: "Jobs and scheduling", defaultOn: true },
  { key: "arrival_windows", label: "Arrival windows", description: "Give customers a window (like 8-10 AM) instead of an exact start time.", group: "Jobs and scheduling", defaultOn: false },
  { key: "recurring_jobs", label: "Recurring jobs", description: "Repeat a job daily, weekly, monthly or yearly, and edit one visit or the series.", group: "Jobs and scheduling", defaultOn: true },
  { key: "service_plans", label: "Service plans", description: "Sell maintenance plans with included visits and automatic billing.", group: "Jobs and scheduling", defaultOn: false },
  { key: "job_templates", label: "Job templates", description: "Start a job from a saved template with lines, checklist and tags filled in.", group: "Jobs and scheduling", defaultOn: true },
  { key: "tasks", label: "Tasks", description: "To-dos with an assignee and due date, with a push when assigned and when due.", group: "Jobs and scheduling", defaultOn: true },
  { key: "calendar_sync", label: "Calendar sync", description: "Each person can subscribe to their SPL schedule in Google or Apple Calendar.", group: "Jobs and scheduling", defaultOn: false },
  { key: "gps_stamps", label: "GPS stamp on clock in/out", description: "Record the phone's location at clock in, clock out, On my way and Start. No background tracking.", group: "Team and time", defaultOn: false },
  { key: "permission_switches", label: "Per-person permissions", description: "Fine-tune what each person can see and do beyond their role.", group: "Team and time", defaultOn: true },
  { key: "team_chat", label: "Team chat", description: "A company-wide chat for your team inside the app.", group: "Team and time", defaultOn: true },
  { key: "customer_portal", label: "Customer portal", description: "Customers get a private link to see their estimates, invoices and plans, pay, and ask for service.", group: "Customers", defaultOn: false },
  { key: "online_booking", label: "Online booking", description: "Take booking requests from your website and booking link.", group: "Customers", defaultOn: true },
  { key: "review_requests", label: "Review requests", description: "Draft a review request after a job is finished.", group: "Communication", defaultOn: true },
  { key: "photo_issues", label: "Photo issues", description: "Flag problems on jobs with photos and track them until fixed.", group: "Tools", defaultOn: true },
  { key: "ai_helper", label: "AI helper (Ask SPL)", description: "The in-app assistant for questions and estimate drafts.", group: "Tools", defaultOn: true },
  { key: "attachments", label: "File attachments", description: "Attach PDFs and documents to jobs, estimates and customers.", group: "Tools", defaultOn: true },
  // Round 2 (Dec 9 2026 afternoon): the rest of the HCP gaps.
  { key: "job_fields", label: "Custom job fields", description: "Add your own fields to every job, like gate type, HOA or square footage.", group: "Jobs and scheduling", defaultOn: true },
  { key: "techs_full_schedule", label: "Techs see the full schedule", description: "Field techs can view everyone's jobs on the schedule (read only, no prices).", group: "Jobs and scheduling", defaultOn: false },
  { key: "batch_invoicing", label: "Batch invoices", description: "Put several finished jobs for one customer on a single invoice.", group: "Payments", defaultOn: true },
  { key: "late_fees", label: "Late fees", description: "Add a late fee to unpaid invoices after the due date and a grace period.", group: "Payments", defaultOn: false },
  { key: "hide_material_lines", label: "Hide material lines from customers", description: "Customers see one Materials line instead of each material on estimates and invoices.", group: "Estimates", defaultOn: false },
  { key: "estimate_checklists", label: "Checklists on estimates", description: "Run a checklist during the estimate visit, like a site inspection.", group: "Estimates", defaultOn: true },
  { key: "merge_customers", label: "Merge duplicate customers", description: "Combine two customer records, with all their jobs, estimates and invoices.", group: "Customers", defaultOn: true },
  { key: "customer_contacts", label: "Extra contacts and billing address", description: "Company name, billing address and more than one contact per customer.", group: "Customers", defaultOn: true },
  { key: "contacts_import", label: "Import from phone contacts", description: "Fill a new customer from a contact on the phone.", group: "Customers", defaultOn: true },
  { key: "mobile_reports", label: "Reports on the phone", description: "Revenue, profit, job and estimate reports in the phone app (owners and admins).", group: "Tools", defaultOn: true },
  { key: "tech_leaderboard", label: "Tech leaderboard", description: "Rank the team by jobs finished, hours and (for owners) revenue.", group: "Team and time", defaultOn: false },
  { key: "team_map", label: "Team map", description: "See each person's last GPS stamp on a map. Needs GPS stamps; no background tracking.", group: "Team and time", defaultOn: false },
  { key: "photo_markup", label: "Draw on photos", description: "Circle, arrow and mark up job and estimate photos.", group: "Tools", defaultOn: true },
  { key: "spanish", label: "Spanish (Español)", description: "Each person can switch the phone app to Spanish in Account.", group: "Team and time", defaultOn: true },
  { key: "biometric_unlock", label: "Fingerprint or face unlock", description: "Each person can lock the phone app with their fingerprint or face.", group: "Team and time", defaultOn: true },
  { key: "delivery_alerts", label: "Alert when a text or email fails", description: "Push the office when a customer text or email couldn't be delivered.", group: "Communication", defaultOn: true },
  // Optional field tools (Dec 2026). Off hides every button, panel, and customer widget for that tool.
  { key: "goodBetterBest", label: "Good / Better / Best packages and add-ons", description: "Offer Good, Better, and Best packages plus optional add-ons on estimates.", group: "Optional tools", defaultOn: true },
  { key: "flakeColorPicker", label: "Flake / color swatch picker", description: "Let the homeowner pick a flake or color swatch before they approve.", group: "Optional tools", defaultOn: true },
  { key: "financingCalculator", label: "Customer financing", description: "Show a financing prequalification link on estimates, the PDF, and customer messages.", group: "Optional tools", defaultOn: true },
  { key: "aiFloorVisualizer", label: "AI Floor and Job Visualizer", description: "Preview a coated floor from a bare-concrete photo on estimates, leads, and jobs.", group: "Optional tools", defaultOn: true },
  { key: "satelliteArMeasuring", label: "Satellite and AR measuring", description: "Measure areas from satellite or the phone camera and fill estimate quantities.", group: "Optional tools", defaultOn: true },
  { key: "voiceToEstimate", label: "Walk and Talk voice-to-estimate", description: "Turn a spoken or pasted walkthrough into price-book estimate lines.", group: "Optional tools", defaultOn: true },
  { key: "beforeAfterMarketing", label: "Before/After marketing and reviews", description: "Build Before/After collages, social drafts, and after-photo review requests.", group: "Optional tools", defaultOn: true },
  { key: "routeDispatchTracker", label: "Smart route dispatch and On My Way tracker", description: "Optimize a day's stop order and share a live On My Way tracking link.", group: "Optional tools", defaultOn: true },
  { key: "unopenedEstimateFollowUp", label: "24-hour unopened estimate follow-up", description: "List estimates still unopened after 24 hours and send a reminder.", group: "Optional tools", defaultOn: false },
  { key: "publicFloorVisualizer", label: "Public Floor Visualizer", description: "Public white-label floor visualizer for homeowners, with lead capture into Leads. Concrete coating companies only.", group: "Optional tools", defaultOn: true },
  { key: "changeOrders", label: "Change orders with customer e-sign", description: "Create job change orders, capture a customer signature, and update the job total.", group: "Optional tools", defaultOn: false },
  { key: "quickbooksSync", label: "QuickBooks Online sync", description: "Connect QuickBooks Online and sync customers, estimates, invoices, and payments.", group: "Optional tools", defaultOn: false },
  { key: "lightningStormSafety", label: "Lightning & Storm Safety", description: "Warn crews when lightning nears today's jobs, with a radius and 30-minute all-clear.", group: "Optional tools", defaultOn: false },
] as const satisfies readonly FeatureSpec[];

export type FeatureKey = (typeof FEATURES)[number]["key"];
export type CompanyFeatures = Record<FeatureKey, boolean>;

export const FEATURE_KEYS = FEATURES.map((item) => item.key) as FeatureKey[];

export function isFeatureKey(value: unknown): value is FeatureKey {
  return typeof value === "string" && (FEATURE_KEYS as string[]).includes(value);
}

export function defaultFeatures(): CompanyFeatures {
  return Object.fromEntries(FEATURES.map((item) => [item.key, item.defaultOn])) as CompanyFeatures;
}

/** Stored overrides on top of the defaults. Unknown keys are ignored. Dependent switches are forced off with their parent. */
export function resolveFeatures(stored: Partial<Record<string, unknown>> | null | undefined): CompanyFeatures {
  const out = defaultFeatures();
  for (const key of FEATURE_KEYS) {
    const value = stored?.[key];
    if (typeof value === "boolean") out[key] = value;
  }
  if (!out.estimate_signature) out.require_estimate_signature = false;
  if (!out.gps_stamps) out.team_map = false;
  return out;
}

export function featureGroups(): { group: FeatureGroup; items: FeatureSpec[] }[] {
  const groups: { group: FeatureGroup; items: FeatureSpec[] }[] = [];
  for (const item of FEATURES as readonly FeatureSpec[]) {
    let entry = groups.find((g) => g.group === item.group);
    if (!entry) groups.push((entry = { group: item.group, items: [] }));
    entry.items.push(item);
  }
  return groups;
}
