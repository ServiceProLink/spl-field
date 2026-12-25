import { FEATURE_ARTICLES } from "./helpGuideFeatures";
/**
 * Ask's how-to guide for the ServiceProLink Field app.
 *
 * Every article points at a real screen (`href`) and uses the app's real button and menu labels in
 * "double quotes". test/askHelpGuide.test.ts keeps this honest: it fails if an href has no page in
 * apps/web, if a quoted label no longer appears anywhere in the web app, or if a new staff screen has
 * no article. Update this file when a screen changes.
 */

export type Audience = "everyone" | "office" | "owner" | "platform";

/**
 * Things that are switched on or off per server. A flag-off feature still has its article, but Ask answers
 * "that's not turned on yet" instead of giving steps, so it never describes a button the person can't see.
 *  payments        Online card/bank payments (Stripe). Off on a server with no Stripe keys.
 *  existingStripe  The "Connect your existing Stripe account" button (needs the Stripe Connect client id).
 *  satellite       "Measure from satellite" on an estimate (hidden on live until the map-imagery decision).
 *  phase2          Expenses, time clock, timesheets, profit, reporting, accounting, AI rep and route planning.
 */
export type Flag = "payments" | "existingStripe" | "satellite" | "phase2";
export type CapabilitySnapshot = { payments: "off" | "demo" | "stripe"; existingStripe: boolean; satellite: boolean; phase2: boolean; outbound: boolean; signupOpen: boolean; demo: boolean };
export const ALL_ON: CapabilitySnapshot = { payments: "stripe", existingStripe: true, satellite: true, phase2: true, outbound: true, signupOpen: true, demo: false };

export function flagOn(flag: Flag, caps: CapabilitySnapshot): boolean {
  if (flag === "payments") return caps.payments !== "off";
  return Boolean(caps[flag]);
}

/** A step or note. An object form is only shown when its flag is on for the server Ask is running on. */
export type HelpLine = string | { text: string; requires: Flag };
export const lineText = (line: HelpLine): string => (typeof line === "string" ? line : line.text);
export const visibleLines = (lines: HelpLine[] | undefined, caps: CapabilitySnapshot): string[] => (lines ?? []).filter((line) => typeof line === "string" || flagOn(line.requires, caps)).map(lineText);

export type HelpArticle = {
  id: string;
  title: string;
  area: string;
  href: string;
  /** Other screens this article covers, so the coverage test knows about them. */
  alsoCovers?: string[];
  audience: Audience;
  keywords: string[];
  steps: HelpLine[];
  notes?: HelpLine[];
  /** Every flag here must be on, or Ask says it's not turned on yet. */
  requires?: Flag[];
  /** One sentence on what the feature does once it's on. Shown with "not turned on yet". */
  whenOn?: string;
  /** True when the feature texts or emails customers. If this server isn't delivering messages yet, Ask adds a note. */
  sends?: boolean;
  /** Article ids that usually come next, shown as "Next: ...". */
  next?: string[];
};

const BASE_ARTICLES: HelpArticle[] = [
  // ---------- Customer texting (message center) ----------
  {
    id: "inbox-texting",
    title: "Text customers from the Inbox",
    area: "Inbox",
    href: "/inbox",
    audience: "everyone",
    keywords: ["inbox", "text", "texts", "sms", "message", "messages", "reply", "chat", "conversation", "mms", "photo", "unread"],
    steps: [
      "Open \"Inbox\" (the Inbox tab on the phone). Each customer has one conversation with every text: yours, automatic ones (estimate sent, on my way, reminders, invoices and receipts) and the customer's replies.",
      "Use \"All\" or \"Unread\", or search by name, phone or words in a message. Search also finds customers who have never been texted, and a full phone number can start a new text.",
      "Open a conversation, type your text (or tap a quick reply), add a \"Photo\" if you like, and tap \"Send\".",
      "From a customer, job or estimate, tap \"Message\" to jump straight to that customer's conversation.",
    ],
    notes: [
      "When a customer replies, the people on their job and the office get a phone notification. Tapping it opens the conversation.",
      "Field techs only see conversations for customers on their own jobs.",
      "A customer who replies STOP is opted out, and the app won't text them again.",
    ],
    sends: true,
  },
  // ---------- Customers ----------
  {
    id: "customer-add",
    title: "Add a customer",
    area: "Customers",
    href: "/customers/new",
    alsoCovers: ["/customers"],
    audience: "office",
    keywords: ["add customer", "new customer", "create customer", "customer list", "customers"],
    steps: ["Click \"+ Create\" at the top of the left menu, then \"Customer\" (or open \"Customers\").", "Fill in first name, last name, phone, email and address.", "Click \"Save customer\"."],
    notes: ["Saving a customer never texts or emails them."],
  },
  {
    id: "customer-edit",
    title: "Edit or delete a customer",
    area: "Customers",
    href: "/customers",
    alsoCovers: ["/customers/[id]"],
    audience: "office",
    keywords: ["edit customer", "change customer", "update phone", "update address", "delete customer", "remove customer", "customer history", "customer profile"],
    steps: ["Open \"Customers\" and click the customer's name.", "Click \"Edit customer\", change the details, then \"Save customer\".", "To delete, click \"Delete\" on the customer page. The confirm box lists the estimates, jobs and unpaid invoices that go with it. Click \"Delete\" again to confirm."],
    notes: ["Deleted customers go to Settings > \"Recently deleted\" and can be restored.", "A customer with a recorded payment can't be deleted. Field techs can't edit or delete customers."],
  },
  // ---------- Estimates & price book ----------
  {
    id: "estimate-create",
    title: "Create an estimate (lines, options, job type, flake color)",
    area: "Estimates",
    href: "/estimates/new",
    alsoCovers: ["/estimates", "/estimates/[id]"],
    audience: "office",
    keywords: ["estimate", "estimates", "quote", "new estimate", "create estimate", "make an estimate", "proposal", "line items", "add line", "option", "options", "estimator"],
    steps: [
      "Click \"+ Create\" then \"Estimate\" (or \"Create estimate\" on the Estimates page).",
      "Enter the customer's name, phone and email, a \"Summary\", the \"Job type\" (more than one is fine), the \"Lead source\" and the \"Estimator\", then click \"Save estimate\". Nothing is sent to the customer.",
      "On the estimate, pick an item under \"Add from price book\" (or type your own name), set the quantity, and click \"Add line\". Pick the \"Color or flake option\" when the item has one.",
      "Click \"Save lines\" to keep your changes. Use \"Add option\" for a second choice, and \"Rename\" or \"Remove option\" to tidy options.",
      "When it's right, click \"Review & send\".",
    ],
    notes: ["Unit cost and profit on the estimate are owner-only and never appear on the customer view, PDF, text or email."],
    next: ["estimate-project-type", "estimate-discount-deposit", "estimate-send"],
  },  {
    id: "estimate-delete",
    title: "Delete an estimate",
    area: "Estimates",
    href: "/estimates",
    audience: "office",
    keywords: ["delete estimate", "remove estimate", "trash estimate"],
    steps: ["Open the estimate.", "Click \"Delete\" next to \"Review & send\".", "Check what the confirm box says, then click \"Delete\". Use \"Undo\" right away if it was a mistake."],
    notes: ["It goes to Settings > \"Recently deleted\". An estimate with a paid deposit can't be deleted."],
  },
  {
    id: "estimate-won",
    title: "Mark an estimate as a won job",
    area: "Estimates & pipeline",
    href: "/pipeline",
    audience: "office",
    keywords: ["won", "win", "won job", "mark as won", "sold", "close the sale", "convert to job", "copy to job", "estimate to job", "approve estimate"],
    steps: ["On the estimate page, click \"Mark as won job\" (top right). Or, on the customer page, click \"Mark as won job\" next to the estimate under \"Estimates\". Or, on \"Pipeline\" > Estimates, click \"Won job\" on the card, open the card menu and pick \"Move to\" > Won Job, or drag the card into the Won Job column.", "Read the confirm box and click \"Mark as won job\".", "The estimate is approved, a job is created ready to schedule, and the card moves to Won Job. Click \"Open job\" to schedule it."],
    notes: ["To reverse it, click \"Undo\" in the same box, or \"Move back\" later (on the estimate's green Won job bar, the customer page, or by moving the card out of Won Job). Move back is blocked once the crew starts the job or a payment is recorded.", "Field techs can't mark estimates won. Nobody is texted or emailed."],
  },
  {
    id: "price-book",
    title: "Manage the price book",
    area: "Price book",
    href: "/price-book",
    audience: "office",
    keywords: ["price book", "pricebook", "services", "materials", "prices", "add item", "archive item", "unit price", "unit cost"],
    steps: ["Open \"Price book\" in the left menu (it's also in Settings as \"Price book and cost book\").", "Switch between \"Service\" and \"Material\" with the tabs and filter with \"All categories\".", "Click \"Edit\" on a row to change the name, price or options. Click \"Archive\" to hide an item from estimate pickers (\"Show archived\" brings it back into view), or \"Delete\" to move it to Recently deleted."],
    notes: ["Unit cost shows only to the owner. You need the \"View and manage the price book\" permission to change items."],
  },
  // ---------- Pipeline ----------
  {
    id: "estimate-won-undo",
    title: "Undo a won job (Move back)",
    area: "Estimates & pipeline",
    href: "/estimates",
    audience: "office",
    keywords: ["undo won", "undo a won", "unmark won", "move back", "reverse won", "not won", "mistake won", "undo won job", "take back won", "won job back", "move a won", "won back", "un-win"],
    steps: ["Right after marking it won, click \"Undo\" in the same box.", "Later: open the estimate and click \"Move back\" on the green Won job bar (also on the customer page next to the estimate).", "Or on \"Pipeline\" > Estimates, move the card out of Won Job with \"Move to\" or by dragging it."],
    notes: ["The estimate goes back to the stage and approval it had. If marking it won created a job that hasn't started, that job moves to \"Recently deleted\".", "Move back is blocked once the crew starts the job or a payment is recorded."],
  },
  {
    id: "pipeline",
    title: "Use the pipeline (swipe between stages)",
    area: "Pipeline",
    href: "/pipeline",
    audience: "office",
    keywords: ["pipeline", "stages", "swipe", "slide", "board", "kanban", "move card", "move a card", "card back", "drag", "stage", "columns"],
    steps: ["Open \"Pipeline\" and pick Leads, Estimates or Jobs.", "On a phone, swipe the board sideways. On any screen, use the ‹ › arrows or tap a stage name in the row of stage tabs to jump to it.", "Move a card with its menu (\"Move to …\") or drag it to another column on a computer. \"Table\" shows the same cards as a list."],
    notes: ["Estimate stages: Unscheduled, Scheduled, In Progress, Completed, Sent, Awaiting approval, Customer approved, Pro approved, Won Job, Lost."],
  },
  {
    id: "leads",
    title: "Work the leads list",
    area: "Leads",
    href: "/leads",
    audience: "office",
    keywords: ["leads list", "lead list", "edit lead", "lead value", "lead source", "new lead", "take over", "delete lead"],
    steps: ["Open \"Leads\" in the left menu (it's also the Leads tab on \"Pipeline\").", "Filter with \"All sources\" to see one source.", "Click \"Edit\" on a lead to change name, phone, email, address, notes or value, then \"Save lead\".", "If the AI rep is talking to the lead, click \"Take over\" to answer yourself."],
    notes: ["Deleting a lead asks you to confirm and it goes to \"Recently deleted\"."],
  },
  // ---------- Jobs & schedule ----------
  {
    id: "job-create",
    title: "Create, edit or delete a job",
    area: "Jobs",
    href: "/jobs/new",
    alsoCovers: ["/jobs", "/jobs/[id]"],
    audience: "office",
    keywords: ["job", "new job", "create job", "edit job", "delete job", "job details", "job notes", "photos"],
    steps: ["Click \"+ Create\" then \"Job\" (or \"Create job\" on \"Jobs\" in the left menu). Fill it in and click \"Save job\".", "On a job, click \"Edit job\" to change the title, amount, address, times, gate code or office notes, then \"Save job\".", "To delete, click \"Delete\" on the job and confirm. Clock-in hours and expenses are kept."],
    notes: ["Crew can add notes and photos and edit or delete their own. Jobs with a recorded payment can't be deleted."],
  },
  {
    id: "dispatch-timeline",
    title: "Dispatch timeline and schedule views",
    area: "Schedule",
    href: "/schedule",
    audience: "office",
    keywords: ["schedule", "calendar", "dispatch", "timeline", "hourly", "who is working", "assign", "reschedule", "drag", "week view", "day view"],
    steps: ["Open \"Schedule\". Owners and dispatchers land on \"Dispatch timeline (hourly)\": one row per person, hours across the top, plus an \"Unassigned\" row.", "Switch range with \"Day\", \"3-day\" or \"Week\". Other views: \"Month\", \"Work week\", \"List\", \"Dispatch\" and \"Schedule week\".", "Click a block to open it. Drag a block to another time or person to reschedule; the app warns about overlaps.", "Use \"Calendar settings\" for business hours, US holidays and capacity."],
  },
  {
    id: "route-day-map",
    title: "Route scheduling, territories and the day map",
    area: "Schedule",
    href: "/schedule",
    alsoCovers: ["/booking"],
    audience: "office",
    requires: ["phase2"],
    whenOn: "Rank open visit times by who is already nearby, and see the day on a map.",
    keywords: ["route", "routing", "territory", "territories", "map", "day map", "drive time", "best times", "optimize", "estimator area", "home base", "zip"],
    steps: ["Set territories in Settings > \"AI rep\" under \"Estimators and territories (route-based scheduling)\": click \"Add estimator\", enter the home base and the towns or ZIPs they cover, then \"Save estimators\".", "On an estimate, click \"Best times & map\" to rank open times by who is already nearby that day, and book one.", "On \"Schedule\", switch to \"Map\" to see the day's stops, and use \"Optimize Route\" for a drive-time order, then \"Apply Order\"."],
  },
  {
    id: "events",
    title: "Add, edit or delete a calendar event",
    area: "Schedule",
    href: "/events/new",
    alsoCovers: ["/events/[id]"],
    audience: "office",
    keywords: ["event", "block time", "meeting", "day off", "calendar event"],
    steps: ["Click \"+ Create\" then \"Event\". Add a name, times and person, then \"Save event\".", "Open an event from the schedule and click \"Edit event\" or \"Delete\"."],
  },
  // ---------- Time ----------
  {
    id: "time-clock",
    title: "Clock in, take a break and clock out",
    area: "Time clock",
    href: "/time",
    audience: "everyone",
    requires: ["phase2"],
    whenOn: "Crew clock in and out, take breaks and request time changes.",
    keywords: ["clock in", "clock out", "time clock", "break", "lunch", "hours", "punch", "missed time", "forgot to clock"],
    steps: ["Open \"Time clock\".", "Pick the job (or \"No job (shop, travel, office)\") and click \"Clock in\". \"Stamp my location\" records where you are.", "Click \"Start break\" and \"End break\" for breaks.", "Click \"Clock out\" at the end of the day.", "Forgot? Use \"Add missed time\" or \"Request a change\". The office approves it."],
  },
  {
    id: "timesheets",
    title: "Approve and fix timesheets",
    area: "Timesheets",
    href: "/timesheets",
    audience: "office",
    requires: ["phase2"],
    whenOn: "Approve and fix team hours.",
    keywords: ["timesheet", "timesheets", "approve hours", "payroll hours", "overtime", "edit hours", "team hours"],
    steps: ["Open \"Timesheets\". \"Team hours\" shows each person for the week.", "Click a person to see entries. Use \"Approve\", \"Unapprove\", \"Edit\" (a reason is required) or \"History\".", "Click \"Add time\" for a missed shift. Pending crew requests show at the top with \"Approve\" and \"Reject\"."],
    notes: ["Pay rates and labor cost are owner-only. A running shift can't be deleted until the person clocks out."],
  },
  // ---------- Money ----------
  {
    id: "expenses",
    title: "Log or edit an expense",
    area: "Expenses",
    href: "/expenses",
    audience: "everyone",
    requires: ["phase2"],
    whenOn: "Log what you spend on jobs and overhead, with receipt photos.",
    keywords: ["expense", "expenses", "receipt", "log expense", "spent", "materials receipt", "fuel"],
    steps: ["Open \"Expenses\".", "Fill in date, vendor, category, amount and job (or \"Overhead (no job)\"), add a receipt photo, then click \"Save expense\".", "Click \"Edit\" on a row to change it (then \"Save changes\"), or \"Delete\" to remove it."],
    notes: ["Crew see only the expenses they logged. Owners see every expense."],
  },
  {
    id: "profit",
    title: "See job profit and the profit page",
    area: "Profit (owner)",
    href: "/profit",
    audience: "owner",
    requires: ["phase2"],
    whenOn: "See revenue, costs and profit by job and by period.",
    keywords: ["profit", "margin", "job profit", "job costing", "how much did we make", "labor cost", "materials cost"],
    steps: ["Open \"Profit\" (owner only). Pick a period to see revenue, materials, labor, expenses and profit, with each job listed.", "On a job, the \"Job profit\" panel shows that job's numbers. Use \"Add cost\" or \"Pull material cost from estimate\".", "Click \"Export CSV\" to download, or \"Log an expense\"."],
    notes: ["Only the owner (or anyone given \"See job costing margins\") sees profit, unit cost and margins."],
  },
  {
    id: "invoices",
    title: "Create an invoice and record or collect payment",
    area: "Invoices",
    href: "/invoices",
    alsoCovers: ["/invoices/[id]"],
    audience: "office",
    sends: true,
    keywords: ["invoice", "invoices", "create invoice", "send invoice", "pay now", "pay now link", "record payment", "cash", "check", "collect payment", "edit invoice", "unpaid"],
    steps: [
      "On a finished job click \"Create invoice\" (or use \"Create invoice\" under \"Completed jobs without an invoice\" on \"Invoices\").",
      { text: "On the invoice click \"Send Pay now link\" to text and email the customer a link to the pay page. They pay by card or bank there.", requires: "payments" },
      "For cash or a check, use \"Record cash or check\", fill in the amount (and check number), then click \"Record payment\".",
      "Click \"Edit invoice\" to change the title, due date or lines. Lines lock once any payment is recorded.",
    ],
    notes: [
      "Paid-in-full invoices show \"Paid in full\". \"Payment history\" lists every payment.",
      { text: "Card and bank payments only work after you connect Stripe in Settings > \"Payments\".", requires: "payments" },
    ],
    next: ["job-balance-link"],
  },  // ---------- AI rep & reviews ----------
  {
    id: "ai-rep",
    title: "AI rep: auto-send vs office approves, and pending bookings",
    area: "AI rep",
    href: "/settings/ai-rep",
    alsoCovers: ["/ai-rep"],
    audience: "office",
    requires: ["phase2"],
    whenOn: "An AI assistant answers new leads by text and books visits, with office approval if you want it.",
    keywords: ["ai rep", "auto send", "auto-send", "approve replies", "office approves", "pending confirmation", "holds", "booking", "take over", "lead replies"],
    steps: ["Go to Settings > \"AI rep\". Under \"AI replies\" choose \"Auto-send\" or \"Office approves each reply\", pick the tone and hours, then \"Save rules\".", "Open \"AI rep\" in the left menu to see conversations. With office approval, drafts show \"Approve\", \"Edit\" and \"Discard\". Click \"Take over\" to reply yourself and \"Hand back to AI\" when done.", "Times the AI is holding show as Pending confirmation. Click \"Confirm\", \"Reschedule\" or \"Decline\"."],
    notes: ["Every AI message goes to the outbox. In the demo nothing reaches a real person."],
  },
  {
    id: "review-requests",
    title: "Review requests after a job",
    area: "Reviews",
    href: "/settings/ai-rep",
    alsoCovers: ["/templates", "/settings/notifications"],
    audience: "office",
    requires: ["phase2"],
    whenOn: "Ask customers for a review after each completed job.",
    keywords: ["review", "reviews", "google review", "review request", "ask for review"],
    steps: ["Go to Settings > \"Company\" and save your Google Review URL.", "On a finished job, open Marketing and tap \"Send Review Request\". A customer is asked once.", "Go to Settings > \"AI rep\" and tick \"Send a review request when a job is complete\" if you also want the automatic request.", "Edit the wording in \"Message templates\" (Review request template) and click \"Save\". While outbound is off the request waits in the outbox."],
  },
  // ---------- Edit/delete ----------
  {
    id: "trash",
    title: "Recently deleted (restore or delete forever)",
    area: "Settings",
    href: "/settings/trash",
    audience: "everyone",
    keywords: ["trash", "recently deleted", "restore", "undelete", "recover", "deleted by mistake", "delete forever", "undo delete"],
    steps: ["Go to Settings > \"Recently deleted\".", "Find the item and click \"Restore\". It comes back with everything deleted with it.", "Owners can click \"Delete forever\" to remove it permanently."],
    notes: ["Crew see only items they deleted themselves."],
  },
  // ---------- HCP parity (Dec 2026) ----------
  {
    id: "features",
    title: "Turn app features on or off (save card, finger signature, tips, team chat…)",
    area: "Settings",
    href: "/settings/features",
    audience: "office",
    keywords: ["features", "turn on", "turn off", "enable", "disable", "save card", "card on file", "finger signature", "sign with finger", "tips", "tap to pay", "team chat", "tasks", "service plans", "customer portal", "calendar sync", "gps stamp", "arrival window", "recurring jobs", "auto invoice", "good better best", "flake picker", "financing", "visualizer", "satellite", "walk and talk", "before after", "route dispatch", "unopened"],
    steps: ["Go to Settings > \"Features\". On the phone it's More > \"Features\".", "Flip the switch next to a feature. It changes for everyone in your company on the web and in the phone app.", "Only the owner can change switches. Everyone else sees which ones are on.", "Optional tools such as Good / Better / Best, Visualize Floor, Walk & Talk, and route tracking hide completely when they are off.", "When \"Public Floor Visualizer\" is on, Settings also shows \"Public visualizer\" with the public URL, embed snippet, and optional custom subdomain."],
    notes: ["Payment and automation features start off. Core features like recurring jobs, tasks and team chat start on.", "Unopened estimate follow-up starts off. Other optional field tools start on.", "Tap to Pay needs Stripe Terminal before it can take real cards.", "A Visualizer Only setup leaves Public Floor Visualizer on and turns the other optional CRM and estimating tools off."],
  },
  {
    id: "job-fields",
    title: "Custom job fields (gate type, square feet, HOA approval…)",
    area: "Settings",
    href: "/settings/job-fields",
    audience: "office",
    keywords: ["job fields", "custom fields", "custom field", "required field", "gate type", "square feet", "hoa"],
    steps: ["Go to Settings > \"Job fields\". On the phone it's More > \"Job fields\".", "Tap \"Add a field\", name it, pick a type (text, number, date, list or yes/no) and choose whether it's required.", "Crews fill the fields in on the job page under \"Job fields\". A required field must be filled before Finish."],
    notes: ["Turn custom job fields on or off in Settings > Features."],
  },
  {
    id: "job-checklist-edit",
    title: "Job checklist: edit the steps and make it optional for techs",
    area: "Settings",
    href: "/checklists",
    audience: "office",
    keywords: ["job checklist", "checklist", "checklist steps", "optional checklist", "require checklist", "techs must finish", "edit checklist", "reorder steps"],
    steps: ["Go to Settings > \"Job checklist\". On the phone it's More > \"Job checklist\".", "Rename a step, change its instructions, mark it \"Required\" or optional, add a step with \"Add step\", remove one, or move steps up and down. Tap \"Save checklist\".", "To let techs finish a job without doing the checklist, turn off \"Techs must finish the checklist\" at the top. The checklist stays on the job as an optional guide.", "Leave \"Also update jobs that are open right now\" on to push your changes to open jobs. Steps a tech already checked off, read or photographed stay."],
    notes: ["Only the owner can change the \"Techs must finish the checklist\" switch (it's the same switch as in Settings > Features). Crew can't edit the checklist."],
  },
  {
    id: "ai-knowledge",
    title: "What the AI knows about your business (AI knowledge)",
    area: "Settings",
    href: "/settings/ai-knowledge",
    audience: "owner",
    keywords: ["ai knowledge", "train the ai", "teach the ai", "what does the ai know", "ai prompt", "ai instructions", "customer guide", "business knowledge", "train ask spl"],
    steps: ["Go to Settings > \"AI knowledge\" (owner only).", "\"Business knowledge\" is what your staff can ask about: your services, products, process, warranty, terms and team. Don't put prices here.", "\"Pricing notes\" is extra internal price information. Only people who can see prices get it, and your live price book is added automatically.", "\"Customer guide\" is the rules for anything written to your customers: tone, what never to promise, whether prices may be quoted, your review link. Text suggestions, lead reply drafts and the AI rep follow it.", "Tap \"Save\". The change applies to the next question or draft."],
    notes: ["Each company only ever sees and uses its own knowledge. Nothing here is shared with other companies. How the app and ServiceProLink billing work is already built in for everyone.", "The AI never gets unit cost, margins or profit from these fields."],
  },
  {
    id: "late-fees",
    title: "Late fees on overdue invoices",
    area: "Invoices",
    href: "/settings/late-fees",
    audience: "office",
    keywords: ["late fee", "late fees", "overdue", "past due", "waive", "penalty"],
    steps: ["Turn on \"Late fees\" in Settings > Features (it starts off).", "Go to Settings > \"Late fees\" and set a dollar amount or a percent, the grace days and whether it repeats every 30 days.", "Sent invoices still unpaid after the due date plus the grace days get the fee. On an invoice in the phone app you can tap \"Add late fee\" or \"Waive late fee\"."],
    notes: ["SPL never texts or emails the customer about a late fee. It shows on the invoice."],
  },
  {
    id: "round2-phone-tools",
    title: "Phone tools: one invoice for several jobs, merge duplicates, reports, photo markup, Spanish, fingerprint unlock",
    area: "Phone app",
    href: "/settings/features",
    audience: "office",
    keywords: ["batch invoice", "one invoice", "several jobs", "merge", "duplicate", "reports on phone", "leaderboard", "markup", "draw on photo", "spanish", "español", "fingerprint", "face unlock", "import contacts", "estimate checklist", "checklist pdf", "team schedule", "invite"],
    steps: ["One invoice for several jobs: open the customer on the phone and tap \"One invoice\" under Jobs not invoiced yet.", "Duplicates: on the customer page tap \"Merge here\" next to a possible duplicate. The duplicate goes to Recently deleted.", "Reports: More > \"Reports\" shows the summary, cost and profit (if you can see costs) and the \"Leaderboard\".", "Photo markup: open a photo and tap \"Mark up\" to draw on it. The original photo isn't changed.", "Spanish and fingerprint: Account > choose \"Español\" or tap \"Unlock with fingerprint or face\".", "New customer: tap \"Import from contacts\". Estimates: tap \"Add checklist\", then \"Checklist PDF\". Team: tap \"Invite someone\" to share an invite link."],
    notes: ["Each of these has its own switch in Settings > Features."],
  },
  {
    id: "customer-portal",
    title: "Customer portal: share a private link and see service requests",
    area: "Customers",
    href: "/settings/portal-requests",
    alsoCovers: ["/portal/[token]"],
    audience: "office",
    keywords: ["customer portal", "portal link", "client hub", "customer login", "service request", "request service", "portal requests"],
    steps: ["Turn on \"Customer portal\" in Settings > \"Features\".", "In the phone app open the customer and tap \"Share link\". The customer sees upcoming visits, estimates, invoices with pay buttons, and plans.", "Requests they send show up in Settings > \"Portal requests\". Click \"Mark handled\" when you've followed up."],
    notes: ["Tap \"New link\" to stop an old link from working."],
  },
  // ---------- Team ----------
  {
    id: "crews",
    title: "Crews: create, rename, delete, add people, pick a lead",
    area: "Team",
    href: "/settings/crews",
    audience: "office",
    keywords: ["crew", "crews", "create crew", "new crew", "rename crew", "delete crew", "add to crew", "remove from crew", "crew lead", "lead", "field team", "team"],
    steps: [
      "Go to Settings > \"Crews\".",
      "Type a crew name (and pick a lead if you like), then click \"Create crew\".",
      "On the crew card, use \"Add someone…\" to add people, \"Make lead\" to pick the lead, and \"Remove\" to take someone off.",
      "Change the name in the box at the top of the card and click \"Save name\".",
      "\"Delete crew\" works once the crew has no open jobs. Move its jobs to another crew or person first.",
    ],
    notes: ["In the crew app, each person sees the jobs for their crew plus any job assigned to them personally.", "Only your own company's people can be added. Owners and office staff can change crews."],
  },
  {
    id: "users-roles",
    title: "Add your team: users, roles and permissions",
    area: "Team",
    href: "/team",
    alsoCovers: ["/settings/roles", "/invite/[token]"],
    audience: "owner",
    keywords: ["users", "user", "team", "employee", "staff", "role", "roles", "permissions", "invite", "add user", "add employee", "add my crew", "add crew members", "add my team", "dispatcher", "office staff", "technician", "field tech", "crew"],
    steps: [
      "Open \"Settings\" > \"Setup checklist\" and go to the \"Invite your team\" step. Enter their \"Name\", \"Email\" and \"Role\" (\"Office\", \"Crew lead\" or \"Crew member\"), then click \"Invite\".",
      "Each invite is a link that sets their password. Copy the link and send it to them yourself. On the link they click \"Set password and sign in\". Click \"Done with team\" when finished.",
      "\"Team\" in the left menu lists everyone (\"Team members\") with their role and whether they're active.",
      "To change what a role can do, go to Settings > \"Team and permissions\", tick the boxes and click \"Save permissions\".",
      "To group field techs into crews, go to Settings > \"Crews\".",
    ],
    notes: ["Roles: Admin / Owner, Office staff (dispatcher), Field tech (crew lead / crew member).", "Everyone signs in with their own email and password. Crew use the same sign-in on the phone app.", "There's no button to deactivate a user on these screens yet."],
    next: ["crews", "crew-app"],
  },  // ---------- Company & billing ----------
  {
    id: "multi-company",
    title: "Switch between companies",
    area: "Account",
    href: "/settings",
    alsoCovers: ["/login"],
    audience: "everyone",
    keywords: ["switch company", "multiple companies", "another company", "multi company", "pick a company"],
    steps: ["Click the company name at the top of the left menu, pick the other company, then \"Switch\".", "When you sign in with access to more than one, you'll see \"Pick a company\"."],
    notes: ["Each company's customers, jobs, settings and Ask answers stay separate."],
  },
  {
    id: "billing",
    title: "Your ServiceProLink plan and billing",
    area: "Billing",
    href: "/settings/billing",
    alsoCovers: ["/platform"],
    audience: "owner",
    keywords: ["billing", "plan", "subscription", "trial", "free month", "free trial", "days left", "free access", "partner", "cancel plan", "cancel trial", "card on file", "add card", "invoice history"],
    steps: ["Go to Settings > \"ServiceProLink plan\".", "The top box shows whether the free month has started. It starts when texting is turned on for the account. Once it has started, the box shows the days left, whether a card is on file, and what the first bill will be. Use \"Cancel before the first bill\" to cancel with no charge (you keep access to the end of the trial) or \"Keep my plan\" to undo it.", "Use \"Manage card and invoices\" to change the card, or \"Cancel plan\" to stop a paid plan.", "Free or partner access is granted by SPL admin (\"Give free access\" on the SPL admin page)."],
    notes: ["Only an owner can change the plan.", "The first month is free (30 days). The clock starts when texting is turned on for the account. Billing starts the day after the trial ends unless you cancel before then. ServiceProLink helps you load your price book and crew during the trial."],
  },
  {
    id: "hcp-import",
    title: "Import from Housecall Pro (or CSV)",
    area: "Import",
    href: "/settings/import",
    audience: "owner",
    keywords: ["import", "housecall", "hcp", "csv import", "jobber", "move data", "migrate"],
    steps: ["Go to Settings > \"Import your data\".", "Choose Housecall Pro API key or CSV exports. For the key, paste it and click \"Save key\", then \"Test (read-only)\".", "Click \"Preview (dry run)\" to check, then \"Import\". \"Roll back\" undoes a whole import."],
    notes: ["Nothing is ever changed in Housecall Pro. Duplicates are merged by phone or email."],
  },
  {
    id: "accounting",
    title: "QuickBooks / Wave and CSV export",
    area: "Accounting",
    href: "/settings/accounting",
    audience: "owner",
    requires: ["phase2"],
    whenOn: "Sync to QuickBooks or Wave and export your ledger as CSV.",
    keywords: ["quickbooks", "wave", "accounting", "export", "csv", "ledger", "sync"],
    steps: ["Go to Settings > \"Accounting\".", "Connect QuickBooks or Wave and click \"Sync now\".", "Under \"CSV export\", pick a period and download \"Full ledger CSV\", \"Expenses CSV\" or \"Bank-style CSV\"."],
    notes: ["In the demo, QuickBooks and Wave are mock connectors: nothing reaches a real account. CSV export works for real.", "QuickBooks Online stays hidden until the owner turns the sync toggle on in Settings > Features."],
  },
  {
    id: "reporting",
    title: "Reports",
    area: "Reporting",
    href: "/reporting",
    audience: "office",
    requires: ["phase2"],
    whenOn: "Lead source conversion, win rates, jobs by service type and open invoices by age.",
    keywords: ["report", "reports", "reporting", "close rate", "win rate", "lead source report", "leaderboard"],
    steps: ["Open \"Reporting\" and pick a period.", "See lead source conversion, estimate win rate by team member, jobs by service type and open invoices by age.", "Click \"Export CSV\" to download."],
    notes: ["Dollar amounts are owner-only; others see counts and rates."],
  },
  {
    id: "settings",
    title: "Company settings",
    area: "Settings",
    href: "/settings",
    alsoCovers: ["/settings/lead-sources", "/settings/notifications", "/settings/reminders", "/settings/integrations", "/settings/outbox", "/settings/automations", "/settings/gohighlevel", "/sync", "/templates", "/checklists", "/onboarding", "/account", "/account/password"],
    audience: "owner",
    keywords: ["settings", "company info", "logo", "terms", "phone number", "time zone", "timezone", "business hours", "lead sources", "notifications", "appointment reminders", "outbox", "gohighlevel", "integrations", "automations", "checklist", "google review", "review url"],
    steps: ["Open \"Settings\". \"Company\" holds your business name, phone, address, time zone, license #, Google Review URL, invoice message and terms. Click \"Save\".", "The time zone sets schedule times, reminder send times and every time shown in the app.", "Other settings pages: \"Lead sources\" (\"Add source\", \"Rename\", \"Archive\"), \"Notifications\", \"Payments\", \"AI rep\", \"Accounting\", \"Integrations\", \"Outbox preview\", \"Pipeline automations\" and \"GoHighLevel connection\"."],
    notes: ["Every company keeps its own settings."],
  },
  {
    id: "ask",
    title: "Ask (this assistant) and sending feedback",
    area: "Ask",
    href: "/ask",
    audience: "everyone",
    keywords: ["ask", "assistant", "feedback", "suggestion", "idea", "bug", "request a change", "report a problem"],
    steps: ["Open \"Ask\" and type a question, like 'How do I mark an estimate as won?' or 'What's on the schedule today?'.", "To suggest a change or report a problem, click \"Send feedback\", type it, and tap \"Send to the owner\". Or type a question that starts with 'Suggestion:' and tap \"Send to the owner\" on the answer.", "You'll see a confirmation that it was saved. Your name, role and the screen you were on are included."],
    notes: ["Ask only reads. It never sends messages or changes records on its own; anything it suggests needs your tap to confirm.", "Feedback doesn't text or email anyone. The owner reads it in the Feedback inbox."],
  },
  {
    id: "send-feedback",
    title: "Send feedback or a suggestion",
    area: "Ask",
    href: "/ask",
    audience: "everyone",
    keywords: ["give feedback", "send feedback", "leave feedback", "submit feedback", "add feedback", "feedback", "suggest a change", "suggestion", "make a suggestion", "report a bug", "report a problem", "request a feature", "feature request", "something is broken"],
    steps: ["Click \"Send feedback\" (right here in this answer, at the top of Ask, or the \"💬 Feedback\" button next to the Ask box).", "Type what should change or what isn't working.", "Tap \"Send to the owner\". You'll see a green confirmation that it was saved."],
    notes: ["You can also type a message that starts with 'Suggestion:' in Ask and tap \"Send to the owner\" on the answer.", "Your name, role and the screen you were on are included. Only the owner (and the SPL team) can read it, in Settings > \"Feedback inbox\". Nobody is texted or emailed.", "Owners can also click \"+ Add feedback\" in the Feedback inbox."],
  },
  {
    id: "feedback-inbox",
    title: "Read team feedback (Feedback inbox)",
    area: "Settings",
    href: "/settings/feedback",
    audience: "owner",
    keywords: ["feedback inbox", "read feedback", "team suggestions", "see suggestions", "feedback from"],
    steps: ["Open \"Settings\" and click \"Feedback inbox\".", "Each item shows who sent it, their role, the screen they were on and when.", "Click \"Mark reviewed\" or \"Mark done\" to keep track. Filter with \"New\", \"Reviewed\", \"Done\" or \"All\"."],
    notes: ["Only the owner (and SPL admin) can see the Feedback inbox. Nothing is texted or emailed when feedback comes in."],
  },
];

export const HELP_ARTICLES: HelpArticle[] = [...FEATURE_ARTICLES, ...BASE_ARTICLES];

/** Screens that aren't staff features (public or customer pages) and need no article. */
export const NON_HELP_ROUTES = ["/", "/e/[token]", "/pay/[token]", "/track/[token]", "/v/[slug]", "/v/[slug]/quote", "/m/[token]", "/co/[token]", "/privacy", "/privacy/california", "/terms", "/terms/[slug]", "/terms/[slug]/v/[version]", "/signup", "/delete-account", "/feedback", "/demo", "/unsubscribe/[token]"];

/** Common asks that aren't in the app, so Ask says so instead of inventing steps. */
export const NOT_IN_APP: { keywords: string[]; answer: string }[] = [
  { keywords: ["inventory", "stock level", "warehouse"], answer: "ServiceProLink doesn't track inventory or stock levels. Materials are logged as expenses or job costs." },
  { keywords: ["payroll", "pay checks", "paycheck", "direct deposit", "run payroll"], answer: "ServiceProLink doesn't run payroll. Timesheets give approved hours you can export, but paychecks happen in your payroll tool." },
  { keywords: ["gps tracking", "track trucks", "fleet tracking", "live location"], answer: "There's no live GPS or fleet tracking. The time clock can stamp a location at clock in and out." },
  { keywords: ["email marketing", "newsletter", "text blast", "marketing campaign", "mass text"], answer: "ServiceProLink doesn't send marketing campaigns or mass texts." },
  { keywords: ["refund", "chargeback", "dispute a payment", "issue a refund", "refund a customer"], answer: "ServiceProLink doesn't issue refunds or handle disputes. Card and bank payments go straight to your own Stripe account, so refunds and disputes are done in the Stripe Dashboard." },
  { keywords: ["financing", "consumer financing", "loan", "wisetack"], answer: "Add your financing prequalification link in Settings > Company. Customers see Monthly Payments Available on estimates at or above the minimum amount, unless you turn financing off on that estimate." },
  { keywords: ["deactivate user", "remove employee", "fire", "disable user"], answer: "There's no deactivate button on the Team screen yet. Ask SPL support to turn off a login." },
];

const STOP = new Set(["how", "do", "does", "i", "we", "you", "a", "an", "the", "to", "in", "on", "of", "for", "and", "or", "is", "it", "can", "my", "our", "what", "where", "when", "with", "this", "that", "be", "app", "please", "there", "way", "use", "using", "into", "from", "get", "make", "want", "need", "should", "would", "could"]);

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 1 && !STOP.has(word))
    .map((word) => (word.length > 4 && word.endsWith("s") ? word.slice(0, -1) : word));
}

export type HelpHit = { article: HelpArticle; score: number };

/** Deterministic retrieval: keyword phrases weigh most, then title words, then step words. */
export function searchHelp(question: string, limit = 3, minScore = 3): HelpHit[] {
  const q = ` ${question.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ")} `;
  const words = new Set(tokens(question));
  const hits = HELP_ARTICLES.filter((article) => article.id !== "app-tour").map((article) => {
    let score = 0;
    for (const phrase of article.keywords) {
      const p = ` ${phrase.toLowerCase()} `;
      if (q.includes(p)) score += phrase.includes(" ") ? 6 : 4;
      else if (phrase.includes(" ") && tokens(phrase).length > 0 && tokens(phrase).every((word) => words.has(word))) score += 3;
    }
    for (const word of tokens(article.title)) if (words.has(word)) score += 2;
    const body = new Set(tokens(article.steps.join(" ")));
    for (const word of words) if (body.has(word)) score += 0.5;
    return { article, score };
  })
    .filter((hit) => hit.score >= minScore)
    .sort((a, b) => b.score - a.score);
  return hits.slice(0, limit);
}

export function notInApp(question: string): string | null {
  const q = question.toLowerCase();
  return NOT_IN_APP.find((item) => item.keywords.some((keyword) => q.includes(keyword)))?.answer ?? null;
}

export function isHowTo(question: string): boolean {
  const q = question.toLowerCase().trim();
  if (/^how (many|much)\b/.test(q)) return false;
  return /^(how|where|can i|can we|could i|is there|what does|explain|help|show me how|teach|walk me through|i (can't|cannot|don't know how)|why can't i)\b/.test(q) || /\b(how do i|how to|how can i|where do i|where can i|where is the|steps to|way to)\b/.test(q);
}

export function isTourQuestion(question: string): boolean {
  const q = question.toLowerCase();
  return /\b(every|all|each)\b.{0,20}\bfeatures?\b|\bwhat can (it|this app|serviceprolink|the app) do\b|\btour\b|\boverview\b|\bshow me everything\b|\bwhat is in the app\b/.test(q);
}

/** The feature tour is built from the guide itself, so it can't drift: one line per area, only what exists on this server. */
const AREA_ORDER = ["Getting started", "Home", "Customers", "Leads", "Pipeline", "Estimates", "Estimates & pipeline", "Schedule", "Jobs", "Invoices", "Payments", "Price book", "Team", "Crew app", "Time clock", "Timesheets", "Expenses", "Profit (owner)", "Reporting", "AI rep", "Reviews", "Settings", "Accounting", "Import", "Billing", "Account", "Ask"];

export function buildTour(caps: CapabilitySnapshot, canSee: (article: HelpArticle) => boolean): { area: string; title: string; id: string }[] {
  const seen = new Set<string>();
  const out: { area: string; title: string; id: string }[] = [];
  for (const article of HELP_ARTICLES) {
    if (article.id === "app-tour" || !canSee(article)) continue;
    if ((article.requires ?? []).some((flag) => !flagOn(flag, caps))) continue;
    if (seen.has(article.area + "|" + article.id)) continue;
    seen.add(article.area + "|" + article.id);
    out.push({ area: article.area, title: article.title, id: article.id });
  }
  const rank = (area: string) => (AREA_ORDER.indexOf(area) === -1 ? 99 : AREA_ORDER.indexOf(area));
  return out.sort((a, b) => rank(a.area) - rank(b.area));
}

export function notOnText(flags: Flag[] | undefined, caps: CapabilitySnapshot): string | null {
  const off = (flags ?? []).filter((flag) => !flagOn(flag, caps));
  if (!off.length) return null;
  const parts: Record<Flag, string> = {
    payments: "Online card and bank payments (Stripe) aren't set up on this version of ServiceProLink yet.",
    existingStripe: "Linking an existing Stripe account isn't set up on this version yet.",
    satellite: "Measuring from satellite isn't available on this version of ServiceProLink yet.",
    phase2: "That part of the app isn't available on this version of ServiceProLink yet.",
  };
  return parts[off[0]];
}
