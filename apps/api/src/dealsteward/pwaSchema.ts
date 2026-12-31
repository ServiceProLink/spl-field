import type { DB } from "../db";

/**
 * Installable DealSteward app (PWA) tables. Additive only: nothing existing is altered.
 * Created whether or not DEALSTEWARD_PWA is on, so turning the flag on later needs no migration.
 */
export function migrateDealStewardPush(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dealsteward_push_subscriptions (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_success_at TEXT,
      failure_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS dealsteward_push_subscriptions_user ON dealsteward_push_subscriptions(company_id, user_id);

    CREATE TABLE IF NOT EXISTS dealsteward_push_settings (
      company_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      quiet_hours_enabled INTEGER NOT NULL DEFAULT 0,
      quiet_start TEXT NOT NULL DEFAULT '21:00',
      quiet_end TEXT NOT NULL DEFAULT '07:00',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (company_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS dealsteward_push_lead_contacts (
      deal_id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      contacted_at TEXT NOT NULL,
      contacted_by TEXT NOT NULL,
      method TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_push_lead_contacts_company ON dealsteward_push_lead_contacts(company_id, contacted_at);

    CREATE TABLE IF NOT EXISTS dealsteward_push_deliveries (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      deal_id TEXT NOT NULL,
      source TEXT NOT NULL,
      status TEXT NOT NULL,
      detail TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dealsteward_push_deliveries_deal ON dealsteward_push_deliveries(company_id, deal_id);
  `);
}
