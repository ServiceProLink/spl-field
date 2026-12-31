import type { DB } from "../db";

/**
 * Military Move Planner (DealSteward only). Additive tables only:
 * no existing contractor or DealSteward table is altered.
 */
export function migrateMilitaryMove(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dealsteward_military_move_links (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 0,
      display_name TEXT,
      brand_color TEXT,
      headline TEXT,
      contact_phone TEXT,
      contact_email TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS dealsteward_military_move_links_agent ON dealsteward_military_move_links(company_id, agent_id);

    CREATE TABLE IF NOT EXISTS dealsteward_military_move_submissions (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      link_id TEXT NOT NULL,
      deal_id TEXT,
      listing_id TEXT,
      property_address TEXT NOT NULL,
      move_date TEXT NOT NULL,
      housing_status TEXT NOT NULL,
      intent TEXT NOT NULL,
      installation TEXT,
      answers_json TEXT NOT NULL,
      plan_json TEXT NOT NULL,
      contact_name TEXT,
      contact_email TEXT,
      contact_phone TEXT,
      sms_consent INTEGER NOT NULL DEFAULT 0,
      sms_consent_text TEXT,
      sms_consent_at TEXT,
      sms_consent_source TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_military_move_submissions_company ON dealsteward_military_move_submissions(company_id, agent_id, created_at);
  `);
}
