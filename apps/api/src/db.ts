import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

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
  ensureColumn(db, "users", "must_change_password", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "users", "color", "TEXT");
  ensureColumn(db, "users", "permissions_json", "TEXT");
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
  ensureColumn(db, "jobs", "assignee_user_id", "TEXT");
  ensureColumn(db, "jobs", "recurrence", "TEXT");
  ensureColumn(db, "companies", "ghl_direct_send", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "customers", "phone_type", "TEXT NOT NULL DEFAULT 'mobile'");
  ensureColumn(db, "estimates", "terms_version_id", "TEXT");
  ensureColumn(db, "estimates", "approved_terms_version_id", "TEXT");
  ensureColumn(db, "estimates", "pipeline_stage", "TEXT");
  ensureColumn(db, "jobs", "pipeline_stage", "TEXT");
  ensureColumn(db, "outbox_messages", "reason", "TEXT");
  ensureColumn(db, "estimate_lines", "unit", "TEXT");
  ensureColumn(db, "estimate_lines", "item_id", "TEXT");
  ensureColumn(db, "estimate_lines", "description", "TEXT");
  ensureColumn(db, "outbox_messages", "invoice_id", "TEXT");
  // GB-9 time clock, lead sources and reporting.
  ensureColumn(db, "users", "hourly_rate", "REAL");
  // GB-7 decisions: reply approval mode, app-sent review requests, AI booking holds.
  ensureColumn(db, "ai_rep_settings", "reply_mode", "TEXT NOT NULL DEFAULT 'approve'");
  ensureColumn(db, "ai_rep_settings", "review_since", "TEXT");
  ensureColumn(db, "ai_messages", "original_body", "TEXT");
  ensureColumn(db, "ai_messages", "approved_by", "TEXT");
  ensureColumn(db, "ai_messages", "approved_at", "TEXT");
  ensureColumn(db, "jobs", "review_requested_at", "TEXT");
  ensureColumn(db, "estimates", "booking_hold", "TEXT");
  ensureColumn(db, "estimates", "route_note", "TEXT");
  ensureColumn(db, "ai_rep_settings", "routing_json", "TEXT");
  // Review requests only go out for jobs completed after the setting was on, never for old history.
  db.prepare(`UPDATE ai_rep_settings SET review_since = ? WHERE review_since IS NULL`).run(new Date().toISOString());
  ensureColumn(db, "users", "pay_type", "TEXT");
  ensureColumn(db, "jobs", "lead_source", "TEXT");
  ensureColumn(db, "jobs", "service_type", "TEXT");
  ensureColumn(db, "leads", "service_type", "TEXT");
  ensureColumn(db, "lead_sources", "archived", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "lead_sources", "position", "INTEGER NOT NULL DEFAULT 0");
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
