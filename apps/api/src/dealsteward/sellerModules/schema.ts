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

    CREATE TABLE IF NOT EXISTS dealsteward_sm_portal_enrollments (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      source_deal_id TEXT,
      token_hash TEXT NOT NULL UNIQUE,
      homeowner_name TEXT NOT NULL,
      homeowner_email TEXT,
      homeowner_phone TEXT,
      property_address TEXT NOT NULL,
      closing_date TEXT,
      purchase_price REAL,
      estimated_value_low REAL,
      estimated_value_high REAL,
      estimated_mortgage_balance REAL,
      value_source_label TEXT NOT NULL DEFAULT 'Agent-entered planning estimate (not an appraisal)',
      value_updated_at TEXT NOT NULL,
      agent_market_note TEXT,
      email_opt_in INTEGER NOT NULL DEFAULT 0,
      sms_opt_in INTEGER NOT NULL DEFAULT 0,
      consent_text TEXT NOT NULL,
      consent_at TEXT NOT NULL,
      consent_source TEXT NOT NULL,
      opted_out_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_portal_company ON dealsteward_sm_portal_enrollments(company_id, updated_at);

    CREATE TABLE IF NOT EXISTS dealsteward_sm_portal_events (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      enrollment_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      details_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_portal_events_lookup ON dealsteward_sm_portal_events(company_id, enrollment_id, created_at);

    CREATE TABLE IF NOT EXISTS dealsteward_sm_portal_alerts (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      enrollment_id TEXT NOT NULL,
      signal_type TEXT NOT NULL,
      summary TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      lead_deal_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_portal_alerts_company ON dealsteward_sm_portal_alerts(company_id, status, created_at);

    CREATE TABLE IF NOT EXISTS dealsteward_sm_inherited_workspaces (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      link_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      property_address TEXT NOT NULL,
      county TEXT,
      family_label TEXT NOT NULL,
      preferred_option TEXT NOT NULL DEFAULT 'undecided',
      shared_with_agent INTEGER NOT NULL DEFAULT 0,
      contact_name TEXT,
      contact_email TEXT,
      contact_phone TEXT,
      sms_consent_granted INTEGER NOT NULL DEFAULT 0,
      sms_consent_text TEXT,
      sms_consent_at TEXT,
      deal_id TEXT,
      listing_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_inherited_company ON dealsteward_sm_inherited_workspaces(company_id, updated_at);

    CREATE TABLE IF NOT EXISTS dealsteward_sm_inherited_items (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      source_label TEXT NOT NULL,
      source_url TEXT NOT NULL,
      position INTEGER NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      done_by TEXT,
      done_at TEXT
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_inherited_items_ws ON dealsteward_sm_inherited_items(workspace_id, position);

    CREATE TABLE IF NOT EXISTS dealsteward_sm_inherited_notes (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      option_vote TEXT,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_inherited_notes_ws ON dealsteward_sm_inherited_notes(workspace_id, created_at);

    CREATE TABLE IF NOT EXISTS dealsteward_sm_prep_plans (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      link_id TEXT NOT NULL,
      property_address TEXT NOT NULL,
      survey_json TEXT NOT NULL,
      prioritized_items_json TEXT NOT NULL,
      includes_concrete_coating INTEGER NOT NULL DEFAULT 0,
      affiliated_disclosure_shown INTEGER NOT NULL DEFAULT 0,
      affiliated_disclosure_text TEXT,
      homeowner_name TEXT,
      homeowner_email TEXT,
      homeowner_phone TEXT,
      sms_consent_granted INTEGER NOT NULL DEFAULT 0,
      sms_consent_text TEXT,
      sms_consent_at TEXT,
      deal_id TEXT,
      listing_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_prep_plans_company ON dealsteward_sm_prep_plans(company_id, created_at);

    CREATE TABLE IF NOT EXISTS dealsteward_sm_prep_quotes (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      plan_id TEXT NOT NULL,
      category TEXT NOT NULL,
      notes TEXT,
      route_to_affiliated_coatings INTEGER NOT NULL DEFAULT 0,
      affiliated_disclosure_ack INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'requested',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_prep_quotes_plan ON dealsteward_sm_prep_quotes(company_id, plan_id);

    CREATE TABLE IF NOT EXISTS dealsteward_sm_farms (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      name TEXT NOT NULL,
      county TEXT NOT NULL,
      zip_codes TEXT,
      target_landing_url TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_farms_company ON dealsteward_sm_farms(company_id, updated_at);

    CREATE TABLE IF NOT EXISTS dealsteward_sm_farm_parcels (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      farm_id TEXT NOT NULL,
      parcel_id TEXT,
      property_address TEXT NOT NULL,
      owner_name TEXT,
      mailing_address TEXT,
      assessed_value REAL,
      years_owned REAL,
      absentee_owner INTEGER NOT NULL DEFAULT 0,
      listing_status TEXT NOT NULL DEFAULT 'off_market',
      expired_date TEXT,
      score INTEGER NOT NULL DEFAULT 0,
      score_breakdown_json TEXT NOT NULL,
      source_label TEXT NOT NULL DEFAULT 'manual_csv',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_farm_parcels_farm ON dealsteward_sm_farm_parcels(company_id, farm_id, score);

    CREATE TABLE IF NOT EXISTS dealsteward_sm_farm_suppressions (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      match_value TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_farm_supp_company ON dealsteward_sm_farm_suppressions(company_id, match_value);

    CREATE TABLE IF NOT EXISTS dealsteward_sm_farm_mailings (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      farm_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      recipient_count INTEGER NOT NULL,
      suppressed_count INTEGER NOT NULL,
      unit_cost REAL NOT NULL DEFAULT 0,
      estimated_total_cost REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_sm_farm_mailings_farm ON dealsteward_sm_farm_mailings(company_id, farm_id, created_at);
  `);
}
