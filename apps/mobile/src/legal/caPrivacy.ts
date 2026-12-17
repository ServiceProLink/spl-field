import { CA_NOTICE_SECTIONS, CA_NOTICE_UPDATED } from "@serviceprolink/shared";

/**
 * California privacy notice (CCPA / CPRA) for the SPL Field app.
 *
 * Approved by Michael Dec 7, 2026. The [CONFIRM] items from the draft were resolved against what the code and infrastructure
 * actually do (see /workspace/legal/spl-ca-privacy-notice-final.md for the change list). Dec 16, 2026: text now comes from packages/shared/src/legal.ts (same as the web /privacy/california page) with the DSK / Paul Daley
 * review changes.
 */
export const CA_PRIVACY_APPROVED = true;

export const CA_PRIVACY_DRAFT_BANNER = "Draft for review. Not yet approved, so it is hidden in the App Store build.";

export const CA_PRIVACY_TITLE = "California privacy notice";
export const CA_PRIVACY_UPDATED = CA_NOTICE_UPDATED;

export const CA_PRIVACY_SECTIONS: { heading: string; body: string[] }[] = CA_NOTICE_SECTIONS;
