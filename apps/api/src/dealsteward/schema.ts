import type { DB } from "../db";

/** Additive DealSteward tables. No existing contractor table is altered. */
export function migrateDealSteward(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS deals (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      side TEXT NOT NULL,
      property_address TEXT NOT NULL,
      parcel_id TEXT,
      mls_number TEXT,
      stage TEXT NOT NULL,
      purchase_price REAL,
      effective_date TEXT,
      closing_date TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS deals_company ON deals(company_id, stage, updated_at);
    CREATE INDEX IF NOT EXISTS deals_agent ON deals(company_id, agent_id);

    CREATE TABLE IF NOT EXISTS deal_parties (
      id TEXT PRIMARY KEY,
      deal_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      role TEXT NOT NULL,
      name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      company TEXT,
      ghl_contact_id TEXT,
      sms_consent_status TEXT NOT NULL DEFAULT 'unknown',
      sms_consent_source TEXT,
      sms_consent_at TEXT,
      sms_opted_out_at TEXT
    );
    CREATE INDEX IF NOT EXISTS deal_parties_deal ON deal_parties(company_id, deal_id);
    CREATE INDEX IF NOT EXISTS deal_parties_contact ON deal_parties(company_id, ghl_contact_id);
    CREATE INDEX IF NOT EXISTS deal_parties_phone ON deal_parties(company_id, phone);

    CREATE TABLE IF NOT EXISTS deal_deadlines (
      id TEXT PRIMARY KEY,
      deal_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      type TEXT NOT NULL,
      due_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      reminder_sent_at TEXT,
      basis TEXT
    );
    CREATE INDEX IF NOT EXISTS deal_deadlines_deal ON deal_deadlines(company_id, deal_id, due_date);

    CREATE TABLE IF NOT EXISTS deal_checklist_items (
      id TEXT PRIMARY KEY,
      deal_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      label TEXT NOT NULL,
      position INTEGER NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      done_at TEXT,
      done_by TEXT
    );
    CREATE INDEX IF NOT EXISTS deal_checklist_deal ON deal_checklist_items(company_id, deal_id, position);

    CREATE TABLE IF NOT EXISTS contract_templates (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      uploaded_by TEXT NOT NULL,
      name TEXT NOT NULL,
      form_version TEXT,
      file_url TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      field_schema_json TEXT NOT NULL,
      license_attestation_at TEXT,
      license_attested_by TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS contract_templates_company ON contract_templates(company_id, created_at);

    CREATE TABLE IF NOT EXISTS contract_drafts (
      id TEXT PRIMARY KEY,
      deal_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      template_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      extracted_fields_json TEXT NOT NULL,
      ai_warnings_json TEXT NOT NULL,
      rendered_pdf_url TEXT,
      storage_path TEXT,
      approval_status TEXT NOT NULL DEFAULT 'draft',
      approved_by TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS contract_drafts_deal ON contract_drafts(company_id, deal_id, version);

    CREATE TABLE IF NOT EXISTS listing_packs (
      id TEXT PRIMARY KEY,
      deal_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      property_facts_json TEXT NOT NULL,
      photos_json TEXT NOT NULL,
      photo_order_json TEXT NOT NULL,
      public_remarks TEXT,
      broker_remarks TEXT,
      feature_highlights_json TEXT NOT NULL,
      mls_field_map_json TEXT NOT NULL,
      approval_status TEXT NOT NULL DEFAULT 'draft',
      approved_by TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS listing_packs_deal ON listing_packs(company_id, deal_id);

    CREATE TABLE IF NOT EXISTS mls_board_connections (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      board_name TEXT NOT NULL,
      board_code TEXT,
      status TEXT NOT NULL DEFAULT 'placeholder',
      notes TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mls_board_connections_company ON mls_board_connections(company_id);

    CREATE TABLE IF NOT EXISTS deal_messages (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT NOT NULL,
      party_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      direction TEXT NOT NULL,
      body TEXT NOT NULL,
      subject TEXT,
      status TEXT NOT NULL,
      automated INTEGER NOT NULL DEFAULT 0,
      ai_draft INTEGER NOT NULL DEFAULT 0,
      approved_by TEXT,
      approved_at TEXT,
      provider_message_id TEXT,
      ghl_conversation_id TEXT,
      quiet_hours_warning INTEGER NOT NULL DEFAULT 0,
      scheduled_for TEXT,
      error TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS deal_messages_party ON deal_messages(company_id, deal_id, party_id, created_at);
    CREATE INDEX IF NOT EXISTS deal_messages_provider ON deal_messages(company_id, provider_message_id);

    CREATE TABLE IF NOT EXISTS realtor_settings (
      company_id TEXT PRIMARY KEY,
      ai_tone TEXT NOT NULL DEFAULT '',
      ai_rules TEXT NOT NULL DEFAULT '',
      a2p_status TEXT NOT NULL DEFAULT 'not_started',
      a2p_brand TEXT,
      a2p_campaign TEXT,
      a2p_notes TEXT,
      sms_timezone TEXT,
      compliance_docs_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deal_audit (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT,
      actor_id TEXT,
      action TEXT NOT NULL,
      detail_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS deal_audit_company ON deal_audit(company_id, created_at);
  `);
}
