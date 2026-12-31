import { migrateSellerModules } from "./sellerModules/schema";
import { migrateDealStewardPush } from "./pwaSchema";
import type { DB } from "../db";
import { migrateSellerReadiness } from "./sellerReadinessSchema";
import { migrateMilitaryMove } from "./militaryMoveSchema";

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
      basis TEXT,
      origin TEXT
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
      done_by TEXT,
      playbook_key TEXT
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

    CREATE TABLE IF NOT EXISTS deal_events (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT REFERENCES deals(id) ON DELETE SET NULL,
      agent_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      title TEXT NOT NULL,
      start_at TEXT NOT NULL,
      end_at TEXT NOT NULL,
      timezone TEXT NOT NULL,
      location TEXT,
      notes TEXT,
      party_ids_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'scheduled',
      reminder_enabled INTEGER NOT NULL DEFAULT 1,
      reminder_minutes_before INTEGER NOT NULL DEFAULT 60,
      reminder_sent_at TEXT,
      feedback_draft_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS deal_events_company ON deal_events(company_id, start_at);
    CREATE INDEX IF NOT EXISTS deal_events_deal ON deal_events(company_id, deal_id);

    CREATE TABLE IF NOT EXISTS signature_requests (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT NOT NULL,
      draft_id TEXT,
      document_id TEXT,
      title TEXT NOT NULL,
      document_sha256 TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      certificate_path TEXT
    );
    CREATE INDEX IF NOT EXISTS signature_requests_company ON signature_requests(company_id, deal_id);

    CREATE TABLE IF NOT EXISTS signature_signers (
      id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      role TEXT NOT NULL,
      name TEXT NOT NULL,
      email TEXT,
      token TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      viewed_at TEXT,
      signed_at TEXT,
      declined_at TEXT,
      ip TEXT,
      user_agent TEXT,
      esign_consent_at TEXT,
      esign_consent_text TEXT,
      signature_type TEXT,
      signature_data TEXT,
      signed_document_sha256 TEXT
    );
    CREATE INDEX IF NOT EXISTS signature_signers_request ON signature_signers(company_id, request_id);

    CREATE TABLE IF NOT EXISTS signature_audit (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      signer_id TEXT,
      action TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      detail_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS signature_audit_request ON signature_audit(company_id, request_id, created_at);

    CREATE TABLE IF NOT EXISTS deal_documents (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT NOT NULL,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      version INTEGER NOT NULL,
      storage_path TEXT NOT NULL,
      file_url TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      content_type TEXT NOT NULL,
      uploaded_by TEXT NOT NULL,
      review_status TEXT NOT NULL DEFAULT 'pending_review',
      reviewed_by TEXT,
      reviewed_at TEXT,
      review_notes TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS deal_documents_deal ON deal_documents(company_id, deal_id, created_at);

    CREATE TABLE IF NOT EXISTS deal_compliance (
      deal_id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_review',
      reviewed_by TEXT,
      reviewed_at TEXT,
      review_notes TEXT
    );
    CREATE INDEX IF NOT EXISTS deal_compliance_company ON deal_compliance(company_id, status);

    CREATE TABLE IF NOT EXISTS deal_net_sheets (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT NOT NULL UNIQUE,
      inputs_json TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS deal_net_sheets_company ON deal_net_sheets(company_id, deal_id);

    CREATE TABLE IF NOT EXISTS showing_feedback (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT NOT NULL,
      event_id TEXT,
      interest_level TEXT,
      price_opinion TEXT,
      condition_rating TEXT,
      notes TEXT,
      recorded_by TEXT,
      recorded_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS showing_feedback_deal ON showing_feedback(company_id, deal_id, recorded_at);

    CREATE TABLE IF NOT EXISTS virtual_tours (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT NOT NULL,
      listing_pack_id TEXT,
      title TEXT NOT NULL,
      public_slug TEXT NOT NULL UNIQUE,
      external_embed_url TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS virtual_tours_company ON virtual_tours(company_id, deal_id);

    CREATE TABLE IF NOT EXISTS virtual_tour_scenes (
      id TEXT PRIMARY KEY,
      tour_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      name TEXT NOT NULL,
      room_type TEXT NOT NULL,
      image_url TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      content_type TEXT NOT NULL,
      mode TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      initial_yaw REAL NOT NULL DEFAULT 0,
      initial_pitch REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS virtual_tour_scenes_tour ON virtual_tour_scenes(company_id, tour_id, sort_order);

    CREATE TABLE IF NOT EXISTS virtual_tour_hotspots (
      id TEXT PRIMARY KEY,
      scene_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      target_scene_id TEXT NOT NULL,
      label TEXT NOT NULL,
      x_pct REAL NOT NULL DEFAULT 50,
      y_pct REAL NOT NULL DEFAULT 50,
      yaw REAL NOT NULL DEFAULT 0,
      pitch REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS virtual_tour_hotspots_scene ON virtual_tour_hotspots(company_id, scene_id);

    CREATE TABLE IF NOT EXISTS dealsteward_api_keys (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      label TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS dealsteward_api_keys_company ON dealsteward_api_keys(company_id, created_at);

    CREATE TABLE IF NOT EXISTS dealsteward_webhooks (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      label TEXT NOT NULL,
      target_url TEXT NOT NULL,
      signing_secret TEXT NOT NULL,
      events_json TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_webhooks_company ON dealsteward_webhooks(company_id);

    CREATE TABLE IF NOT EXISTS dealsteward_webhook_deliveries (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      webhook_id TEXT NOT NULL,
      event TEXT NOT NULL,
      status_code INTEGER,
      ok INTEGER NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_webhook_deliveries_hook ON dealsteward_webhook_deliveries(company_id, webhook_id, created_at);

    CREATE TABLE IF NOT EXISTS dealsteward_stage_playbooks (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      stage TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      documents_json TEXT NOT NULL,
      tasks_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(company_id, stage)
    );
    CREATE INDEX IF NOT EXISTS dealsteward_stage_playbooks_company ON dealsteward_stage_playbooks(company_id, stage);

    CREATE TABLE IF NOT EXISTS deal_reminder_drafts (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT NOT NULL,
      audience TEXT NOT NULL,
      party_id TEXT,
      recipient_user_id TEXT,
      recipient_name TEXT NOT NULL,
      channel TEXT NOT NULL,
      subject TEXT,
      body TEXT NOT NULL,
      reason_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL,
      UNIQUE(company_id, deal_id, audience, reason_key)
    );
    CREATE INDEX IF NOT EXISTS deal_reminder_drafts_company ON deal_reminder_drafts(company_id, deal_id, created_at);
  `);
  ensureColumn(db, "realtor_settings", "display_name", "TEXT");
  ensureColumn(db, "deal_checklist_items", "playbook_key", "TEXT");
  ensureColumn(db, "deal_deadlines", "origin", "TEXT");
  ensureColumn(db, "realtor_settings", "tagline", "TEXT");
  ensureColumn(db, "realtor_settings", "checklist_json", "TEXT");
  ensureColumn(db, "realtor_settings", "compliance_templates_json", "TEXT");
  ensureColumn(db, "deal_messages", "read_at", "TEXT");
  ensureColumn(db, "deals", "beds", "INTEGER");
  ensureColumn(db, "deals", "baths", "REAL");
  ensureColumn(db, "deals", "lead_source", "TEXT");
  ensureColumn(db, "deal_documents", "signature_status", "TEXT");
  ensureColumn(db, "deal_documents", "signed_at", "TEXT");
  ensureColumn(db, "deal_documents", "source_provider", "TEXT");
  ensureColumn(db, "deal_documents", "source_external_id", "TEXT");
  ensureColumn(db, "deal_documents", "shared_with_client", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "realtor_settings", "required_docs_json", "TEXT");
  ensureColumn(db, "realtor_settings", "review_link", "TEXT");
  ensureColumn(db, "realtor_settings", "lifecycle_json", "TEXT");
  ensureColumn(db, "deals", "binding_date", "TEXT");
  ensureColumn(db, "listing_packs", "kit_json", "TEXT");
  ensureColumn(db, "showing_feedback", "via_token", "INTEGER NOT NULL DEFAULT 0");
  db.exec(`
    CREATE TABLE IF NOT EXISTS deal_vendors (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      owner_user_id TEXT,
      company TEXT NOT NULL,
      contact_name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      website TEXT,
      category TEXT NOT NULL,
      service_area TEXT,
      notes TEXT,
      preferred INTEGER NOT NULL DEFAULT 0,
      license_number TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS deal_vendors_company ON deal_vendors(company_id, category);
    CREATE TABLE IF NOT EXISTS deal_vendor_assignments (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT NOT NULL,
      vendor_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(company_id, deal_id, vendor_id)
    );
    CREATE TABLE IF NOT EXISTS deal_date_snapshots (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT NOT NULL,
      before_json TEXT NOT NULL,
      after_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS deal_contract_reads (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT NOT NULL,
      fields_json TEXT NOT NULL,
      status TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS brokerage_provider_connections (
      company_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      access_token_enc TEXT NOT NULL,
      refresh_token_enc TEXT,
      expires_at TEXT,
      account_id TEXT,
      account_label TEXT,
      base_uri TEXT,
      connected_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (company_id, provider)
    );
    CREATE TABLE IF NOT EXISTS provider_oauth_states (
      state TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS provider_envelopes (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      external_id TEXT NOT NULL,
      title TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(company_id, provider, external_id)
    );
    CREATE TABLE IF NOT EXISTS deal_share_links (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      expires_at TEXT,
      revoked_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS deal_file_reviews (
      deal_id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'not_submitted',
      comment TEXT,
      override_reason TEXT,
      submitted_by TEXT,
      reviewed_by TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS deal_commissions (
      deal_id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      gross_percent REAL,
      gross_flat REAL,
      sale_price REAL,
      agent_split_percent REAL NOT NULL,
      referral_percent REAL NOT NULL DEFAULT 0,
      referral_flat REAL NOT NULL DEFAULT 0,
      franchise_fee REAL NOT NULL DEFAULT 0,
      transaction_fee REAL NOT NULL DEFAULT 0,
      cap_amount REAL,
      approved_by TEXT,
      approved_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS deal_calendar_feeds (
      user_id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dealsteward_lead_inbox (
      company_id TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dealsteward_feedback (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      user_email TEXT,
      role TEXT NOT NULL,
      brokerage_name TEXT,
      category TEXT NOT NULL,
      message TEXT NOT NULL,
      page TEXT,
      screenshot_path TEXT,
      screenshot_type TEXT,
      notify_to TEXT NOT NULL,
      notify_status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_feedback_company ON dealsteward_feedback(company_id, created_at);

    CREATE TABLE IF NOT EXISTS deal_ai_artifacts (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT,
      user_id TEXT,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      source_label TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS deal_ai_artifacts_lookup ON deal_ai_artifacts(company_id, kind, deal_id);

    CREATE TABLE IF NOT EXISTS deal_ai_settings (
      deal_id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      weekly_status INTEGER NOT NULL DEFAULT 0,
      quiet_days INTEGER NOT NULL DEFAULT 7,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS showing_feedback_links (
      token TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT NOT NULL,
      event_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS deal_briefings (
      user_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      day TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      source_label TEXT NOT NULL,
      email_draft TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, day)
    );

    CREATE TABLE IF NOT EXISTS dealsteward_agent_goals (
      user_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      year INTEGER NOT NULL,
      gci_goal REAL,
      closings_goal INTEGER,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, year)
    );

    CREATE TABLE IF NOT EXISTS dealsteward_user_prefs (
      user_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      timezone TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, company_id)
    );

    CREATE TABLE IF NOT EXISTS brokerage_licensed_forms (
      company_id TEXT NOT NULL,
      form_id TEXT NOT NULL,
      name TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      content_type TEXT NOT NULL,
      fillable INTEGER NOT NULL DEFAULT 0,
      uploaded_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, form_id)
    );
  `);
  db.exec(`
    UPDATE deals SET lead_source = (
      SELECT json_extract(a.detail_json, '$.source')
      FROM deal_audit a
      WHERE a.deal_id = deals.id AND a.company_id = deals.company_id AND a.action = 'lead.inbound'
        AND json_extract(a.detail_json, '$.source') IS NOT NULL
        AND json_extract(a.detail_json, '$.source') != ''
      ORDER BY a.created_at
      LIMIT 1
    )
    WHERE (lead_source IS NULL OR lead_source = '')
      AND EXISTS (
        SELECT 1 FROM deal_audit a
        WHERE a.deal_id = deals.id AND a.company_id = deals.company_id AND a.action = 'lead.inbound'
          AND json_extract(a.detail_json, '$.source') IS NOT NULL
          AND json_extract(a.detail_json, '$.source') != ''
      );
  `);
  ensureColumn(db, "deal_calendar_feeds", "revoked_at", "TEXT");
  // Brokerage-side booking (GB-205): who put an event on someone else's calendar. Null for an agent's own events.
  ensureColumn(db, "deal_events", "booked_by", "TEXT");
  // In-app team chat for the brokerage (GB-205). Internal to the brokerage: nothing here is texted or emailed.
  db.exec(`
    CREATE TABLE IF NOT EXISTS dealsteward_chat_channels (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT,
      direct_key TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_message_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS dealsteward_chat_channels_key ON dealsteward_chat_channels(company_id, direct_key) WHERE direct_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS dealsteward_chat_channels_company ON dealsteward_chat_channels(company_id, last_message_at);

    CREATE TABLE IF NOT EXISTS dealsteward_chat_members (
      channel_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      last_read_at TEXT,
      joined_at TEXT NOT NULL,
      PRIMARY KEY (channel_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS dealsteward_chat_members_user ON dealsteward_chat_members(company_id, user_id);

    CREATE TABLE IF NOT EXISTS dealsteward_chat_messages (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      author_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'message',
      body TEXT NOT NULL,
      deal_id TEXT,
      event_id TEXT,
      created_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS dealsteward_chat_messages_channel ON dealsteward_chat_messages(company_id, channel_id, created_at);
  `);
  // Listing-centric inventory, separate from the deal board. Additive only.
  db.exec(`
    CREATE TABLE IF NOT EXISTS listings (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      deal_id TEXT,
      agent_id TEXT NOT NULL,
      property_address TEXT NOT NULL,
      status TEXT NOT NULL,
      list_price REAL,
      listed_at TEXT,
      expires_at TEXT,
      closed_at TEXT,
      seller_name TEXT,
      seller_party_id TEXT,
      mls_number TEXT,
      beds INTEGER,
      baths REAL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS listings_company ON listings(company_id, status, updated_at);
    CREATE INDEX IF NOT EXISTS listings_agent ON listings(company_id, agent_id);
    CREATE INDEX IF NOT EXISTS listings_deal ON listings(company_id, deal_id);

    CREATE TABLE IF NOT EXISTS listing_price_history (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      listing_id TEXT NOT NULL,
      price REAL NOT NULL,
      changed_at TEXT NOT NULL,
      note TEXT
    );
    CREATE INDEX IF NOT EXISTS listing_price_history_listing ON listing_price_history(company_id, listing_id, changed_at);

    CREATE TABLE IF NOT EXISTS listing_seller_updates (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      listing_id TEXT NOT NULL,
      body TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS listing_seller_updates_listing ON listing_seller_updates(company_id, listing_id, created_at);

    CREATE TABLE IF NOT EXISTS dealsteward_onboarding_links (
      id TEXT PRIMARY KEY,
      company_id TEXT,
      token_hash TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT,
      submitted_at TEXT,
      revoked_at TEXT,
      demo INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS dealsteward_onboarding_links_company ON dealsteward_onboarding_links(company_id, created_at);

    CREATE TABLE IF NOT EXISTS dealsteward_onboarding_submissions (
      id TEXT PRIMARY KEY,
      link_id TEXT NOT NULL,
      company_id TEXT,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_onboarding_submissions_company ON dealsteward_onboarding_submissions(company_id, created_at);
  `);

  // Florida Seller Readiness Report tables (DealSteward only, additive).
  migrateSellerReadiness(db);

  // Military Move Planner tables (DealSteward only, additive).
  migrateMilitaryMove(db);

  migrateSellerModules(db);

  // Installable app (PWA) push and lead-contact tables (DealSteward only, additive).
  migrateDealStewardPush(db);
}

function ensureColumn(db: DB, table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (columns.some((item) => item.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
