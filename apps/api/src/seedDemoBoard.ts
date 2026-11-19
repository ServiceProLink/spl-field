import { dateKeyInZone, zonedTimeToUtc } from "@serviceprolink/shared";
import { run, type DB } from "./db";
import { IDS } from "./seed";

/** Local and test only. Production seeding never calls this. */
export function seedDemoBoard(db: DB, now: Date): void {
  const stamp = now.toISOString();
  const today = dateKeyInZone(now, "America/Chicago");
  const [year, month, day] = today.split("-").map(Number);
  const at = (hour: number) => zonedTimeToUtc({ year, month, day, hour, minute: 0, second: 0 }, "America/Chicago").toISOString();

  const people = [
    ["cus_riley", "Riley", "Sample", "+18505550110", "riley.sample@example.com", "120 Shoreline Dr", "Gulf Breeze", "32563", 30.3612, -87.1724],
    ["cus_morgan", "Morgan", "Sample", "+18505550111", "morgan.sample@example.com", "455 Jubilee Pkwy", "Gulf Breeze", "32563", 30.3668, -87.1581],
    ["cus_avery", "Avery", "Sample", "+18505550112", "avery.sample@example.com", "88 Ortega St", "Gulf Breeze", "32561", 30.3574, -87.1639],
    ["cus_quinn", "Quinn", "Sample", "+18505550113", "quinn.sample@example.com", "640 Cervantes St", "Pensacola", "32501", 30.4218, -87.2165],
    ["cus_reese", "Reese", "Sample", "+18505550114", "reese.sample@example.com", "22 Palafox St", "Pensacola", "32502", 30.4125, -87.2169],
    ["cus_parker", "Parker", "Sample", "+18505550115", "parker.sample@example.com", "301 Navarre St", "Navarre", "32566", 30.4012, -86.8634],
    ["cus_skyler", "Skyler", "Sample", "+18505550116", "skyler.sample@example.com", "14 Baybridge Dr", "Gulf Breeze", "32563", 30.3521, -87.1498],
    ["cus_taylor", "Taylor", "Sample", "+18505550117", "taylor.sample@example.com", "900 Fairpoint Dr", "Gulf Breeze", "32561", 30.3702, -87.1811],
  ] as const;

  for (const [id, first, last, phone, email, address, city, postal, lat, lng] of people) {
    run(
      db,
      `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, phone_type, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 'FL', ?, 0, 'mobile', ?)
       ON CONFLICT(id) DO UPDATE SET address1 = excluded.address1, city = excluded.city, postal_code = excluded.postal_code, updated_at = excluded.updated_at`,
      id,
      IDS.company,
      first,
      last,
      phone,
      email,
      address,
      city,
      postal,
      stamp,
    );
    const query = `${address}, ${city}, FL, ${postal}`.toLowerCase();
    run(
      db,
      `INSERT INTO geocodes (query, lat, lng, source, created_at) VALUES (?, ?, ?, 'seed', ?)
       ON CONFLICT(query) DO UPDATE SET lat = excluded.lat, lng = excluded.lng`,
      query,
      lat,
      lng,
      stamp,
    );
  }

  const leads = [
    ["lead_riley", "LD-1101", "cus_riley", "Riley", "Sample", "+18505550110", "Angi", "New Lead", 1450, IDS.adam],
    ["lead_morgan", "LD-1102", "cus_morgan", "Morgan", "Sample", "+18505550111", "Google LSA", "First Contact", 1800, IDS.rick],
    ["lead_avery", "LD-1103", "cus_avery", "Avery", "Sample", "+18505550112", "Website", "Second Contact", 2400, IDS.dawn],
    ["lead_quinn", "LD-1104", "cus_quinn", "Quinn", "Sample", "+18505550113", "Facebook", "Third Contact", 960, "usr_dillon"],
    ["lead_reese", "LD-1105", "cus_reese", "Reese", "Sample", "+18505550114", "Angi", "On Hold", 900, IDS.adam],
    ["lead_parker", "LD-1106", "cus_parker", "Parker", "Sample", "+18505550115", "Website", "Won", 4200, IDS.rick],
    ["lead_skyler", "LD-1107", "cus_skyler", "Skyler", "Sample", "+18505550116", "Google LSA", "Lost", 1500, IDS.justin],
    ["lead_taylor", "LD-1108", "cus_taylor", "Taylor", "Sample", "+18505550117", "Facebook", "New Lead", 800, "usr_kyle"],
  ] as const;
  for (const [id, number, customerId, first, last, phone, source, status, value, assignee] of leads) {
    run(
      db,
      `INSERT INTO leads (
        id, company_id, number, customer_id, first_name, last_name, phone, email, source, notes, status, value, assignee_user_id, archived, external_id, created_at, updated_at, last_activity_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 'Sample lead for the board. Not a real customer.', ?, ?, ?, 0, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status = excluded.status, value = excluded.value, assignee_user_id = excluded.assignee_user_id, last_activity_at = excluded.last_activity_at`,
      id,
      IDS.company,
      number,
      customerId,
      first,
      last,
      phone,
      source,
      status,
      value,
      assignee,
      `seed-${id}`,
      stamp,
      stamp,
      stamp,
    );
  }

  const estimates = [
    ["est_board_1", "EST-1101", "cus_riley", "Unscheduled", null, null, 1860, "Angi", IDS.adam],
    ["est_board_2", "EST-1102", "cus_morgan", "Scheduled", at(9), at(10), 2400, "Google LSA", IDS.rick],
    ["est_board_3", "EST-1103", "cus_avery", "In Progress", at(10), at(11), 3120, "Website", IDS.adam],
    ["est_board_4", "EST-1104", "cus_quinn", "Completed", at(13), at(14), 980, "Facebook", "usr_dillon"],
    ["est_board_5", "EST-1105", "cus_reese", "Sent", null, null, 4500, "Website", IDS.dawn],
    ["est_board_6", "EST-1106", "cus_parker", "Awaiting approval", null, null, 2750, "Angi", IDS.justin],
    ["est_board_7", "EST-1107", "cus_skyler", "Customer approved", null, null, 1600, "Google LSA", "usr_kyle"],
    ["est_board_8", "EST-1108", "cus_taylor", "Created on Job", null, null, 5200, "Facebook", IDS.adam],
  ] as const;
  for (const [id, number, customerId, stage, start, end, total, source, assignee] of estimates) {
    run(
      db,
      `INSERT INTO estimates (
        id, company_id, number, customer_id, status, assignee_user_id, scheduled_start, scheduled_end, expiration_date,
        customer_can_approve, layout, summary, lead_source, pipeline_stage, tax_rate, discount_amount, deposit_amount, public_token, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'scheduled', ?, ?, ?, '2027-11-18', 'one', 'simple', 'Sample estimate. Not a real customer.', ?, ?, 0, 0, 0, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET pipeline_stage = excluded.pipeline_stage, scheduled_start = excluded.scheduled_start, scheduled_end = excluded.scheduled_end, assignee_user_id = excluded.assignee_user_id, lead_source = excluded.lead_source`,
      id,
      IDS.company,
      number,
      customerId,
      assignee,
      start,
      end,
      source,
      stage,
      `pub${id.replace(/_/g, "")}`,
      stamp,
      stamp,
    );
    const optionId = `opt_${id}`;
    const lineId = `line_${id}`;
    run(db, `INSERT INTO estimate_options (id, estimate_id, position, name, description) VALUES (?, ?, 1, 'Option #1', 'Sample coating') ON CONFLICT(id) DO NOTHING`, optionId, id);
    run(
      db,
      `INSERT INTO estimate_lines (id, option_id, position, kind, name, qty, unit_price, unit_cost) VALUES (?, ?, 1, 'service', 'Garage floor coating', 1, ?, 0) ON CONFLICT(id) DO UPDATE SET unit_price = excluded.unit_price`,
      lineId,
      optionId,
      total,
    );
  }

  const jobs = [
    ["job_board_1", "FT-1101", "cus_riley", "Unscheduled", null, null, 2100, "120 Shoreline Dr", "Gulf Breeze", "32563", IDS.adam, "scheduled", "Angi"],
    ["job_board_2", "FT-1102", "cus_morgan", "Scheduled", at(8), at(10), 3400, "455 Jubilee Pkwy", "Gulf Breeze", "32563", IDS.adam, "scheduled", "Google LSA"],
    ["job_board_3", "FT-1103", "cus_avery", "On my way", at(11), at(12), 1800, "88 Ortega St", "Gulf Breeze", "32561", IDS.rick, "en_route", "Website"],
    ["job_board_4", "FT-1104", "cus_quinn", "In Progress", at(9), at(13), 5600, "640 Cervantes St", "Pensacola", "32501", "usr_dillon", "in_progress", "Facebook"],
    ["job_board_5", "FT-1105", "cus_reese", "Completed", at(7), at(9), 2200, "22 Palafox St", "Pensacola", "32502", IDS.justin, "complete", "Angi"],
    ["job_board_6", "FT-1106", "cus_parker", "Invoice Sent", null, null, 4100, "301 Navarre St", "Navarre", "32566", "usr_kyle", "complete", "Website"],
    ["job_board_7", "FT-1107", "cus_skyler", "Paid", null, null, 3900, "14 Baybridge Dr", "Gulf Breeze", "32563", IDS.adam, "complete", "Google LSA"],
    ["job_board_8", "FT-1108", "cus_taylor", "On Hold", at(15), at(16), 960, "900 Fairpoint Dr", "Gulf Breeze", "32561", IDS.rick, "scheduled", "Facebook"],
  ] as const;
  for (const [id, number, customerId, stage, start, end, value, address, city, postal, assignee, status, source] of jobs) {
    run(
      db,
      `INSERT INTO jobs (
        id, company_id, number, customer_id, office_id, crew_id, assignee_user_id, title, status, work_type, monetary_value,
        address1, city, state, postal_code, scheduled_start, scheduled_end, pipeline_stage, source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, 'install', ?, ?, ?, 'FL', ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        scheduled_start = excluded.scheduled_start, scheduled_end = excluded.scheduled_end, pipeline_stage = excluded.pipeline_stage,
        address1 = excluded.address1, city = excluded.city, postal_code = excluded.postal_code, assignee_user_id = excluded.assignee_user_id,
        monetary_value = excluded.monetary_value, status = excluded.status, source = excluded.source, updated_at = excluded.updated_at`,
      id,
      IDS.company,
      number,
      customerId,
      IDS.gulf,
      assignee,
      `Sample floor for ${number}`,
      status,
      value,
      address,
      city,
      postal,
      start,
      end,
      stage,
      source,
      stamp,
      stamp,
    );
  }

  run(
    db,
    `UPDATE jobs SET address1 = '120 Shoreline Dr', city = 'Gulf Breeze', state = 'FL', postal_code = '32563',
      assignee_user_id = ?, scheduled_start = ?, scheduled_end = ?, pipeline_stage = COALESCE(pipeline_stage, 'Scheduled'), monetary_value = COALESCE(monetary_value, 3120), source = 'Website'
     WHERE id = 'job_sample_garage'`,
    IDS.adam,
    at(10),
    at(12),
  );
  run(
    db,
    `UPDATE jobs SET address1 = '455 Jubilee Pkwy', city = 'Gulf Breeze', state = 'FL', postal_code = '32563', pipeline_stage = COALESCE(pipeline_stage, 'Unscheduled'), monetary_value = COALESCE(monetary_value, 1750), source = 'Angi' WHERE id = 'job_sample_patio'`,
  );
  run(db, `UPDATE customers SET phone_type = 'landline' WHERE id = 'cus_sample_garage'`);
  run(db, `INSERT INTO geocodes (query, lat, lng, source, created_at) VALUES ('120 shoreline dr, gulf breeze, fl, 32563', 30.3612, -87.1724, 'seed', ?) ON CONFLICT(query) DO NOTHING`, stamp);
  run(db, `INSERT INTO geocodes (query, lat, lng, source, created_at) VALUES ('455 jubilee pkwy, gulf breeze, fl, 32563', 30.3668, -87.1581, 'seed', ?) ON CONFLICT(query) DO NOTHING`, stamp);
}
