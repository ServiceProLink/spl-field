import { dateKeyInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { one, run, type DB } from "./db";
import { FORTRESS_LOGO } from "./fortressLogo";
import { seedDemoBoard } from "./seedDemoBoard";
import { hashPassword } from "./password";
import { IDS, copyDefaultChecklist, resolveSeedPassword } from "./seed";
import { ESTIMATE_OMW_TEXT, JOB_OMW_TEXT, JOB_REMINDER_TEXT, LEGACY_JOB_REMINDER_TEXT, LEGACY_OMW_TEXT, NOTIFICATIONS_DEFAULT_OFF, NOTIFICATION_DEFAULTS, defaultHours, defaultPermissions } from "./services/office";

const STARTER_TERMS =
  "1. Scope. The crew will install the coating described on the approved option.\n2. Return to use. 24 hours for light foot traffic, 24 hours for lightweight items, 48-72 hours for full use.\n3. Samples. Color chips are a guide.";

function productionSeed(): boolean {
  return process.env.NODE_ENV === "production" && process.env.DEMO_MODE !== "1";
}

function logo(letters: string, color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" rx="14" fill="${color}"/><text x="40" y="50" text-anchor="middle" font-family="Arial" font-size="28" fill="white">${letters}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const HOURS = JSON.stringify(defaultHours());

type Brand = {
  id: string;
  name: string;
  slug: string;
  phone: string;
  email: string;
  address1: string;
  city: string;
  state: string;
  postal: string;
  website: string;
  license: string;
  legal: string;
  footer: string;
  terms: string;
  description: string;
  logo: string;
  ownerId: string;
  ownerName: string;
  ownerEmail: string;
  customerId: string;
  first: string;
  last: string;
  customerPhone: string;
  customerEmail: string;
  customerAddress: string;
  estimateId: string;
  optionId: string;
  lineId: string;
  token: string;
};

const BRANDS: Brand[] = [
  {
    id: "co_sample",
    name: "Sample Coatings Co",
    slug: "sample-coatings",
    phone: "(850) 555-0140",
    email: "office@samplecoatings.example",
    address1: "10 Demo Lane",
    city: "Pensacola",
    state: "FL",
    postal: "32501",
    website: "https://samplecoatings.example",
    license: "SC-1001",
    legal: "Sample Coatings Co",
    footer: "Sample Coatings Co installs practice floors for training. This is not a customer invoice.",
    terms: "1. Scope. Sample Coatings Co will coat only the area named in the chosen option.\n2. Cure. 24 hours for light foot traffic, 24 hours for lightweight items, 48-72 hours for full use.\n3. Color. Printed chips are samples, not a promise of an exact match.",
    description: "A demo contractor used to show branding. Not a real customer.",
    logo: logo("SC", "#0057FF"),
    ownerId: "usr_sample_owner",
    ownerName: "Casey Sample",
    ownerEmail: "owner@samplecoatings.example",
    customerId: "cus_casey",
    first: "Casey",
    last: "Sample",
    customerPhone: "+18505550140",
    customerEmail: "casey.sample@example.com",
    customerAddress: "10 Demo Lane",
    estimateId: "est_casey",
    optionId: "opt_casey",
    lineId: "line_casey",
    token: "pubcaseysample",
  },
  {
    id: "co_demo",
    name: "Demo Floors LLC",
    slug: "demo-floors",
    phone: "(850) 555-0190",
    email: "hello@demofloors.example",
    address1: "90 Practice Ave",
    city: "Gulf Breeze",
    state: "FL",
    postal: "32563",
    website: "https://demofloors.example",
    license: "DF-2090",
    legal: "Demo Floors LLC",
    footer: "Demo Floors LLC is a second sample company. Its logo, phone, and terms are not Sample Coatings Co.",
    terms: "1. Work. Demo Floors LLC will complete the option the customer approves.\n2. Site. The customer clears the floor before the crew arrives.\n3. Warranty. This demo document has no warranty because it is sample data.",
    description: "Second demo contractor so branding stays separate from Sample Coatings Co.",
    logo: logo("DF", "#388E3C"),
    ownerId: "usr_demo_owner",
    ownerName: "Alex Demo",
    ownerEmail: "owner@demofloors.example",
    customerId: "cus_alex",
    first: "Alex",
    last: "Demo",
    customerPhone: "+18505550190",
    customerEmail: "alex.demo@example.com",
    customerAddress: "90 Practice Ave",
    estimateId: "est_alex",
    optionId: "opt_alex",
    lineId: "line_alex",
    token: "pubalexdemo",
  },
];

export function seedOfficeLayer(db: DB, now = new Date()): void {
  const stamp = now.toISOString();
  const password = resolveSeedPassword();
  const passwordHash = hashPassword(password.password);
  const mustChange = password.mustChangePassword ? 1 : 0;

  const fortress = one<{ id: string }>(db, `SELECT id FROM companies WHERE id = ?`, IDS.company);
  if (fortress && productionSeed()) {
    run(
      db,
      `UPDATE companies SET terms_text = COALESCE(terms_text, ?), logo_data_url = COALESCE(logo_data_url, ?), business_hours_json = COALESCE(business_hours_json, ?) WHERE id = ?`,
      STARTER_TERMS,
      FORTRESS_LOGO,
      HOURS,
      IDS.company,
    );
  } else if (fortress) {
    run(
      db,
      `UPDATE companies SET address1 = COALESCE(address1, ?), city = COALESCE(city, ?), state = COALESCE(state, ?), postal_code = COALESCE(postal_code, ?),
        website = COALESCE(website, ?), support_email = COALESCE(support_email, ?), license_number = COALESCE(license_number, ?),
        footer_message = COALESCE(footer_message, ?), terms_text = COALESCE(terms_text, ?), logo_data_url = COALESCE(logo_data_url, ?),
        description = COALESCE(description, ?), business_hours_json = COALESCE(business_hours_json, ?)
       WHERE id = ?`,
      "3106 Gulf Breeze Pkwy",
      "Gulf Breeze",
      "FL",
      "32563",
      "https://fortressfloorcoatings.example",
      "office@fortressfloorcoatings.example",
      "FF-860",
      "Thank you for reviewing this estimate.",
      STARTER_TERMS,
      logo("FF", "#0D47A1"),
      "Concrete floor coatings for homes and shops.",
      HOURS,
      IDS.company,
    );
  }

  if (!productionSeed()) for (const brand of BRANDS) {
    run(
      db,
      `INSERT INTO companies (id, name, slug, timezone, shop_phone, legal_name, created_at, address1, city, state, postal_code, website, support_email, license_number, footer_message, terms_text, logo_data_url, description, business_hours_json)
       VALUES (?, ?, ?, 'America/Chicago', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      brand.id,
      brand.name,
      brand.slug,
      brand.phone,
      brand.legal,
      stamp,
      brand.address1,
      brand.city,
      brand.state,
      brand.postal,
      brand.website,
      brand.email,
      brand.license,
      brand.footer,
      brand.terms,
      brand.logo,
      brand.description,
      HOURS,
    );
    run(
      db,
      `INSERT INTO users (id, company_id, office_id, name, email, phone, role, password_hash, active, must_change_password, notes, created_at, color, permissions_json)
       VALUES (?, ?, NULL, ?, ?, ?, 'owner', ?, 1, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      brand.ownerId,
      brand.id,
      brand.ownerName,
      brand.ownerEmail,
      brand.phone,
      passwordHash,
      mustChange,
      "Demo owner for branding. Not a real customer.",
      stamp,
      brand.id === "co_sample" ? "#0057FF" : "#388E3C",
      JSON.stringify(defaultPermissions("owner")),
    );
    run(db, `INSERT INTO counters (company_id, name, value) VALUES (?, 'job', 1000) ON CONFLICT(company_id, name) DO NOTHING`, brand.id);
    run(db, `INSERT INTO counters (company_id, name, value) VALUES (?, 'estimate', 1000) ON CONFLICT(company_id, name) DO NOTHING`, brand.id);
    run(
      db,
      `INSERT INTO booking_channel_preferences (company_id, google_ai_mode_enabled, updated_at, updated_by) VALUES (?, 0, ?, NULL) ON CONFLICT(company_id) DO NOTHING`,
      brand.id,
      stamp,
    );
    ensureNotifications(db, brand.id);
    ensureCalendar(db, brand.id, [brand.city]);
    run(
      db,
      `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT(id) DO NOTHING`,
      brand.customerId,
      brand.id,
      brand.first,
      brand.last,
      brand.customerPhone,
      brand.customerEmail,
      brand.customerAddress,
      brand.city,
      brand.state,
      brand.postal,
      stamp,
    );
    run(
      db,
      `INSERT INTO estimates (
        id, company_id, number, customer_id, status, assignee_user_id, expiration_date, customer_can_approve, layout, summary, lead_source,
        tax_rate, discount_amount, deposit_amount, public_token, created_at, updated_at
      ) VALUES (?, ?, 'EST-1001', ?, 'unscheduled', ?, '2027-11-18', 'one', 'simple', ?, 'Office', 0, 0, 0, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING`,
      brand.estimateId,
      brand.id,
      brand.customerId,
      brand.ownerId,
      `Garage coating option for ${brand.first} ${brand.last}.`,
      brand.token,
      stamp,
      stamp,
    );
    run(db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES (?, ?, 1, 'Option #1', 'Standard flake floor') ON CONFLICT(id) DO NOTHING`, brand.optionId, brand.estimateId);
    run(
      db,
      `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost) VALUES (?, ?, 1, 'service', 'Garage floor coating', 400, 6.5, 2.1) ON CONFLICT(id) DO NOTHING`,
      brand.lineId,
      brand.optionId,
    );
  }

  if (fortress) {
    ensureNotifications(db, IDS.company);
    ensureCalendar(db, IDS.company);
    const colors: Record<string, string> = {
      usr_rick: "#388E3C",
      usr_adam: "#0297A7",
      usr_dawn: "#E91E63",
      usr_julia: "#6A1B9A",
      usr_justin: "#253239",
      usr_dillon: "#E65100",
      usr_daydrian: "#0D47A1",
      usr_kyle: "#F9A825",
    };
    for (const [userId, color] of Object.entries(colors)) {
      run(db, `UPDATE users SET color = COALESCE(color, ?) WHERE id = ?`, color, userId);
    }
    const users = db.prepare(`SELECT id, role, permissions_json FROM users WHERE company_id = ?`).all(IDS.company) as { id: string; role: "owner" | "dispatcher" | "crew_lead" | "crew_member"; permissions_json: string | null }[];
    for (const user of users) {
      if (!user.permissions_json) run(db, `UPDATE users SET permissions_json = ? WHERE id = ?`, JSON.stringify(defaultPermissions(user.role)), user.id);
    }
    const today = dateKeyInZone(now, "America/Chicago");
    const [year, month, day] = today.split("-").map(Number);
    const start = zonedTimeToUtc({ year, month, day, hour: 11, minute: 0, second: 0 }, "America/Chicago").toISOString();
    const end = zonedTimeToUtc({ year, month, day, hour: 12, minute: 0, second: 0 }, "America/Chicago").toISOString();
    const blockStart = zonedTimeToUtc({ year, month, day, hour: 8, minute: 0, second: 0 }, "America/Chicago").toISOString();
    const blockEnd = zonedTimeToUtc({ year, month, day, hour: 9, minute: 0, second: 0 }, "America/Chicago").toISOString();
    if (!productionSeed()) {
    run(db, `UPDATE jobs SET assignee_user_id = COALESCE(assignee_user_id, ?) WHERE id = ?`, IDS.adam, "job_sample_garage");
    run(
      db,
      `INSERT INTO estimates (
        id, company_id, number, customer_id, status, assignee_user_id, scheduled_start, scheduled_end, expiration_date,
        customer_can_approve, layout, summary, lead_source, tax_rate, discount_name, discount_amount, deposit_amount, public_token, created_at, updated_at
      ) VALUES ('est_pat', ?, 'EST-1001', 'cus_sample_garage', 'scheduled', ?, ?, ?, '2027-11-18', 'one', 'simple', ?, 'Office', 0, NULL, 0, 0, 'pubpatsample', ?, ?)
      ON CONFLICT(id) DO NOTHING`,
      IDS.company,
      IDS.adam,
      start,
      end,
      "Sample garage coat for Pat Sample. Practice estimate. Not a real customer.",
      stamp,
      stamp,
    );
    run(db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES ('opt_pat', 'est_pat', 1, 'Option #1', 'Flake garage floor') ON CONFLICT(id) DO NOTHING`);
    run(
      db,
      `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost) VALUES ('line_pat', 'opt_pat', 1, 'service', 'Garage floor coating', 480, 6.5, 2.1) ON CONFLICT(id) DO NOTHING`,
    );
    run(
      db,
      `INSERT INTO calendar_events (id, company_id, name, note, location, assignee_user_id, starts_at, ends_at, created_at)
       VALUES ('cev_training', ?, 'Training block', 'Blocked time for the crew. Not a customer visit.', 'Gulf Breeze shop', ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      IDS.company,
      IDS.adam,
      blockStart,
      blockEnd,
      stamp,
    );
    run(db, `INSERT INTO counters (company_id, name, value) VALUES (?, 'estimate', 1001) ON CONFLICT(company_id, name) DO NOTHING`, IDS.company);
    seedDemoBoard(db, now);
    for (const jobId of ["job_board_1", "job_board_2", "job_board_3", "job_board_4", "job_board_5", "job_board_6", "job_board_7", "job_board_8"]) {
      const existing = one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM job_checklist_items WHERE job_id = ?`, jobId);
      if (!existing?.n) copyDefaultChecklist(db, jobId);
    }
    }
  }
}

export function ensureNotifications(db: DB, companyId: string): void {
  for (const item of NOTIFICATION_DEFAULTS) {
    const enabled = NOTIFICATIONS_DEFAULT_OFF.has(item.key) || NOTIFICATIONS_DEFAULT_OFF.has(`${item.key}:${item.channel}`) ? 0 : 1;
    run(
      db,
      `INSERT INTO notification_settings (company_id, key, channel, enabled, locked, subject, body, config_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(company_id, key, channel) DO NOTHING`,
      companyId,
      item.key,
      item.channel,
      enabled,
      item.locked ? 1 : 0,
      item.subject,
      item.body,
      JSON.stringify(item.config ?? {}),
    );
  }
  // Unedited older defaults move to the new appointment wording and the 5 PM day-before time.
  run(db, `UPDATE notification_settings SET body = ? WHERE company_id = ? AND key = 'job_omw' AND channel = 'text' AND body = ?`, JOB_OMW_TEXT, companyId, LEGACY_OMW_TEXT);
  run(db, `UPDATE notification_settings SET body = ? WHERE company_id = ? AND key = 'estimate_omw' AND channel = 'text' AND body = ?`, ESTIMATE_OMW_TEXT, companyId, LEGACY_OMW_TEXT);
  run(
    db,
    `UPDATE notification_settings SET body = ?, config_json = ? WHERE company_id = ? AND key = 'job_reminder' AND channel = 'text' AND body = ?`,
    JOB_REMINDER_TEXT,
    JSON.stringify({ daysBefore: 1, sendLocalTime: "17:00" }),
    companyId,
    LEGACY_JOB_REMINDER_TEXT,
  );
}

export function ensureCalendar(db: DB, companyId: string, areas?: string[]): void {
  run(
    db,
    `INSERT INTO calendar_settings (company_id, business_hours_only, show_holidays, show_capacity, color_by, fields_json)
     VALUES (?, 1, 1, 0, 'employee', ?)
     ON CONFLICT(company_id) DO NOTHING`,
    companyId,
    JSON.stringify({
      amount: false,
      arrivalWindow: true,
      cityState: false,
      customer: true,
      description: false,
      jobName: false,
      jobNumber: false,
      phone: false,
      street: false,
      team: true,
      zip: false,
    }),
  );
  if (areas) {
    const colors = ["#0297A7", "#E65100", "#388E3C", "#6A1B9A"];
    areas.forEach((name, index) => {
      run(db, `INSERT INTO areas (id, company_id, name, color) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`, `area_${companyId}_${index + 1}`, companyId, name, colors[index % colors.length]);
    });
    return;
  }
  run(db, `INSERT INTO areas (id, company_id, name, color) VALUES (?, ?, 'Gulf Breeze', '#0297A7') ON CONFLICT(id) DO NOTHING`, `area_${companyId}_gb`, companyId);
  run(db, `INSERT INTO areas (id, company_id, name, color) VALUES (?, ?, 'Pensacola', '#E65100') ON CONFLICT(id) DO NOTHING`, `area_${companyId}_pns`, companyId);
}
