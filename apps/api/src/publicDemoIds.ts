import type { GhlClient } from "./ghl/types";

/**
 * Public no-signup demo company (GB-118, Dec 12 2026). Constants only, so any service can check "is this the public
 * demo?" without import cycles. The seed, reset, route locks and scheduler live in ./publicDemo.ts.
 *
 * The public demo is ONE made-up company inside the normal install ("Bayshore Concrete Coatings (Demo)",
 * co_public_demo). Anyone can enter it from /demo without an account. It never sends a text, email, push or webhook,
 * never calls GoHighLevel, Stripe, QuickBooks/Wave or other paid APIs, and its data goes back to the start every night.
 */
export const PUBLIC_DEMO_COMPANY_ID = "co_public_demo";
export const PUBLIC_DEMO_OWNER_ID = "usr_pd_owner";
export const PUBLIC_DEMO_COMPANY_NAME = "Bayshore Concrete Coatings (Demo)";
export const PUBLIC_DEMO_SIGNUP_URL = "https://joinserviceprolink.com";

/**
 * fetch for public demo requests: paid Google Maps Platform calls (Places, Street View, Static Maps) are refused, so
 * anonymous demo traffic only uses the free keyless lookups (Census, Photon, the offline town table).
 */
export const publicDemoFetch: typeof fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
  if (/^https?:\/\/[^/]*googleapis\.com\//i.test(url)) return Promise.reject(new Error("Paid map lookups are off in the public demo."));
  return fetch(input, init);
};

export function isPublicDemoCompany(companyId: string | null | undefined): boolean {
  return companyId === PUBLIC_DEMO_COMPANY_ID;
}

/** On unless PUBLIC_DEMO=0. Off on the separate internal demo server (DEMO_MODE=1), which has its own demo entry. */
export function publicDemoEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PUBLIC_DEMO !== "0" && env.DEMO_MODE !== "1";
}

/** Ask / AI helper requests per day for the WHOLE public demo (every visitor shares it). Default 30. */
export function publicDemoAiDailyCap(): number {
  const n = Number(process.env.PUBLIC_DEMO_AI_DAILY_CAP);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 30;
}

export const PUBLIC_DEMO_AI_CAP_MESSAGE = (cap: number) =>
  `The public demo has used today's ${cap} AI helper requests (every visitor shares them). They come back tomorrow, and everything else in the demo still works. Want unlimited AI for your own company? Tap "Get this for your company".`;

/** What the web and phone app need to show the demo bar. */
export function publicDemoInfo() {
  return {
    companyName: PUBLIC_DEMO_COMPANY_NAME,
    resetsNightly: true,
    resetTime: "4:00 AM Central",
    textingAndEmailOff: true,
    signupUrl: PUBLIC_DEMO_SIGNUP_URL,
    aiDailyCap: publicDemoAiDailyCap(),
  };
}

export const PUBLIC_DEMO_SEND_NOTE = "Public demo: nothing was sent. Texts, emails and payments are turned off here; in your own account this goes to the customer.";

/* ------------------------------------------------------------------ guardrails */

/**
 * Requests a public demo session may not make (account, billing, integrations, invites, imports, payments, devices).
 * Returns the friendly message, or null when the request is fine.
 */
export function publicDemoBlockedReason(method: string, path: string): string | null {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return null;
  const rules: [RegExp, string][] = [
    [/^\/auth\/(password|switch)/, "The demo account's password and sign-in can't be changed."],
    [/^\/account(\/|$)/, "Account settings are locked in the public demo."],
    [/^\/company\/close/, "The demo company can't be closed."],
    [/^\/billing(\/|$)/, "Billing is turned off in the public demo."],
    [/^\/platform(\/|$)/, "Not available in the public demo."],
    [/^\/(team\/invite|users(\/|$)|invites?(\/|$))/, "Inviting people is turned off in the public demo. In your own account you can invite your whole team."],
    [/^\/settings\/trade/, "The demo company's trade and job types are locked. In your own account you pick your trade and edit your job types here."],
    [/^\/settings\/company/, "The demo company's profile is locked. In your own account you set your name, logo and contact info here."],
    [/^\/settings\/(ghl|payments\/(connect|refresh)|web-form|inbound-email|lead-alerts|reminders\/run)/, "Integrations are turned off in the public demo, so nothing can text, email or connect to outside accounts."],
    [/^\/integrations\//, "Integrations are turned off in the public demo."],
    [/^\/settings\/webhooks/, "Outbound webhooks (Zapier / Make) are turned off in the public demo. In your own account you connect them here."],
    [/^\/accounting\//, "QuickBooks and Wave connections are turned off in the public demo."],
    [/^\/(import|price-book\/import)/, "Importing data is turned off in the public demo."],
    [/^\/(cards|customers\/[^/]+\/cards|invoices\/[^/]+\/field-charge|payments\/[^/]+\/refund|payments\/terminal|plan-charges\/)/, "Card payments are turned off in the public demo. Nothing is ever charged here."],
    [/^\/customers\/[^/]+\/plans/, "Service plans with automatic billing are turned off in the public demo."],
    [/^\/push\//, "Push alerts are turned off in the public demo."],
    [/^\/me\/calendar-link/, "Calendar feeds are turned off in the public demo."],
    [/^\/marketing\/campaigns\/[^/]+\/(send|submit-for-approval)/, "Marketing sends are turned off in the public demo."],
  ];
  for (const [pattern, message] of rules) if (pattern.test(path)) return message;
  return null;
}

/** Public webhooks/feeds addressed to the demo company are refused (nothing outside can push data into it). */
export function publicDemoInboundPath(path: string): boolean {
  return /^\/(webhooks\/[^/]+|intake\/email)\/co_public_demo(\/|$)/.test(path);
}

/**
 * GoHighLevel stand-in for the public demo: every call succeeds with a made-up id and nothing leaves the server.
 * Nothing is stored either, so a busy demo can't grow memory.
 */
export function publicDemoGhlClient(): GhlClient {
  let n = 0;
  const fake = (prefix: string) => "demo_" + prefix + "_" + Date.now().toString(36) + "_" + (n += 1);
  const client: GhlClient = {
    mode: "mock",
    updateOpportunity: async () => ({ missingFieldIds: [] }),
    updateContact: async () => ({ missingFieldIds: [] }),
    addNote: async () => undefined,
    addTags: async () => undefined,
    sendSms: async () => ({ messageId: fake("sms"), conversationId: fake("conv") }),
    sendEmail: async () => ({ messageId: fake("email"), conversationId: fake("conv") }),
    updateAppointment: async () => undefined,
    getContact: async () => null,
    findOrCreateContact: async () => ({ contactId: fake("contact"), created: false }),
    getPipelines: async () => [],
    getCustomFields: async () => [],
  };
  return client;
}

