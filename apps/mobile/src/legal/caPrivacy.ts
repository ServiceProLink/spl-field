/**
 * California privacy notice (CCPA / CPRA) for the SPL Field app.
 *
 * DRAFT written Dec 7, 2026 from the existing App Privacy Policy. It has NOT been approved by Michael or reviewed by counsel.
 * Items marked [CONFIRM] are statements about SPL's business that someone has to verify before this goes live.
 * The Legal screen hides this notice in production builds until CA_PRIVACY_APPROVED is set to true.
 */
export const CA_PRIVACY_APPROVED = false;

export const CA_PRIVACY_DRAFT_BANNER = "Draft for review. Not yet approved, so it is hidden in the App Store build.";

export const CA_PRIVACY_TITLE = "California privacy notice";
export const CA_PRIVACY_UPDATED = "Draft, December 2026";

export const CA_PRIVACY_SECTIONS: { heading: string; body: string[] }[] = [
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
      "• Identifiers: name, email address, phone number and job-site address of staff and of the customers a company enters.",
      "• Customer records: estimates, invoices, notes and payment status.",
      "• Photos and drawn signatures attached to jobs and estimates.",
      "• Messages: texts and emails sent or received through a company's own business number or email.",
      "• Time and location: clock-in and clock-out times, and location at clock-in only when the company turns that on and the person allows it.",
      "• Device and log information needed to run and secure the app. [CONFIRM what logs and analytics are kept]",
    ],
  },
  {
    heading: "Where it comes from",
    body: ["From you, from the contractor you work for or hired, and from the contractor's own connected accounts such as GoHighLevel."],
  },
  {
    heading: "Why we use it",
    body: ["Only to run the company's jobs: scheduling, checklists, photos, estimates, invoices, payments, customer messages, security and support, and to meet legal duties."],
  },
  {
    heading: "Who we share it with",
    body: [
      "We share it with service providers that help run the app, such as hosting, payment, messaging and backup providers, and only for that purpose. Each company's data is kept separate from every other company's. [CONFIRM the provider list: Fly.io hosting, Stripe payments, GoHighLevel messaging, Tigris backups]",
      "We do not sell personal information, and we do not share it for cross-context behavioral advertising. [CONFIRM]",
    ],
  },
  {
    heading: "Sensitive information",
    body: ["Precise location is collected only at clock-in, only when the company turns it on and the person allows it, and it is not used to infer other characteristics about you."],
  },
  {
    heading: "How long we keep it",
    body: ["Until the company deletes it or closes its account. A closed company's data is permanently deleted 30 days after closing, except records the law requires us to keep."],
  },
  {
    heading: "Your California rights",
    body: [
      "You can ask to know what personal information we hold about you, to get a copy, to correct it, and to delete it. You can also ask us not to sell or share it (we don't) and to limit use of sensitive information. We will not treat you differently for using these rights.",
      "How to ask: in the app, go to More → Account → Delete my account to delete your own account and data. You can also email support@serviceprolink.io, or use the delete-account request page on our web app if you cannot sign in. We may need to confirm who you are first. An authorized agent can ask for you with your written permission.",
    ],
  },
  {
    heading: "Children",
    body: ["The app is for business use by adults. We do not knowingly collect information from children under 16. [CONFIRM]"],
  },
  {
    heading: "Changes and contact",
    body: ["We will post changes here with a new date. Questions: Service Pro Link LLC, support@serviceprolink.io."],
  },
];
