/**
 * ServiceProLink legal text: ONE source for the App Privacy Policy, the App Terms (Version B, the single official copy),
 * the California notice and the account-deletion wording. The web app pages (/privacy, /terms, /privacy/california,
 * /delete-account, My account), the phone app (Legal, Account) and the serviceprolink.io paste blocks
 * (/app-privacy, /app-terms, /delete-account) are all built from this file so the copies can't drift apart.
 *
 * Dec 16, 2026 compliance batch: DSK Law intakes NFL-82B-KRM, NFL-WHD-8YM and Paul Daley's privacy review (NFL-VQA-3DT),
 * approved by Michael Dec 15, 2026.
 * Dec 25, 2026: Paul Daley's Dec 18 legal review (intake NFL-82B-KRM) — consent logging, expanded SMS opt-out and HELP,
 * Florida call consent and do-not-call, commercial email unsubscribe, and contractor consent-basis controls.
 */

export const LEGAL_CONTACT_EMAIL = "admin@serviceprolink.io";
export const LEGAL_CONTACT_PHONE = "(844) 484-3800";
export const LEGAL_COMPANY = "Service Pro Link LLC";

export const PRIVACY_VERSION = "2026-12-25";
export const PRIVACY_UPDATED = "Last updated December 25, 2026";
export const TERMS_VERSION = "2026-12-25";
export const TERMS_UPDATED = "Last updated December 25, 2026";
export const CA_NOTICE_UPDATED = "Effective December 25, 2026";

export type LegalSection = { heading: string; body: string[] };

/** The same under-13 line in every document (Paul Daley review). */
export const CHILDREN_LINE =
  "The SPL Field Management App is for business use by adults. It is not directed to children, and we do not knowingly collect personal information from children under 13. If you believe a child under 13 has given us personal information, email " +
  LEGAL_CONTACT_EMAIL +
  " and we will delete it.";

/** Location, as the code actually works (apps/mobile/src/gps.ts, apps/web/src/app/time/page.tsx). */
export const LOCATION_LINE =
  "Location, only if the company turns on GPS stamps and the person allows location: one location reading at the moment someone clocks in or out, taps On my way, or starts or finishes a job in the phone app, and at clock-in and clock-out on the web time clock when \"Stamp my location\" is on. The phone app collects location only at those taps. It never tracks location in the background or between those moments, and it works normally if location is turned off. These precise location stamps stay within that person's own company: they are visible to that company's owner and office staff, a person can see the stamps on their own time clock, and office staff can see a job's stamps on that job. They are never shared with other companies, never sold, and never used for advertising or tracking.";

/** Identical deletion wording for the public page, the app screens and the policy (Paul Daley review). */
export const DELETION_INTRO =
  "In the app: My account → Delete my account. Company owners can also close the whole company there. If you can't sign in, use the request form at serviceprolink.io/delete-account, or email " +
  LEGAL_CONTACT_EMAIL +
  ".";
export const DELETION_POINTS: string[] = [
  "Your own account: your sign-in, name, email and phone are deleted right away. Jobs, photos and notes you worked on stay with the company you work for and show \"Deleted user\".",
  "A whole company: after the owner closes the company, its records, including invoices, payments and jobs, are kept for 60 days so the contractor can export tax and accounting records. After those 60 days, every job, customer, photo, estimate, invoice and message is permanently deleted.",
  "Tax records: ServiceProLink keeps its own subscription billing records (what a company paid ServiceProLink) only as long as federal tax law requires, under 26 U.S.C. § 6001 and 26 C.F.R. § 1.6001-1 (generally 3 years, and up to 7 years in some cases), and then deletes them.",
  "Requests sent without signing in are confirmed by email and completed within 30 days.",
];

export const PROVIDERS: string[] = [
  "Fly.io: hosting and short-term server logs.",
  "Tigris: encrypted off-site backups.",
  "Stripe: card and bank payments.",
  "GoHighLevel (and its texting carrier): texts and emails sent through the company's own account.",
  "Expo, Apple and Google: delivering push notifications to the phone app.",
  "Address lookup: Google Places, OpenStreetMap (Nominatim and Photon) and the U.S. Census geocoder receive the address being typed or mapped.",
  "Esri: satellite map tiles for measuring, when a company uses Measure from satellite.",
  "An AI model provider (currently OpenAI), only when a company has AI features turned on: the question asked and the job or price-book details needed to answer it.",
  "Tools a company chooses to connect, such as QuickBooks, Wave or Housecall Pro (for importing), under that company's own account.",
];

export const SECURITY_LINE =
  "We protect personal information with reasonable administrative, technical and physical safeguards, including encrypted connections (HTTPS), hashed passwords, encryption of connection secrets and backups, separation of each company's data, role-based access inside each company, and access to production systems limited to the people who run the service. As Florida law requires (section 501.171, Florida Statutes), when personal information is no longer needed and no longer has to be kept, we dispose of it by deleting it, or otherwise making it unreadable, so it can't be read or rebuilt.";

export const BREACH_LINE =
  "If a breach of security exposes personal information, we will notify the affected company owners and, where we hold the information directly, the affected people, without unreasonable delay and no later than 30 days after we determine a breach occurred, as section 501.171, Florida Statutes, requires (and sooner where another state's law requires it). We notify the Florida Department of Legal Affairs when 500 or more Florida residents are affected. Our service providers that hold this information for us are required to tell us of a breach within 10 days of discovering it. For a company's customer data, we cooperate with the company so it can give any notices it owes.";

export const MATERIAL_CHANGE_LINE =
  "We post every change here with a new date. If we make a material change to how we use or share personal information we already hold, we will tell company owners by email and in the app at least 30 days before the change applies to that existing information, and we will ask for consent where the law requires it. Changes that only add protections can take effect when posted.";

export const PRIVACY_SECTIONS: LegalSection[] = [
  {
    heading: "Who this policy covers",
    body: [
      "This is the privacy policy for the SPL Field Management App: the phone app and the web app. It is not the privacy policy for the serviceprolink.io website and SMS program, which is at serviceprolink.io/privacy-policy.",
      "Service Pro Link LLC (\"ServiceProLink\") provides the software. The contractor company you work for, or hired, decides what customer and job information it enters and controls it. For that information the contractor is the controller (the \"business\") and ServiceProLink is its processor (service provider), handling it only on the company's instructions. If you are a contractor's customer, contact that contractor first.",
    ],
  },
  {
    heading: "What the apps collect",
    body: [
      "• Account details for staff: name, email, phone, role, and a hashed password.",
      "• Customer details a company enters, imports, or receives from its own GoHighLevel account or website forms: name, phone, email and job-site address.",
      "• Job photos, drawn signatures, notes, checklists, estimates, invoices and payment status.",
      "• Approval records: when a customer approves or declines an estimate, the time, IP address and browser type, kept as proof of the agreement.",
      "• Messages: texts and emails sent or received through the company's own business number or email.",
      "• Consent records: when a customer agrees (or declines) to texts, calls or emails, the phone, email, contractor company, channel, disclosure text and version, time, source, IP address, and later opt-out history.",
      "• Clock-in and clock-out times.",
      "• " + LOCATION_LINE,
      "• Contacts, only when someone taps Import from contacts: the one contact they pick. Nothing else in the phone's contacts is read.",
      "• A push notification token for the phone, if the person allows notifications. Face ID or fingerprint unlock happens on the phone; we never receive biometric data.",
      "• Server logs: our hosting provider keeps short-term logs (errors and service events) to run and secure the app. The app does not use advertising, analytics or crash-tracking tools.",
    ],
  },
  {
    heading: "How it is used",
    body: [
      "Only to run the company's jobs and the service: scheduling, checklists, photos, estimates, invoices, payments, customer messages, AI features the company turns on, security, support, and meeting legal duties. Each company's data is kept separate from every other company's. We do not sell personal information, share it for cross-context behavioral advertising, or use it for advertising.",
    ],
  },
  { heading: "Who we share it with", body: ["Only with service providers that help run the app, and only for that purpose:", ...PROVIDERS.map((line) => "• " + line), "We may also disclose information when the law requires it, or to protect the service and its users."] },
  { heading: "How long it is kept", body: ["Until the company deletes it or closes its account. Photo share links expire after 90 days. Encrypted database backups roll off after 30 days. Consent and opt-out records are kept for the life of the company account so the contractor can show what was agreed."] },
  {
    heading: "Texts, calls and emails",
    body: [
      "The contractor is the sender of texts, calls and emails to its customers. SPL Field logs consent, honors STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE, OPT OUT and plain-English revocation such as \"stop texting me\", and answers HELP with the contractor name plus " + LEGAL_CONTACT_EMAIL + " and " + LEGAL_CONTACT_PHONE + ".",
      "Florida sales calls need prior consent that names the caller, the calling technology, the authorized number, and that consent is not required to purchase. A do-not-call flag blocks outbound and AI calling.",
      "Commercial emails include a 30-day unsubscribe link. Inbound unsubscribe requests are recorded even when the sender is not yet a customer.",
    ],
  },
  { heading: "Deleting your data", body: [DELETION_INTRO, ...DELETION_POINTS.map((line) => "• " + line)] },
  { heading: "How we protect it", body: [SECURITY_LINE] },
  { heading: "If there is a data breach", body: [BREACH_LINE] },
  { heading: "Children", body: [CHILDREN_LINE] },
  { heading: "California residents", body: ["California residents have additional rights, described in our California privacy notice (in the app under More → Legal, and on the web app at /privacy/california)."] },
  { heading: "Changes to this policy", body: [MATERIAL_CHANGE_LINE] },
  { heading: "Contact", body: [LEGAL_COMPANY + " · privacy questions: " + LEGAL_CONTACT_EMAIL + " · " + LEGAL_CONTACT_PHONE + ". This inbox is monitored."] },
];

export const CA_NOTICE_SECTIONS: LegalSection[] = [
  {
    heading: "Who this applies to",
    body: [
      "This notice is for California residents. It supplements the App Privacy Policy for the SPL Field Management App (the phone app and the web app).",
      "Service Pro Link LLC runs the platform. Each contractor company that uses it decides what customer and job information it enters, and for that information the contractor is the business and Service Pro Link LLC acts as its service provider. If you are a contractor's customer, contact that contractor first.",
    ],
  },
  {
    heading: "What we collect",
    body: [
      "In the last 12 months the app has handled these kinds of personal information:",
      "• Identifiers: name, email address, phone number and job-site address of staff and of the customers a company enters, and phone push tokens.",
      "• Customer records: estimates, invoices, notes and payment status.",
      "• Photos and drawn signatures attached to jobs and estimates.",
      "• Messages: texts and emails sent or received through a company's own business number or email.",
      "• Consent and opt-out records: phone, email, channel, disclosure, time, source, IP address and suppression history.",
      "• Time and location: clock-in and clock-out times. " + LOCATION_LINE,
      "• Approval records: when a customer approves or declines an estimate, the time, the IP address and the browser type, kept as proof of the agreement.",
      "• Server logs: our hosting provider keeps short-term server logs (errors and service events) to run and secure the app. The app does not use advertising, analytics or crash-tracking tools.",
    ],
  },
  { heading: "Where it comes from", body: ["From you, from the contractor you work for or hired, and from the contractor's own connected accounts such as GoHighLevel."] },
  { heading: "Why we use it", body: ["Only to run the company's jobs: scheduling, checklists, photos, estimates, invoices, payments, customer messages, security and support, and to meet legal duties."] },
  { heading: "Who we share it with", body: ["We share it only with service providers that help run the app, and only for that purpose. Each company's data is kept separate from every other company's. They are:", ...PROVIDERS.map((line) => "• " + line), "We do not sell personal information, and we do not share it for cross-context behavioral advertising."] },
  { heading: "Sensitive information", body: ["Precise location is collected only at the moments listed above, only when the company turns on GPS stamps and the person allows it, and it is not used to infer other characteristics about you."] },
  { heading: "How long we keep it", body: ["Until the company deletes it or closes its account.", ...DELETION_POINTS.map((line) => "• " + line)] },
  {
    heading: "Your California rights",
    body: [
      "You can ask to know what personal information we hold about you, to get a copy, to correct it, and to delete it. You can also ask us not to sell or share it (we don't) and to limit use of sensitive information. We will not treat you differently for using these rights.",
      "How to ask: " + DELETION_INTRO + " You can also call " + LEGAL_CONTACT_PHONE + ". We may need to confirm who you are first. An authorized agent can ask for you with your written permission.",
    ],
  },
  { heading: "Security and breach notice", body: [SECURITY_LINE, BREACH_LINE] },
  { heading: "Children", body: [CHILDREN_LINE] },
  { heading: "Changes and contact", body: [MATERIAL_CHANGE_LINE, "Questions: " + LEGAL_COMPANY + ", " + LEGAL_CONTACT_EMAIL + " or " + LEGAL_CONTACT_PHONE + "."] },
];

/**
 * App Terms, Version B (the Field web app copy) is the single official App Terms (DSK NFL-WHD-8YM). Version A (the old
 * serviceprolink.io/app-terms page) is retired and replaced by this same text. Entries marked conspicuous render bold.
 * Grace period and trial facts match apps/api/src/services/platform.ts (GRACE_DAYS = 10) and trial.ts (30 days, card up front).
 */
export const TERMS_SECTIONS: (LegalSection & { conspicuous?: boolean })[] = [
  { heading: "1. Who these terms are between", body: ["These App Terms are a contract between Service Pro Link LLC (\"ServiceProLink\", \"we\") and the contractor company that signs up for the SPL Field Management App (\"you\", the \"Company\"). They cover the phone app and the web app. They are separate from the serviceprolink.io website terms and from a contractor's own terms for its customers, which appear on its estimates. You accept them by checking the \"I agree\" box when you sign up; we record the version you accepted and when."] },
  { heading: "2. Accounts", body: ["The person who signs up is the Company owner and is responsible for who they invite and what those people do in the app. Keep passwords private and tell us at once if you think an account was misused."] },
  { heading: "3. Free trial, billing and automatic renewal", conspicuous: true, body: ["New companies get a 30-day free trial. A card may be required to start it. The trial clock starts when texting is turned on for your account. UNLESS YOU CANCEL BEFORE THE TRIAL ENDS, YOUR PLAN STARTS THE DAY AFTER THE TRIAL ENDS AND RENEWS AUTOMATICALLY EVERY MONTH, AND THE CARD ON FILE IS CHARGED THE PLAN PRICE SHOWN BEFORE YOU SUBSCRIBED (CURRENTLY $80 A MONTH FOR UP TO 5 USERS PLUS $20 A MONTH FOR EACH EXTRA USER, PLUS ANY TAX) UNTIL YOU CANCEL.", "You can cancel at any time the same way you signed up, online: in the web app under Settings → Billing (Cancel during the trial, or Manage card and invoices after it), or by closing the company in My account. Canceling stops future charges; you keep access until the end of the period you paid for (or the end of the trial) and are not charged again. We will tell you before a price change applies to you.", "If a payment fails, you have a 10-day grace period to fix it. After that the account becomes read-only (you can still see and export your data) until the balance is paid."] },
  { heading: "4. Your data and our role", body: ["Your Company owns its customer and job data. For that data you are the controller and we are your processor: we use it only to provide the service and only on your instructions, keep each company's data separate, require our service providers to protect it, help you answer people's privacy requests, tell you without unreasonable delay if a breach affects your data and cooperate with you on any notices you owe, and delete it when you close your account as the App Privacy Policy describes. The App Privacy Policy is part of these terms.", "Location: if your Company turns on GPS stamps and the person allows location, the phone app records one precise location at clock in or out, On my way, and job start or finish, and the web time clock can record one at clock in and out. These location stamps stay within your Company. They are visible to your Company's owner and office staff, a person can see the stamps on their own time clock, and office staff can see a job's stamps on that job. They are never shared with other companies, never sold, and never used for advertising or tracking."] },
  { heading: "5. Connected services", body: ["You connect your own GoHighLevel, Stripe, accounting and other accounts and follow their terms. Your payments go to your own Stripe account."] },
  { heading: "6. You are the sender of your texts and emails", body: ["When you text, call or email your customers through the app, you are the sender and ServiceProLink is only the technology provider, not the seller of your services. You alone are responsible for your recipients and your content; for getting and keeping the consent the law requires (including prior express written consent for marketing texts and Florida telephonic sales calls) and keeping records of it; for business registration and A2P/10DLC registration of your number; for quiet hours; for identifying your business in messages; and for honoring STOP, HELP, unsubscribe and other opt-out requests on your own number promptly. You must not use purchased or rented lists or pre-checked consent boxes. SPL Field stores consent records (phone, email, channel, disclosure, time, source, IP and opt-out history), expands STOP/HELP handling, keeps a per-company suppression log, honors a do-not-call flag, and adds a 30-day unsubscribe link on commercial email. AI rep, auto-replies and automated pipeline texts stay off until you certify a consent basis or a verified consent record is on file. You agree to cooperate with any audit of your consent records, and we may suspend sending immediately if we see complaints, missing consent or attempts to get around these rules."] },
  { heading: "7. Card-fee pass-through", body: ["Adding a card or bank processing fee to an invoice is an optional setting that you choose to turn on. If you use it, you alone are responsible for disclosing it to your customers and for following every surcharge, convenience-fee and card-network rule and law that applies to you. ServiceProLink only provides the tool."] },
  { heading: "8. Acceptable use", body: ["No unlawful messages, spam, harassment, or attempts to reach another company's data or to break or overload the service."] },
  { heading: "9. Changes to these terms", body: ["We will tell Company owners by email and in the app before a change to these terms takes effect, and we may ask you to accept the new version to keep using the app. Changes do not apply to a dispute that arose before the change."] },
  { heading: "10. No warranty", conspicuous: true, body: ["THE SERVICE IS PROVIDED \"AS IS\" AND \"AS AVAILABLE\". TO THE EXTENT THE LAW ALLOWS, WE DISCLAIM ALL IMPLIED WARRANTIES, INCLUDING MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NON-INFRINGEMENT."] },
  { heading: "11. Limitation of liability", conspicuous: true, body: ["TO THE EXTENT THE LAW ALLOWS: (A) NEITHER PARTY IS LIABLE FOR INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL OR PUNITIVE DAMAGES, OR LOST PROFITS, REVENUE OR DATA; AND (B) OUR TOTAL LIABILITY FOR ALL CLAIMS RELATING TO THE SERVICE IS LIMITED TO THE FEES YOU PAID US IN THE 3 MONTHS BEFORE THE EVENT THAT GAVE RISE TO THE CLAIM. THESE LIMITS DO NOT APPLY TO AMOUNTS THAT CANNOT BE LIMITED BY LAW, OR TO YOUR INDEMNITY AND PAYMENT OBLIGATIONS BELOW."] },
  { heading: "12. Your indemnity", body: ["You will defend, indemnify and hold harmless ServiceProLink and its owners and staff against claims, losses, fines and costs (including reasonable attorneys' fees) arising from your texts and emails, your consent records, your card-fee settings, your data, your services to your customers, or your breach of these terms or the law. This indemnity covers claims brought by third parties (such as your customers or a regulator) and also first-party claims between you and us for losses caused by those things."] },
  { heading: "13. Closing your account", body: ["You can close your Company at any time from My account. After you close it, your company records, including invoices, payments and jobs, are kept for 60 days so you can export your tax and accounting records, and then permanently deleted, as the App Privacy Policy describes. We may suspend or close an account that breaks these terms or does not pay."] },
  { heading: "14. Florida law and venue", body: ["These terms are governed by the laws of the State of Florida, without regard to conflict-of-law rules. Any lawsuit about them or the service must be brought in the state or federal courts located in Escambia County, Florida, and both parties agree to those courts' jurisdiction."] },
  { heading: "15. Contact", body: ["Service Pro Link LLC · " + LEGAL_CONTACT_EMAIL + " · " + LEGAL_CONTACT_PHONE + "."] },
];

