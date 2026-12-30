/**
 * Consent, opt-out and disclosure text for SPL Field (DSK Law intake NFL-82B-KRM, Dec 18, 2026).
 * One source for the API, web app, phone app and website-form field names.
 */

import { LEGAL_CONTACT_EMAIL, LEGAL_CONTACT_PHONE } from "./legal";

export const CONSENT_DISCLOSURE_VERSION = "2026-12-25";

export const CONSENT_CHANNELS = ["sms", "call", "email"] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];

/** Unchecked SMS consent. Company name is the contractor who will send the texts. */
export function smsConsentDisclosure(companyName: string): string {
  const name = companyName.trim() || "this contractor";
  return (
    `I agree to receive text messages from ${name} about my estimate, appointment and job. ` +
    "Message frequency varies. Msg and data rates may apply. Reply STOP to opt out or HELP for help. " +
    "Consent is not a condition of purchase."
  );
}

/**
 * Florida telephonic sales call consent (named caller, calling technology, authorized number,
 * no-purchase-required). Shown wherever a phone number is collected.
 */
export function floridaCallConsentDisclosure(companyName: string, authorizedNumberHint = "the phone number entered on this form"): string {
  const name = companyName.trim() || "this contractor";
  return (
    `By checking this box, I agree that ${name} may call me at ${authorizedNumberHint}, including with an automatic telephone dialing system, ` +
    "an artificial or prerecorded voice, or AI-assisted calling technology, about my project. " +
    "Consent is not required to buy any goods or services. I can ask not to be called at any time."
  );
}

export function emailConsentDisclosure(companyName: string): string {
  const name = companyName.trim() || "this contractor";
  return `I agree to receive emails from ${name} about my project. I can unsubscribe at any time.`;
}

export function helpReplyText(companyName: string, companyPhone?: string | null): string {
  const name = companyName.trim() || "this contractor";
  const phone = (companyPhone ?? "").trim() || LEGAL_CONTACT_PHONE;
  return `${name}: For help with these messages, call ${phone} or email ${LEGAL_CONTACT_EMAIL}. Reply STOP to opt out.`;
}

/** First text to a customer number. Company name is the contractor, never hardcoded. */
export function firstSmsNotice(companyName: string): string {
  const name = companyName.trim() || "this contractor";
  return `${name}: Reply STOP to opt out, HELP for help. Msg & data rates may apply.`;
}

/** Customer-facing estimate terms. No checkbox: this is a notice, not a consent capture. */
export function estimateContactNotice(companyName: string): string {
  const name = companyName.trim() || "This contractor";
  return `${name} will contact you by text, email, and phone about your estimate and project. You can reply STOP to stop texts. Msg & data rates may apply.`;
}

export const SEND_UPDATES_LABEL = "Send updates by text and email";

const CARRIER_SMS_KEYWORDS = new Set([
  "STOP",
  "STOPALL",
  "STOP ALL",
  "UNSUBSCRIBE",
  "CANCEL",
  "END",
  "QUIT",
  "REVOKE",
  "OPTOUT",
  "OPT OUT",
  "OPT-OUT",
  "START",
  "UNSTOP",
  "YES",
  "HELP",
  "INFO",
]);

/**
 * Exact keywords the carrier / GoHighLevel already auto-replies to.
 * Plain-English requests such as "please stop texting me" are not in this set.
 */
export function isCarrierSmsKeyword(body: string): boolean {
  const token = body.trim().toUpperCase().replace(/[.!?,]+$/g, "").replace(/\s+/g, " ");
  return CARRIER_SMS_KEYWORDS.has(token);
}

export function optOutConfirmText(companyName: string): string {
  const name = companyName.trim() || "this contractor";
  return `${name}: You are unsubscribed and will not receive further texts from this number. Reply START to resubscribe.`;
}

/** Truthy consent flags from HTML forms, JSON and GoHighLevel custom fields. */
export function consentFlag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value !== "string") return false;
  const token = value.trim().toLowerCase();
  return token === "true" || token === "yes" || token === "on" || token === "1" || token === "checked";
}

export const WEB_FORM_CONSENT_FIELDS = [
  "sms_consent",
  "smsConsent",
  "call_consent",
  "callConsent",
  "email_consent",
  "emailConsent",
  "sendUpdates",
  "send_updates",
  "consent_disclosure",
  "consentDisclosure",
  "consent_version",
  "consentVersion",
] as const;
