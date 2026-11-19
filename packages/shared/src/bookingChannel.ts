/**
 * Preference for a future Google AI Mode request channel.
 * Jobber can receive those requests only after a Google Business Profile and
 * Jobber's own booking connection are set up. ServiceProLink has neither, so
 * the provider stays unavailable no matter how the preference is saved.
 */
export const GOOGLE_AI_MODE_CHANNEL_ID = "google_ai_mode";

export const GOOGLE_AI_MODE_UNAVAILABLE_REASON =
  "ServiceProLink has no Google booking connection. Jobber's Google AI Mode needs a Google Business Profile and Jobber's own booking form. Saving a preference here does not connect Google, and activation cannot occur.";

export type GoogleAiModePreference = {
  id: typeof GOOGLE_AI_MODE_CHANNEL_ID;
  name: string;
  preferenceEnabled: boolean;
  providerStatus: "unavailable";
  connected: false;
  canActivate: false;
  activationBlockedReason: string;
};

export function googleAiModePreference(preferenceEnabled: boolean): GoogleAiModePreference {
  return {
    id: GOOGLE_AI_MODE_CHANNEL_ID,
    name: "Google AI Mode requests",
    preferenceEnabled,
    providerStatus: "unavailable",
    connected: false,
    canActivate: false,
    activationBlockedReason: GOOGLE_AI_MODE_UNAVAILABLE_REASON,
  };
}

const BLOCKED_ESTIMATE_SOURCES = new Set([
  "google",
  "google_ai_mode",
  "google-ai-mode",
  "gbp",
  "google_business_profile",
  "jobber",
]);

export function isBlockedEstimateSource(source: string | null | undefined): boolean {
  if (!source) return false;
  return BLOCKED_ESTIMATE_SOURCES.has(source.trim().toLowerCase());
}
