"use client";

import { floridaCallConsentDisclosure, smsConsentDisclosure, emailConsentDisclosure } from "@serviceprolink/shared";

/** Unchecked SMS / call / email consent with the required disclosure text. */
export function ConsentFields({
  companyName,
  showEmail = true,
}: {
  companyName: string;
  showEmail?: boolean;
}) {
  return (
    <fieldset className="grid gap-2 rounded-lg border border-line bg-paper p-3 text-[12px]" data-testid="consent-fields">
      <legend className="px-1 text-[11px] font-semibold uppercase text-muted">Consent</legend>
      <label className="flex items-start gap-2">
        <input type="checkbox" name="smsConsent" value="true" className="mt-0.5" data-testid="sms-consent" />
        <span>{smsConsentDisclosure(companyName)}</span>
      </label>
      <label className="flex items-start gap-2">
        <input type="checkbox" name="callConsent" value="true" className="mt-0.5" data-testid="call-consent" />
        <span>{floridaCallConsentDisclosure(companyName)}</span>
      </label>
      {showEmail ? (
        <label className="flex items-start gap-2">
          <input type="checkbox" name="emailConsent" value="true" className="mt-0.5" data-testid="email-consent" />
          <span>{emailConsentDisclosure(companyName)}</span>
        </label>
      ) : null}
      <p className="text-[11px] text-muted">Leave a box unchecked if the customer did not agree. Nothing is pre-checked.</p>
    </fieldset>
  );
}

export function consentFromForm(form: FormData) {
  return {
    smsConsent: form.get("smsConsent") === "true",
    callConsent: form.get("callConsent") === "true",
    emailConsent: form.get("emailConsent") === "true",
  };
}
