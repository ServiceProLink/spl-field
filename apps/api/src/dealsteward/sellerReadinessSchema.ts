import type { DB } from "../db";

/**
 * Florida Seller Readiness Report (DealSteward only). Additive tables only:
 * no existing contractor or DealSteward table is altered.
 */
export function migrateSellerReadiness(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dealsteward_seller_readiness_links (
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
    CREATE UNIQUE INDEX IF NOT EXISTS dealsteward_seller_readiness_links_agent ON dealsteward_seller_readiness_links(company_id, agent_id);

    CREATE TABLE IF NOT EXISTS dealsteward_seller_readiness_submissions (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      link_id TEXT NOT NULL,
      deal_id TEXT,
      listing_id TEXT,
      property_address TEXT NOT NULL,
      property_type TEXT NOT NULL,
      answers_json TEXT NOT NULL,
      result_json TEXT NOT NULL,
      score INTEGER NOT NULL,
      level TEXT NOT NULL,
      contact_name TEXT,
      contact_email TEXT,
      contact_phone TEXT,
      sms_consent INTEGER NOT NULL DEFAULT 0,
      sms_consent_text TEXT,
      sms_consent_at TEXT,
      sms_consent_source TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_seller_readiness_submissions_company ON dealsteward_seller_readiness_submissions(company_id, agent_id, created_at);
  `);
  // Consent evidence. These columns belong to the new table above.
  ensureNewColumn(db, "dealsteward_seller_readiness_submissions", "sms_consent_ip", "TEXT");
  ensureNewColumn(db, "dealsteward_seller_readiness_submissions", "sms_consent_user_agent", "TEXT");
}

function ensureNewColumn(db: DB, table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (columns.some((item) => item.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
