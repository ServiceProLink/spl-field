import { randomBytes } from "node:crypto";
import { ARMORCOAT_FLAKE_COLORS, dateKeyInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { many, one, run, type DB } from "./db";
import { backfillWonLeads } from "./services/leads";
import { IDS } from "./seed";
import { ARMIDEX_TDS, ARMORCOAT_MATERIALS, ARMORCOAT_SERVICE_COSTS, TDS } from "./armorcoatPriceBook";
import { seedPriceBook, type SeedItem } from "./services/priceBook";
import { ensureTermsHistory, saveTermsVersion } from "./services/compliance";
import { FORTRESS_TERMS } from "./fortressTerms";
import { seedFortressDiscountTypes } from "./services/discountTypes";

/**
 * Public demo mode. Off unless DEMO_MODE=1. When on, the API seeds only made-up
 * sample data, replaces every seeded staff name, email, and phone with fake ones,
 * stays on the mock GoHighLevel client, and offers POST /auth/demo so the web
 * board can enter without a password. Live installs never set DEMO_MODE.
 */
export function isDemoMode(): boolean {
  return process.env.DEMO_MODE === "1";
}

export const DEMO_USER_ID = IDS.rick;
export const DEMO_COMPANY_NAME = "Demo Floor Coatings";

/** Call before anything reads env. Forces every outbound path off. */
export function lockDownDemoEnv(): void {
  if (!isDemoMode()) return;
  if ((process.env.GHL_MODE || "mock").toLowerCase() === "live") {
    throw new Error("DEMO_MODE=1 refuses GHL_MODE=live.");
  }
  process.env.GHL_MODE = "mock";
  delete process.env.GHL_PIT;
  delete process.env.GHL_LOCATION_ID;
  delete process.env.GHL_ALLOW_OUTBOUND;
  delete process.env.FEATURE_PHASE2;
  delete process.env.GHL_IN_PROGRESS_STAGE_ID;
  // Payments: the demo only ever uses the fake DEMO provider. No Stripe keys, ever.
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  delete process.env.STRIPE_API_VERSION;
  // SPL subscription billing in the demo: Stripe TEST keys only, otherwise the in-app mock.
  const billingKey = process.env.SPL_BILLING_STRIPE_KEY?.trim() ?? "";
  if (billingKey && !/^(sk|rk)_test_/.test(billingKey)) throw new Error("DEMO_MODE=1 refuses a live Stripe key (SPL_BILLING_STRIPE_KEY). Demo billing uses Stripe TEST keys only.");
  if (!billingKey) {
    delete process.env.SPL_BILLING_STRIPE_KEY;
    delete process.env.SPL_BILLING_PROVIDER;
  }
  delete process.env.SPL_APPLICATION_FEE_PERCENT;
  process.env.PAYMENTS_PROVIDER = "demo";
  // Accounting connectors and the AI provider: always the mock / built-in engine in the demo.
  for (const name of ["QBO_CLIENT_ID", "QBO_CLIENT_SECRET", "QBO_REDIRECT_URI", "QBO_ENVIRONMENT", "WAVE_CLIENT_ID", "WAVE_CLIENT_SECRET", "WAVE_REDIRECT_URI", "AI_API_KEY", "AI_PROVIDER", "AI_MODEL", "AI_BASE_URL", "AI_REP_AUTOSEND"]) delete process.env[name];
  process.env.FORTRESS_FROM_NUMBER = "+18505550100";
  if (!process.env.GHL_WEBHOOK_SECRET?.trim()) process.env.GHL_WEBHOOK_SECRET = randomBytes(24).toString("hex");
  // Seeded passwords are never shared; the demo enters through /auth/demo.
  if (!process.env.PILOT_SEED_PASSWORD?.trim()) process.env.PILOT_SEED_PASSWORD = randomBytes(24).toString("hex");
}

const FAKE_STAFF: Record<string, { name: string; role?: string }> = {
  usr_rick: { name: "Demo Owner" },
  usr_adam: { name: "Sam Crewlead" },
  usr_dawn: { name: "Dana Dispatch" },
  usr_julia: { name: "Jules Office" },
  usr_justin: { name: "Jamie Tech" },
  usr_dillon: { name: "Drew Tech" },
  usr_daydrian: { name: "Devon Tech" },
  usr_kyle: { name: "Kelly Office" },
  usr_sergio: { name: "Sasha Admin" },
  usr_leo: { name: "Logan Admin" },
  usr_thomas: { name: "Toby Tech" },
  usr_keith: { name: "Kris Tech" },
};

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z]+/g, ".").replace(/^\.|\.$/g, "");
}

export function applyDemoData(db: DB, now = new Date()): void {
  if (!isDemoMode()) return;
  const stamp = now.toISOString();

  run(
    db,
    `UPDATE companies SET name = ?, shop_phone = '(850) 555-0100', legal_name = 'Demo Floor Coatings LLC', footer_message = 'Thank you for reviewing this estimate.' WHERE id = ?`,
    DEMO_COMPANY_NAME,
    IDS.company,
  );
  run(
    db,
    `UPDATE companies SET address1 = '100 Demo Way', city = 'Gulf Breeze', state = 'FL', postal_code = '32563',
      website = 'https://demofloorcoatings.example', support_email = 'office@demofloorcoatings.example', license_number = 'DEMO-100',
      description = 'Sample company for the ServiceProLink demo. Every record here is made up.'
     WHERE id = ?`,
    IDS.company,
  );
  run(db, `UPDATE offices SET address = '100 Demo Way' WHERE id = ?`, IDS.gulf);
  // The demo company carries the Fortress Floor Coatings of NWFL Standard Terms and Conditions (Housecall Pro text,
  // address 3106 Gulf Breeze Pkwy). ensureTermsHistory keeps any earlier version; saveTermsVersion bumps to a new
  // version when the text changed, so estimates already pinned to an older version stay as they were.
  ensureTermsHistory(db, IDS.company, null, now.toISOString());
  saveTermsVersion(db, IDS.company, FORTRESS_TERMS, null, now.toISOString());
  run(db, `UPDATE message_templates SET body = REPLACE(body, 'Fortress Floor Coatings', ?) WHERE company_id = ?`, DEMO_COMPANY_NAME, IDS.company);
  run(
    db,
    `UPDATE ghl_connections SET location_id = 'demo-location', pipeline_id = 'demo-pipeline', job_scheduled_stage_id = 'demo-scheduled',
      job_completed_stage_id = 'demo-completed', in_progress_stage_id = '', sms_from_number = '+18505550100', webhook_secret = ?
     WHERE company_id = ?`,
    randomBytes(24).toString("hex"),
    IDS.company,
  );

  // Every seeded staff record gets a fake name, example.com email and 555 phone.
  const staff = many<{ id: string }>(db, `SELECT id FROM users WHERE company_id = ? ORDER BY id`, IDS.company);
  staff.forEach((user, index) => {
    const fake = FAKE_STAFF[user.id]?.name ?? `Demo User ${index + 1}`;
    const phone = `+1850555${String(120 + index).padStart(4, "0")}`;
    run(
      db,
      `UPDATE users SET name = ?, email = ?, phone = ?, must_change_password = 0, notes = 'Sample staff member for the demo. Not a real person.' WHERE id = ?`,
      fake,
      `${slug(fake)}@demo.example`,
      phone,
      user.id,
    );
  });
  run(db, `UPDATE users SET must_change_password = 0`);
  run(db, `UPDATE crews SET name = 'Gulf Breeze Crew' WHERE id = ?`, IDS.crew);

  seedWeek(db, now, stamp);
  seedDemoPayments(db, now, stamp);
  seedShowcaseEstimate(db, now, stamp);
  seedBoehmerWonEstimate(db, now, stamp);
  backfillWonLeads(db, IDS.company, stamp);
}

/** Exact return-to-use times Michael approved. Shown on the customer estimate as "After your install". */
export const DEMO_CARE_NOTE = "Light foot traffic: 24 hours\nLightweight items: 24 hours\nFull use: 48–72 hours";
/** Fortress rules Michael set (Nov 28, 2026): 50% deposit; 10% military and first responders discount, up to $500. */
export const FORTRESS_ESTIMATE_DEFAULTS = { depositPercent: 50, discountLabel: "Military / First responder discount", discountTypeName: "Military / First responder", discountPercent: 10, discountCap: 500 } as const;
/** Michael (Nov 28, 2026 ~9:32 PM CT): card, ACH, cash or check; customer pays Stripe's published fee on card (2.9% + 30¢) and ACH (0.8%, max $5). */
export const FORTRESS_PAYMENT_DEFAULTS = { acceptCash: 1, acceptCheck: 1, passProcessingFees: 1, cardFeePercent: 2.9, cardFeeFixed: 0.3, achFeePercent: 0.8, achFeeCap: 5 } as const;

/**
 * Sample estimate EST-1205 that shows the polished customer estimate: two options from the price book (flake system, and
 * flake + Moisture Vapor Block), the 10% military / first responder discount (max $500), a 50% deposit, valid-until date. Made-up customer.
 */
function seedShowcaseEstimate(db: DB, now: Date, stamp: string): void {
  // Payment terms beyond the deposit (when the balance is due, payment methods) stay empty until the owner fills Settings.
  run(db, `UPDATE companies SET estimate_care_note = COALESCE(estimate_care_note, ?), estimate_payment_terms = CASE WHEN estimate_payment_terms LIKE '[Placeholder%' THEN NULL ELSE estimate_payment_terms END WHERE id = ?`, DEMO_CARE_NOTE, IDS.company);
  const d = FORTRESS_ESTIMATE_DEFAULTS;
  run(
    db,
    `UPDATE companies SET estimate_deposit_percent = COALESCE(estimate_deposit_percent, ?), estimate_discount_enabled = 1, estimate_discount_label = COALESCE(estimate_discount_label, ?),
       estimate_discount_percent = COALESCE(estimate_discount_percent, ?), estimate_discount_cap = COALESCE(estimate_discount_cap, ?) WHERE id = ?`,
    d.depositPercent, d.discountTypeName, d.discountPercent, d.discountCap, IDS.company,
  );
  seedFortressDiscountTypes(db, IDS.company, { name: d.discountTypeName, percent: d.discountPercent, cap: d.discountCap });
  const pay = FORTRESS_PAYMENT_DEFAULTS;
  run(
    db,
    `UPDATE companies SET accept_cash = ?, accept_check = ?, pass_processing_fees = ?, card_fee_percent = COALESCE(card_fee_percent, ?), card_fee_fixed = COALESCE(card_fee_fixed, ?),
       ach_fee_percent = COALESCE(ach_fee_percent, ?), ach_fee_cap = COALESCE(ach_fee_cap, ?) WHERE id = ?`,
    pay.acceptCash, pay.acceptCheck, pay.passProcessingFees, pay.cardFeePercent, pay.cardFeeFixed, pay.achFeePercent, pay.achFeeCap, IDS.company,
  );
  run(
    db,
    `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, updated_at)
     VALUES ('cus_demo_1205', ?, NULL, 'Jordan', 'Sample', '+18505550188', 'jordan.sample@example.com', '123 Sample Ave', 'Pensacola', 'FL', '32503', 0, ?)
     ON CONFLICT(id) DO NOTHING`,
    IDS.company,
    stamp,
  );
  const valid = new Date(now);
  valid.setUTCDate(valid.getUTCDate() + 30);
  run(
    db,
    `INSERT INTO estimates (
      id, company_id, number, customer_id, status, assignee_user_id, expiration_date, customer_can_approve, layout, summary, lead_source,
      tax_rate, discount_name, discount_amount, discount_percent, discount_cap, deposit_amount, deposit_percent, public_token, created_at, updated_at
    ) VALUES ('est_demo_1205', ?, 'EST-1205', 'cus_demo_1205', 'awaiting_approval', 'usr_rick', ?, 'one', 'simple', ?, 'Office',
      0, ?, 0, ?, ?, 0, ?, 'pubdemo1205', ?, ?)
    ON CONFLICT(id) DO NOTHING`,
    IDS.company,
    dateKeyInZone(valid, "America/Chicago"),
    "Two-car garage, about 480 sq ft. We grind the concrete, then install a polyurea base coat, a full broadcast of decorative flake in your color, and a UV-stable polyaspartic clear topcoat. Sample estimate, not a real customer.",
    d.discountLabel,
    d.discountPercent,
    d.discountCap,
    d.depositPercent,
    stamp,
    stamp,
  );
  const flake = ARMORCOAT_SERVICE_COSTS.flake;
  const vapor = ARMORCOAT_SERVICE_COSTS.vapor;
  const flakeText = "Grind, crack fill, base coat, full flake broadcast, polyaspartic clear.";
  run(db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES ('opt_demo_1205_a', 'est_demo_1205', 1, 'Full flake garage floor', 'Our standard system for garages. Usually done in one day.') ON CONFLICT(id) DO NOTHING`);
  run(db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES ('opt_demo_1205_b', 'est_demo_1205', 2, 'Full flake + Moisture Vapor Block', 'Adds a moisture block for slabs that test high for moisture. A second day is required.') ON CONFLICT(id) DO NOTHING`);
  const line = (lineId: string, optionId: string, position: number, name: string, qty: number, unitPrice: number, unitCost: number, unit: string, description: string, color: string | null) =>
    run(
      db,
      `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost, unit, description, color) VALUES (?, ?, ?, 'service', ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      lineId, optionId, position, name, qty, unitPrice, unitCost, unit, description, color,
    );
  line("line_demo_1205_a1", "opt_demo_1205_a", 1, flake.name, 480, flake.unitPrice, flake.unitCost, "sq ft", flakeText, "Domino");
  line("line_demo_1205_b1", "opt_demo_1205_b", 1, flake.name, 480, flake.unitPrice, flake.unitCost, "sq ft", flakeText, "Domino");
  line("line_demo_1205_b2", "opt_demo_1205_b", 2, vapor.name, 480, vapor.unitPrice, vapor.unitCost, "sq ft", "Penetrating moisture vapor block applied before the base coat.", null);
  const terms = one<{ id: string }>(db, `SELECT id FROM terms_versions WHERE company_id = ? ORDER BY version DESC LIMIT 1`, IDS.company);
  if (terms) run(db, `UPDATE estimates SET terms_version_id = COALESCE(terms_version_id, ?) WHERE id = 'est_demo_1205'`, terms.id);
  run(db, `UPDATE counters SET value = MAX(value, 1205) WHERE company_id = ? AND name = 'estimate'`, IDS.company);
}

/** "Demo Floor Coatings" catalog. Sell prices are made-up samples. Material costs are the real ArmorCoat costs (see armorcoatPriceBook.ts). */
export const DEMO_PRICE_BOOK: SeedItem[] = [
  { kind: "service", category: "flake", name: ARMORCOAT_SERVICE_COSTS.flake.name, unit: "sq ft", unitPrice: ARMORCOAT_SERVICE_COSTS.flake.unitPrice, unitCost: ARMORCOAT_SERVICE_COSTS.flake.unitCost, sourceNote: ARMORCOAT_SERVICE_COSTS.flake.note, description: "Grind, crack fill, base coat, full flake broadcast, polyaspartic clear. Garage or patio.", options: [...ARMORCOAT_FLAKE_COLORS] },
  { kind: "service", category: "metallic", name: "Metallic epoxy system", unit: "sq ft", unitPrice: 9.5, unitCost: 3.4, description: "Primer, metallic epoxy pour, clear topcoat.", options: ["Silver Storm", "Copper Penny", "Ocean Blue", "Charcoal"] },
  { kind: "service", category: "quartz", name: "Quartz broadcast system", unit: "sq ft", unitPrice: 8.25, unitCost: 3, description: "Double broadcast quartz for high-traffic floors.", options: ["Graphite", "Sandstone"] },
  { kind: "service", category: "polyaspartic_topcoat", name: "Extra polyaspartic topcoat", unit: "sq ft", unitPrice: 1.75, unitCost: 0.55, description: "Additional UV-stable clear coat." },
  { kind: "service", category: "crack_repair", name: ARMORCOAT_SERVICE_COSTS.crack.name, unit: ARMORCOAT_SERVICE_COSTS.crack.unit, unitPrice: ARMORCOAT_SERVICE_COSTS.crack.unitPrice, unitCost: ARMORCOAT_SERVICE_COSTS.crack.unitCost, sourceUrl: TDS.fix, sourceNote: ARMORCOAT_SERVICE_COSTS.crack.note, description: "Route and fill with polyurea. Priced per crack." },
  { kind: "service", category: "crack_repair", name: ARMORCOAT_SERVICE_COSTS.crackLf.name, unit: ARMORCOAT_SERVICE_COSTS.crackLf.unit, unitPrice: ARMORCOAT_SERVICE_COSTS.crackLf.unitPrice, unitCost: ARMORCOAT_SERVICE_COSTS.crackLf.unitCost, sourceUrl: TDS.fix, sourceNote: ARMORCOAT_SERVICE_COSTS.crackLf.note, description: "Material cost per linear foot, for estimating. Not a customer sell price." },
  { kind: "service", category: "moisture_mitigation", name: ARMORCOAT_SERVICE_COSTS.vapor.name, unit: "sq ft", unitPrice: ARMORCOAT_SERVICE_COSTS.vapor.unitPrice, unitCost: ARMORCOAT_SERVICE_COSTS.vapor.unitCost, sourceUrl: ARMIDEX_TDS, sourceNote: ARMORCOAT_SERVICE_COSTS.vapor.note, description: "For slabs that test high for moisture. A second day is required." },
  { kind: "service", category: "grind_and_shine", name: ARMORCOAT_SERVICE_COSTS.grind.name, unit: "sq ft", unitPrice: ARMORCOAT_SERVICE_COSTS.grind.unitPrice, unitCost: ARMORCOAT_SERVICE_COSTS.grind.unitCost, sourceUrl: TDS.urethane, sourceNote: ARMORCOAT_SERVICE_COSTS.grind.note, description: "Grind, densify and apply a Grind-and-Shine finish." },
  { kind: "service", category: "grind_and_shine", name: ARMORCOAT_SERVICE_COSTS.grindStain.name, unit: "sq ft", unitPrice: ARMORCOAT_SERVICE_COSTS.grindStain.unitPrice, unitCost: ARMORCOAT_SERVICE_COSTS.grindStain.unitCost, sourceUrl: TDS.urethane, sourceNote: ARMORCOAT_SERVICE_COSTS.grindStain.note, description: "Grind and Shine with a stained finish." },
  { kind: "service", category: "stairs", name: "Stair tread and riser", unit: "each", unitPrice: 85, unitCost: 22 },
  { kind: "service", category: "cove_base", name: "4 in. cove base", unit: "linear ft", unitPrice: 12, unitCost: 3.5 },
  { kind: "service", category: "prep", name: "Diamond grinding prep", unit: "sq ft", unitPrice: 1, unitCost: 0.3 },
  { kind: "service", category: "other", name: "Extra crew hour", unit: "hour", unitPrice: 75, unitCost: 35 },
  ...ARMORCOAT_MATERIALS,
];

function seedDemoPayments(db: DB, now: Date, stamp: string): void {
  const count = one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM price_book_items WHERE company_id = ?`, IDS.company);
  if (!count?.n) seedPriceBook(db, IDS.company, DEMO_PRICE_BOOK, stamp);

  // Pretend Stripe account so the DEMO card form works. No real Stripe account exists.
  run(
    db,
    `INSERT INTO payment_accounts (company_id, provider, account_id, dashboard, charges_enabled, accept_card, accept_ach, application_fee_percent, updated_at)
     VALUES (?, 'demo', 'acct_demo_floorcoatings', 'full', 1, 1, 1, 0, ?) ON CONFLICT(company_id) DO NOTHING`,
    IDS.company,
    stamp,
  );
  // 25% deposit on the walkthrough estimate.
  run(db, `UPDATE estimates SET deposit_amount = 950 WHERE id = 'est_demo_1002' AND deposit_amount = 0`);

  const day = (offset: number) => {
    const value = new Date(now);
    value.setUTCDate(value.getUTCDate() + offset);
    return value.toISOString();
  };
  const invoices = [
    ["inv_demo_1105", "INV-1001", "job_board_5", "cus_reese", "Garage flake floor", 2200, "paydemo1105", -2],
    ["inv_demo_1106", "INV-1002", "job_board_6", "cus_parker", "Patio coating", 4100, "paydemo1106", -5],
    ["inv_demo_1107", "INV-1003", "job_board_7", "cus_skyler", "Garage flake floor", 3900, "paydemo1107", -9],
  ] as const;
  for (const [invoiceId, number, jobId, customerId, title, amount, token, offset] of invoices) {
    if (!one(db, `SELECT id FROM jobs WHERE id = ?`, jobId) || !one(db, `SELECT id FROM customers WHERE id = ?`, customerId)) continue;
    const lines = JSON.stringify([{ name: title, description: "Sample line. Not a real customer.", qty: 1, unit: "each", unitPrice: amount, total: amount }]);
    run(
      db,
      `INSERT INTO invoices (id, company_id, number, job_id, estimate_id, customer_id, title, lines_json, subtotal, tax, total, due_date, public_token, sent_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      invoiceId, IDS.company, number, jobId, customerId, title, lines, amount, amount, day(offset + 14).slice(0, 10), token, day(offset), day(offset), day(offset),
    );
  }
  run(db, `INSERT INTO counters (company_id, name, value) VALUES (?, 'invoice', 1003) ON CONFLICT(company_id, name) DO UPDATE SET value = MAX(value, 1003)`, IDS.company);
  run(
    db,
    `INSERT INTO payments (id, company_id, invoice_id, estimate_id, job_id, purpose, method, provider, provider_ref, amount, application_fee, status, note, payer_name, recorded_by, created_at)
     VALUES ('pay_demo_1106', ?, 'inv_demo_1106', NULL, 'job_board_6', 'invoice', 'check', 'manual', NULL, 1000, 0, 'succeeded', 'Check #1042 · Sample payment', NULL, ?, ?) ON CONFLICT(id) DO NOTHING`,
    IDS.company, IDS.dawn, day(-4),
  );
  run(
    db,
    `INSERT INTO payments (id, company_id, invoice_id, estimate_id, job_id, purpose, method, provider, provider_ref, amount, application_fee, status, note, payer_name, recorded_by, created_at)
     VALUES ('pay_demo_1107', ?, 'inv_demo_1107', NULL, 'job_board_7', 'invoice', 'card', 'demo', 'demo_seed_1107', 3900, 0, 'succeeded', 'Demo card ending 4242', 'Skyler Sample', NULL, ?) ON CONFLICT(id) DO NOTHING`,
    IDS.company, day(-8),
  );
}

function seedWeek(db: DB, now: Date, stamp: string): void {
  const zone = "America/Chicago";
  const [y, m, d] = dateKeyInZone(now, zone).split("-").map(Number);
  const at = (offset: number, hour: number) => {
    const day = new Date(Date.UTC(y, m - 1, d + offset));
    return zonedTimeToUtc({ year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour, minute: 0, second: 0 }, zone).toISOString();
  };

  const customers = [
    ["cus_demo_1", "Sample", "Customer", "+18505550131", "sample.customer@example.com", "11 Example St", "Gulf Breeze", "32563"],
    ["cus_demo_2", "Jamie", "Example", "+18505550132", "jamie.example@example.com", "22 Example St", "Pensacola", "32501"],
    ["cus_demo_3", "Robin", "Testcase", "+18505550133", "robin.testcase@example.com", "33 Example St", "Navarre", "32566"],
    ["cus_demo_4", "Casey", "Placeholder", "+18505550134", "casey.placeholder@example.com", "44 Example St", "Gulf Breeze", "32561"],
  ] as const;
  for (const [id, first, last, phone, email, address, city, postal] of customers) {
    run(
      db,
      `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 'FL', ?, 0, ?) ON CONFLICT(id) DO NOTHING`,
      id, IDS.company, first, last, phone, email, address, city, postal, stamp,
    );
  }

  // Jobs spread across this week and next. Dates roll forward on every boot.
  const jobs = [
    ["job_demo_1", "FT-1201", "cus_demo_1", 1, 8, 12, "usr_adam", 3400, "Garage flake floor"],
    ["job_demo_2", "FT-1202", "cus_demo_2", 2, 9, 13, "usr_dillon", 2850, "Patio coating"],
    ["job_demo_3", "FT-1203", "cus_demo_3", 3, 8, 11, "usr_rick", 1980, "Porch coating"],
    ["job_demo_4", "FT-1204", "cus_demo_4", 4, 10, 14, "usr_adam", 4600, "3-car garage metallic"],
    ["job_demo_5", "FT-1205", "cus_sample_garage", 7, 8, 12, "usr_justin", 2700, "Shop floor coating"],
    ["job_demo_6", "FT-1206", "cus_demo_2", 8, 9, 12, "usr_adam", 1500, "Pool deck reseal"],
    ["job_demo_7", "FT-1207", "cus_demo_1", 9, 13, 16, "usr_dillon", 3900, "Garage flake floor"],
    ["job_demo_8", "FT-1208", "cus_demo_3", 10, 8, 15, "usr_rick", 5200, "Commercial bay coating"],
  ] as const;
  for (const [id, number, customerId, offset, startHour, endHour, assignee, value, title] of jobs) {
    const customer = one<{ address1: string; city: string; postal_code: string }>(db, `SELECT address1, city, postal_code FROM customers WHERE id = ?`, customerId);
    run(
      db,
      `INSERT INTO jobs (
        id, company_id, number, customer_id, office_id, crew_id, assignee_user_id, title, status, work_type, monetary_value,
        address1, city, state, postal_code, scheduled_start, scheduled_end, pipeline_stage, source, sales_notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 'install', ?, ?, ?, 'FL', ?, ?, ?, 'Scheduled', 'Website', 'Sample job. Not a real customer.', ?, ?)
      ON CONFLICT(id) DO UPDATE SET scheduled_start = excluded.scheduled_start, scheduled_end = excluded.scheduled_end`,
      id, IDS.company, number, customerId, IDS.gulf, IDS.crew, assignee, title, value,
      customer?.address1 ?? null, customer?.city ?? null, customer?.postal_code ?? null,
      at(offset, startHour), at(offset, endHour), stamp, stamp,
    );
    const hasChecklist = one(db, `SELECT id FROM job_checklist_items WHERE job_id = ? LIMIT 1`, id);
    if (!hasChecklist) copyChecklist(db, id);
  }

  // Estimate visits on the calendar this week and next.
  const estimates = [
    ["est_demo_1", "EST-1201", "cus_demo_4", 1, 15, "Scheduled", 3600],
    ["est_demo_2", "EST-1202", "cus_demo_2", 3, 14, "Scheduled", 2200],
    ["est_demo_3", "EST-1203", "cus_demo_1", 6, 10, "Scheduled", 4800],
    ["est_demo_4", "EST-1204", "cus_demo_3", null, null, "Sent", 2950],
  ] as const;
  for (const [id, number, customerId, offset, hour, stage, total] of estimates) {
    const start = offset === null || hour === null ? null : at(offset, hour);
    const end = offset === null || hour === null ? null : at(offset, hour + 1);
    run(
      db,
      `INSERT INTO estimates (
        id, company_id, number, customer_id, status, assignee_user_id, scheduled_start, scheduled_end, expiration_date,
        customer_can_approve, layout, summary, lead_source, pipeline_stage, tax_rate, discount_amount, deposit_amount, public_token, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2027-12-31', 'one', 'simple', 'Sample estimate. Not a real customer.', 'Website', ?, 0, 0, 0, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET scheduled_start = excluded.scheduled_start, scheduled_end = excluded.scheduled_end`,
      id, IDS.company, number, customerId, start ? "scheduled" : "unscheduled", "usr_rick", start, end, stage, `pub${id.replace(/_/g, "")}`, stamp, stamp,
    );
    run(db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES (?, ?, 1, 'Option #1', 'Full flake system') ON CONFLICT(id) DO NOTHING`, `opt_${id}`, id);
    run(db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES (?, ?, 2, 'Option #2', 'Metallic upgrade') ON CONFLICT(id) DO NOTHING`, `opt2_${id}`, id);
    run(db, `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost) VALUES (?, ?, 1, 'service', 'Garage floor coating', 1, ?, 0) ON CONFLICT(id) DO NOTHING`, `line_${id}`, `opt_${id}`, total);
    run(db, `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost) VALUES (?, ?, 1, 'service', 'Metallic floor coating', 1, ?, 0) ON CONFLICT(id) DO NOTHING`, `line2_${id}`, `opt2_${id}`, Math.round(total * 1.35));
  }

  run(
    db,
    `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, updated_at)
     VALUES ('cus_demo_1002', ?, NULL, 'Morgan', 'Hale', '+18505550135', 'morgan.hale@example.com', '55 Example St', 'Gulf Breeze', 'FL', '32563', 0, ?)
     ON CONFLICT(id) DO NOTHING`,
    IDS.company,
    stamp,
  );
  run(
    db,
    `INSERT INTO estimates (
      id, company_id, number, customer_id, status, assignee_user_id, expiration_date, customer_can_approve, layout, summary, lead_source,
      tax_rate, discount_amount, deposit_amount, public_token, created_at, updated_at
    ) VALUES ('est_demo_1002', ?, 'EST-1002', 'cus_demo_1002', 'unscheduled', 'usr_rick', '2027-12-31', 'one', 'simple',
      'Wants 2 car garage coated. Domino flake. Sample estimate, not a real customer.', 'Office', 0, 0, 0, 'pubdemo1002', ?, ?)
    ON CONFLICT(id) DO NOTHING`,
    IDS.company,
    stamp,
    stamp,
  );
  run(db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES ('opt_demo_1002', 'est_demo_1002', 1, 'Option #1', 'Standard flake floor') ON CONFLICT(id) DO NOTHING`);
  run(db, `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost) VALUES ('line_demo_1002_a', 'opt_demo_1002', 1, 'service', 'Garage floor coating', 400, 6.5, 2.1) ON CONFLICT(id) DO NOTHING`);
  run(db, `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost) VALUES ('line_demo_1002_b', 'opt_demo_1002', 2, 'service', 'Flake broadcast', 400, 1.25, 0.4) ON CONFLICT(id) DO NOTHING`);
  run(db, `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost) VALUES ('line_demo_1002_c', 'opt_demo_1002', 3, 'service', 'Topcoat', 400, 1.75, 0.55) ON CONFLICT(id) DO NOTHING`);
  run(db, `UPDATE counters SET value = MAX(value, 1204) WHERE company_id = ? AND name = 'estimate'`, IDS.company);

  seedDispatchDay(db, now, stamp);

  run(
    db,
    `INSERT INTO calendar_events (id, company_id, name, note, location, assignee_user_id, starts_at, ends_at, created_at)
     VALUES ('cev_demo_meeting', ?, 'Crew meeting', 'Sample calendar block.', 'Shop', 'usr_rick', ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET starts_at = excluded.starts_at, ends_at = excluded.ends_at`,
    IDS.company, at(7, 7), at(7, 8), stamp,
  );
}

// Estimate visits at different times of day (plus a two-day job) so the hourly dispatch timeline looks like a real office day.
// All names are made up; dates roll forward on every boot.
function seedDispatchDay(db: DB, now: Date, stamp: string): void {
  const zone = "America/Chicago";
  const [y, m, d] = dateKeyInZone(now, zone).split("-").map(Number);
  const at = (offset: number, hour: number) => {
    const whole = Math.floor(hour);
    const minute = Math.round((hour - whole) * 60);
    const day = new Date(Date.UTC(y, m - 1, d + offset));
    return zonedTimeToUtc({ year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: whole, minute, second: 0 }, zone).toISOString();
  };
  const customers = [
    ["cus_demo_5", "Avery", "Sampleton", "+18505550136", "avery.sampleton@example.com", "66 Example St", "Pensacola", "32503"],
    ["cus_demo_6", "Riley", "Mockford", "+18505550137", "riley.mockford@example.com", "77 Example St", "Milton", "32570"],
    ["cus_demo_7", "Quinn", "Fakerson", "+18505550138", "quinn.fakerson@example.com", "88 Example St", "Navarre", "32566"],
    ["cus_demo_8", "Harper", "Demoline", "+18505550139", "harper.demoline@example.com", "99 Example St", "Pace", "32571"],
    ["cus_demo_9", "Parker", "Testwell", "+18505550140", "parker.testwell@example.com", "101 Example St", "Gulf Breeze", "32561"],
  ] as const;
  for (const [id, first, last, phone, email, address, city, postal] of customers) {
    run(
      db,
      `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 'FL', ?, 0, ?) ON CONFLICT(id) DO NOTHING`,
      id, IDS.company, first, last, phone, email, address, city, postal, stamp,
    );
  }
  // [id, number, customer, dayOffset, startHour, hours, assignee|null, total]
  const visits = [
    ["est_disp_1", "EST-1210", "cus_demo_5", 0, 8.5, 1, "usr_rick", 3200],
    ["est_disp_2", "EST-1211", "cus_demo_6", 0, 10, 1.5, "usr_rick", 4100],
    ["est_disp_3", "EST-1212", "cus_demo_7", 0, 13, 1, "usr_rick", 2650],
    ["est_disp_4", "EST-1213", "cus_demo_8", 0, 13.5, 1, "usr_keith", 2900],
    ["est_disp_5", "EST-1214", "cus_demo_9", 0, 15.5, 1, "usr_dawn", 1800],
    ["est_disp_6", "EST-1215", "cus_demo_2", 0, 11, 1, null, 2400],
    ["est_disp_7", "EST-1216", "cus_demo_3", 0, 9, 1, "usr_keith", 3700],
    ["est_disp_8", "EST-1217", "cus_demo_6", 1, 9, 1, "usr_rick", 5100],
    ["est_disp_9", "EST-1218", "cus_demo_9", 1, 11.5, 1, "usr_keith", 2100],
    ["est_disp_10", "EST-1219", "cus_demo_5", 1, 14, 1, "usr_dawn", 3300],
    ["est_disp_11", "EST-1220", "cus_demo_8", 2, 10.5, 1, "usr_rick", 2750],
    ["est_disp_12", "EST-1221", "cus_demo_7", 2, 16, 1, null, 1900],
  ] as const;
  for (const [id, number, customerId, offset, hour, length, assignee, total] of visits) {
    run(
      db,
      `INSERT INTO estimates (
        id, company_id, number, customer_id, status, assignee_user_id, scheduled_start, scheduled_end, expiration_date,
        customer_can_approve, layout, summary, lead_source, pipeline_stage, tax_rate, discount_amount, deposit_amount, public_token, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'scheduled', ?, ?, ?, '2027-12-31', 'one', 'simple', 'Sample estimate visit. Not a real customer.', 'Website', 'Scheduled', 0, 0, 0, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET scheduled_start = excluded.scheduled_start, scheduled_end = excluded.scheduled_end`,
      id, IDS.company, number, customerId, assignee, at(offset, hour), at(offset, hour + length), `pub${id.replace(/_/g, "")}`, stamp, stamp,
    );
    run(db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES (?, ?, 1, 'Option #1', 'Full flake system') ON CONFLICT(id) DO NOTHING`, `opt_${id}`, id);
    run(db, `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost) VALUES (?, ?, 1, 'service', 'Garage floor coating', 1, ?, 0) ON CONFLICT(id) DO NOTHING`, `line_${id}`, `opt_${id}`, total);
  }
  run(db, `UPDATE counters SET value = MAX(value, 1221) WHERE company_id = ? AND name = 'estimate'`, IDS.company);
  // [id, number, customer, startOffset, startHour, endOffset, endHour, assignee, value, title]
  const jobs = [
    ["job_disp_1", "FT-1210", "cus_demo_7", 0, 7.5, 0, 12, "usr_adam", 2600, "Garage flake floor"],
    ["job_disp_2", "FT-1211", "cus_demo_8", 0, 8, 1, 16, "usr_dillon", 7800, "Two-day commercial floor"],
    ["job_disp_3", "FT-1212", "cus_demo_9", 1, 12.5, 1, 16.5, "usr_adam", 2300, "Patio coating"],
  ] as const;
  for (const [id, number, customerId, startOffset, startHour, endOffset, endHour, assignee, value, title] of jobs) {
    const customer = one<{ address1: string; city: string; postal_code: string }>(db, `SELECT address1, city, postal_code FROM customers WHERE id = ?`, customerId);
    run(
      db,
      `INSERT INTO jobs (
        id, company_id, number, customer_id, office_id, crew_id, assignee_user_id, title, status, work_type, monetary_value,
        address1, city, state, postal_code, scheduled_start, scheduled_end, pipeline_stage, source, sales_notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 'install', ?, ?, ?, 'FL', ?, ?, ?, 'Scheduled', 'Website', 'Sample job. Not a real customer.', ?, ?)
      ON CONFLICT(id) DO UPDATE SET scheduled_start = excluded.scheduled_start, scheduled_end = excluded.scheduled_end`,
      id, IDS.company, number, customerId, IDS.gulf, IDS.crew, assignee, title, value,
      customer?.address1 ?? null, customer?.city ?? null, customer?.postal_code ?? null,
      at(startOffset, startHour), at(endOffset, endHour), stamp, stamp,
    );
    const hasChecklist = one(db, `SELECT id FROM job_checklist_items WHERE job_id = ? LIMIT 1`, id);
    if (!hasChecklist) copyChecklist(db, id);
  }
}

function copyChecklist(db: DB, jobId: string): void {
  const template = one<{ id: string }>(db, `SELECT id FROM checklist_templates WHERE company_id = ? AND is_default = 1 LIMIT 1`, IDS.company);
  if (!template) return;
  const items = many<{ position: number; step_key: string; label: string; instructions: string | null; require_photo: number; require_reading: number; reading_label: string | null; reading_unit: string | null }>(
    db,
    `SELECT position, step_key, label, instructions, require_photo, require_reading, reading_label, reading_unit FROM checklist_template_items WHERE template_id = ? ORDER BY position`,
    template.id,
  );
  for (const item of items) {
    run(
      db,
      `INSERT INTO job_checklist_items (id, job_id, position, step_key, label, instructions, require_photo, require_reading, reading_label, reading_unit, completed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      `chk_${jobId}_${item.position}`, jobId, item.position, item.step_key, item.label, item.instructions, item.require_photo, item.require_reading, item.reading_label, item.reading_unit,
    );
  }
}

/** Recreate the won estimate Michael submitted on the demo (steve boehmer / EST-1228) after a re-seed. */
function seedBoehmerWonEstimate(db: DB, now: Date, stamp: string): void {
  run(
    db,
    `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, updated_at)
     VALUES ('cus_demo_boehmer', ?, NULL, 'steve', 'boehmer', '666666666', NULL, '2009 Mako Street', 'Pensacola', 'FL', NULL, 0, ?)
     ON CONFLICT(id) DO NOTHING`,
    IDS.company,
    stamp,
  );
  const expiration = new Date(now);
  expiration.setUTCFullYear(expiration.getUTCFullYear() + 1);
  const flake = ARMORCOAT_SERVICE_COSTS.flake;
  run(
    db,
    `INSERT INTO estimates (
      id, company_id, number, customer_id, status, assignee_user_id, expiration_date, customer_can_approve, layout, summary, lead_source,
      tax_rate, discount_name, discount_amount, discount_percent, discount_cap, deposit_amount, pipeline_stage, job_id, won_at, won_by,
      public_token, created_at, updated_at
    ) VALUES (
      'est_demo_boehmer', ?, 'EST-1228', 'cus_demo_boehmer', 'pro_approved', 'usr_keith', ?, 'one', 'simple', NULL, 'Phone call',
      0, 'Military / First responder discount', 500, 10, 500, 11069.75, 'Won Job', 'job_demo_boehmer', ?, ?,
      'pubdemoboehmer', ?, ?
    ) ON CONFLICT(id) DO NOTHING`,
    IDS.company,
    expiration.toISOString().slice(0, 10),
    stamp,
    IDS.rick,
    stamp,
    stamp,
  );
  run(db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES ('opt_demo_boehmer', 'est_demo_boehmer', 1, 'Option #1', NULL) ON CONFLICT(id) DO NOTHING`);
  run(
    db,
    `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost, unit, description, color)
     VALUES ('line_demo_boehmer', 'opt_demo_boehmer', 1, 'service', ?, 3483, ?, ?, 'sq ft', 'Grind, crack fill, base coat, full flake broadcast, polyaspartic clear. Garage or patio.', NULL)
     ON CONFLICT(id) DO NOTHING`,
    flake.name,
    flake.unitPrice,
    flake.unitCost,
  );
  run(
    db,
    `INSERT INTO jobs (
      id, company_id, number, customer_id, office_id, crew_id, assignee_user_id, title, status, work_type, monetary_value,
      address1, city, state, postal_code, scheduled_start, scheduled_end, source, lead_source, sales_notes, created_at, updated_at
    ) VALUES (
      'job_demo_boehmer', ?, 'FT-1228', 'cus_demo_boehmer', ?, NULL, 'usr_keith', 'Estimate EST-1228', 'scheduled', 'install', 22139.5,
      '2009 Mako Street', 'Pensacola', 'FL', NULL, NULL, NULL, 'estimate', 'Phone call', NULL, ?, ?
    ) ON CONFLICT(id) DO NOTHING`,
    IDS.company,
    IDS.gulf,
    stamp,
    stamp,
  );
  const hasChecklist = one(db, `SELECT id FROM job_checklist_items WHERE job_id = 'job_demo_boehmer' LIMIT 1`);
  if (!hasChecklist) copyChecklist(db, "job_demo_boehmer");
  run(db, `UPDATE counters SET value = MAX(value, 1228) WHERE company_id = ? AND name = 'estimate'`, IDS.company);
  run(db, `UPDATE counters SET value = MAX(value, 1228) WHERE company_id = ? AND name = 'job'`, IDS.company);
}

