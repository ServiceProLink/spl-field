import { dateKeyInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { one, run, type DB } from "./db";
import { copyDefaultChecklist, IDS } from "./seed";
import { hashPassword } from "./password";
import { encryptSecret } from "./services/ghlConnect";
import { defaultPermissions } from "./services/office";
import { DEFAULT_PRICE_BOOK, seedPriceBook } from "./services/priceBook";
import { ensureCompanyBasics, ensureSubscription } from "./services/platform";

/**
 * Multi-company demo (DEMO_MODE=1 only). Three made-up companies so switching shows
 * fully separate data:
 *  - Demo Floor Coatings (co_fortress, renamed in the demo)  Partner plan, GHL mock location
 *  - Sample Coatings Co (co_sample)                           Field plan trial, 7 users ($80 + 2 x $20), its own mock GHL location
 *  - Demo Floors LLC (co_demo)                                Field plan, paid, 3 users ($80), GHL not connected yet
 * Morgan Multi works for two of them with one email, to show the company picker.
 */
export const MULTI_DEMO_EMAIL = "morgan.multi@demo.example";
/** Fake sample login for the company picker demo. Not a real person or account. */
export const MULTI_DEMO_PASSWORD = "demo-picker-2026";

type Staff = { id: string; name: string; email: string; role: "dispatcher" | "crew_lead" | "crew_member"; color: string };
type Job = { id: string; customer: string; first: string; last: string; address: string; city: string; zip: string; day: number; hour: number; title: string; value: number; status: string };

const COMPANIES: { id: string; plan: "standard"; status: string; trialDays: number | null; prefix: string; ghl: { location: string; from: string } | null; staff: Staff[]; jobs: Job[] }[] = [
  {
    id: "co_sample",
    plan: "standard",
    status: "trialing",
    trialDays: 9,
    prefix: "SC",
    ghl: { location: "mockLocSample01", from: "+18505550141" },
    staff: [
      { id: "usr_sc_riley", name: "Riley Sample", email: "riley@samplecoatings.example", role: "dispatcher", color: "#E91E63" },
      { id: "usr_sc_jordan", name: "Jordan Sample", email: "jordan@samplecoatings.example", role: "crew_lead", color: "#0297A7" },
      { id: "usr_sc_taylor", name: "Taylor Sample", email: "taylor@samplecoatings.example", role: "crew_member", color: "#8D6E63" },
      { id: "usr_sc_drew", name: "Drew Sample", email: "drew@samplecoatings.example", role: "crew_member", color: "#546E7A" },
      { id: "usr_sc_quinn", name: "Quinn Sample", email: "quinn@samplecoatings.example", role: "crew_member", color: "#7CB342" },
    ],
    jobs: [
      { id: "job_sc_1", customer: "cus_sc_ava", first: "Ava", last: "Practice", address: "21 Sample St", city: "Pensacola", zip: "32501", day: 0, hour: 9, title: "Garage flake floor", value: 3200, status: "scheduled" },
      { id: "job_sc_2", customer: "cus_sc_ben", first: "Ben", last: "Trial", address: "8 Training Way", city: "Pensacola", zip: "32503", day: 1, hour: 13, title: "Patio coating", value: 2600, status: "scheduled" },
      { id: "job_sc_3", customer: "cus_sc_cara", first: "Cara", last: "Example", address: "300 Mock Blvd", city: "Pensacola", zip: "32504", day: 2, hour: 10, title: "Shop floor metallic", value: 7400, status: "scheduled" },
    ],
  },
  {
    id: "co_demo",
    plan: "standard",
    status: "active",
    trialDays: null,
    prefix: "DF",
    ghl: null,
    staff: [{ id: "usr_df_sky", name: "Sky Demo", email: "sky@demofloors.example", role: "crew_lead", color: "#6A1B9A" }],
    jobs: [
      { id: "job_df_1", customer: "cus_df_dan", first: "Dan", last: "Placeholder", address: "5 Pretend Ct", city: "Gulf Breeze", zip: "32563", day: 0, hour: 11, title: "Two-car garage", value: 2900, status: "scheduled" },
      { id: "job_df_2", customer: "cus_df_eve", first: "Eve", last: "Fictional", address: "77 Notreal Rd", city: "Gulf Breeze", zip: "32561", day: 3, hour: 8, title: "Pool deck refresh", value: 4100, status: "scheduled" },
    ],
  },
];

export function seedDemoCompanies(db: DB, now = new Date()): void {
  if (process.env.DEMO_MODE !== "1") return;
  const stamp = now.toISOString();
  const passwordHash = hashPassword(MULTI_DEMO_PASSWORD);
  // SPL platform admin in the demo: the demo owner (stands in for Michael / SPL staff).
  run(db, `UPDATE users SET platform_admin = 1 WHERE id = ?`, IDS.rick);
  ensureSubscription(db, IDS.company, "partner", "active", now);

  for (const company of COMPANIES) {
    if (!one(db, `SELECT id FROM companies WHERE id = ?`, company.id)) continue;
    run(db, `UPDATE companies SET job_prefix = COALESCE(job_prefix, ?), shop_phone = COALESCE(shop_phone, '(850) 555-0140') WHERE id = ?`, company.prefix, company.id);
    ensureCompanyBasics(db, company.id, now);
    const trialEnds = company.trialDays ? new Date(now.getTime() + company.trialDays * 86_400_000).toISOString() : null;
    ensureSubscription(db, company.id, company.plan, company.status, now, trialEnds);
    const office = one<{ default_office_id: string }>(db, `SELECT default_office_id FROM companies WHERE id = ?`, company.id)!.default_office_id;
    if (!one(db, `SELECT id FROM price_book_items WHERE company_id = ? LIMIT 1`, company.id)) seedPriceBook(db, company.id, DEFAULT_PRICE_BOOK, stamp);
    if (company.ghl) {
      run(
        db,
        `UPDATE ghl_connections SET location_id = ?, sms_from_number = ?, pit_ciphertext = ?, pit_hint = '••••demo', connection_source = 'settings', last_test_at = ?, last_test_result = 'ok: Mock test passed. No call was made to GoHighLevel.'
         WHERE company_id = ? AND location_id = ''`,
        company.ghl.location,
        company.ghl.from,
        encryptSecret("pit-demo-not-a-real-token"),
        stamp,
        company.id,
      );
    }
    for (const person of company.staff) {
      run(
        db,
        `INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, color, permissions_json)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 1, 0, 'Sample staff member. Not a real person.', ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
        person.id,
        company.id,
        office,
        person.name,
        person.email,
        person.role,
        passwordHash,
        stamp,
        person.color,
        JSON.stringify(defaultPermissions(person.role)),
      );
    }
    const lead = company.staff.find((person) => person.role === "crew_lead");
    const crewId = `crew_${company.id}`;
    run(db, `INSERT INTO crews (id, company_id, office_id, name, lead_user_id) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`, crewId, company.id, office, "Crew 1", lead?.id ?? null);
    if (lead) run(db, `INSERT INTO crew_members (crew_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING`, crewId, lead.id);
    const today = dateKeyInZone(now, "America/Chicago");
    const [y, m, d] = today.split("-").map(Number);
    company.jobs.forEach((job, index) => {
      run(
        db,
        `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, updated_at)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 'FL', ?, 0, ?) ON CONFLICT(id) DO NOTHING`,
        job.customer,
        company.id,
        job.first,
        job.last,
        `+1850555${String(160 + index + (company.id === "co_demo" ? 10 : 0)).padStart(4, "0")}`,
        `${job.first.toLowerCase()}.${job.last.toLowerCase()}@example.com`,
        job.address,
        job.city,
        job.zip,
        stamp,
      );
      const start = zonedTimeToUtc({ year: y!, month: m!, day: d! + job.day, hour: job.hour, minute: 0, second: 0 }, "America/Chicago");
      const end = new Date(start.getTime() + 3 * 3_600_000);
      const exists = one(db, `SELECT id FROM jobs WHERE id = ?`, job.id);
      run(
        db,
        `INSERT INTO jobs (id, company_id, number, customer_id, office_id, crew_id, assignee_user_id, title, status, work_type, monetary_value,
           address1, city, state, postal_code, scheduled_start, scheduled_end, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'install', ?, ?, ?, 'FL', ?, ?, ?, 'sample', ?, ?)
         ON CONFLICT(id) DO UPDATE SET scheduled_start = excluded.scheduled_start, scheduled_end = excluded.scheduled_end`,
        job.id,
        company.id,
        `${company.prefix}-${1001 + index}`,
        job.customer,
        office,
        crewId,
        lead?.id ?? null,
        job.title,
        job.status,
        job.value,
        job.address,
        job.city,
        job.zip,
        start.toISOString(),
        end.toISOString(),
        stamp,
        stamp,
      );
      if (!exists) copyDefaultChecklist(db, job.id);
    });
    run(db, `UPDATE counters SET value = MAX(value, ?) WHERE company_id = ? AND name = 'job'`, 1000 + company.jobs.length, company.id);
  }

  // One person, two companies (same email): Morgan is the office for Sample Coatings and a crew lead at Demo Floors.
  const memberships: [string, string, "dispatcher" | "crew_lead"][] = [
    ["usr_multi_sc", "co_sample", "dispatcher"],
    ["usr_multi_df", "co_demo", "crew_lead"],
  ];
  for (const [userId, companyId, role] of memberships) {
    if (!one(db, `SELECT id FROM companies WHERE id = ?`, companyId)) continue;
    run(
      db,
      `INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, color, permissions_json)
       VALUES (?, ?, (SELECT default_office_id FROM companies WHERE id = ?), 'Morgan Multi', ?, NULL, ?, ?, 1, 0, 'Sample person in two companies. Not real.', ?, '#F9A825', ?)
       ON CONFLICT(id) DO UPDATE SET password_hash = excluded.password_hash`,
      userId,
      companyId,
      companyId,
      MULTI_DEMO_EMAIL,
      role,
      passwordHash,
      stamp,
      JSON.stringify(defaultPermissions(role)),
    );
  }
}
