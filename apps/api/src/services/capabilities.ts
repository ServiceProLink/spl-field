import { globalOutboundOn } from "./ghlConnect";
import { existingStripeLinkAvailable, paymentMode } from "./payments";
import { signupOpen } from "./platform";
import { aiFeaturesAvailable } from "./ai/rep";
import { esriApiKey, esriImageryAllowed } from "./esriTiles";
import type { CapabilitySnapshot } from "./ai/helpGuide";

/**
 * What this server can actually do, read from the same switches the rest of the app uses.
 * Ask uses it so it only walks people through features that exist here, and says
 * "that's not turned on yet" for the rest.
 *
 *   payments        paymentMode(): PAYMENTS_PROVIDER + STRIPE_SECRET_KEY (live), demo mode, or off.
 *   existingStripe  STRIPE_CONNECT_CLIENT_ID is set (or demo).
 *   satellite       DEMO_MODE=1, SATELLITE_MEASURE=1, or an Esri token (ESRI_API_KEY / ARCGIS_TOKEN). Production without a token
 *                   hides keyless Esri. The web app shows "Measure from satellite" when /auth/me features.satellite is true (this) or
 *                   NEXT_PUBLIC_DEMO_MODE=1 (apps/web estimates/[id]/page.tsx). A test
 *                   fails if the web gate changes and this isn't updated. Tiles always go through /maps/esri.
 *   phase2          aiFeaturesAvailable(): expenses, time clock, timesheets, profit, reporting, accounting, AI rep.
 *   outbound        GHL_ALLOW_OUTBOUND=1 (texts and emails really leave). Off: sending records an Outbox preview.
 */
export function satelliteMeasureOn(): boolean {
  if (!esriImageryAllowed()) return false;
  if (process.env.DEMO_MODE === "1" || process.env.SATELLITE_MEASURE === "1" || Boolean(esriApiKey())) return true;
  // Local development (not tests, not production): keyless Esri is allowed so measuring can be tried without a token.
  return process.env.NODE_ENV !== "production" && process.env.NODE_ENV !== "test";
}

export type AskMode = "full" | "help" | "off";

/**
 * "full": the whole Ask (company data tools plus how-to). Only where the Phase 2 features are on (demo, tests).
 * "help": how-to guidance only, no company data. Switch on for a server with ASK_HELP=1.
 * "off": Ask is hidden.
 */
export function askMode(): AskMode {
  if (aiFeaturesAvailable()) return "full";
  return process.env.ASK_HELP === "1" ? "help" : "off";
}

export function serverCapabilities(): CapabilitySnapshot {
  return {
    payments: paymentMode(),
    existingStripe: existingStripeLinkAvailable(),
    satellite: satelliteMeasureOn(),
    phase2: aiFeaturesAvailable(),
    outbound: globalOutboundOn(),
    signupOpen: signupOpen(),
    demo: process.env.DEMO_MODE === "1",
  };
}
