import type { DatabaseSync } from "node:sqlite";

export const SMS_LOG_BLOCK = "This number is opted out. Texting stays off until they reply START.";

/** Last 10 digits, independent of common phone formatting. Pure SQL so every SQLite connection can write customers. */
function phoneSql(column: string): string {
  let expr = "COALESCE(" + column + ", '')";
  for (const ch of ["'+'", "'-'", "' '", "'('", "')'", "'.'", "'/'", "char(9)", "char(10)", "char(13)", "char(160)"]) {
    expr = "replace(" + expr + ", " + ch + ", '')";
  }
  return "(CASE WHEN length(" + expr + ") >= 10 THEN substr(" + expr + ", -10) ELSE NULL END)";
}

function latestSql(company: string, phoneKey: string): string {
  return "(SELECT o.action FROM opt_out_log o WHERE o.company_id = " + company +
    " AND o.channel IN ('sms', 'text') AND o.action IN ('opt_out', 'opt_in') AND " +
    phoneSql("o.phone") + " = " + phoneKey + " ORDER BY o.rowid DESC LIMIT 1)";
}

export function phoneOptedOut(db: DatabaseSync, companyId: string, phone: string | null | undefined): boolean {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 10) return false;
  const key = digits.slice(-10);
  const row = db.prepare("SELECT " + latestSql("?", "?") + " AS action").get(companyId, key) as { action: string | null } | undefined;
  return row?.action === "opt_out";
}

/** Apply an earlier phone-level STOP to one customer in the same company. Returns true when the phone is opted out. */
export function syncCustomerSmsOptOut(db: DatabaseSync, companyId: string, customerId: string, incomingPhone?: string | null): boolean {
  const customer = db.prepare("SELECT phone, sms_opted_out, sms_consent FROM customers WHERE id = ? AND company_id = ?")
    .get(customerId, companyId) as { phone: string | null; sms_opted_out: number; sms_consent: number } | undefined;
  if (!customer) return false;
  const optedOut = phoneOptedOut(db, companyId, customer.phone) || phoneOptedOut(db, companyId, incomingPhone);
  if (optedOut && (customer.sms_opted_out !== 1 || customer.sms_consent !== 0)) {
    db.prepare("UPDATE customers SET sms_opted_out = 1, sms_consent = 0 WHERE id = ? AND company_id = ?").run(customerId, companyId);
  }
  return optedOut;
}

export function migrateSmsOptOuts(db: DatabaseSync): void {
  const installed = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'customers_prior_sms_opt_out_insert'").get();
  const newOut = latestSql("NEW.company_id", phoneSql("NEW.phone")) + " = 'opt_out'";
  db.exec("CREATE INDEX IF NOT EXISTS opt_out_log_sms_phone ON opt_out_log(company_id, " + phoneSql("phone") + ")");

  if (!installed) {
    db.exec("UPDATE customers SET sms_opted_out = 1, sms_consent = 0 WHERE phone IS NOT NULL AND " +
      latestSql("customers.company_id", phoneSql("customers.phone")) + " = 'opt_out'");
  }

  // Customers are created and imported in many places; triggers keep all of them consistent.
  db.exec(`CREATE TRIGGER IF NOT EXISTS customers_prior_sms_opt_out_insert AFTER INSERT ON customers
    WHEN NEW.phone IS NOT NULL AND ${newOut}
    BEGIN
      UPDATE customers SET sms_opted_out = 1, sms_consent = 0 WHERE id = NEW.id AND company_id = NEW.company_id;
    END;`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS customers_prior_sms_opt_out_phone AFTER UPDATE OF phone, company_id ON customers
    WHEN NEW.phone IS NOT NULL AND (NEW.sms_opted_out != 1 OR NEW.sms_consent != 0)
      AND (NEW.phone IS NOT OLD.phone OR NEW.company_id IS NOT OLD.company_id OR NEW.sms_opted_out = 0)
      AND ${newOut}
    BEGIN
      UPDATE customers SET sms_opted_out = 1, sms_consent = 0 WHERE id = NEW.id AND company_id = NEW.company_id;
    END;`);

  // A lead attached to an existing customer means that customer was matched again.
  db.exec(`CREATE TRIGGER IF NOT EXISTS leads_prior_sms_opt_out_insert AFTER INSERT ON leads
    WHEN NEW.customer_id IS NOT NULL
    BEGIN
      UPDATE customers SET sms_opted_out = 1, sms_consent = 0
       WHERE id = NEW.customer_id AND company_id = NEW.company_id AND phone IS NOT NULL
         AND (sms_opted_out != 1 OR sms_consent != 0)
         AND ${latestSql("customers.company_id", phoneSql("customers.phone"))} = 'opt_out';
    END;`);
}
