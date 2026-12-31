import { phoneOptedOut } from "../smsOptOut";
import { isPublicDemoCompany } from "../publicDemoIds";
import { normalizePhone, displayPhone, canDispatch } from "@serviceprolink/shared";
import { one, run } from "../db";
import { ApiError } from "./errors";
import { ghlDelivery } from "./compliance";
import { ghlFor } from "./ghlConnect";
import type { AppDeps, SessionUser } from "./types";

/**
 * Optional text (SMS) copy of the office lead alerts (Dec 12 2026). OFF for every company until the office turns it on.
 *
 * Rules:
 *   - Per company: companies.lead_sms_alert_enabled (0/1) and companies.lead_sms_alert_phone (E.164). Both are read
 *     scoped by company id; one company's number is never used for another.
 *   - Goes out through that company's OWN GoHighLevel location (ghlFor) and only when direct sending is allowed
 *     (GHL_ALLOW_OUTBOUND=1 and the company's direct-send switch), the same gate as every other text.
 *   - The alert number becomes (or reuses) one GoHighLevel contact, found by phone. The contact id is remembered on the
 *     company row so later alerts don't look it up again. No customer record is touched.
 *   - Best effort. Never throws; a failure is logged and the webhook that triggered it carries on.
 */

const SMS_TIMEOUT_MS = 8000;

function requireOffice(user: SessionUser) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can manage lead text alerts.");
}

type AlertRow = { lead_sms_alert_enabled: number; lead_sms_alert_phone: string | null; lead_sms_alert_contact_id: string | null };

function alertRow(deps: AppDeps, companyId: string): AlertRow {
  const row = one<AlertRow>(deps.db, `SELECT lead_sms_alert_enabled, lead_sms_alert_phone, lead_sms_alert_contact_id FROM companies WHERE id = ?`, companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Company not found.");
  return row;
}

function presentAlerts(deps: AppDeps, companyId: string) {
  const row = alertRow(deps, companyId);
  const conn = one<{ location_id: string; sms_from_number: string }>(deps.db, `SELECT location_id, sms_from_number FROM ghl_connections WHERE company_id = ?`, companyId);
  const connected = deps.ghl.mode === "mock" || Boolean(conn?.location_id);
  const delivery = ghlDelivery(deps.db, companyId);
  return {
    enabled: row.lead_sms_alert_enabled === 1,
    phone: row.lead_sms_alert_phone ? displayPhone(row.lead_sms_alert_phone) : "",
    phoneE164: row.lead_sms_alert_phone ?? "",
    textingConnected: connected,
    textingLive: connected && delivery === "direct",
  };
}

export function getLeadSmsAlertSettings(deps: AppDeps, user: SessionUser) {
  requireOffice(user);
  return presentAlerts(deps, user.companyId);
}

export function updateLeadSmsAlertSettings(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  requireOffice(user);
  const current = alertRow(deps, user.companyId);
  let enabled = current.lead_sms_alert_enabled === 1;
  let phone = current.lead_sms_alert_phone;
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== "boolean") throw new ApiError(400, "BAD_SETTING", "Send enabled as true or false.");
    enabled = input.enabled;
  }
  if (input.phone !== undefined) {
    if (input.phone !== null && typeof input.phone !== "string") throw new ApiError(400, "BAD_PHONE", "Send the phone number as text.");
    const raw = (input.phone ?? "").trim();
    if (!raw) {
      phone = null;
    } else {
      const normalized = normalizePhone(raw);
      if (!normalized) throw new ApiError(400, "BAD_PHONE", "That doesn't look like a phone number. Use a full number like (850) 555-0100.");
      phone = normalized;
    }
  }
  if (enabled && !phone) throw new ApiError(400, "PHONE_REQUIRED", "Add the phone number that should get the text alerts before turning this on.");
  const phoneChanged = phone !== current.lead_sms_alert_phone;
  run(
    deps.db,
    `UPDATE companies SET lead_sms_alert_enabled = ?, lead_sms_alert_phone = ?, lead_sms_alert_contact_id = CASE WHEN ? THEN NULL ELSE lead_sms_alert_contact_id END WHERE id = ?`,
    enabled ? 1 : 0, phone, phoneChanged ? 1 : 0, user.companyId,
  );
  return presentAlerts(deps, user.companyId);
}

async function deliver(deps: AppDeps, companyId: string, message: string): Promise<boolean> {
  const row = alertRow(deps, companyId);
  if (row.lead_sms_alert_enabled !== 1 || !row.lead_sms_alert_phone) return false;
  if (ghlDelivery(deps.db, companyId) !== "direct") {
    console.log("lead text alert skipped: outbound texting is not live for this company");
    return false;
  }
  const conn = one<{ location_id: string; sms_from_number: string }>(deps.db, `SELECT location_id, sms_from_number FROM ghl_connections WHERE company_id = ?`, companyId);
  if (deps.ghl.mode !== "mock" && !conn?.location_id) {
    console.log("lead text alert skipped: GoHighLevel is not connected for this company");
    return false;
  }
  const client = ghlFor(deps, companyId);
  const locationId = conn?.location_id ?? "";
  let contactId = row.lead_sms_alert_contact_id;
  if (!contactId) {
    const found = await client.findOrCreateContact({
      locationId, firstName: "Office", lastName: "Lead alerts", email: null, phone: row.lead_sms_alert_phone,
      address1: null, city: null, state: null, postalCode: null,
    });
    contactId = found.contactId;
    run(deps.db, `UPDATE companies SET lead_sms_alert_contact_id = ? WHERE id = ? AND lead_sms_alert_phone = ?`, contactId, companyId, row.lead_sms_alert_phone);
  }
  if (phoneOptedOut(deps.db, companyId, row.lead_sms_alert_phone)) {
    console.log("lead text alert skipped: recipient opted out");
    return false;
  }
  await client.sendSms({ locationId, contactId, message, fromNumber: conn?.sms_from_number ?? "" });
  return true;
}

/** Sends the text copy of an office alert when this company turned it on. Never throws. Resolves true only if a text went out. */
export async function sendLeadSmsAlert(deps: AppDeps, companyId: string, message: string): Promise<boolean> {
  if (isPublicDemoCompany(companyId)) return false; // public demo (GB-118): never texts
  try {
    const row = one<{ lead_sms_alert_enabled: number; lead_sms_alert_phone: string | null }>(deps.db, `SELECT lead_sms_alert_enabled, lead_sms_alert_phone FROM companies WHERE id = ?`, companyId);
    if (!row || row.lead_sms_alert_enabled !== 1 || !row.lead_sms_alert_phone) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("text alert timed out")), SMS_TIMEOUT_MS); });
    try {
      return await Promise.race([deliver(deps, companyId, message.slice(0, 300)), timeout]);
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    console.error("lead text alert failed", error instanceof Error ? error.message : error);
    return false;
  }
}
