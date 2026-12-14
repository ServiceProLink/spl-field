import { dateKeyInZone, isValidTimeZone } from "@serviceprolink/shared";
import { one, type DB } from "../db";

/** Used when the brokerage and the user have not chosen a zone. */
export const DEFAULT_BROKERAGE_ZONE = "America/Chicago";

function usable(value: string | null | undefined): string | null {
  const zone = value?.trim();
  return zone && isValidTimeZone(zone) ? zone : null;
}

/**
 * The user's saved zone, then the brokerage zone, then Central.
 * Companies.timezone is NOT NULL in the schema; an empty or unknown value still falls through.
 */
export function brokerageZone(db: DB, companyId: string, userId?: string): string {
  if (userId && one(db, `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'dealsteward_user_prefs'`)) {
    const pref = one<{ timezone: string | null }>(db, `SELECT timezone FROM dealsteward_user_prefs WHERE user_id = ? AND company_id = ?`, userId, companyId);
    const userZone = usable(pref?.timezone);
    if (userZone) return userZone;
  }
  const company = one<{ timezone: string | null }>(db, `SELECT timezone FROM companies WHERE id = ?`, companyId);
  const companyZone = usable(company?.timezone);
  if (companyZone) return companyZone;
  const settings = one<{ sms_timezone: string | null }>(db, `SELECT sms_timezone FROM realtor_settings WHERE company_id = ?`, companyId);
  return usable(settings?.sms_timezone) || DEFAULT_BROKERAGE_ZONE;
}

export function todayKey(now: Date, timeZone: string): string {
  return dateKeyInZone(now, isValidTimeZone(timeZone) ? timeZone : DEFAULT_BROKERAGE_ZONE);
}
