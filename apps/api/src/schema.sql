PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  timezone TEXT NOT NULL,
  shop_phone TEXT,
  legal_name TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS offices (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  address TEXT,
  city TEXT,
  state TEXT,
  postal_code TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  office_id TEXT REFERENCES offices(id),
  name TEXT NOT NULL,
  -- Unique per company (users_company_email index), so one person can belong to several companies.
  email TEXT NOT NULL,
  phone TEXT,
  role TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS crews (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  office_id TEXT REFERENCES offices(id),
  name TEXT NOT NULL,
  lead_user_id TEXT REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS crew_members (
  crew_id TEXT NOT NULL REFERENCES crews(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY (crew_id, user_id)
);

CREATE TABLE IF NOT EXISTS ghl_connections (
  company_id TEXT PRIMARY KEY REFERENCES companies(id),
  location_id TEXT NOT NULL,
  pipeline_id TEXT NOT NULL,
  pipeline_name TEXT NOT NULL,
  job_scheduled_stage_id TEXT NOT NULL,
  job_scheduled_stage_name TEXT NOT NULL,
  in_progress_stage_id TEXT NOT NULL DEFAULT '',
  in_progress_stage_name TEXT NOT NULL,
  job_completed_stage_id TEXT NOT NULL,
  job_completed_stage_name TEXT NOT NULL,
  sms_from_number TEXT NOT NULL,
  timezone TEXT NOT NULL,
  quiet_start_hour INTEGER NOT NULL,
  quiet_end_hour INTEGER NOT NULL,
  webhook_secret TEXT NOT NULL,
  custom_field_ids_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS counters (
  company_id TEXT NOT NULL,
  name TEXT NOT NULL,
  value INTEGER NOT NULL,
  PRIMARY KEY (company_id, name)
);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  ghl_contact_id TEXT,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  address1 TEXT,
  city TEXT,
  state TEXT,
  postal_code TEXT,
  sms_opted_out INTEGER NOT NULL DEFAULT 0,
  do_not_call INTEGER NOT NULL DEFAULT 0,
  sms_consent INTEGER NOT NULL DEFAULT 0,
  call_consent INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- DSK Law NFL-82B-KRM: one row per consent capture (granted or declined) for SMS, call or email.
CREATE TABLE IF NOT EXISTS consent_records (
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
);

CREATE INDEX IF NOT EXISTS consent_records_company ON consent_records(company_id, created_at);
CREATE INDEX IF NOT EXISTS consent_records_customer ON consent_records(customer_id, created_at);

-- Per-contractor SMS / email / call suppression history (STOP, HELP, START, unsubscribe).
CREATE TABLE IF NOT EXISTS opt_out_log (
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
);

CREATE INDEX IF NOT EXISTS opt_out_log_company ON opt_out_log(company_id, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS customers_ghl ON customers(company_id, ghl_contact_id) WHERE ghl_contact_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  number TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  office_id TEXT REFERENCES offices(id),
  crew_id TEXT REFERENCES crews(id),
  ghl_opportunity_id TEXT,
  ghl_appointment_id TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  work_type TEXT NOT NULL DEFAULT 'install',
  area_type TEXT,
  square_footage REAL,
  color TEXT,
  sales_notes TEXT,
  gate_code TEXT,
  monetary_value REAL,
  address1 TEXT,
  city TEXT,
  state TEXT,
  postal_code TEXT,
  scheduled_start TEXT,
  scheduled_end TEXT,
  started_at TEXT,
  completed_at TEXT,
  source TEXT NOT NULL,
  needs_attention_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(company_id, number)
);

CREATE UNIQUE INDEX IF NOT EXISTS jobs_opportunity ON jobs(company_id, ghl_opportunity_id) WHERE ghl_opportunity_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS checklist_templates (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  job_type TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS checklist_template_items (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES checklist_templates(id),
  position INTEGER NOT NULL,
  step_key TEXT NOT NULL,
  label TEXT NOT NULL,
  instructions TEXT NOT NULL,
  require_photo INTEGER NOT NULL,
  require_reading INTEGER NOT NULL,
  reading_label TEXT,
  reading_unit TEXT
);

CREATE TABLE IF NOT EXISTS job_checklist_items (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  position INTEGER NOT NULL,
  step_key TEXT NOT NULL,
  label TEXT NOT NULL,
  instructions TEXT NOT NULL,
  require_photo INTEGER NOT NULL,
  require_reading INTEGER NOT NULL,
  reading_label TEXT,
  reading_unit TEXT,
  completed INTEGER NOT NULL DEFAULT 0,
  completed_by TEXT,
  completed_at TEXT,
  reading_value TEXT,
  note TEXT
);

CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  checklist_item_id TEXT,
  category TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  content_type TEXT NOT NULL,
  taken_by TEXT,
  created_at TEXT NOT NULL
);

-- Photos taken on an estimate (site / measurement / issue). They copy onto the job when the estimate is copied to a job.
CREATE TABLE IF NOT EXISTS estimate_photos (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  estimate_id TEXT NOT NULL REFERENCES estimates(id),
  category TEXT NOT NULL,
  caption TEXT,
  storage_path TEXT NOT NULL,
  content_type TEXT NOT NULL,
  taken_by TEXT,
  resolved_at TEXT,
  resolved_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_estimate_photos_estimate ON estimate_photos(estimate_id);

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  author_id TEXT,
  body TEXT NOT NULL,
  synced_to_ghl INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  job_id TEXT REFERENCES jobs(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  ghl_conversation_id TEXT,
  ghl_message_id TEXT,
  direction TEXT NOT NULL,
  body TEXT NOT NULL,
  template_key TEXT,
  automated INTEGER NOT NULL DEFAULT 0,
  sender_user_id TEXT,
  status TEXT NOT NULL,
  quiet_hours_warning INTEGER NOT NULL DEFAULT 0,
  scheduled_for TEXT,
  dedupe_key TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS messages_dedupe ON messages(company_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- Per-user last-read time on a job text thread (Inbox unread counts).
CREATE TABLE IF NOT EXISTS inbox_reads (
  user_id TEXT NOT NULL REFERENCES users(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  last_read_at TEXT NOT NULL,
  PRIMARY KEY (user_id, job_id)
);
CREATE INDEX IF NOT EXISTS inbox_reads_job ON inbox_reads(job_id);

-- Marketing campaigns are office drafts only. They never send to customers from the app.
CREATE TABLE IF NOT EXISTS marketing_campaigns (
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
);
CREATE INDEX IF NOT EXISTS marketing_campaigns_company ON marketing_campaigns(company_id, updated_at);

CREATE TABLE IF NOT EXISTS message_templates (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  automated INTEGER NOT NULL,
  send_local_time TEXT,
  UNIQUE(company_id, key)
);

CREATE TABLE IF NOT EXISTS sync_log (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  job_id TEXT,
  direction TEXT NOT NULL,
  action TEXT NOT NULL,
  status TEXT NOT NULL,
  detail_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(company_id, delivery_id)
);

CREATE TABLE IF NOT EXISTS share_links (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  token TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS signatures (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  signer_name TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS time_entries (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  clock_in TEXT NOT NULL,
  clock_out TEXT,
  lat REAL,
  lng REAL
);

CREATE TABLE IF NOT EXISTS booking_channel_preferences (
  company_id TEXT PRIMARY KEY REFERENCES companies(id),
  google_ai_mode_enabled INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS estimate_requests (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  customer_first_name TEXT NOT NULL,
  customer_last_name TEXT NOT NULL DEFAULT '',
  phone TEXT,
  email TEXT,
  area_type TEXT,
  notes TEXT,
  requested_window TEXT,
  source TEXT NOT NULL DEFAULT 'office',
  status TEXT NOT NULL DEFAULT 'pending',
  job_id TEXT,
  created_by TEXT,
  decided_by TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE INDEX IF NOT EXISTS estimate_requests_company ON estimate_requests(company_id, created_at);

CREATE TABLE IF NOT EXISTS job_events (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  actor_id TEXT,
  type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_settings (
  company_id TEXT PRIMARY KEY REFERENCES companies(id),
  business_hours_only INTEGER NOT NULL DEFAULT 1,
  show_holidays INTEGER NOT NULL DEFAULT 1,
  show_capacity INTEGER NOT NULL DEFAULT 0,
  color_by TEXT NOT NULL DEFAULT 'employee',
  fields_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS areas (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  color TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_events (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  note TEXT,
  location TEXT,
  assignee_user_id TEXT,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS estimates (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  number TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  status TEXT NOT NULL,
  assignee_user_id TEXT,
  scheduled_start TEXT,
  scheduled_end TEXT,
  expiration_date TEXT,
  customer_can_approve TEXT NOT NULL DEFAULT 'one',
  layout TEXT NOT NULL DEFAULT 'simple',
  package_mode TEXT NOT NULL DEFAULT 'single',
  offer_flake_picker INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  lead_source TEXT,
  private_notes TEXT,
  tax_rate REAL NOT NULL DEFAULT 0,
  discount_name TEXT,
  discount_amount REAL NOT NULL DEFAULT 0,
  deposit_amount REAL NOT NULL DEFAULT 0,
  public_token TEXT NOT NULL UNIQUE,
  job_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(company_id, number)
);

CREATE TABLE IF NOT EXISTS estimate_options (
  id TEXT PRIMARY KEY,
  estimate_id TEXT NOT NULL REFERENCES estimates(id),
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  recommended INTEGER NOT NULL DEFAULT 0,
  highlights_json TEXT
);

CREATE TABLE IF NOT EXISTS estimate_lines (
  id TEXT PRIMARY KEY,
  option_id TEXT NOT NULL REFERENCES estimate_options(id),
  position INTEGER NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  qty REAL NOT NULL,
  unit_price REAL NOT NULL,
  unit_cost REAL NOT NULL DEFAULT 0,
  unit TEXT,
  item_id TEXT,
  description TEXT,
  color TEXT,
  notes TEXT,
  optional INTEGER NOT NULL DEFAULT 0,
  optional_default INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS job_lines (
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
);

CREATE TABLE IF NOT EXISTS estimate_activity (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  estimate_id TEXT NOT NULL REFERENCES estimates(id),
  actor_id TEXT,
  type TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS outbox_messages (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  estimate_id TEXT,
  channel TEXT NOT NULL,
  to_address TEXT,
  subject TEXT,
  body TEXT NOT NULL,
  html TEXT,
  attachment_name TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_settings (
  company_id TEXT NOT NULL REFERENCES companies(id),
  key TEXT NOT NULL,
  channel TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  locked INTEGER NOT NULL DEFAULT 0,
  subject TEXT,
  body TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (company_id, key, channel)
);

CREATE TABLE IF NOT EXISTS terms_versions (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  version INTEGER NOT NULL,
  body TEXT NOT NULL,
  saved_by TEXT,
  saved_at TEXT NOT NULL,
  UNIQUE(company_id, version)
);

CREATE TABLE IF NOT EXISTS estimate_approvals (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  estimate_id TEXT NOT NULL REFERENCES estimates(id),
  signer_name TEXT NOT NULL,
  signature_data TEXT,
  ip_address TEXT,
  user_agent TEXT,
  signed_at TEXT NOT NULL,
  timezone TEXT NOT NULL,
  terms_version_id TEXT
);

CREATE TABLE IF NOT EXISTS estimate_declines (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  estimate_id TEXT NOT NULL REFERENCES estimates(id),
  signer_name TEXT,
  reason TEXT,
  ip_address TEXT,
  user_agent TEXT,
  declined_at TEXT NOT NULL,
  timezone TEXT NOT NULL,
  terms_version_id TEXT
);

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  number TEXT NOT NULL,
  customer_id TEXT,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL DEFAULT '',
  phone TEXT,
  email TEXT,
  address1 TEXT,
  city TEXT,
  state TEXT,
  postal_code TEXT,
  source TEXT,
  notes TEXT,
  status TEXT NOT NULL,
  value REAL NOT NULL DEFAULT 0,
  assignee_user_id TEXT,
  tags TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  external_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_activity_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS leads_external ON leads(company_id, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS lead_attachments (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  lead_id TEXT NOT NULL REFERENCES leads(id),
  caption TEXT,
  storage_path TEXT NOT NULL,
  content_type TEXT NOT NULL,
  taken_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS lead_attachments_lead ON lead_attachments(lead_id);


CREATE TABLE IF NOT EXISTS lead_sources (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pipeline_automations (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  board TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  trigger_stage TEXT NOT NULL,
  trigger_days INTEGER NOT NULL DEFAULT 0,
  action_status TEXT,
  action_message TEXT,
  enabled INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS lead_connectors (
  company_id TEXT NOT NULL REFERENCES companies(id),
  kind TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  secret TEXT NOT NULL,
  assignment TEXT NOT NULL DEFAULT 'default',
  default_assignee TEXT,
  last_received_at TEXT,
  last_error TEXT,
  PRIMARY KEY (company_id, kind)
);

CREATE TABLE IF NOT EXISTS staff_notifications (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  lead_id TEXT,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS intake_events (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  connector TEXT NOT NULL,
  payload TEXT NOT NULL,
  error TEXT,
  lead_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS geocodes (
  query TEXT PRIMARY KEY,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS estimates_company ON estimates(company_id, created_at);
CREATE INDEX IF NOT EXISTS outbox_company ON outbox_messages(company_id, created_at);

CREATE INDEX IF NOT EXISTS jobs_company_start ON jobs(company_id, scheduled_start);
CREATE INDEX IF NOT EXISTS jobs_crew ON jobs(crew_id);
CREATE INDEX IF NOT EXISTS jobs_customer ON jobs(customer_id);
CREATE INDEX IF NOT EXISTS customers_company ON customers(company_id, last_name, first_name);
CREATE INDEX IF NOT EXISTS leads_company_created ON leads(company_id, created_at);
CREATE INDEX IF NOT EXISTS job_checklist_items_job ON job_checklist_items(job_id, completed);
CREATE INDEX IF NOT EXISTS estimate_options_estimate ON estimate_options(estimate_id, position);
CREATE INDEX IF NOT EXISTS estimate_lines_option ON estimate_lines(option_id, position);
CREATE INDEX IF NOT EXISTS estimate_activity_estimate ON estimate_activity(estimate_id, created_at);
CREATE INDEX IF NOT EXISTS estimate_approvals_estimate ON estimate_approvals(estimate_id, signed_at);
CREATE INDEX IF NOT EXISTS estimate_declines_estimate ON estimate_declines(estimate_id, declined_at);
CREATE INDEX IF NOT EXISTS photos_company_issue ON photos(company_id, category);
CREATE INDEX IF NOT EXISTS messages_job ON messages(job_id, created_at);
CREATE INDEX IF NOT EXISTS sync_log_company ON sync_log(company_id, created_at);

-- GB-3: per-company price book (services and materials). unit_cost is owner-only.
CREATE TABLE IF NOT EXISTS price_book_items (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  kind TEXT NOT NULL DEFAULT 'service',
  category TEXT NOT NULL DEFAULT 'other',
  name TEXT NOT NULL,
  description TEXT,
  unit TEXT NOT NULL DEFAULT 'sq ft',
  unit_price REAL NOT NULL DEFAULT 0,
  unit_cost REAL NOT NULL DEFAULT 0,
  options_json TEXT NOT NULL DEFAULT '[]',
  position INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS price_book_company ON price_book_items(company_id, kind, position);

-- GB-6: invoices, payments, and per-contractor payout accounts (Stripe Connect).
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  number TEXT NOT NULL,
  job_id TEXT,
  estimate_id TEXT,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  title TEXT,
  lines_json TEXT NOT NULL DEFAULT '[]',
  subtotal REAL NOT NULL DEFAULT 0,
  tax REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  due_date TEXT,
  public_token TEXT NOT NULL UNIQUE,
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(company_id, number)
);
CREATE INDEX IF NOT EXISTS invoices_company ON invoices(company_id, created_at);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  invoice_id TEXT,
  estimate_id TEXT,
  job_id TEXT,
  purpose TEXT NOT NULL,
  method TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_ref TEXT,
  amount REAL NOT NULL,
  application_fee REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  note TEXT,
  payer_name TEXT,
  recorded_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_invoice ON payments(invoice_id);
CREATE INDEX IF NOT EXISTS payments_estimate ON payments(estimate_id);
CREATE UNIQUE INDEX IF NOT EXISTS payments_provider_ref ON payments(provider, provider_ref) WHERE provider_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS payment_accounts (
  company_id TEXT PRIMARY KEY REFERENCES companies(id),
  provider TEXT NOT NULL,
  account_id TEXT,
  dashboard TEXT NOT NULL DEFAULT 'full',
  charges_enabled INTEGER NOT NULL DEFAULT 0,
  accept_card INTEGER NOT NULL DEFAULT 1,
  accept_ach INTEGER NOT NULL DEFAULT 1,
  application_fee_percent REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- GB-7 AI rep. Off per company until the owner turns it on.
CREATE TABLE IF NOT EXISTS ai_rep_settings (
  company_id TEXT PRIMARY KEY REFERENCES companies(id),
  enabled INTEGER NOT NULL DEFAULT 0,
  tone TEXT NOT NULL DEFAULT 'friendly',
  agent_name TEXT NOT NULL DEFAULT 'Avery',
  hours_mode TEXT NOT NULL DEFAULT 'always',
  service_area_json TEXT NOT NULL DEFAULT '[]',
  services_json TEXT NOT NULL DEFAULT '[]',
  booking_json TEXT NOT NULL DEFAULT '{}',
  channels_json TEXT NOT NULL DEFAULT '{}',
  min_sqft INTEGER NOT NULL DEFAULT 0,
  estimator_user_id TEXT,
  review_after_complete INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS ai_conversations (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  lead_id TEXT,
  customer_id TEXT,
  channel TEXT NOT NULL,
  status TEXT NOT NULL,
  step TEXT NOT NULL DEFAULT 'service',
  facts_json TEXT NOT NULL DEFAULT '{}',
  offered_slots_json TEXT NOT NULL DEFAULT '[]',
  estimate_id TEXT,
  job_id TEXT,
  taken_over_by TEXT,
  taken_over_at TEXT,
  handoff_reason TEXT,
  first_response_ms INTEGER,
  review_requested_at TEXT,
  provider TEXT NOT NULL DEFAULT 'demo',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_conversations_company ON ai_conversations(company_id, updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS ai_conversations_lead ON ai_conversations(company_id, lead_id) WHERE lead_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS ai_messages (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  conversation_id TEXT NOT NULL REFERENCES ai_conversations(id),
  direction TEXT NOT NULL,
  author TEXT NOT NULL,
  author_user_id TEXT,
  body TEXT NOT NULL,
  delivery TEXT NOT NULL,
  outbox_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_messages_conversation ON ai_messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS ask_log (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  user_id TEXT NOT NULL,
  question TEXT NOT NULL,
  tools_json TEXT NOT NULL DEFAULT '[]',
  provider TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- GB-8 profit and expenses. Owner-only reporting. Never on customer pages.
CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  job_id TEXT,
  spent_on TEXT NOT NULL,
  vendor TEXT NOT NULL,
  category TEXT NOT NULL,
  amount REAL NOT NULL,
  description TEXT,
  payment_method TEXT,
  receipt_path TEXT,
  receipt_content_type TEXT,
  created_by TEXT,
  external_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS expenses_company ON expenses(company_id, spent_on);

CREATE TABLE IF NOT EXISTS job_costs (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  kind TEXT NOT NULL,
  description TEXT NOT NULL,
  qty REAL NOT NULL DEFAULT 1,
  unit_cost REAL NOT NULL DEFAULT 0,
  amount REAL NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS job_costs_job ON job_costs(job_id);

CREATE TABLE IF NOT EXISTS accounting_connections (
  company_id TEXT NOT NULL REFERENCES companies(id),
  provider TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  external_company_id TEXT,
  external_company_name TEXT,
  tokens_enc TEXT,
  token_expires_at TEXT,
  oauth_state TEXT,
  connected_at TEXT,
  connected_by TEXT,
  last_sync_at TEXT,
  last_sync_json TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (company_id, provider)
);

CREATE TABLE IF NOT EXISTS accounting_links (
  company_id TEXT NOT NULL REFERENCES companies(id),
  provider TEXT NOT NULL,
  entity TEXT NOT NULL,
  local_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  synced_at TEXT NOT NULL,
  PRIMARY KEY (company_id, provider, entity, local_id)
);

-- GB-9 time clock. One row per clock-in session. job_id is optional (shop time, travel, etc).
-- status: open (clocked in) -> closed (clocked out, waiting for approval) -> approved.
-- hourly_rate is copied from the user when a manager approves, so later raises don't rewrite old labor cost.
CREATE TABLE IF NOT EXISTS time_shifts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  job_id TEXT REFERENCES jobs(id),
  clock_in TEXT NOT NULL,
  clock_out TEXT,
  in_lat REAL,
  in_lng REAL,
  in_accuracy REAL,
  out_lat REAL,
  out_lng REAL,
  out_accuracy REAL,
  note TEXT,
  origin TEXT NOT NULL DEFAULT 'clock',
  status TEXT NOT NULL DEFAULT 'open',
  hourly_rate REAL,
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS time_shifts_user ON time_shifts(company_id, user_id, clock_in);
CREATE INDEX IF NOT EXISTS time_shifts_job ON time_shifts(job_id);

CREATE TABLE IF NOT EXISTS time_breaks (
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL REFERENCES time_shifts(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  paid INTEGER NOT NULL DEFAULT 0
);

-- Changes a team member asks for (fix a time, add missed time, delete). A manager approves or rejects.
CREATE TABLE IF NOT EXISTS time_edit_requests (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  shift_id TEXT,
  user_id TEXT NOT NULL REFERENCES users(id),
  requested_by TEXT NOT NULL,
  kind TEXT NOT NULL,
  proposed_clock_in TEXT,
  proposed_clock_out TEXT,
  proposed_job_id TEXT,
  proposed_break_minutes INTEGER,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_by TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  created_at TEXT NOT NULL
);

-- Audit trail of every change to a time entry (who, when, before/after).
CREATE TABLE IF NOT EXISTS time_audit (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  shift_id TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);

-- Multi-company platform (demo build). SPL bills each contractor company; Stripe is mock/test only.
CREATE TABLE IF NOT EXISTS subscriptions (
  company_id TEXT PRIMARY KEY REFERENCES companies(id),
  plan TEXT NOT NULL,
  status TEXT NOT NULL,
  trial_ends_at TEXT,
  current_period_end TEXT,
  provider TEXT NOT NULL DEFAULT 'mock',
  provider_customer_id TEXT,
  provider_subscription_id TEXT,
  seats INTEGER NOT NULL DEFAULT 0,
  canceled_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS billing_events (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  kind TEXT NOT NULL,
  amount_cents INTEGER,
  detail TEXT,
  actor_id TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS billing_events_company ON billing_events(company_id, created_at);

-- Staff invites. The token is shown to the inviting owner; email is outbox-only (blocked) in the demo.
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);

-- Public account deletion requests (the web URL Apple and Google Play ask for).
CREATE TABLE IF NOT EXISTS deletion_requests (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  company_name TEXT,
  kind TEXT NOT NULL DEFAULT 'user',
  note TEXT,
  status TEXT NOT NULL DEFAULT 'received',
  handled_by TEXT,
  handled_at TEXT,
  created_at TEXT NOT NULL
);

-- Platform-level audit trail (signups, suspensions, closures, deletions). Not company data.
CREATE TABLE IF NOT EXISTS platform_audit (
  id TEXT PRIMARY KEY,
  company_id TEXT,
  actor_id TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);

-- Housecall Pro importer (demo). One row per import run; links map HCP records to app rows for idempotent
-- re-runs and per-batch rollback. The HCP API key is stored encrypted (AES-256-GCM, same helper as GHL tokens).
CREATE TABLE IF NOT EXISTS import_batches (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  created_by TEXT,
  summary_json TEXT,
  created_at TEXT NOT NULL,
  rolled_back_at TEXT,
  rollback_json TEXT
);
CREATE INDEX IF NOT EXISTS import_batches_company ON import_batches(company_id, created_at);

CREATE TABLE IF NOT EXISTS import_links (
  company_id TEXT NOT NULL REFERENCES companies(id),
  source_system TEXT NOT NULL,
  entity TEXT NOT NULL,
  external_key TEXT NOT NULL,
  app_table TEXT NOT NULL,
  app_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  created_by_batch INTEGER NOT NULL DEFAULT 1,
  last_batch_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (company_id, source_system, entity, external_key)
);
CREATE INDEX IF NOT EXISTS import_links_batch ON import_links(batch_id);

CREATE TABLE IF NOT EXISTS import_credentials (
  company_id TEXT NOT NULL REFERENCES companies(id),
  provider TEXT NOT NULL,
  key_ciphertext TEXT NOT NULL,
  key_hint TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  last_test_at TEXT,
  last_test_result TEXT,
  PRIMARY KEY (company_id, provider)
);

-- Recently deleted: every delete in the app is a snapshot here first, so the office can restore it.
CREATE TABLE IF NOT EXISTS trash (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  kind TEXT NOT NULL,
  record_id TEXT NOT NULL,
  label TEXT NOT NULL,
  summary_json TEXT NOT NULL DEFAULT '{}',
  payload_json TEXT,
  deleted_by TEXT,
  deleted_by_name TEXT,
  deleted_at TEXT NOT NULL,
  restored_at TEXT,
  restored_by TEXT,
  purged_at TEXT
);
CREATE INDEX IF NOT EXISTS trash_company ON trash(company_id, deleted_at);

-- In-app feedback / change requests sent from Ask (any role). Owner or SPL admin reads them. No outbound notifications.
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  role TEXT NOT NULL,
  page TEXT,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TEXT NOT NULL,
  updated_at TEXT,
  updated_by TEXT
);
CREATE INDEX IF NOT EXISTS feedback_company ON feedback(company_id, created_at);

-- Company discount types (Settings > Company). One company can offer military, senior, seasonal, referral, etc.
CREATE TABLE IF NOT EXISTS company_discount_types (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'percent',
  value REAL NOT NULL DEFAULT 0,
  cap REAL,
  enabled INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS company_discount_types_company ON company_discount_types (company_id, position);

-- Real LLM usage only (tokens from the provider). Used so SPL can see cost it covers for free (Partner) companies.
CREATE TABLE IF NOT EXISTS ai_usage_events (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  source TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_micros INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_usage_events_company ON ai_usage_events(company_id, created_at);

-- Customer onboarding intake (the private form a new contractor fills in after signup).
-- A link is a random token; only its sha256 is stored (token_enc keeps it recoverable for the SPL admin until it is used).
CREATE TABLE IF NOT EXISTS intake_links (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  token_enc TEXT,
  label TEXT NOT NULL,
  prefill_json TEXT NOT NULL DEFAULT '{}',
  free_access INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  opened_count INTEGER NOT NULL DEFAULT 0,
  last_opened_at TEXT,
  submitted_at TEXT,
  company_id TEXT,
  source TEXT NOT NULL DEFAULT 'admin'
);

-- One row per submitted form. payload_json never holds the EIN, files or anything secret; the EIN is encrypted in ein_enc.
CREATE TABLE IF NOT EXISTS onboarding_intakes (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  form_version TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  ein_enc TEXT,
  ein_last4 TEXT,
  submitter_ip_hash TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS intake_files (
  id TEXT PRIMARY KEY,
  intake_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);

-- Texting (A2P 10DLC) registration answers, kept so SPL can submit the brand and campaign. Status is worked by SPL staff.
CREATE TABLE IF NOT EXISTS a2p_registrations (
  company_id TEXT PRIMARY KEY REFERENCES companies(id),
  intake_id TEXT,
  status TEXT NOT NULL DEFAULT 'collected',
  status_note TEXT,
  legal_name TEXT NOT NULL,
  dba TEXT,
  business_structure TEXT,
  years_in_business INTEGER,
  legal_address1 TEXT,
  legal_address2 TEXT,
  legal_city TEXT,
  legal_state TEXT,
  legal_postal_code TEXT,
  rep_first_name TEXT,
  rep_last_name TEXT,
  rep_title TEXT,
  rep_email TEXT,
  rep_mobile TEXT,
  website TEXT,
  facebook_url TEXT,
  use_cases_json TEXT NOT NULL DEFAULT '{}',
  marketing_texts INTEGER NOT NULL DEFAULT 0,
  opt_in_method TEXT,
  sample_message_1 TEXT,
  sample_message_2 TEXT,
  consent_json TEXT NOT NULL DEFAULT '{}',
  consent_at TEXT,
  updated_at TEXT NOT NULL
);

-- Everything that happens to a link or a submission. Rows hold ids and short notes, never the EIN or form contents.
CREATE TABLE IF NOT EXISTS intake_audit (
  id TEXT PRIMARY KEY,
  link_id TEXT,
  intake_id TEXT,
  company_id TEXT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT,
  ip_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS intake_audit_link ON intake_audit(link_id, created_at);

-- Staff "a customer submitted the form" notes, and the client's setup-form email.
-- On the demo and in tests these are always captured, never sent to real addresses.
CREATE TABLE IF NOT EXISTS intake_alerts (
  id TEXT PRIMARY KEY,
  intake_id TEXT,
  company_id TEXT,
  link_id TEXT,
  kind TEXT NOT NULL DEFAULT 'staff_alert',
  recipient_name TEXT NOT NULL,
  to_address TEXT,
  from_address TEXT,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  html_body TEXT,
  status TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL
);

-- Per-company AI knowledge (Dec 10 2026). Written by the owner in Settings > AI knowledge. Each company only ever reads its own row.
--   staff_knowledge   what the business sells and how it works (no prices); used by Ask for everyone in that company.
--   pricing_knowledge internal price notes; only given to people who can see prices.
--   customer_guide    rules and facts for customer-facing drafts (replies, text suggestions, AI rep wording).
-- One resolved house photo per address and map point. Google Street View is asked at most once;
-- a later key can still upgrade a satellite picture that was saved before Street View was checked.
CREATE TABLE IF NOT EXISTS house_photo_cache (
  cache_key TEXT PRIMARY KEY,
  google_checked INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  content_type TEXT,
  image_base64 TEXT,
  attribution TEXT,
  created_at TEXT NOT NULL
);

-- Place Details (the paid end of an autocomplete session), once per Google place id.
CREATE TABLE IF NOT EXISTS place_details_cache (
  place_id TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS company_ai_knowledge (
  company_id TEXT PRIMARY KEY REFERENCES companies(id),
  staff_knowledge TEXT NOT NULL DEFAULT '',
  pricing_knowledge TEXT NOT NULL DEFAULT '',
  customer_guide TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
