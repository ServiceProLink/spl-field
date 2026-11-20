import { randomBytes } from "node:crypto";
import { dateKeyInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { many, one, run, type DB } from "./db";
import { IDS } from "./seed";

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
  run(db, `UPDATE message_templates SET body = REPLACE(body, 'Fortress Floor Coatings', ?)`, DEMO_COMPANY_NAME);
  run(
    db,
    `UPDATE ghl_connections SET location_id = 'demo-location', pipeline_id = 'demo-pipeline', job_scheduled_stage_id = 'demo-scheduled',
      job_completed_stage_id = 'demo-completed', in_progress_stage_id = '', sms_from_number = '+18505550100', webhook_secret = ?`,
    randomBytes(24).toString("hex"),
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

  run(
    db,
    `INSERT INTO calendar_events (id, company_id, name, note, location, assignee_user_id, starts_at, ends_at, created_at)
     VALUES ('cev_demo_meeting', ?, 'Crew meeting', 'Sample calendar block.', 'Shop', 'usr_rick', ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET starts_at = excluded.starts_at, ends_at = excluded.ends_at`,
    IDS.company, at(7, 7), at(7, 8), stamp,
  );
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
