import { firstSmsNotice } from "@serviceprolink/shared";
import { one, run, type DB } from "../db";

export function phoneLast10(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
}

function companyName(db: DB, companyId: string): string {
  return one<{ name: string }>(db, `SELECT name FROM companies WHERE id = ?`, companyId)?.name ?? "this contractor";
}

/** True when this company has already sent (or stored) a text to this number. */
export function smsNoticeAlreadySent(db: DB, companyId: string, phone: string | null | undefined): boolean {
  const last10 = phoneLast10(phone);
  if (!last10) return false;
  const logged = one<{ phone_last10: string }>(db, `SELECT phone_last10 FROM sms_first_notices WHERE company_id = ? AND phone_last10 = ?`, companyId, last10);
  if (logged) return true;
  const priorMessage = one<{ id: string }>(
    db,
    `SELECT m.id FROM messages m JOIN customers c ON c.id = m.customer_id
      WHERE m.company_id = ? AND m.direction = 'outbound' AND m.status IN ('sent', 'queued')
        AND substr(replace(replace(replace(replace(replace(replace(COALESCE(c.phone, ''), '+', ''), '-', ''), ' ', ''), '(', ''), ')', ''), '.', ''), -10) = ?
      LIMIT 1`,
    companyId,
    last10,
  );
  if (priorMessage) return true;
  const priorOutbox = one<{ id: string }>(
    db,
    `SELECT id FROM outbox_messages
      WHERE company_id = ? AND channel = 'text' AND status IN ('sent', 'draft')
        AND substr(replace(replace(replace(replace(replace(replace(COALESCE(to_address, ''), '+', ''), '-', ''), ' ', ''), '(', ''), ')', ''), '.', ''), -10) = ?
      LIMIT 1`,
    companyId,
    last10,
  );
  return Boolean(priorOutbox);
}

export function markSmsNoticeSent(db: DB, companyId: string, phone: string | null | undefined, now: string): void {
  const last10 = phoneLast10(phone);
  if (!last10) return;
  run(db, `INSERT OR IGNORE INTO sms_first_notices (company_id, phone_last10, sent_at) VALUES (?, ?, ?)`, companyId, last10, now);
}

/**
 * First text to a customer number gets the company notice.
 * Later texts keep whatever footer the caller already added.
 */
export function withFirstSmsNotice(db: DB, companyId: string, phone: string | null | undefined, body: string): string {
  const text = body.trim();
  if (!text) return body;
  if (smsNoticeAlreadySent(db, companyId, phone)) return body;
  const notice = firstSmsNotice(companyName(db, companyId));
  if (text.includes(notice) || /HELP for help/i.test(text)) return body;
  const withoutShortFooter = text.replace(/\n+Reply STOP to opt out\s*$/i, "").trim();
  return `${withoutShortFooter}\n\n${notice}`;
}

export type UpdatesCustomer = {
  sms_opted_out?: number | null;
  email_opted_out?: number | null;
  updates_enabled?: number | null;
};

/** Legacy rows (updates_enabled NULL) keep the old opt-out flags. Staff switch OFF sets updates_enabled = 0. */
export function customerSendUpdatesOn(customer: UpdatesCustomer | null | undefined): boolean {
  if (!customer) return true;
  if (customer.sms_opted_out) return false;
  if (customer.updates_enabled === 0) return false;
  return true;
}

export function customerEmailUpdatesOn(customer: UpdatesCustomer | null | undefined): boolean {
  if (!customer) return true;
  if (customer.email_opted_out) return false;
  if (customer.updates_enabled === 0) return false;
  return true;
}

export function textUpdatesBlockReason(customer: UpdatesCustomer | null | undefined): string | null {
  if (!customer) return null;
  if (customer.sms_opted_out) return "This number is opted out. Texting stays off until they reply START.";
  if (customer.updates_enabled === 0) return "Updates by text and email are turned off for this customer.";
  return null;
}
