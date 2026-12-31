import type { DatabaseSync } from "node:sqlite";

export function migrateBillingWebhooks(db: DatabaseSync): void {
  const indexed = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'billing_events_webhook_event_unique'").get();
  if (!indexed) {
    db.exec("BEGIN IMMEDIATE");
    try {
      // Preserve extra copies for audit, keeping the earliest processed record in billing_events.
      db.exec(
        "CREATE TABLE IF NOT EXISTS billing_events_duplicate_archive (" +
        "id TEXT PRIMARY KEY, company_id TEXT NOT NULL, kind TEXT NOT NULL, amount_cents INTEGER, detail TEXT, actor_id TEXT, created_at TEXT NOT NULL)"
      );
      db.exec(
        "INSERT OR IGNORE INTO billing_events_duplicate_archive (id, company_id, kind, amount_cents, detail, actor_id, created_at) " +
        "SELECT id, company_id, kind, amount_cents, detail, actor_id, created_at FROM billing_events " +
        "WHERE kind = 'webhook' AND detail IS NOT NULL AND rowid NOT IN " +
        "(SELECT MIN(rowid) FROM billing_events WHERE kind = 'webhook' AND detail IS NOT NULL GROUP BY detail)"
      );
      db.exec(
        "DELETE FROM billing_events WHERE id IN (SELECT id FROM billing_events_duplicate_archive) AND kind = 'webhook'"
      );
      db.exec("CREATE UNIQUE INDEX billing_events_webhook_event_unique ON billing_events(detail) WHERE kind = 'webhook'");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  // One row per Stripe event, including events that could not be matched to a company.
  // billing_events.company_id is required, so unmatched events are recorded here with a NULL company.
  db.exec(
    "CREATE TABLE IF NOT EXISTS billing_webhook_receipts (" +
    "event_id TEXT PRIMARY KEY, " +
    "company_id TEXT, " +
    "event_type TEXT, " +
    "status TEXT NOT NULL, " +
    "claim_token TEXT, " +
    "lease_until INTEGER, " +
    "created_at TEXT NOT NULL)"
  );
  db.exec(
    "INSERT OR IGNORE INTO billing_webhook_receipts (event_id, company_id, status, created_at) " +
    "SELECT detail, company_id, 'processed', created_at FROM billing_events WHERE kind = 'webhook' AND detail IS NOT NULL"
  );
}
