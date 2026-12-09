import type { DB } from "./db";

/** HCP parity rollout (Dec 9 2026): tables and columns for the features in HCP-PARITY.md. Idempotent. */
export function migrateParity(db: DB): void {
  const col = (table: string, column: string, definition: string) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((item) => item.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  // Company feature switches (stored overrides; defaults live in @serviceprolink/shared FEATURES).
  col("companies", "features_json", "TEXT");
  col("companies", "markup_rules_json", "TEXT");
  // Checklist item types, optional items, sections.
  for (const table of ["checklist_template_items", "job_checklist_items"]) {
    col(table, "item_type", "TEXT NOT NULL DEFAULT 'check'");
    col(table, "required", "INTEGER NOT NULL DEFAULT 1");
    col(table, "options_json", "TEXT");
    col(table, "section", "TEXT");
  }
  col("job_checklist_items", "value_json", "TEXT");
  // Payments in the field: tip, signature, card used, refunds.
  col("payments", "tip_amount", "REAL NOT NULL DEFAULT 0");
  col("payments", "signature_data", "TEXT");
  col("payments", "card_id", "TEXT");
  col("payments", "refund_of", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS customer_cards (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    brand TEXT NOT NULL,
    last4 TEXT NOT NULL,
    exp_month INTEGER,
    exp_year INTEGER,
    provider TEXT NOT NULL,
    provider_ref TEXT,
    provider_customer TEXT,
    is_default INTEGER NOT NULL DEFAULT 0,
    consent_text TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    removed_at TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS customer_cards_customer ON customer_cards(company_id, customer_id)`);
  // Arrival windows, recurring series, job templates.
  col("jobs", "arrival_start", "TEXT");
  col("jobs", "arrival_end", "TEXT");
  col("jobs", "series_id", "TEXT");
  col("jobs", "series_index", "INTEGER");
  col("jobs", "template_id", "TEXT");
  col("jobs", "plan_id", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS job_series (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    source_job_id TEXT NOT NULL,
    frequency TEXT NOT NULL,
    interval_n INTEGER NOT NULL DEFAULT 1,
    weekdays TEXT,
    occurrences INTEGER,
    until_date TEXT,
    label TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL,
    ended_at TEXT
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS job_templates (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    name TEXT NOT NULL,
    title TEXT,
    lines_json TEXT NOT NULL DEFAULT '[]',
    checklist_template_id TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    duration_minutes INTEGER,
    notes TEXT,
    service_type TEXT,
    archived INTEGER NOT NULL DEFAULT 0,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  // Tasks.
  db.exec(`CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    assignee_user_id TEXT,
    due_date TEXT,
    customer_id TEXT,
    job_id TEXT,
    plan_id TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    completed_at TEXT,
    completed_by TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS tasks_company ON tasks(company_id, completed_at, due_date)`);
  // File attachments on jobs, estimates and customers.
  db.exec(`CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    owner_kind TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    storage_path TEXT NOT NULL,
    uploaded_by TEXT,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS attachments_owner ON attachments(company_id, owner_kind, owner_id)`);
  // GPS stamps (clock in/out, On my way, Start). Foreground only, never background tracking.
  db.exec(`CREATE TABLE IF NOT EXISTS location_stamps (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref_id TEXT,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    accuracy REAL,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS location_stamps_user ON location_stamps(company_id, user_id, created_at)`);
  // Fully loaded labor rate: employer costs on top of the hourly rate.
  col("users", "burden_percent", "REAL");
  col("users", "calendar_token", "TEXT");
  // Service plans.
  db.exec(`CREATE TABLE IF NOT EXISTS service_plan_templates (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    visits_per_year INTEGER NOT NULL DEFAULT 1,
    billing_frequency TEXT NOT NULL DEFAULT 'year',
    price REAL NOT NULL DEFAULT 0,
    discount_percent REAL,
    duration_months INTEGER,
    add_ons_json TEXT NOT NULL DEFAULT '[]',
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS customer_plans (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    template_id TEXT NOT NULL,
    name TEXT NOT NULL,
    address TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    price REAL NOT NULL,
    billing_frequency TEXT NOT NULL,
    discount_percent REAL,
    start_date TEXT NOT NULL,
    end_date TEXT,
    next_bill_date TEXT,
    card_id TEXT,
    auto_bill INTEGER NOT NULL DEFAULT 0,
    sold_by TEXT,
    created_at TEXT NOT NULL,
    canceled_at TEXT
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS plan_visits (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    due_month TEXT NOT NULL,
    job_id TEXT,
    task_id TEXT,
    status TEXT NOT NULL DEFAULT 'due'
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS plan_charges (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    amount REAL NOT NULL,
    status TEXT NOT NULL,
    payment_id TEXT,
    note TEXT,
    created_at TEXT NOT NULL
  )`);
  // Customer portal link.
  col("customers", "portal_token", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS portal_requests (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    message TEXT NOT NULL,
    preferred TEXT,
    created_at TEXT NOT NULL,
    handled_at TEXT
  )`);
  // Team chat.
  db.exec(`CREATE TABLE IF NOT EXISTS team_messages (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS team_messages_company ON team_messages(company_id, created_at)`);
  db.exec(`CREATE TABLE IF NOT EXISTS team_reads (user_id TEXT PRIMARY KEY, last_read_at TEXT NOT NULL)`);
  // Invoice options.
  col("companies", "hide_material_lines", "INTEGER NOT NULL DEFAULT 0");
  migrateRound2(db, col);
}

/** Round 2 of the HCP gaps (Dec 9 2026 afternoon). Idempotent. */
function migrateRound2(db: DB, col: (table: string, column: string, definition: string) => void): void {
  // Custom job fields.
  db.exec(`CREATE TABLE IF NOT EXISTS job_field_defs (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    label TEXT NOT NULL,
    field_type TEXT NOT NULL,
    options_json TEXT,
    required INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS job_field_values (
    job_id TEXT NOT NULL,
    field_id TEXT NOT NULL,
    company_id TEXT NOT NULL,
    value TEXT,
    updated_by TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (job_id, field_id)
  )`);
  // Batch invoices: every job on an invoice (the invoice's own job_id is the first one).
  db.exec(`CREATE TABLE IF NOT EXISTS invoice_jobs (invoice_id TEXT NOT NULL, job_id TEXT NOT NULL, company_id TEXT NOT NULL, PRIMARY KEY (invoice_id, job_id))`);
  db.exec(`CREATE INDEX IF NOT EXISTS invoice_jobs_job ON invoice_jobs(job_id)`);
  // Late fees.
  col("companies", "late_fee_json", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS invoice_late_fees (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    invoice_id TEXT NOT NULL,
    amount REAL NOT NULL,
    applied_at TEXT NOT NULL,
    applied_by TEXT,
    waived_at TEXT
  )`);
  // Customers: company name, billing address, extra contacts, merge trail.
  col("customers", "company_name", "TEXT");
  col("customers", "billing_address1", "TEXT");
  col("customers", "billing_city", "TEXT");
  col("customers", "billing_state", "TEXT");
  col("customers", "billing_postal_code", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS customer_contacts (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT,
    phone TEXT,
    email TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS customer_merges (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    from_customer_id TEXT NOT NULL,
    into_customer_id TEXT NOT NULL,
    from_label TEXT NOT NULL,
    moved_json TEXT NOT NULL,
    merged_by TEXT,
    merged_at TEXT NOT NULL
  )`);
  // Checklists on estimates.
  db.exec(`CREATE TABLE IF NOT EXISTS estimate_checklist_items (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    estimate_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    label TEXT NOT NULL,
    instructions TEXT NOT NULL DEFAULT '',
    item_type TEXT NOT NULL DEFAULT 'check',
    required INTEGER NOT NULL DEFAULT 0,
    options_json TEXT,
    section TEXT,
    value_json TEXT,
    note TEXT,
    completed INTEGER NOT NULL DEFAULT 0,
    completed_by TEXT,
    completed_at TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS estimate_checklist_estimate ON estimate_checklist_items(estimate_id)`);
  // Photo markup (drawn on top of the photo; the original stays untouched).
  db.exec(`CREATE TABLE IF NOT EXISTS photo_markups (
    photo_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    company_id TEXT NOT NULL,
    strokes_json TEXT NOT NULL,
    updated_by TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (photo_id, kind)
  )`);
  // Spanish: each person's language.
  col("users", "language", "TEXT");
  // Failed text/email alerts already sent.
  db.exec(`CREATE TABLE IF NOT EXISTS delivery_alerts (source_id TEXT PRIMARY KEY, company_id TEXT NOT NULL, created_at TEXT NOT NULL)`);
}
