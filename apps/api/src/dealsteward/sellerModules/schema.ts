import type { DB } from "../../db";

/**
 * Additive schema for the DealSteward seller-lead module suite.
 * Every table is prefixed with dealsteward_sm_ and includes company_id so
 * DealSteward demo resets clean demo rows automatically.
 * No existing SPL Field or DealSteward table is altered.
 */
export function migrateSellerModules(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dealsteward_sm_links (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      module_key TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 1,
      display_name TEXT NOT NULL,
      brand_color TEXT NOT NULL DEFAULT '#0f4c81',
      headline TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      brokerage_name TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(company_id, agent_id, module_key)
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_links_company ON dealsteward_sm_links(company_id, module_key);

    CREATE TABLE IF NOT EXISTS dealsteward_sm_cash_offers (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      link_id TEXT NOT NULL,
      property_address TEXT NOT NULL,
      source_mode TEXT NOT NULL,
      represented_by_agent TEXT NOT NULL DEFAULT 'no',
      offer_json TEXT NOT NULL,
      comparison_json TEXT NOT NULL,
      disclaimers_json TEXT NOT NULL,
      homeowner_name TEXT,
      homeowner_email TEXT,
      homeowner_phone TEXT,
      sms_consent_granted INTEGER NOT NULL DEFAULT 0,
      sms_consent_text TEXT,
      sms_consent_at TEXT,
      sms_consent_source TEXT,
      deal_id TEXT,
      listing_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_cash_offers_company ON dealsteward_sm_cash_offers(company_id, created_at);
  `);
}
