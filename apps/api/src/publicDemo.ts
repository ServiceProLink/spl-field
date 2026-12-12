import { randomBytes } from "node:crypto";
import { dateKeyInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { many, one, run, type DB } from "./db";
import { copyDefaultChecklist } from "./seed";
import { hashPassword } from "./password";
import { DEMO_CARE_NOTE } from "./demo";
import { msUntilNextDemoReset } from "./demoNightlyReset";
import { defaultPermissions } from "./services/office";
import { seedPriceBook, type SeedItem } from "./services/priceBook";
import { ensureCompanyBasics, ensureSubscription } from "./services/platform";
import { saveTermsVersion } from "./services/compliance";
import { ensureNotifications } from "./seedOffice";
import {
  PUBLIC_DEMO_COMPANY_ID,
  PUBLIC_DEMO_COMPANY_NAME,
  PUBLIC_DEMO_OWNER_ID,
  isPublicDemoCompany,
  publicDemoEnabled,
} from "./publicDemoIds";

export * from "./publicDemoIds";

/**
 * Public no-signup demo (GB-118, Dec 12 2026): seed, nightly reset, route locks and the simulated GoHighLevel client
 * for the ONE public demo company (co_public_demo, "Bayshore Concrete Coatings (Demo)").
 *
 * Isolation: every row the demo owns carries company_id = co_public_demo (the schema's company_id triggers fill it on
 * child rows), so the reset deletes by that one constant and nothing else. No other company is ever read or written.
 */

const CO = PUBLIC_DEMO_COMPANY_ID;
const ZONE = "America/New_York";
/** Nightly reset: 4:00 AM Central (5:00 AM Eastern). */
export const PUBLIC_DEMO_RESET_HOUR = 4;
export const PUBLIC_DEMO_RESET_ZONE = "America/Chicago";

const STAFF = [
  { id: PUBLIC_DEMO_OWNER_ID, name: "Casey Morgan", email: "owner@bayshore-demo.example", role: "owner", phone: "+18135550100", color: "#0B3D91" },
  { id: "usr_pd_dana", name: "Dana Whitfield", email: "office@bayshore-demo.example", role: "dispatcher", phone: "+18135550101", color: "#E91E63" },
  { id: "usr_pd_marcus", name: "Marcus Lee", email: "marcus@bayshore-demo.example", role: "crew_lead", phone: "+18135550102", color: "#0297A7" },
  { id: "usr_pd_tyler", name: "Tyler Brooks", email: "tyler@bayshore-demo.example", role: "crew_member", phone: "+18135550103", color: "#8D6E63" },
  { id: "usr_pd_luis", name: "Luis Ortega", email: "luis@bayshore-demo.example", role: "crew_member", phone: "+18135550104", color: "#546E7A" },
  { id: "usr_pd_sam", name: "Sam Price", email: "sam@bayshore-demo.example", role: "crew_lead", phone: "+18135550105", color: "#7CB342" },
] as const;

const PRICE_BOOK: SeedItem[] = [
  { kind: "service", category: "flake", name: "Full flake garage floor system", description: "Diamond grind, crack repair, 100% solids base coat, full flake broadcast, polyaspartic clear topcoat.", unit: "sq ft", unitPrice: 6.5, unitCost: 2.1, options: ["Domino", "Gravel", "Tidal Wave", "Coyote", "Nightfall"] },
  { kind: "service", category: "metallic", name: "Metallic epoxy system", description: "Grind, primer, pigmented metallic epoxy, polyaspartic topcoat. Showroom finish.", unit: "sq ft", unitPrice: 9.5, unitCost: 3.4, options: ["Silver Storm", "Copper", "Ocean Blue", "Charcoal"] },
  { kind: "service", category: "quartz", name: "Quartz broadcast system", description: "Double broadcast quartz for heavy traffic, shops and commercial floors.", unit: "sq ft", unitPrice: 8.25, unitCost: 2.9 },
  { kind: "service", category: "flake", name: "Patio / pool deck flake coating", description: "UV-stable polyaspartic flake system with slip-resistant topcoat.", unit: "sq ft", unitPrice: 7.25, unitCost: 2.5, options: ["Domino", "Gravel", "Coyote"] },
  { kind: "service", category: "crack_repair", name: "Crack and spall repair", description: "Route, fill and grind flush.", unit: "linear ft", unitPrice: 12, unitCost: 3 },
  { kind: "service", category: "flake", name: "Stem wall coating", description: "Coat the garage stem wall to match the floor.", unit: "linear ft", unitPrice: 9, unitCost: 2.5 },
  { kind: "service", category: "flake", name: "Moisture vapor barrier", description: "For slabs that test high for moisture. Adds a second day.", unit: "sq ft", unitPrice: 2.25, unitCost: 0.9 },
  { kind: "material", category: "flake", name: "Flake broadcast (1/4 in blend)", unit: "sq ft", unitPrice: 1.25, unitCost: 0.4 },
  { kind: "material", category: "polyaspartic_topcoat", name: "Polyaspartic clear topcoat", unit: "sq ft", unitPrice: 1.75, unitCost: 0.55 },
  { kind: "material", category: "flake", name: "100% solids epoxy base coat", unit: "sq ft", unitPrice: 1.5, unitCost: 0.5 },
];

const TERMS = [
  "Bayshore Concrete Coatings (Demo) – sample terms. Made up for the public demo; not a real offer.",
  "",
  "1. Deposit. A 50% deposit books your install date. The balance is due when the job is complete.",
  "2. Prep. We diamond grind the slab and repair cracks before coating. Hidden slab damage or high moisture may need extra work, which we price before doing it.",
  "3. Cure times. Light foot traffic after 24 hours. Lightweight items after 24 hours. Full use (vehicles, heavy items) after 48–72 hours.",
  "4. Warranty. Residential floors carry a limited lifetime warranty against peeling and delamination. Hot-tire pickup is covered. Damage from impact or chemicals is not.",
  "5. Weather. Outdoor work moves if rain is in the forecast. We'll reschedule with you.",
].join("\n");

type Cust = { id: string; first: string; last: string; phone: string | null; email: string | null; address: string | null; city: string | null; zip: string | null; source: string };
const CUSTOMERS: Cust[] = [
  { id: "cus_pd_hernandez", first: "Maria", last: "Hernandez", phone: "+18135550111", email: "maria.hernandez@example.com", address: "2207 Pelican Cove Way", city: "Tampa", zip: "33611", source: "Google" },
  { id: "cus_pd_walker", first: "Brian", last: "Walker", phone: "+18135550112", email: "bwalker@example.com", address: "418 Sea Grape Ln", city: "Tampa", zip: "33629", source: "Website" },
  { id: "cus_pd_nguyen", first: "Linh", last: "Nguyen", phone: "+18135550113", email: "linh.nguyen@example.com", address: "9031 Heron Bay Dr", city: "Riverview", zip: "33578", source: "Facebook" },
  { id: "cus_pd_patel", first: "Raj", last: "Patel", phone: "+18135550114", email: "raj.patel@example.com", address: "77 Mangrove Point Ct", city: "Apollo Beach", zip: "33572", source: "Referral" },
  { id: "cus_pd_obrien", first: "Kevin", last: "O'Brien", phone: "+18135550115", email: "kobrien@example.com", address: "1503 Tarpon Springs Ave", city: "Brandon", zip: "33511", source: "Google LSA" },
  { id: "cus_pd_johnson", first: "Tasha", last: "Johnson", phone: "+18135550116", email: "tasha.j@example.com", address: "640 Sandpiper Ridge Rd", city: "Lutz", zip: "33549", source: "Website" },
  { id: "cus_pd_garcia", first: "Diego", last: "Garcia", phone: "+18135550117", email: "dgarcia@example.com", address: "3315 Bayshore Palms Blvd", city: "Tampa", zip: "33606", source: "Angi" },
  { id: "cus_pd_miller", first: "Ellen", last: "Miller", phone: "+18135550118", email: "ellen.miller@example.com", address: "88 Osprey Nest Ct", city: "Wesley Chapel", zip: "33544", source: "Repeat customer" },
  { id: "cus_pd_shop", first: "Gulfline", last: "Auto Shop", phone: "+18135550119", email: "service@gulfline-auto.example", address: "5100 Industrial Park Rd", city: "Tampa", zip: "33619", source: "Referral" },
];

type LeadSeed = { id: string; first: string; last: string | null; phone: string | null; email: string | null; address: string | null; city: string | null; zip: string | null; service: string | null; source: string; status: string; value: number; notes: string; daysAgo: number; assignee: string | null };
const LEADS: LeadSeed[] = [
  { id: "lead_pd_1", first: "Chris", last: "Dalton", phone: "+18135550121", email: "chris.dalton@example.com", address: "212 Coral Reef Dr", city: "Tampa", zip: "33615", service: "Garage floor", source: "Website", status: "New Lead", value: 3400, notes: "Two-car garage, about 480 sq ft. Wants a gray flake. Asked about doing it before the holidays.", daysAgo: 0, assignee: PUBLIC_DEMO_OWNER_ID },
  { id: "lead_pd_2", first: "Ashley", last: "Kim", phone: "+18135550122", email: null, address: null, city: null, zip: null, service: "Patio", source: "Facebook", status: "New Lead", value: 2600, notes: "Messaged on Facebook about the back patio. Need the address to quote.", daysAgo: 0, assignee: "usr_pd_dana" },
  { id: "lead_pd_3", first: "Jordan", last: null, phone: null, email: "jordan.r@example.com", address: null, city: null, zip: null, service: null, source: "Website", status: "New Lead", value: 0, notes: "Website form with an email only: \"How much for a garage floor?\"", daysAgo: 1, assignee: null },
  { id: "lead_pd_4", first: "Paula", last: "Simmons", phone: "+18135550124", email: "paula.s@example.com", address: "45 Manatee Bay Ct", city: "Ruskin", zip: "33570", service: null, source: "Google LSA", status: "First Contact", value: 4100, notes: "Called twice. Interested in garage and maybe the front porch.", daysAgo: 2, assignee: "usr_pd_dana" },
  { id: "lead_pd_5", first: "Victor", last: "Reyes", phone: "+18135550125", email: "vreyes@example.com", address: "9 Snook Alley", city: "Tampa", zip: "33602", service: "Commercial floor", source: "Referral", status: "Second Contact", value: 12800, notes: "Owns a small brewery. 1,600 sq ft quartz floor. Wants it done over a long weekend.", daysAgo: 4, assignee: PUBLIC_DEMO_OWNER_ID },
  { id: "lead_pd_6", first: "Nina", last: "Foster", phone: "+18135550126", email: null, address: "301 Seabreeze Ct", city: "Brandon", zip: null, service: "Garage floor", source: "Angi", status: "Third Contact", value: 3100, notes: "Left voicemail. Prefers texts after 5 PM.", daysAgo: 7, assignee: "usr_pd_dana" },
  { id: "lead_pd_7", first: "Greg", last: "Lawson", phone: "+18135550127", email: "greg.lawson@example.com", address: "1200 Gulf Harbor Rd", city: "Apollo Beach", zip: "33572", service: "Pool deck", source: "Google", status: "On Hold", value: 5200, notes: "Waiting until after their pool resurfacing in January.", daysAgo: 12, assignee: PUBLIC_DEMO_OWNER_ID },
  { id: "lead_pd_8", first: "Kevin", last: "O'Brien", phone: "+18135550115", email: "kobrien@example.com", address: "1503 Tarpon Springs Ave", city: "Brandon", zip: "33511", service: "Garage floor", source: "Google LSA", status: "Won", value: 3900, notes: "Booked. See job.", daysAgo: 15, assignee: PUBLIC_DEMO_OWNER_ID },
  { id: "lead_pd_9", first: "Monica", last: "Hale", phone: "+18135550129", email: "mhale@example.com", address: "66 Cypress Hollow Dr", city: "Lutz", zip: "33549", service: "Garage floor", source: "Facebook", status: "Lost", value: 2800, notes: "Went with a cheaper DIY kit.", daysAgo: 20, assignee: "usr_pd_dana" },
];

function at(now: Date, dayOffset: number, hour: number, minute = 0): string {
  const [y, m, d] = dateKeyInZone(now, ZONE).split("-").map(Number) as [number, number, number];
  const base = new Date(Date.UTC(y, m - 1, d + dayOffset, 12));
  return zonedTimeToUtc({ year: base.getUTCFullYear(), month: base.getUTCMonth() + 1, day: base.getUTCDate(), hour, minute, second: 0 }, ZONE).toISOString();
}

function token(): string {
  return randomBytes(18).toString("base64url");
}

/** Inserts the whole public demo company. Call only when co_public_demo has no rows (fresh install or after the reset's delete). */
export function seedPublicDemoCompany(db: DB, now = new Date()): void {
  const stamp = now.toISOString();
  run(
    db,
    "INSERT INTO companies (id, name, slug, timezone, shop_phone, legal_name, created_at, address1, city, state, postal_code, website, support_email, description, status, created_via, estimate_care_note, estimate_deposit_percent, estimate_payment_terms, default_tax_rate, accept_cash, accept_check, job_prefix, review_url, footer_message, onboarding_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'FL', ?, ?, ?, ?, 'active', 'public_demo', ?, 50, ?, 7.5, 1, 1, 'BAY', NULL, ?, ?)",
    CO,
    PUBLIC_DEMO_COMPANY_NAME,
    "bayshore-concrete-coatings-demo",
    ZONE,
    "(813) 555-0100",
    "Bayshore Concrete Coatings (Demo) LLC",
    stamp,
    "100 Sample Harbor Blvd",
    "Tampa",
    "33602",
    "https://serviceprolink.io",
    "owner@bayshore-demo.example",
    "Made-up sample company for the public ServiceProLink demo. Garage floors, patios, pool decks and shop floors.",
    DEMO_CARE_NOTE,
    "50% deposit to book your date. Balance due when the job is complete.",
    "Thanks for choosing Bayshore Concrete Coatings (Demo). This is sample data.",
    JSON.stringify({ company: true, team: true, priceBook: true, firstJob: true }),
  );
  ensureCompanyBasics(db, CO, now);
  ensureNotifications(db, CO);
  // Free (partner) plan, so the demo never shows a trial wall or a bill.
  ensureSubscription(db, CO, "partner", "active", now);
  run(db, "UPDATE subscriptions SET free_note = 'Public demo company (GB-118). Never billed.' WHERE company_id = ?", CO);
  // Texting is OFF for good: no direct send, no inbound webhooks, no lead text alerts.
  run(db, "UPDATE companies SET ghl_direct_send = 0, web_form_auto_reply_enabled = 0, inbound_email_enabled = 0, inbound_email_auto_reply_enabled = 0, lead_sms_alert_enabled = 0, terms_text = ? WHERE id = ?", TERMS, CO);
  saveTermsVersion(db, CO, TERMS, null, stamp);
  const office = one<{ default_office_id: string }>(db, "SELECT default_office_id FROM companies WHERE id = ?", CO)!.default_office_id;

  // Team. The password is random and never shown: nobody can sign in to these with a password; the demo enters via /auth/public-demo.
  const passwordHash = hashPassword(randomBytes(24).toString("hex"));
  for (const person of STAFF) {
    run(
      db,
      "INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, color, permissions_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 'Public demo sample person. Not a real account.', ?, ?, ?)",
      person.id, CO, office, person.name, person.email, person.phone, person.role, passwordHash, stamp, person.color, JSON.stringify(defaultPermissions(person.role)),
    );
  }
  run(db, "INSERT INTO crews (id, company_id, office_id, name, lead_user_id) VALUES ('crew_pd_a', ?, ?, 'Crew A (Marcus)', 'usr_pd_marcus')", CO, office);
  run(db, "INSERT INTO crews (id, company_id, office_id, name, lead_user_id) VALUES ('crew_pd_b', ?, ?, 'Crew B (Sam)', 'usr_pd_sam')", CO, office);
  for (const [crew, user] of [["crew_pd_a", "usr_pd_marcus"], ["crew_pd_a", "usr_pd_tyler"], ["crew_pd_a", "usr_pd_luis"], ["crew_pd_b", "usr_pd_sam"]] as const) {
    run(db, "INSERT INTO crew_members (crew_id, user_id, company_id) VALUES (?, ?, ?)", crew, user, CO);
  }

  seedPriceBook(db, CO, PRICE_BOOK, stamp);
  const item = (name: string) => one<{ id: string; unit_price: number; unit_cost: number }>(db, "SELECT id, unit_price, unit_cost FROM price_book_items WHERE company_id = ? AND name = ?", CO, name)!;

  for (const c of CUSTOMERS) {
    run(
      db,
      "INSERT INTO customers (id, company_id, first_name, last_name, phone, email, address1, city, state, postal_code, updated_at, lead_source, notes, customer_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'FL', ?, ?, ?, 'Sample customer for the public demo. Not a real person.', ?)",
      c.id, CO, c.first, c.last, c.phone, c.email, c.address, c.city, c.zip, stamp, c.source, c.id === "cus_pd_shop" ? "commercial" : "residential",
    );
  }

  // Leads: red (no phone), yellow (missing address / project), green (ready) across the board.
  let leadNo = 1000;
  for (const lead of LEADS) {
    leadNo += 1;
    const created = new Date(now.getTime() - lead.daysAgo * 86_400_000 - 3_600_000).toISOString();
    const customerId = CUSTOMERS.find((c) => c.phone && c.phone === lead.phone)?.id ?? null;
    run(
      db,
      "INSERT INTO leads (id, company_id, number, customer_id, first_name, last_name, phone, email, address1, city, state, postal_code, source, notes, status, value, assignee_user_id, archived, created_at, updated_at, last_activity_at, service_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)",
      lead.id, CO, "LD-" + leadNo, customerId, lead.first, lead.last ?? "", lead.phone, lead.email, lead.address, lead.city, lead.address ? "FL" : null, lead.zip, lead.source, lead.notes, lead.status, lead.value, lead.assignee, created, created, created, lead.service,
    );
  }
  run(db, "INSERT INTO counters (company_id, name, value) VALUES (?, 'lead', ?) ON CONFLICT(company_id, name) DO UPDATE SET value = excluded.value", CO, leadNo);

  // Estimates with real line items.
  type Line = { name: string; qty: number; unit: string; color?: string; description?: string };
  const estimate = (input: { id: string; number: string; customer: string; status: string; stage: string | null; start: string | null; end: string | null; summary: string; sentAt?: string | null; options: { name: string; description: string; lines: Line[] }[]; jobId?: string | null; wonAt?: string | null }) => {
    run(
      db,
      "INSERT INTO estimates (id, company_id, number, customer_id, status, assignee_user_id, scheduled_start, scheduled_end, expiration_date, customer_can_approve, layout, summary, lead_source, pipeline_stage, tax_rate, discount_amount, deposit_amount, deposit_percent, public_token, job_id, won_at, won_by, sent_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'simple', ?, 'Website', ?, 7.5, 0, 0, 50, ?, ?, ?, ?, ?, ?, ?)",
      input.id, CO, input.number, input.customer, input.status, PUBLIC_DEMO_OWNER_ID, input.start, input.end, at(now, 30, 12).slice(0, 10), input.options.length > 1 ? "one" : "one", input.summary, input.stage, token(), input.jobId ?? null, input.wonAt ?? null, input.wonAt ? PUBLIC_DEMO_OWNER_ID : null, input.sentAt ?? null, stamp, stamp,
    );
    input.options.forEach((option, index) => {
      const optionId = input.id.replace("est_", "opt_") + "_" + (index + 1);
      run(db, "INSERT INTO estimate_options (id, estimate_id, position, name, description, company_id) VALUES (?, ?, ?, ?, ?, ?)", optionId, input.id, index + 1, option.name, option.description, CO);
      option.lines.forEach((line, position) => {
        const priced = item(line.name);
        run(
          db,
          "INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost, unit, item_id, description, color, company_id) VALUES (?, ?, ?, 'service', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          optionId + "_l" + (position + 1), optionId, position + 1, line.name, line.qty, priced.unit_price, priced.unit_cost, line.unit, priced.id, line.description ?? null, line.color ?? null, CO,
        );
      });
    });
  };
  const flake = "Full flake garage floor system";
  estimate({
    id: "est_pd_hernandez", number: "EST-1001", customer: "cus_pd_hernandez", status: "awaiting_approval", stage: null, start: null, end: null, sentAt: at(now, -1, 10),
    summary: "Two-car garage, 480 sq ft. Two options: our standard flake floor, or flake plus a moisture barrier for the damp corner by the water heater.",
    options: [
      { name: "Full flake floor", description: "Our most popular garage system. Done in one day.", lines: [{ name: flake, qty: 480, unit: "sq ft", color: "Gravel" }, { name: "Crack and spall repair", qty: 18, unit: "linear ft" }, { name: "Stem wall coating", qty: 62, unit: "linear ft" }] },
      { name: "Full flake + moisture barrier", description: "Adds a vapor barrier. Needs a second day.", lines: [{ name: flake, qty: 480, unit: "sq ft", color: "Gravel" }, { name: "Moisture vapor barrier", qty: 480, unit: "sq ft" }, { name: "Crack and spall repair", qty: 18, unit: "linear ft" }, { name: "Stem wall coating", qty: 62, unit: "linear ft" }] },
    ],
  });
  estimate({
    id: "est_pd_walker", number: "EST-1002", customer: "cus_pd_walker", status: "scheduled", stage: "Scheduled", start: at(now, 1, 10), end: at(now, 1, 11),
    summary: "Estimate visit: measure garage and talk colors.", options: [{ name: "Option #1", description: "Full flake system", lines: [{ name: flake, qty: 420, unit: "sq ft", color: "Domino" }] }],
  });
  estimate({
    id: "est_pd_nguyen", number: "EST-1003", customer: "cus_pd_nguyen", status: "unscheduled", stage: null, start: null, end: null,
    summary: "Pool deck refresh. Draft – waiting on measurements.", options: [{ name: "Pool deck flake", description: "UV-stable, slip-resistant", lines: [{ name: "Patio / pool deck flake coating", qty: 650, unit: "sq ft", color: "Coyote" }] }],
  });
  estimate({
    id: "est_pd_obrien", number: "EST-1004", customer: "cus_pd_obrien", status: "customer_approved", stage: null, start: null, end: null, sentAt: at(now, -14, 9), jobId: "job_pd_obrien", wonAt: at(now, -13, 15),
    summary: "Garage floor, approved by the customer.", options: [{ name: "Full flake floor", description: "Standard garage system", lines: [{ name: flake, qty: 520, unit: "sq ft", color: "Tidal Wave" }, { name: "Crack and spall repair", qty: 10, unit: "linear ft" }] }],
  });
  estimate({
    id: "est_pd_shop", number: "EST-1005", customer: "cus_pd_shop", status: "awaiting_approval", stage: null, start: null, end: null, sentAt: at(now, -3, 14),
    summary: "Auto shop service bays, 2,400 sq ft. Quartz for chemical and hot-tire resistance.", options: [{ name: "Quartz floor", description: "Double broadcast quartz", lines: [{ name: "Quartz broadcast system", qty: 2400, unit: "sq ft" }, { name: "Crack and spall repair", qty: 85, unit: "linear ft" }] }],
  });
  run(db, "INSERT INTO counters (company_id, name, value) VALUES (?, 'estimate', 1005) ON CONFLICT(company_id, name) DO UPDATE SET value = excluded.value", CO);

  // Jobs: completed, in progress, scheduled.
  type JobSeed = { id: string; number: string; customer: string; crew: string | null; assignee: string; title: string; status: string; stage: string | null; value: number; start: string | null; end: string | null; startedAt?: string | null; completedAt?: string | null; sqft: number; color: string; lines: Line[]; notes: string };
  const custById = (customerId: string) => CUSTOMERS.find((c) => c.id === customerId)!;
  const jobs: JobSeed[] = [
    { id: "job_pd_obrien", number: "BAY-1001", customer: "cus_pd_obrien", crew: "crew_pd_a", assignee: "usr_pd_marcus", title: "Garage flake floor – Tidal Wave", status: "complete", stage: "Paid", value: 3500, start: at(now, -6, 8), end: at(now, -6, 16), startedAt: at(now, -6, 8, 10), completedAt: at(now, -6, 15, 40), sqft: 520, color: "Tidal Wave", lines: [{ name: flake, qty: 520, unit: "sq ft", color: "Tidal Wave" }, { name: "Crack and spall repair", qty: 10, unit: "linear ft" }], notes: "Customer loved it. Reminded them: 24 hours light foot traffic, 48–72 hours before parking." },
    { id: "job_pd_miller", number: "BAY-1002", customer: "cus_pd_miller", crew: "crew_pd_b", assignee: "usr_pd_sam", title: "Patio flake coating", status: "complete", stage: "Invoice Sent", value: 2900, start: at(now, -3, 8), end: at(now, -3, 15), startedAt: at(now, -3, 8, 5), completedAt: at(now, -3, 14, 20), sqft: 400, color: "Coyote", lines: [{ name: "Patio / pool deck flake coating", qty: 400, unit: "sq ft", color: "Coyote" }], notes: "Invoice sent. Balance due." },
    { id: "job_pd_garcia", number: "BAY-1003", customer: "cus_pd_garcia", crew: "crew_pd_a", assignee: "usr_pd_marcus", title: "Metallic garage floor – Silver Storm", status: "in_progress", stage: null, value: 5700, start: at(now, 0, 8), end: at(now, 0, 17), startedAt: at(now, 0, 8, 15), sqft: 600, color: "Silver Storm", lines: [{ name: "Metallic epoxy system", qty: 600, unit: "sq ft", color: "Silver Storm" }], notes: "Gate code 4417. Dog in the backyard." },
    { id: "job_pd_johnson", number: "BAY-1004", customer: "cus_pd_johnson", crew: "crew_pd_b", assignee: "usr_pd_sam", title: "Two-car garage flake floor", status: "scheduled", stage: null, value: 3300, start: at(now, 1, 8), end: at(now, 1, 16), sqft: 460, color: "Domino", lines: [{ name: flake, qty: 460, unit: "sq ft", color: "Domino" }, { name: "Stem wall coating", qty: 58, unit: "linear ft" }], notes: "Customer will move the cars out the night before." },
    { id: "job_pd_patel", number: "BAY-1005", customer: "cus_pd_patel", crew: "crew_pd_a", assignee: "usr_pd_marcus", title: "Pool deck coating", status: "scheduled", stage: null, value: 4700, start: at(now, 3, 8), end: at(now, 3, 16), sqft: 640, color: "Gravel", lines: [{ name: "Patio / pool deck flake coating", qty: 640, unit: "sq ft", color: "Gravel" }], notes: "Rain plan: move to next dry day." },
    { id: "job_pd_hernandez2", number: "BAY-1006", customer: "cus_pd_hernandez", crew: null, assignee: PUBLIC_DEMO_OWNER_ID, title: "Front porch touch-up", status: "scheduled", stage: "Unscheduled", value: 650, start: null, end: null, sqft: 60, color: "Gravel", lines: [{ name: "Patio / pool deck flake coating", qty: 60, unit: "sq ft", color: "Gravel" }], notes: "Needs a date." },
  ];
  for (const job of jobs) {
    const c = custById(job.customer);
    run(
      db,
      "INSERT INTO jobs (id, company_id, number, customer_id, office_id, crew_id, assignee_user_id, title, status, work_type, area_type, square_footage, color, monetary_value, address1, city, state, postal_code, scheduled_start, scheduled_end, started_at, completed_at, pipeline_stage, source, lead_source, sales_notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'install', 'garage', ?, ?, ?, ?, ?, 'FL', ?, ?, ?, ?, ?, ?, 'public_demo', ?, ?, ?, ?)",
      job.id, CO, job.number, job.customer, office, job.crew, job.assignee, job.title, job.status, job.sqft, job.color, job.value, c.address, c.city, c.zip, job.start, job.end, job.startedAt ?? null, job.completedAt ?? null, job.stage, c.source, job.notes, stamp, stamp,
    );
    run(db, "INSERT INTO job_assignees (id, job_id, user_id, position) VALUES (?, ?, ?, 1)", "ja_" + job.id, job.id, job.assignee);
    job.lines.forEach((line, index) => {
      const priced = item(line.name);
      run(db, "INSERT INTO job_lines (id, company_id, job_id, position, kind, name, description, color, notes, unit, qty, unit_price, item_id) VALUES (?, ?, ?, ?, 'service', ?, NULL, ?, NULL, ?, ?, ?, ?)", job.id + "_l" + (index + 1), CO, job.id, index + 1, line.name, line.color ?? null, line.unit, line.qty, priced.unit_price, priced.id);
    });
    copyDefaultChecklist(db, job.id);
    run(db, "INSERT INTO notes (id, company_id, job_id, author_id, body, synced_to_ghl, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)", "note_" + job.id, CO, job.id, "usr_pd_dana", job.notes, stamp);
  }
  // Completed job steps are checked off.
  run(db, "UPDATE job_checklist_items SET completed = 1, completed_at = ?, completed_by = 'usr_pd_marcus' WHERE company_id = ? AND job_id IN ('job_pd_obrien', 'job_pd_miller')", stamp, CO);
  run(db, "INSERT INTO counters (company_id, name, value) VALUES (?, 'job', 1006) ON CONFLICT(company_id, name) DO UPDATE SET value = excluded.value", CO);

  // Invoices: one paid (check), one sent and open.
  const invoice = (idValue: string, number: string, jobId: string, customerId: string, title: string, amount: number, sentDay: number) => {
    const tax = Math.round(amount * 0.075 * 100) / 100;
    run(
      db,
      "INSERT INTO invoices (id, company_id, number, job_id, estimate_id, customer_id, title, lines_json, subtotal, tax, total, due_date, public_token, sent_at, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      idValue, CO, number, jobId, customerId, title, JSON.stringify([{ name: title, description: "Sample invoice line (public demo).", qty: 1, unit: "each", unitPrice: amount, total: amount }]), amount, tax, amount + tax, at(now, sentDay + 14, 12).slice(0, 10), token(), at(now, sentDay, 16), at(now, sentDay, 16), at(now, sentDay, 16),
    );
    return amount + tax;
  };
  const paidTotal = invoice("inv_pd_obrien", "INV-1001", "job_pd_obrien", "cus_pd_obrien", "Garage flake floor", 3500, -6);
  invoice("inv_pd_miller", "INV-1002", "job_pd_miller", "cus_pd_miller", "Patio flake coating", 2900, -3);
  run(db, "INSERT INTO payments (id, company_id, invoice_id, estimate_id, job_id, purpose, method, provider, provider_ref, amount, application_fee, status, note, payer_name, recorded_by, created_at) VALUES ('pay_pd_obrien', ?, 'inv_pd_obrien', NULL, 'job_pd_obrien', 'invoice', 'check', 'manual', NULL, ?, 0, 'succeeded', 'Check #2215 (sample)', 'Kevin O''Brien', 'usr_pd_dana', ?)", CO, paidTotal, at(now, -5, 11));
  run(db, "INSERT INTO counters (company_id, name, value) VALUES (?, 'invoice', 1002) ON CONFLICT(company_id, name) DO UPDATE SET value = excluded.value", CO);

  // Sample text threads (simulated; never sent).
  const msg = (idValue: string, customerId: string, jobId: string | null, direction: "inbound" | "outbound", body: string, when: string, sender: string | null) =>
    run(db, "INSERT INTO messages (id, company_id, job_id, customer_id, direction, body, automated, sender_user_id, status, created_at, sent_at, simulated) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'sent', ?, ?, 1)", idValue, CO, jobId, customerId, direction, body, sender, when, when);
  msg("msg_pd_1", "cus_pd_garcia", "job_pd_garcia", "outbound", "Hi Diego, Marcus and the crew are on the way. See you around 8:15!", at(now, 0, 7, 50), "usr_pd_dana");
  msg("msg_pd_2", "cus_pd_garcia", "job_pd_garcia", "inbound", "Great, gate code is 4417. The dog will be inside.", at(now, 0, 7, 55), null);
  msg("msg_pd_3", "cus_pd_hernandez", null, "outbound", "Hi Maria, your estimate from Bayshore Concrete Coatings is ready. You can review both options and approve online.", at(now, -1, 10), "usr_pd_dana");
  msg("msg_pd_4", "cus_pd_hernandez", null, "inbound", "Thanks! What's the difference with the moisture barrier option?", at(now, -1, 18, 20), null);
  msg("msg_pd_5", "cus_pd_obrien", "job_pd_obrien", "inbound", "Floor looks amazing. When can we park on it?", at(now, -6, 17), null);
  msg("msg_pd_6", "cus_pd_obrien", "job_pd_obrien", "outbound", "Thanks Kevin! Light foot traffic after 24 hours, and give it 48–72 hours before you park on it.", at(now, -6, 17, 10), "usr_pd_dana");

  // Message drafts waiting for the office (approve = simulated in the demo; nothing leaves).
  const draft = (idValue: string, kind: string, refId: string, channel: "text" | "email", to: string, subject: string | null, body: string) =>
    run(db, "INSERT INTO approval_drafts (id, company_id, kind, ref_id, step, channel, to_address, subject, body, status, due_at, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, 'pending', ?, ?)", idValue, CO, kind, refId, channel, to, subject, body, stamp, stamp);
  draft("adr_pd_1", "estimate_followup", "est_pd_shop", "text", "+18135550119", null, "Hi, it's Casey with Bayshore Concrete Coatings. Just checking in on the quartz floor estimate for your service bays. Happy to answer any questions or walk the shop again.");
  draft("adr_pd_2", "review_request", "job_pd_obrien", "text", "+18135550115", null, "Thanks again for choosing Bayshore Concrete Coatings, Kevin! If you're happy with your new floor, a quick Google review would mean a lot to our small team.");
  draft("adr_pd_3", "invoice_reminder", "inv_pd_miller", "email", "ellen.miller@example.com", "Your patio invoice from Bayshore Concrete Coatings", "Hi Ellen, a friendly reminder that the balance for your patio coating is due. You can pay online with the link in your invoice. Thank you!");
}

/** Every table that has a company_id column (the reset deletes ONLY co_public_demo rows from these). */
function companyTables(db: DB): string[] {
  const tables = many<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'companies'");
  return tables.filter((table) => many<{ name: string }>(db, 'PRAGMA table_info("' + table.name.replace(/"/g, '""') + '")').some((col) => col.name === "company_id")).map((table) => table.name);
}

export type PublicDemoResetResult = { companyId: string; deletedRows: number; tables: number; seededAt: string };

/**
 * Deletes every co_public_demo row and seeds the sample company again, in one transaction. Rows of every other company
 * are never touched: each DELETE is "WHERE company_id = 'co_public_demo'" (or, for the four per-user/per-job tables
 * without a company_id, limited to that company's users and jobs).
 */
export function resetPublicDemoCompany(db: DB, now = new Date()): PublicDemoResetResult {
  if (!isPublicDemoCompany(CO)) throw new Error("Public demo id changed; refusing to reset.");
  let deleted = 0;
  const tables = companyTables(db);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("PRAGMA defer_foreign_keys = ON");
    const users = "SELECT id FROM users WHERE company_id = '" + CO + "'";
    const jobs = "SELECT id FROM jobs WHERE company_id = '" + CO + "'";
    for (const sql of [
      "DELETE FROM job_assignees WHERE job_id IN (" + jobs + ")",
      "DELETE FROM inbox_reads WHERE user_id IN (" + users + ") OR job_id IN (" + jobs + ")",
      "DELETE FROM customer_reads WHERE user_id IN (" + users + ")",
      "DELETE FROM team_reads WHERE user_id IN (" + users + ")",
    ]) deleted += Number(db.prepare(sql).run().changes ?? 0);
    for (const table of tables) {
      deleted += Number(db.prepare('DELETE FROM "' + table.replace(/"/g, '""') + '" WHERE company_id = ?').run(CO).changes ?? 0);
    }
    deleted += Number(db.prepare("DELETE FROM companies WHERE id = ?").run(CO).changes ?? 0);
    seedPublicDemoCompany(db, now);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* already rolled back */
    }
    throw error;
  }
  return { companyId: CO, deletedRows: deleted, tables: tables.length, seededAt: now.toISOString() };
}

/** Startup: seed the public demo company once if it isn't there yet. Never touches an existing one. */
export function ensurePublicDemoCompany(db: DB, now = new Date()): boolean {
  if (!publicDemoEnabled()) return false;
  if (one(db, "SELECT id FROM companies WHERE id = ?", CO)) return false;
  resetPublicDemoCompany(db, now);
  return true;
}

/** API process: reset the public demo every night at 4:00 AM Central (5:00 AM Eastern). */
export function schedulePublicDemoReset(db: DB, log: (line: string) => void = console.log): { stop: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const arm = () => {
    const wait = msUntilNextDemoReset(new Date(), PUBLIC_DEMO_RESET_HOUR, PUBLIC_DEMO_RESET_ZONE);
    timer = setTimeout(() => {
      try {
        const result = resetPublicDemoCompany(db);
        log("Public demo nightly reset: ok (" + result.deletedRows + " rows replaced)");
      } catch (error) {
        log("Public demo nightly reset failed: " + (error instanceof Error ? error.message : String(error)));
      }
      arm();
    }, wait);
    timer.unref?.();
    return wait;
  };
  if (publicDemoEnabled()) {
    const wait = arm();
    log("Public demo (" + CO + "): on. Next reset 4:00 AM Central, in " + Math.round(wait / 60_000) + " min");
  }
  return { stop: () => { if (timer) clearTimeout(timer); } };
}

