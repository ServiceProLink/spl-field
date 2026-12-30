import { migrateBillingWebhooks } from "./billingWebhookDb";
import { migrateSmsOptOuts } from "./smsOptOut";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { migrateDealSteward } from "./dealsteward/schema";
import { migrateParity } from "./parityDb";

export type DB = DatabaseSync;

export function openDatabase(filename: string): DB {
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA foreign_keys = ON");
  if (filename !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  return db;
}

export function migrate(db: DB): void {
  const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");
  db.exec(schema);
  ensureColumn(db, "photos", "caption", "TEXT");
  ensureColumn(db, "photos", "resolved_at", "TEXT");
  ensureColumn(db, "photos", "resolved_by", "TEXT");
  ensureColumn(db, "photos", "origin_estimate_id", "TEXT");
  ensureColumn(db, "photos", "origin_category", "TEXT");
  ensureColumn(db, "users", "must_change_password", "INTEGER NOT NULL DEFAULT 0");
  // Bumped when a password changes or is reset; older signed-in sessions stop working.
  ensureColumn(db, "users", "token_version", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "users", "color", "TEXT");
  ensureColumn(db, "users", "permissions_json", "TEXT");
  // Accounting: which external company the stored sync links belong to (a different company must start clean).
  ensureColumn(db, "accounting_connections", "link_realm", "TEXT");
  // Accounting: fingerprint of what was last sent, so a later edit is pushed as an update, not a second record.
  ensureColumn(db, "accounting_links", "payload_hash", "TEXT");
  ensureColumn(db, "companies", "address1", "TEXT");
  ensureColumn(db, "companies", "city", "TEXT");
  ensureColumn(db, "companies", "state", "TEXT");
  ensureColumn(db, "companies", "postal_code", "TEXT");
  ensureColumn(db, "companies", "website", "TEXT");
  ensureColumn(db, "companies", "support_email", "TEXT");
  ensureColumn(db, "companies", "license_number", "TEXT");
  ensureColumn(db, "companies", "footer_message", "TEXT");
  ensureColumn(db, "companies", "terms_text", "TEXT");
  ensureColumn(db, "companies", "logo_data_url", "TEXT");
  ensureColumn(db, "companies", "description", "TEXT");
  ensureColumn(db, "companies", "business_hours_json", "TEXT");
  // Customer estimate: payment terms text and the "After your install" (cure times) note. Nullable; empty = hidden.
  ensureColumn(db, "companies", "estimate_payment_terms", "TEXT");
  ensureColumn(db, "companies", "estimate_care_note", "TEXT");
  // Company estimate defaults (Settings): deposit percent and the military / first responder discount.
  ensureColumn(db, "companies", "estimate_deposit_percent", "REAL");
  ensureColumn(db, "companies", "auto_job_on_approval", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "default_tax_rate", "REAL");
  ensureColumn(db, "companies", "review_url", "TEXT");
  // Estimate photo-release: company default for using job photos in marketing and review requests. Off until the office turns it on.
  ensureColumn(db, "companies", "estimate_photo_release", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "service_area_json", "TEXT");
  ensureColumn(db, "companies", "estimate_discount_enabled", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "estimate_discount_label", "TEXT");
  ensureColumn(db, "companies", "estimate_discount_percent", "REAL");
  ensureColumn(db, "companies", "estimate_discount_cap", "REAL");
  // Values applied to one estimate (copied from Settings) so later Settings changes don't change a sent estimate.
  ensureColumn(db, "estimates", "discount_percent", "REAL");
  ensureColumn(db, "estimates", "discount_cap", "REAL");
  ensureColumn(db, "estimates", "deposit_percent", "REAL");
  // Accepted payment methods beyond card/ACH, and the processing fee the customer pays on card/ACH (Settings > Payments).
  ensureColumn(db, "companies", "accept_cash", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "accept_check", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "pass_processing_fees", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "card_fee_percent", "REAL");
  ensureColumn(db, "companies", "card_fee_fixed", "REAL");
  ensureColumn(db, "companies", "ach_fee_percent", "REAL");
  ensureColumn(db, "companies", "ach_fee_cap", "REAL");
  // After an online card/ACH payment, automatically text and email the default receipt (off until an admin turns it on).
  ensureColumn(db, "companies", "auto_send_receipts", "INTEGER NOT NULL DEFAULT 0");
  // Each payment keeps the processing fee it was charged (amount stays the base applied to the deposit/invoice).
  ensureColumn(db, "payments", "processing_fee", "REAL NOT NULL DEFAULT 0");
  ensureColumn(db, "payments", "fee_rate", "TEXT");
  ensureColumn(db, "payments", "receipt_sent_at", "TEXT");
  ensureColumn(db, "payments", "receipt_sent_by", "TEXT");
  // Stripe PaymentIntent behind a payment (Checkout sessions and saved-card charges), so refunds can be made and matched.
  ensureColumn(db, "payments", "provider_intent", "TEXT");
  ensureColumn(db, "jobs", "assignee_user_id", "TEXT");
  ensureColumn(db, "jobs", "recurrence", "TEXT");
  ensureColumn(db, "companies", "ghl_direct_send", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "customers", "phone_type", "TEXT NOT NULL DEFAULT 'mobile'");
  ensureColumn(db, "estimates", "terms_version_id", "TEXT");
  ensureColumn(db, "estimates", "approved_terms_version_id", "TEXT");
  // Customer consent to the company terms is recorded with the approval (what they ticked, for which version).
  ensureColumn(db, "estimate_approvals", "consent_given", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "estimate_approvals", "consent_text", "TEXT");
  ensureColumn(db, "estimate_approvals", "option_id", "TEXT");
  ensureColumn(db, "estimates", "pipeline_stage", "TEXT");
  ensureColumn(db, "jobs", "pipeline_stage", "TEXT");
  // "Won Job" replaces the old "Created on Job" estimate stage; undo info for "Mark as won job".
  ensureColumn(db, "estimates", "won_at", "TEXT");
  ensureColumn(db, "estimates", "won_by", "TEXT");
  ensureColumn(db, "estimates", "won_undo_json", "TEXT");
  db.exec(`UPDATE estimates SET pipeline_stage = 'Won Job' WHERE pipeline_stage = 'Created on Job'`);
  ensureColumn(db, "outbox_messages", "reason", "TEXT");
  ensureColumn(db, "estimate_lines", "unit", "TEXT");
  ensureColumn(db, "estimate_lines", "item_id", "TEXT");
  ensureColumn(db, "estimate_lines", "description", "TEXT");
  ensureColumn(db, "estimate_lines", "color", "TEXT");
  ensureColumn(db, "estimate_lines", "notes", "TEXT");
  // Interactive estimates: optional add-ons, Good/Better/Best packages, flake picker, locked customer choices.
  ensureColumn(db, "estimate_lines", "optional", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "estimate_lines", "optional_default", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "estimate_options", "recommended", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "estimate_options", "highlights_json", "TEXT");
  ensureColumn(db, "estimates", "package_mode", "TEXT NOT NULL DEFAULT 'single'");
  ensureColumn(db, "estimates", "offer_flake_picker", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "estimates", "flake_swatches_json", "TEXT");
  ensureColumn(db, "estimates", "selected_flake_color", "TEXT");
  ensureColumn(db, "estimates", "selected_addon_ids", "TEXT");
  ensureColumn(db, "estimates", "approved_total", "REAL");
  ensureColumn(db, "estimates", "approved_deposit", "REAL");
  ensureColumn(db, "estimate_approvals", "selected_addon_ids", "TEXT");
  ensureColumn(db, "estimate_approvals", "flake_color", "TEXT");
  ensureColumn(db, "estimate_approvals", "approved_total", "REAL");
  ensureColumn(db, "estimate_approvals", "approved_deposit", "REAL");
  ensureColumn(db, "companies", "financing_enabled", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(db, "companies", "financing_apr", "REAL");
  ensureColumn(db, "companies", "financing_term_months", "INTEGER");
  ensureColumn(db, "companies", "financing_apply_url", "TEXT");
  ensureColumn(db, "companies", "financing_provider", "TEXT NOT NULL DEFAULT 'wisetack'");
  ensureColumn(db, "companies", "financing_url", "TEXT");
  ensureColumn(db, "companies", "financing_min_amount", "REAL NOT NULL DEFAULT 500");
  ensureColumn(db, "companies", "financing_note", "TEXT");
  ensureColumn(db, "estimates", "include_financing", "INTEGER");
  // Keep the older application-link column in step with the prequalification URL.
  db.exec(`UPDATE companies SET financing_url = financing_apply_url WHERE (financing_url IS NULL OR trim(financing_url) = '') AND financing_apply_url IS NOT NULL AND trim(financing_apply_url) != ''`);
  db.exec(`UPDATE companies SET financing_apply_url = financing_url WHERE (financing_apply_url IS NULL OR trim(financing_apply_url) = '') AND financing_url IS NOT NULL AND trim(financing_url) != ''`);
  ensureColumn(db, "companies", "flake_swatches_json", "TEXT");
  // Cost book detail: how the item is sold, what one unit covers, and where the numbers came from.
  ensureColumn(db, "price_book_items", "unit_size", "TEXT");
  ensureColumn(db, "price_book_items", "coverage", "REAL");
  ensureColumn(db, "price_book_items", "coverage_unit", "TEXT");
  ensureColumn(db, "price_book_items", "source_url", "TEXT");
  ensureColumn(db, "price_book_items", "source_note", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS job_lines (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'service',
    name TEXT NOT NULL,
    description TEXT,
    color TEXT,
    notes TEXT,
    unit TEXT,
    qty REAL NOT NULL DEFAULT 1,
    unit_price REAL NOT NULL DEFAULT 0,
    item_id TEXT
  )`);
  ensureColumn(db, "job_lines", "notes", "TEXT");
  ensureColumn(db, "outbox_messages", "invoice_id", "TEXT");
  // Appointment reminders (day before estimate / job, morning of job) and the "On my way" button.
  ensureColumn(db, "outbox_messages", "job_id", "TEXT");
  ensureColumn(db, "estimates", "on_my_way_at", "TEXT");
  ensureColumn(db, "estimates", "on_my_way_by", "TEXT");
  ensureColumn(db, "jobs", "on_my_way_at", "TEXT");
  ensureColumn(db, "jobs", "on_my_way_by", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS appointment_reminders (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref_id TEXT NOT NULL,
    reminder_key TEXT NOT NULL,
    appointment_day TEXT,
    appointment_start TEXT,
    channel TEXT NOT NULL,
    status TEXT NOT NULL,
    body TEXT,
    to_address TEXT,
    error TEXT,
    sender_user_id TEXT,
    message_id TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS appointment_reminders_once ON appointment_reminders(company_id, kind, ref_id, reminder_key, appointment_day, channel) WHERE appointment_day IS NOT NULL`);
  db.exec(`CREATE INDEX IF NOT EXISTS appointment_reminders_recent ON appointment_reminders(company_id, created_at)`);
  // GB-9 time clock, lead sources and reporting.
  ensureColumn(db, "users", "hourly_rate", "REAL");
  // GB-7 decisions: reply approval mode, app-sent review requests, AI booking holds.
  ensureColumn(db, "ai_rep_settings", "reply_mode", "TEXT NOT NULL DEFAULT 'approve'");
  ensureColumn(db, "ai_rep_settings", "review_since", "TEXT");
  ensureColumn(db, "ai_messages", "original_body", "TEXT");
  ensureColumn(db, "ai_messages", "approved_by", "TEXT");
  ensureColumn(db, "ai_messages", "approved_at", "TEXT");
  ensureColumn(db, "jobs", "review_requested_at", "TEXT");
  // Null = inherit the company's estimate photo-release setting. 1/0 overrides it for this job.
  ensureColumn(db, "jobs", "photo_marketing_consent", "INTEGER");
  ensureColumn(db, "jobs", "after_photo_share_token", "TEXT");
  ensureColumn(db, "estimates", "booking_hold", "TEXT");
  ensureColumn(db, "estimates", "route_note", "TEXT");
  // Satellite pin: the spot the estimator confirmed or dragged for this estimate (used instead of the address lookup).
  ensureColumn(db, "payment_accounts", "connect_kind", "TEXT");
  // Onboarding form answers: which Stripe path the contractor picked ("existing", "new", "unsure", "later") and the email on the Stripe account.
  ensureColumn(db, "payment_accounts", "connect_intent", "TEXT");
  ensureColumn(db, "payment_accounts", "stripe_email", "TEXT");
  // EIN from the onboarding form: encrypted, plus the last 4 digits for display.
  ensureColumn(db, "companies", "ein_enc", "TEXT");
  ensureColumn(db, "companies", "ein_last4", "TEXT");
  ensureColumn(db, "intake_links", "source", "TEXT NOT NULL DEFAULT 'admin'");
  ensureColumn(db, "intake_alerts", "link_id", "TEXT");
  ensureColumn(db, "intake_alerts", "kind", "TEXT NOT NULL DEFAULT 'staff_alert'");
  ensureColumn(db, "intake_alerts", "from_address", "TEXT");
  ensureColumn(db, "intake_alerts", "html_body", "TEXT");
  ensureColumn(db, "estimates", "pin_lat", "REAL");
  ensureColumn(db, "estimates", "pin_lng", "REAL");
  ensureColumn(db, "estimates", "pin_status", "TEXT");
  ensureColumn(db, "estimates", "pin_at", "TEXT");
  ensureColumn(db, "estimates", "pin_by", "TEXT");
  // Job / area type chosen when setting up the estimate (JSON list of keys + free text for "Other").
  ensureColumn(db, "estimates", "job_types", "TEXT");
  ensureColumn(db, "estimates", "job_type_other", "TEXT");
  // One-time: address lookups saved before the street-match check could belong to a different street. They are only a cache, so drop them.
  if (!db.prepare(`SELECT 1 FROM geocodes WHERE query = 'locate:__street_match_v2'`).get()) {
    db.prepare(`DELETE FROM geocodes WHERE query LIKE 'locate:%' AND source LIKE 'photon:%'`).run();
    db.prepare(`INSERT OR IGNORE INTO geocodes (query, lat, lng, source, created_at) VALUES ('locate:__street_match_v2', 0, 0, 'marker', ?)`).run(new Date().toISOString());
  }
  ensureColumn(db, "ai_rep_settings", "routing_json", "TEXT");
  // Review requests only go out for jobs completed after the setting was on, never for old history.
  db.prepare(`UPDATE ai_rep_settings SET review_since = ? WHERE review_since IS NULL`).run(new Date().toISOString());
  ensureColumn(db, "users", "pay_type", "TEXT");
  ensureColumn(db, "jobs", "lead_source", "TEXT");
  ensureColumn(db, "jobs", "service_type", "TEXT");
  ensureColumn(db, "leads", "service_type", "TEXT");
  // Trade presets (Dec 12 2026): every company made before trades existed is concrete_coatings, and NULL lists
  // follow the trade preset, so existing companies keep their exact job types, service types and checklists.
  ensureColumn(db, "companies", "trade", "TEXT NOT NULL DEFAULT 'concrete_coatings'");
  ensureColumn(db, "companies", "job_types_json", "TEXT");
  ensureColumn(db, "companies", "service_types_json", "TEXT");
  db.prepare("UPDATE companies SET trade = 'concrete_coatings' WHERE trade IS NULL OR trim(trade) = ''").run();
  // Pipeline Phase 1 (Dec 12 2026): per-company website form token + optional auto-reply (off by default),
  // and the one-time missing-info auto-reply marker on each lead.
  ensureColumn(db, "companies", "web_form_token", "TEXT");
  ensureColumn(db, "companies", "web_form_auto_reply_enabled", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "leads", "missing_info_auto_reply_at", "TEXT");
  ensureColumn(db, "leads", "missing_info_auto_reply_status", "TEXT");
  // Pipeline Phase 2 (Dec 12 2026): per-company inbound email webhook. Off by default; auto-reply off by default (draft-first).
  ensureColumn(db, "companies", "inbound_email_token", "TEXT");
  ensureColumn(db, "companies", "inbound_email_enabled", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "inbound_email_auto_reply_enabled", "INTEGER NOT NULL DEFAULT 0");
  // Optional text (SMS) copy of the office lead alerts (Dec 12 2026). OFF for every company by default. Additive only.
  ensureColumn(db, "companies", "lead_sms_alert_enabled", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "lead_sms_alert_phone", "TEXT");
  ensureColumn(db, "companies", "lead_sms_alert_contact_id", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS inbound_emails (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    message_id TEXT,
    in_reply_to TEXT,
    from_email TEXT,
    from_name TEXT,
    to_address TEXT,
    subject TEXT,
    body_text TEXT,
    action TEXT NOT NULL,
    reason TEXT,
    customer_id TEXT,
    lead_id TEXT,
    filled_json TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS inbound_emails_message ON inbound_emails(company_id, message_id) WHERE message_id IS NOT NULL");
  db.exec("CREATE INDEX IF NOT EXISTS inbound_emails_company ON inbound_emails(company_id, created_at)");
  db.exec("CREATE INDEX IF NOT EXISTS inbound_emails_customer ON inbound_emails(customer_id)");
  // Outbound webhooks (Dec 12 2026): per-company Zapier / Make / n8n / custom endpoints. Additive and idempotent:
  // two new tables and their indexes, no existing table or row is touched. signing_secret holds the encrypted secret.
  db.exec(`CREATE TABLE IF NOT EXISTS outbound_webhooks (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    name TEXT NOT NULL,
    target_url TEXT NOT NULL,
    signing_secret TEXT NOT NULL,
    events_json TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS outbound_webhooks_company ON outbound_webhooks(company_id, enabled)");
  db.exec(`CREATE TABLE IF NOT EXISTS outbound_webhook_deliveries (
    id TEXT PRIMARY KEY,
    webhook_id TEXT NOT NULL REFERENCES outbound_webhooks(id) ON DELETE CASCADE,
    company_id TEXT NOT NULL REFERENCES companies(id),
    event TEXT NOT NULL,
    status_code INTEGER,
    ok INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER,
    error TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS outbound_webhook_deliveries_webhook ON outbound_webhook_deliveries(webhook_id, created_at)");
  ensureColumn(db, "lead_sources", "archived", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "lead_sources", "position", "INTEGER NOT NULL DEFAULT 0");
  migrateTenancy(db);
  // Satellite / AR measured areas saved with an estimate.
  db.exec(`CREATE TABLE IF NOT EXISTS measured_areas (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    estimate_id TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    label TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'other',
    source TEXT NOT NULL DEFAULT 'satellite',
    geometry_json TEXT NOT NULL,
    sq_ft REAL NOT NULL,
    accuracy_json TEXT,
    captured_with TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS measured_areas_estimate ON measured_areas (company_id, estimate_id, position)`);
  ensureColumn(db, "measured_areas", "lead_id", "TEXT");
  ensureColumn(db, "measured_areas", "linear_ft", "REAL");
  ensureColumn(db, "measured_areas", "height_ft", "REAL");
  db.exec(`CREATE INDEX IF NOT EXISTS measured_areas_lead ON measured_areas (company_id, lead_id, position)`);
  db.exec(`CREATE TABLE IF NOT EXISTS measured_area_saves (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    estimate_id TEXT,
    lead_id TEXT,
    areas_json TEXT NOT NULL,
    total_sq_ft REAL NOT NULL,
    total_linear_ft REAL NOT NULL DEFAULT 0,
    created_by TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS measured_area_saves_estimate ON measured_area_saves (company_id, estimate_id, created_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS measured_area_saves_lead ON measured_area_saves (company_id, lead_id, created_at)`);
  ensureColumn(db, "companies", "measure_settings_json", "TEXT");
  ensureColumn(db, "estimates", "measure_calc_json", "TEXT");
  // Company discount types (Settings > Company). Replaces the single military-discount columns, which are still
  // filled in so older readers keep working. Existing single-discount Settings are copied into the list once.
  db.exec(`CREATE TABLE IF NOT EXISTS company_discount_types (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'percent',
    value REAL NOT NULL DEFAULT 0,
    cap REAL,
    enabled INTEGER NOT NULL DEFAULT 1,
    position INTEGER NOT NULL DEFAULT 1
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS company_discount_types_company ON company_discount_types (company_id, position)`);
  db.exec(`INSERT INTO company_discount_types (id, company_id, name, kind, value, cap, enabled, position)
    SELECT 'cdt_' || lower(hex(randomblob(8))), c.id,
           CASE WHEN c.estimate_discount_label IS NOT NULL AND trim(c.estimate_discount_label) != '' THEN c.estimate_discount_label ELSE 'Military / First responder discount' END,
           'percent',
           COALESCE(c.estimate_discount_percent, 0),
           c.estimate_discount_cap,
           CASE WHEN c.estimate_discount_enabled = 1 THEN 1 ELSE 0 END,
           1
      FROM companies c
     WHERE (c.estimate_discount_enabled = 1 OR c.estimate_discount_label IS NOT NULL OR c.estimate_discount_percent IS NOT NULL OR c.estimate_discount_cap IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM company_discount_types t WHERE t.company_id = c.id)`);
  migrateFloorVisualizerAccess(db);
  migrateSmsOptOuts(db);
  migrateBillingWebhooks(db);
}

/** Child tables that only pointed at a parent row. Each now carries company_id, filled by a trigger. */
const CHILD_TABLES: { table: string; parent: string; fk: string }[] = [
  { table: "crew_members", parent: "crews", fk: "crew_id" },
  { table: "checklist_template_items", parent: "checklist_templates", fk: "template_id" },
  { table: "job_checklist_items", parent: "jobs", fk: "job_id" },
  { table: "estimate_options", parent: "estimates", fk: "estimate_id" },
  { table: "estimate_lines", parent: "estimate_options", fk: "option_id" },
  { table: "time_breaks", parent: "time_shifts", fk: "shift_id" },
];

/**
 * Multi-company migration (idempotent). Runs on every start.
 * - users.email becomes unique per company instead of globally.
 * - child tables get company_id (backfilled, then kept by an AFTER INSERT trigger).
 * - per-company GoHighLevel connection fields, company status and plan.
 */
function migrateTenancy(db: DB): void {
  // Nov 20 2026: Starter/Pro placeholders became one paid plan ("standard", $80 incl. 5 users + $20/extra user).
  if (one(db, `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'subscriptions'`)) {
    db.exec(`UPDATE subscriptions SET plan = 'standard' WHERE plan IN ('starter', 'pro')`);
    // Free access granted by an SPL admin (plan = 'partner'): optional end date, note and who granted it.
    ensureColumn(db, "subscriptions", "free_until", "TEXT");
    ensureColumn(db, "subscriptions", "free_note", "TEXT");
    ensureColumn(db, "subscriptions", "free_granted_by", "TEXT");
    ensureColumn(db, "subscriptions", "free_granted_at", "TEXT");
    // 30-day free trial: card on file (brand and last four only, never the number), whether a card is required before the
    // trial starts, and whether the owner cancelled (access runs to the end of the trial, no charge).
    ensureColumn(db, "subscriptions", "card_brand", "TEXT");
    ensureColumn(db, "subscriptions", "card_last4", "TEXT");
    ensureColumn(db, "subscriptions", "card_added_at", "TEXT");
    ensureColumn(db, "subscriptions", "card_required", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "subscriptions", "cancel_at_trial_end", "INTEGER NOT NULL DEFAULT 0");
  }
  const usersSql = (one<{ sql: string }>(db, `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'`)?.sql ?? "");
  if (/email\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(usersSql)) {
    const nextSql = usersSql.replace(/CREATE TABLE\s+(IF NOT EXISTS\s+)?"?users"?/i, "CREATE TABLE users__mc").replace(/email\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i, "email TEXT NOT NULL");
    const columns = (db.prepare(`PRAGMA table_info(users)`).all() as { name: string }[]).map((col) => col.name).join(", ");
    db.exec("PRAGMA foreign_keys = OFF");
    try {
      db.exec("BEGIN");
      db.exec(nextSql);
      db.exec(`INSERT INTO users__mc (${columns}) SELECT ${columns} FROM users`);
      db.exec("DROP TABLE users");
      db.exec("ALTER TABLE users__mc RENAME TO users");
      const broken = db.prepare("PRAGMA foreign_key_check").all();
      if (broken.length) throw new Error(`users rebuild left ${broken.length} broken references`);
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* none */ }
      throw error;
    } finally {
      db.exec("PRAGMA foreign_keys = ON");
    }
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS users_company_email ON users(company_id, lower(email))`);
  db.exec(`CREATE INDEX IF NOT EXISTS users_email ON users(lower(email))`);
  ensureColumn(db, "users", "platform_admin", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "users", "deleted_at", "TEXT");

  for (const child of CHILD_TABLES) {
    ensureColumn(db, child.table, "company_id", "TEXT");
    db.exec(`UPDATE ${child.table} SET company_id = (SELECT p.company_id FROM ${child.parent} p WHERE p.id = ${child.table}.${child.fk}) WHERE company_id IS NULL`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS ${child.table}_company AFTER INSERT ON ${child.table} WHEN NEW.company_id IS NULL
      BEGIN UPDATE ${child.table} SET company_id = (SELECT p.company_id FROM ${child.parent} p WHERE p.id = NEW.${child.fk}) WHERE rowid = NEW.rowid; END`);
    db.exec(`CREATE INDEX IF NOT EXISTS ${child.table}_company_idx ON ${child.table}(company_id)`);
  }

  ensureColumn(db, "companies", "status", "TEXT NOT NULL DEFAULT 'active'");
  ensureColumn(db, "companies", "default_office_id", "TEXT");
  ensureColumn(db, "companies", "job_prefix", "TEXT");
  ensureColumn(db, "companies", "closed_at", "TEXT");
  ensureColumn(db, "companies", "purge_after", "TEXT");
  ensureColumn(db, "companies", "suspended_reason", "TEXT");
  ensureColumn(db, "companies", "onboarding_json", "TEXT");
  ensureColumn(db, "companies", "created_via", "TEXT");
  // Every existing company keeps the FT- job numbers it already printed.
  db.exec(`UPDATE companies SET job_prefix = 'FT' WHERE job_prefix IS NULL AND id = 'co_fortress'`);
  // Pilot prequalification link: fill Fortress only when neither financing URL has been set yet.
  db.exec(`UPDATE companies SET
      financing_enabled = 1,
      financing_provider = COALESCE(NULLIF(trim(financing_provider), ''), 'wisetack'),
      financing_url = 'https://wisetack.us/#/iww35cws7zz9bw2z/prequalify',
      financing_apply_url = 'https://wisetack.us/#/iww35cws7zz9bw2z/prequalify',
      financing_min_amount = COALESCE(financing_min_amount, 500)
    WHERE id = 'co_fortress'
      AND (financing_url IS NULL OR trim(financing_url) = '')
      AND (financing_apply_url IS NULL OR trim(financing_apply_url) = '')`);

  // Housecall Pro import keeps what HCP knows about a customer that the core table had no place for.
  ensureColumn(db, "customers", "company_name", "TEXT");
  ensureColumn(db, "customers", "alt_phone", "TEXT");
  ensureColumn(db, "customers", "tags", "TEXT");
  ensureColumn(db, "customers", "notes", "TEXT");
  ensureColumn(db, "customers", "lead_source", "TEXT");
  // HCP-style customer form (Dec 7, 2026): Homeowner/Business, referred by, "Do not service", email preference.
  ensureColumn(db, "customers", "customer_type", "TEXT");
  ensureColumn(db, "customers", "referred_by", "TEXT");
  ensureColumn(db, "customers", "do_not_service", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "customers", "email_opted_out", "INTEGER NOT NULL DEFAULT 0");
  // DSK Law NFL-82B-KRM (Dec 18, 2026): call consent, DNC, and contractor consent-basis certification.
  ensureColumn(db, "customers", "do_not_call", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "customers", "sms_consent", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "customers", "call_consent", "INTEGER NOT NULL DEFAULT 0");
  // Staff "Send updates by text and email" switch. NULL keeps legacy send rules (opt-out flags only).
  ensureColumn(db, "customers", "updates_enabled", "INTEGER");
  ensureColumn(db, "customers", "updates_set_by", "TEXT");
  ensureColumn(db, "customers", "updates_set_at", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS sms_first_notices (
    company_id TEXT NOT NULL,
    phone_last10 TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    PRIMARY KEY (company_id, phone_last10)
  )`);
  ensureColumn(db, "companies", "consent_basis_certified", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "consent_basis_certified_at", "TEXT");
  ensureColumn(db, "companies", "consent_basis_certified_by", "TEXT");
  ensureColumn(db, "companies", "consent_basis_note", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS consent_records (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    customer_id TEXT,
    lead_id TEXT,
    phone TEXT,
    email TEXT,
    channel TEXT NOT NULL,
    granted INTEGER NOT NULL,
    disclosure_text TEXT,
    disclosure_version TEXT,
    source TEXT NOT NULL,
    ip_address TEXT,
    user_agent TEXT,
    actor_id TEXT,
    opt_out_history TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS consent_records_company ON consent_records(company_id, created_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS consent_records_customer ON consent_records(customer_id, created_at)`);
  db.exec(`CREATE TABLE IF NOT EXISTS opt_out_log (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    customer_id TEXT,
    phone TEXT,
    email TEXT,
    channel TEXT NOT NULL,
    action TEXT NOT NULL,
    reason TEXT,
    body TEXT,
    confirmation_sent INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS opt_out_log_company ON opt_out_log(company_id, created_at)`);
  // Imported jobs don't fire automatic reminders (HCP may still be texting the same customers during cutover).
  ensureColumn(db, "jobs", "auto_messages_off", "INTEGER NOT NULL DEFAULT 0");

  ensureColumn(db, "ghl_connections", "pit_ciphertext", "TEXT");
  ensureColumn(db, "ghl_connections", "pit_hint", "TEXT");
  ensureColumn(db, "ghl_connections", "connection_source", "TEXT");
  ensureColumn(db, "ghl_connections", "last_test_at", "TEXT");
  ensureColumn(db, "ghl_connections", "last_test_result", "TEXT");
  ensureColumn(db, "ghl_connections", "rate_limited_until", "TEXT");
  ensureColumn(db, "ghl_connections", "rate_limit_hits", "INTEGER NOT NULL DEFAULT 0");
  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ghl_connections_location ON ghl_connections(location_id) WHERE location_id != ''`);
  } catch (error) {
    console.error("Two companies share one GoHighLevel location id. Fix before going multi-company.", error instanceof Error ? error.message : error);
  }

  // Lead tags (comma-separated) and photo attachments on a lead card.
  ensureColumn(db, "leads", "tags", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS lead_attachments (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    lead_id TEXT NOT NULL REFERENCES leads(id),
    caption TEXT,
    storage_path TEXT NOT NULL,
    content_type TEXT NOT NULL,
    taken_by TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS lead_attachments_lead ON lead_attachments(lead_id)`);

  db.exec(`CREATE TABLE IF NOT EXISTS inbox_reads (
    user_id TEXT NOT NULL REFERENCES users(id),
    job_id TEXT NOT NULL REFERENCES jobs(id),
    last_read_at TEXT NOT NULL,
    PRIMARY KEY (user_id, job_id)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS inbox_reads_job ON inbox_reads(job_id)`);

  db.exec(`CREATE TABLE IF NOT EXISTS marketing_campaigns (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    name TEXT NOT NULL,
    channel TEXT NOT NULL,
    subject TEXT,
    body TEXT NOT NULL,
    audience TEXT,
    status TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS marketing_campaigns_company ON marketing_campaigns(company_id, updated_at)`);
  migrateHcpGaps(db);
  migrateConversations(db);
}

/**
 * Customer message center (Dec 8 2026, HCP-style Inbox): one text thread per customer.
 * messages.job_id becomes optional (a customer can text before any job exists), plus photo attachments,
 * an estimate/invoice link and a per-user read mark per customer. Idempotent; runs on every start.
 */
function migrateConversations(db: DB): void {
  const sql = one<{ sql: string }>(db, `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'`)?.sql ?? "";
  if (/job_id\s+TEXT\s+NOT\s+NULL/i.test(sql)) {
    const nextSql = sql
      .replace(/CREATE TABLE\s+(IF NOT EXISTS\s+)?"?messages"?/i, "CREATE TABLE messages__cv")
      .replace(/job_id\s+TEXT\s+NOT\s+NULL/i, "job_id TEXT");
    const columns = (db.prepare(`PRAGMA table_info(messages)`).all() as { name: string }[]).map((col) => col.name).join(", ");
    db.exec("PRAGMA foreign_keys = OFF");
    try {
      db.exec("BEGIN");
      db.exec(nextSql);
      db.exec(`INSERT INTO messages__cv (${columns}) SELECT ${columns} FROM messages`);
      db.exec("DROP TABLE messages");
      db.exec("ALTER TABLE messages__cv RENAME TO messages");
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* none */ }
      throw error;
    } finally {
      db.exec("PRAGMA foreign_keys = ON");
    }
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS messages_dedupe ON messages(company_id, dedupe_key) WHERE dedupe_key IS NOT NULL`);
  ensureColumn(db, "messages", "media_json", "TEXT");
  ensureColumn(db, "messages", "estimate_id", "TEXT");
  ensureColumn(db, "messages", "invoice_id", "TEXT");
  ensureColumn(db, "messages", "simulated", "INTEGER NOT NULL DEFAULT 0");
  db.exec(`CREATE INDEX IF NOT EXISTS messages_customer ON messages(company_id, customer_id, created_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS messages_provider ON messages(company_id, ghl_message_id) WHERE ghl_message_id IS NOT NULL`);
  db.exec(`CREATE TABLE IF NOT EXISTS customer_reads (
    user_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    last_read_at TEXT NOT NULL,
    PRIMARY KEY (user_id, customer_id)
  )`);
  // Photos sent from the thread (MMS). The token makes an unguessable public link the texting provider can fetch.
  db.exec(`CREATE TABLE IF NOT EXISTS message_media (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    storage_path TEXT NOT NULL,
    content_type TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL
  )`);
  // Inbox "delete thread": hide leftover Outbox texts and ignore retried provider ids so a later SMS starts a fresh thread.
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_clears (
    company_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    cleared_at TEXT NOT NULL,
    PRIMARY KEY (company_id, customer_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_deleted_provider_ids (
    company_id TEXT NOT NULL,
    ghl_message_id TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    PRIMARY KEY (company_id, ghl_message_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_archives (
    company_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    archived_at TEXT NOT NULL,
    archived_by TEXT,
    PRIMARY KEY (company_id, customer_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_force_unread (
    user_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    marked_at TEXT NOT NULL,
    PRIMARY KEY (user_id, customer_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_notes (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    author_user_id TEXT,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS conversation_notes_thread ON conversation_notes(company_id, customer_id, created_at)`);
  db.exec(`CREATE TABLE IF NOT EXISTS scheduled_conversation_messages (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    sender_user_id TEXT NOT NULL,
    body TEXT NOT NULL,
    job_id TEXT,
    estimate_id TEXT,
    scheduled_for TEXT NOT NULL,
    status TEXT NOT NULL,
    error TEXT,
    claimed_at TEXT,
    sent_message_id TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS scheduled_conversation_due ON scheduled_conversation_messages(status, scheduled_for)`);
  db.exec(`CREATE INDEX IF NOT EXISTS scheduled_conversation_thread ON scheduled_conversation_messages(company_id, customer_id, status)`);
}

/** HCP-gap batch (Dec 2026): approval drafts for estimate follow-ups and invoice reminders, payment terms, push tokens. */
function migrateHcpGaps(db: DB): void {
  ensureColumn(db, "estimate_approvals", "option_ids", "TEXT"); // gap 21: several options approved at once
  // P2 gaps 11, 12, 13, 16, 17 (Dec 8, 2026)
  db.exec(`CREATE TABLE IF NOT EXISTS job_assignees (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL, user_id TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, UNIQUE (job_id, user_id)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_job_assignees_user ON job_assignees (user_id)`);
  // Old single-assignee jobs get their person copied in (once; jobs that already have rows are skipped).
  db.exec(`INSERT OR IGNORE INTO job_assignees (id, job_id, user_id, position)
    SELECT 'jas_' || j.id, j.id, j.assignee_user_id, 0 FROM jobs j WHERE j.assignee_user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM job_assignees a WHERE a.job_id = j.id)`);
  ensureColumn(db, "estimates", "addon_job_id", "TEXT");
  ensureColumn(db, "photos", "show_customer", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "estimate_photos", "show_customer", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "jobs", "tags_json", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS estimate_templates (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL, name TEXT NOT NULL, options_json TEXT NOT NULL, created_by TEXT, created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS customer_addresses (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL, customer_id TEXT NOT NULL, label TEXT, address1 TEXT NOT NULL, city TEXT, state TEXT, postal_code TEXT,
    is_billing INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_customer_addresses_customer ON customer_addresses (customer_id)`);
  ensureColumn(db, "estimates", "sent_at", "TEXT");
  ensureColumn(db, "invoices", "payment_terms_days", "INTEGER");
  ensureColumn(db, "companies", "default_payment_terms_days", "INTEGER");
  ensureColumn(db, "customers", "payment_terms_days", "INTEGER");
  db.exec(`CREATE TABLE IF NOT EXISTS approval_drafts (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    kind TEXT NOT NULL,
    ref_id TEXT NOT NULL,
    step INTEGER NOT NULL,
    channel TEXT NOT NULL,
    to_address TEXT,
    subject TEXT,
    body TEXT NOT NULL,
    status TEXT NOT NULL,
    due_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    decided_by TEXT,
    decided_at TEXT,
    outbox_id TEXT,
    result_status TEXT,
    UNIQUE (company_id, kind, ref_id, step)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS approval_drafts_company ON approval_drafts(company_id, status, due_at)`);
  // Backfill: estimates already waiting on the customer get their first "sent" activity as the sent time.
  db.exec(`UPDATE estimates SET sent_at = (SELECT MIN(a.created_at) FROM estimate_activity a WHERE a.estimate_id = estimates.id AND a.type IN ('sent','draft','send_blocked'))
           WHERE sent_at IS NULL AND status = 'awaiting_approval'`);
  db.exec(`CREATE TABLE IF NOT EXISTS push_tokens (
    token TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    platform TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS push_tokens_user ON push_tokens(user_id)`);
  db.exec(`CREATE TABLE IF NOT EXISTS push_log (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref_id TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL,
    detail TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS push_log_once ON push_log(user_id, kind, ref_id)`);
  // HCP gap 3: extra visits on one job (visit 1 is the job's own scheduled time).
  db.exec(`CREATE TABLE IF NOT EXISTS job_visits (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    job_id TEXT NOT NULL REFERENCES jobs(id),
    scheduled_start TEXT NOT NULL,
    scheduled_end TEXT NOT NULL,
    assignee_user_id TEXT,
    crew_id TEXT,
    note TEXT,
    status TEXT NOT NULL DEFAULT 'scheduled',
    on_my_way_at TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS job_visits_job ON job_visits(job_id, scheduled_start)`);
  db.exec(`CREATE TABLE IF NOT EXISTS push_watch (company_id TEXT PRIMARY KEY, since TEXT NOT NULL)`);
  // Separate cursor: push_watch.since is still used by the other alert watchers.
  db.exec(`CREATE TABLE IF NOT EXISTS push_lead_watch (
    company_id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    lead_id TEXT NOT NULL DEFAULT ''
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS push_job_state (job_id TEXT PRIMARY KEY, company_id TEXT NOT NULL, recipients TEXT NOT NULL, start TEXT)`);
  ensureColumn(db, "push_log", "read_at", "TEXT");
  // Notification settings (Dec 9 2026): per-person alert toggles and quiet hours, and a per-phone "push on this phone" switch.
  db.exec(`CREATE TABLE IF NOT EXISTS push_prefs (
    user_id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    prefs_json TEXT NOT NULL DEFAULT '{}',
    quiet_enabled INTEGER NOT NULL DEFAULT 0,
    quiet_start TEXT NOT NULL DEFAULT '21:00',
    quiet_end TEXT NOT NULL DEFAULT '07:00',
    summary_sent_on TEXT,
    updated_at TEXT NOT NULL
  )`);
  ensureColumn(db, "push_tokens", "enabled", "INTEGER NOT NULL DEFAULT 1");
  // Photo issues (Dec 9 2026): a flagged problem on a job with up to 3 photos, a category, urgency and an optional assignee.
  db.exec(`CREATE TABLE IF NOT EXISTS photo_issues (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'other',
    note TEXT NOT NULL DEFAULT '',
    urgency TEXT NOT NULL DEFAULT 'normal',
    assigned_user_id TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    flagged_by TEXT,
    created_at TEXT NOT NULL,
    resolved_at TEXT,
    resolved_by TEXT,
    resolution_note TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS photo_issues_company ON photo_issues(company_id, status, created_at)`);
  db.exec(`CREATE TABLE IF NOT EXISTS photo_issue_images (
    id TEXT PRIMARY KEY,
    issue_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'upload',
    source_photo_id TEXT,
    storage_path TEXT,
    content_type TEXT NOT NULL DEFAULT 'image/jpeg',
    sort INTEGER NOT NULL DEFAULT 0
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS photo_issue_images_issue ON photo_issue_images(issue_id, sort)`);
  // In-app "Send feedback" (Dec 9 2026): category, screenshot and device/app details on the existing feedback inbox.
  ensureColumn(db, "feedback", "category", "TEXT");
  ensureColumn(db, "feedback", "route", "TEXT");
  ensureColumn(db, "feedback", "app_version", "TEXT");
  ensureColumn(db, "feedback", "update_id", "TEXT");
  ensureColumn(db, "feedback", "device_model", "TEXT");
  ensureColumn(db, "feedback", "os", "TEXT");
  ensureColumn(db, "feedback", "source", "TEXT");
  ensureColumn(db, "feedback", "screenshot_path", "TEXT");
  ensureColumn(db, "feedback", "screenshot_type", "TEXT");
  // AI Floor / Job Visualizer: company flake swatches and before/after generations. Additive only.
  db.exec(`CREATE TABLE IF NOT EXISTS floor_swatches (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    name TEXT NOT NULL,
    colors_json TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS floor_swatches_company ON floor_swatches(company_id, archived, position)`);
  db.exec(`CREATE TABLE IF NOT EXISTS floor_visualizations (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    estimate_id TEXT,
    lead_id TEXT,
    job_id TEXT,
    surface_type TEXT NOT NULL,
    swatch_id TEXT NOT NULL,
    swatch_name TEXT NOT NULL,
    before_path TEXT NOT NULL,
    after_path TEXT NOT NULL,
    before_type TEXT NOT NULL,
    after_type TEXT NOT NULL,
    mode TEXT NOT NULL,
    attached INTEGER NOT NULL DEFAULT 0,
    created_by TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS floor_visualizations_estimate ON floor_visualizations(company_id, estimate_id, attached)`);
  db.exec(`CREATE INDEX IF NOT EXISTS floor_visualizations_lead ON floor_visualizations(company_id, lead_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS floor_visualizations_job ON floor_visualizations(company_id, job_id)`);
  // Public white-label floor visualizer: optional custom host and saved homeowner designs.
  ensureColumn(db, "companies", "visualizer_host", "TEXT");
  ensureColumn(db, "floor_swatches", "system", "TEXT NOT NULL DEFAULT 'flake'");
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS companies_visualizer_host ON companies(visualizer_host) WHERE visualizer_host IS NOT NULL AND visualizer_host <> ''`);
  db.exec(`CREATE TABLE IF NOT EXISTS public_visualizer_designs (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    lead_id TEXT NOT NULL REFERENCES leads(id),
    room_id TEXT,
    room_label TEXT,
    floor_system TEXT NOT NULL,
    blend_id TEXT,
    blend_name TEXT NOT NULL,
    custom_recipe_json TEXT,
    share_photo INTEGER NOT NULL DEFAULT 0,
    photo_path TEXT,
    preview_path TEXT,
    preview_type TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS public_visualizer_designs_lead ON public_visualizer_designs(company_id, lead_id)`);
  // Before/After marketing: branded collages and ready-to-copy Google / Facebook drafts, isolated by company.
  db.exec(`CREATE TABLE IF NOT EXISTS job_marketing_assets (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    job_id TEXT NOT NULL REFERENCES jobs(id),
    kind TEXT NOT NULL,
    before_photo_id TEXT,
    after_photo_id TEXT,
    storage_path TEXT NOT NULL,
    content_type TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS job_marketing_assets_job ON job_marketing_assets(company_id, job_id, created_at)`);
  db.exec(`CREATE TABLE IF NOT EXISTS job_marketing_posts (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id),
    job_id TEXT NOT NULL REFERENCES jobs(id),
    channel TEXT NOT NULL,
    body TEXT NOT NULL,
    collage_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS job_marketing_posts_once ON job_marketing_posts(company_id, job_id, channel)`);
  migrateParity(db);
  migrateDealSteward(db);
  migrateDispatchTracking(db);
}

/** Additive tables and columns for route order, live tracking, and unopened-estimate follow-up. */
function migrateDispatchTracking(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS dispatch_route_orders (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    assignee_user_id TEXT NOT NULL,
    date_key TEXT NOT NULL,
    stops_json TEXT NOT NULL,
    total_miles REAL,
    total_minutes INTEGER,
    engine TEXT,
    applied_by TEXT,
    applied_at TEXT,
    UNIQUE(company_id, assignee_user_id, date_key)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS dispatch_route_orders_company ON dispatch_route_orders(company_id, date_key)`);
  db.exec(`CREATE TABLE IF NOT EXISTS tracking_sessions (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    ref_id TEXT NOT NULL,
    tech_user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    eta_minutes INTEGER,
    eta_at TEXT,
    lat REAL,
    lng REAL,
    location_at TEXT,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    revoke_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS tracking_sessions_ref ON tracking_sessions(company_id, kind, ref_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS tracking_sessions_token ON tracking_sessions(token)`);
  ensureColumn(db, "jobs", "dispatch_seq", "INTEGER");
  ensureColumn(db, "estimates", "dispatch_seq", "INTEGER");
  ensureColumn(db, "estimates", "first_viewed_at", "TEXT");
  ensureColumn(db, "estimates", "last_viewed_at", "TEXT");
  ensureColumn(db, "estimates", "view_count", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "estimates", "unopened_followup_at", "TEXT");
  ensureColumn(db, "companies", "unopened_estimate_followup", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "unopened_estimate_auto", "INTEGER NOT NULL DEFAULT 0");
  migrateFiveFeatureBatch(db);
}

function migrateFloorVisualizerAccess(db: DB): void {
  ensureColumn(db, "companies", "floor_visualizer_access", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "floor_visualizer_grant", "TEXT");
  ensureColumn(db, "measured_areas", "cutouts_json", "TEXT");
  ensureColumn(db, "measured_areas", "gross_sq_ft", "REAL");
  ensureColumn(db, "measured_areas", "cutout_sq_ft", "REAL");
  ensureColumn(db, "measured_areas", "inner_linear_ft", "REAL");
  grantCoatingVisualizerAccess(db);
}

/** Existing concrete-coating companies (Fortress and coating demo seeds) keep Floor Visualizer access. */
export function grantCoatingVisualizerAccess(db: DB): void {
  db.prepare(`UPDATE companies SET floor_visualizer_access = 1, floor_visualizer_grant = COALESCE(floor_visualizer_grant, 'setup') WHERE (trade = 'concrete_coatings' OR trade IS NULL OR trim(trade) = '') AND floor_visualizer_access = 0 AND (floor_visualizer_grant IS NULL OR floor_visualizer_grant = 'setup')`).run();
}

function migrateFiveFeatureBatch(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS measure_shares (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    lead_id TEXT,
    estimate_id TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_by TEXT,
    created_at TEXT NOT NULL,
    submitted_at TEXT,
    revoked_at TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS measure_shares_lead ON measure_shares(company_id, lead_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS measure_shares_estimate ON measure_shares(company_id, estimate_id)`);
  db.exec(`CREATE TABLE IF NOT EXISTS change_orders (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    number TEXT NOT NULL,
    status TEXT NOT NULL,
    title TEXT NOT NULL,
    notes TEXT,
    public_token TEXT NOT NULL UNIQUE,
    subtotal REAL NOT NULL DEFAULT 0,
    total REAL NOT NULL DEFAULT 0,
    previous_job_total REAL,
    new_job_total REAL,
    signature_data TEXT,
    signer_name TEXT,
    signed_at TEXT,
    signed_via TEXT,
    pdf_path TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS change_orders_job ON change_orders(company_id, job_id, created_at)`);
  db.exec(`CREATE TABLE IF NOT EXISTS change_order_lines (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    change_order_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'service',
    name TEXT NOT NULL,
    description TEXT,
    unit TEXT,
    qty REAL NOT NULL DEFAULT 1,
    unit_price REAL NOT NULL DEFAULT 0,
    action TEXT NOT NULL DEFAULT 'add'
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS change_order_lines_co ON change_order_lines(change_order_id, position)`);
  db.exec(`CREATE TABLE IF NOT EXISTS accounting_sync_runs (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    result_json TEXT,
    error TEXT,
    retry_of TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS accounting_sync_runs_company ON accounting_sync_runs(company_id, provider, started_at)`);
  migrateLightning(db);
}

/** Lightning & Storm Safety. Weather cache is global public data; settings and job state stay on company_id. */
function migrateLightning(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS lightning_settings (
    company_id TEXT PRIMARY KEY,
    radius_miles REAL NOT NULL DEFAULT 10,
    all_clear_minutes INTEGER NOT NULL DEFAULT 30,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS lightning_flashes (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    observed_at TEXT NOT NULL,
    energy REAL,
    fetched_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS lightning_flashes_time ON lightning_flashes(observed_at)`);
  db.exec(`CREATE TABLE IF NOT EXISTS lightning_nws_alerts (
    id TEXT PRIMARY KEY,
    event TEXT NOT NULL,
    headline TEXT,
    onset TEXT,
    ends TEXT,
    polygons_json TEXT NOT NULL,
    fetched_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS lightning_glm_files (
    key TEXT PRIMARY KEY,
    fetched_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS lightning_fetch_state (
    id INTEGER PRIMARY KEY,
    provider TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    flash_count INTEGER NOT NULL DEFAULT 0,
    alert_count INTEGER NOT NULL DEFAULT 0
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS lightning_job_state (
    job_id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    status TEXT NOT NULL,
    last_strike_at TEXT,
    all_clear_at TEXT,
    entered_stop_at TEXT,
    cleared_at TEXT,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS lightning_job_state_company ON lightning_job_state(company_id, status)`);
}

function ensureColumn(db: DB, table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (columns.some((item) => item.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

export function one<T>(db: DB, sql: string, ...params: SqlValue[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}

export function many<T>(db: DB, sql: string, ...params: SqlValue[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

export function run(db: DB, sql: string, ...params: SqlValue[]): void {
  db.prepare(sql).run(...params);
}

export type SqlValue = string | number | null | bigint;

export function tx(db: DB, fn: () => void): void {
  db.exec("BEGIN");
  try {
    fn();
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* already closed */
    }
    throw error;
  }
}

export function id(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}
