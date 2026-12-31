import { helpReplyText, isCarrierSmsKeyword, isHelpKeyword, isStartKeyword, isStopKeyword, optOutConfirmText } from "@serviceprolink/shared";
import { one, run } from "../db";
import { logOptOut } from "./consentRecords";
import { recordCustomerSend } from "./office";
import type { AppDeps } from "./types";

export type SmsKeywordResult = {
  stop: boolean;
  start: boolean;
  help: boolean;
  confirmationSent: boolean;
};

/**
 * Handle STOP / HELP / START (and plain-English revocation) for one contractor.
 * Sends at most one non-marketing confirmation on opt-out, and a HELP reply that names the contractor.
 */
export async function handleInboundSmsKeywords(
  deps: AppDeps,
  companyId: string,
  input: { customerId?: string | null; phone?: string | null; body: string },
): Promise<SmsKeywordResult> {
  const body = input.body ?? "";
  const stop = isStopKeyword(body);
  const start = !stop && isStartKeyword(body);
  const help = !stop && !start && isHelpKeyword(body);
  const none = { stop: false, start: false, help: false, confirmationSent: false };
  if (!stop && !start && !help) return none;

  const now = deps.now().toISOString();
  const company = one<{ name: string; shop_phone: string | null }>(deps.db, `SELECT name, shop_phone FROM companies WHERE id = ?`, companyId);
  const companyName = company?.name ?? "this contractor";
  // Live GoHighLevel / Twilio already auto-replies to exact STOP, START, and HELP keywords.
  // Sending our own confirmation on those would double-text the customer. Mock mode still records the reply.
  const providerAlreadyReplied = deps.ghl.mode === "live" && isCarrierSmsKeyword(body);
  let customer = input.customerId
    ? one<{ id: string; phone: string | null; sms_opted_out: number }>(deps.db, `SELECT id, phone, sms_opted_out FROM customers WHERE id = ? AND company_id = ?`, input.customerId, companyId)
    : undefined;
  if (!customer && input.phone) {
    const last10 = input.phone.replace(/\D/g, "").slice(-10);
    if (last10.length === 10) {
      customer = one(
        deps.db,
        `SELECT id, phone, sms_opted_out FROM customers WHERE company_id = ? AND substr(replace(replace(replace(replace(replace(replace(COALESCE(phone, ''), '+', ''), '-', ''), ' ', ''), '(', ''), ')', ''), '.', ''), -10) = ? ORDER BY updated_at DESC LIMIT 1`,
        companyId,
        last10,
      );
    }
  }

  if (stop) {
    const already = customer?.sms_opted_out === 1;
    if (customer) run(deps.db, `UPDATE customers SET sms_opted_out = 1, sms_consent = 0, updated_at = ? WHERE id = ? AND company_id = ?`, now, customer.id, companyId);
    // Also opt out any duplicate customer records in this company sharing the same 10-digit phone number (TCPA safety).
    const stopPhoneDigits = (customer?.phone ?? input.phone ?? "").replace(/\D/g, "").slice(-10);
    if (stopPhoneDigits.length === 10) {
      run(
        deps.db,
        `UPDATE customers SET sms_opted_out = 1, sms_consent = 0, updated_at = ? WHERE company_id = ? AND substr(replace(replace(replace(replace(replace(replace(COALESCE(phone, ''), '+', ''), '-', ''), ' ', ''), '(', ''), ')', ''), '.', ''), -10) = ?`,
        now,
        companyId,
        stopPhoneDigits,
      );
    }
    let confirmationSent = false;
    if (!already && customer && !providerAlreadyReplied) {
      const sent = await recordCustomerSend(deps, {
        companyId,
        estimateId: null,
        customerId: customer.id,
        channel: "text",
        to: customer.phone ?? input.phone ?? null,
        subject: null,
        body: optOutConfirmText(companyName),
        html: null,
        attachmentName: null,
        actorId: null,
        complianceReply: true,
      });
      confirmationSent = sent.status === "sent" || sent.status === "draft" || sent.status === "blocked";
    }
    logOptOut(deps.db, companyId, { customerId: customer?.id ?? null, phone: customer?.phone ?? input.phone ?? null, channel: "sms", action: "opt_out", reason: providerAlreadyReplied ? "stop_keyword_provider_reply" : "stop_keyword", body, confirmationSent }, now);
    return { stop: true, start: false, help: false, confirmationSent };
  }

  if (start) {
    if (customer) run(deps.db, `UPDATE customers SET sms_opted_out = 0, sms_consent = 1, updates_enabled = 1, updated_at = ? WHERE id = ? AND company_id = ?`, now, customer.id, companyId);
    logOptOut(deps.db, companyId, { customerId: customer?.id ?? null, phone: customer?.phone ?? input.phone ?? null, channel: "sms", action: "opt_in", reason: "start_keyword", body }, now);
    const startPhoneDigits = (customer?.phone ?? input.phone ?? "").replace(/\D/g, "").slice(-10);
    if (startPhoneDigits.length === 10) {
      // STOP applies to every duplicate in this company; the customer's START undoes it for those duplicates too.
      run(deps.db, `UPDATE customers SET sms_opted_out = 0, sms_consent = 1, updated_at = ?
        WHERE company_id = ? AND sms_opted_out = 1 AND substr(replace(replace(replace(replace(replace(replace(COALESCE(phone, ''), '+', ''), '-', ''), ' ', ''), '(', ''), ')', ''), '.', ''), -10) = ?`, now, companyId, startPhoneDigits);
    }
    return { stop: false, start: true, help: false, confirmationSent: false };
  }

  const recentHelp = customer
    ? one<{ id: string }>(
        deps.db,
        `SELECT id FROM opt_out_log WHERE company_id = ? AND customer_id = ? AND action = 'help' AND created_at >= ? LIMIT 1`,
        companyId,
        customer.id,
        new Date(deps.now().getTime() - 120_000).toISOString(),
      )
    : undefined;
  if (customer && !recentHelp && !providerAlreadyReplied) {
    await recordCustomerSend(deps, {
      companyId,
      estimateId: null,
      customerId: customer.id,
      channel: "text",
      to: customer.phone ?? input.phone ?? null,
      subject: null,
      body: helpReplyText(companyName, company?.shop_phone),
      html: null,
      attachmentName: null,
      actorId: null,
      complianceReply: true,
    });
  }
  if (!recentHelp) {
    logOptOut(deps.db, companyId, { customerId: customer?.id ?? null, phone: customer?.phone ?? input.phone ?? null, channel: "sms", action: "help", reason: providerAlreadyReplied ? "help_keyword_provider_reply" : "help_keyword", body, confirmationSent: Boolean(customer) && !providerAlreadyReplied }, now);
  }
  return { stop: false, start: false, help: true, confirmationSent: Boolean(customer) && !recentHelp && !providerAlreadyReplied };
}
