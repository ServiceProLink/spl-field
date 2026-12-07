/**
 * California privacy notice (CCPA / CPRA) for the SPL Field app.
 *
 * Approved by Michael Dec 7, 2026. The [CONFIRM] items from the draft were resolved against what the code and infrastructure
 * actually do (see /workspace/legal/spl-ca-privacy-notice-final.md for the change list). Not reviewed by counsel.
 */
export const CA_PRIVACY_APPROVED = true;

export const CA_PRIVACY_DRAFT_BANNER = "Draft for review. Not yet approved, so it is hidden in the App Store build.";

export const CA_PRIVACY_TITLE = "California privacy notice";
export const CA_PRIVACY_UPDATED = "Effective December 7, 2026";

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
      "• Time and location: clock-in and clock-out times. On the web time clock, location is stamped at clock-in and clock-out only if the person leaves \"Stamp my location\" on and allows location in their browser. The phone app does not collect location.",
      "• Approval records: when a customer approves or declines an estimate, the name typed, the drawn signature, the time, the IP address and the browser type, kept as proof of the agreement.",
      "• Server logs: our hosting provider keeps short-term server logs (errors and service events) to run and secure the app. The app does not use advertising, analytics or crash-tracking tools.",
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
      "We share it only with service providers that help run the app, and only for that purpose. Each company's data is kept separate from every other company's. They are:",
      "• Fly.io: hosting and server logs.",
      "• Tigris: encrypted off-site backups.",
      "• Stripe: card and bank payments.",
      "• GoHighLevel: texts and emails sent through the company's own account.",
      "• Address lookup: Google Places, OpenStreetMap (Nominatim and Photon) and the U.S. Census geocoder receive the address being typed or mapped.",
      "• An AI model provider, only when a company has AI features turned on: the question asked and the job or price-book details needed to answer it.",
      "• Tools a company chooses to connect, such as QuickBooks, Wave or Housecall Pro (for importing), under that company's own account.",
      "We do not sell personal information, and we do not share it for cross-context behavioral advertising.",
    ],
  },
  {
    heading: "Sensitive information",
    body: ["Precise location is collected only at web time-clock clock-in and clock-out, only when the person allows it, and it is not used to infer other characteristics about you."],
  },
  {
    heading: "How long we keep it",
    body: ["Until the company deletes it or closes its account. A closed company's data is permanently deleted 30 days after closing, except records the law requires us to keep."],
  },
  {
    heading: "Your California rights",
    body: [
      "You can ask to know what personal information we hold about you, to get a copy, to correct it, and to delete it. You can also ask us not to sell or share it (we don't) and to limit use of sensitive information. We will not treat you differently for using these rights.",
      "How to ask: in the app, go to More → Account → Delete my account to delete your own account and data. You can also email support@serviceprolink.io, call (844) 484-3800, or use the delete-account request page on our web app if you cannot sign in. We may need to confirm who you are first. An authorized agent can ask for you with your written permission.",
    ],
  },
  {
    heading: "Children",
    body: ["The app is for business use by adults. We do not knowingly collect information from children under 16."],
  },
  {
    heading: "Changes and contact",
    body: ["We will post changes here with a new date. Questions: Service Pro Link LLC, support@serviceprolink.io or (844) 484-3800."],
  },
];
