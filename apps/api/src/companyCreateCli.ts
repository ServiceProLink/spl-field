/**
 * Create a company + owner on a server where public signup is invite-only (live), e.g. the App Review sample company.
 *
 *   npm run company:create -w @serviceprolink/api -- --company "App Review Sample Co" --owner "App Reviewer" --email appreview@serviceprolink.io --timezone America/Chicago
 *
 * The owner password is read from the COMPANY_OWNER_PASSWORD env var (never a command-line argument, never printed).
 * Uses DATABASE_PATH like the API. Sends nothing (no texts, no emails).
 * Add --trade hvac (or plumbing, electrical, roofing, painting, landscaping, cleaning, air_duct_cleaning, general_service;
 * default concrete_coatings) for the starter checklist, estimate job types and report service types.
 * Add --free (or --plan partner) to start the company on free access; optional --note and --until (YYYY-MM-DD).
 */
import { isValidTimeZone, US_TIME_ZONES } from "@serviceprolink/shared";
import { migrate, openDatabase } from "./db";
import { MockGhlClient } from "./ghl/mock";
import { grantFreeAccess, signup } from "./services/platform";
import type { AppDeps, SessionUser } from "./services/types";

function arg(name: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? String(process.argv[at + 1] ?? "") : "";
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

// The company's time zone drives schedule times, reminder send times and every time label, so it must be given.
const timezone = arg("timezone").trim();
if (!timezone) {
  throw new Error(`Pass --timezone (the company's own time zone). US zones: ${US_TIME_ZONES.map((zone) => `${zone.id} = ${zone.label}`).join("; ")}.`);
}
if (!isValidTimeZone(timezone)) throw new Error(`Unknown time zone "${timezone}". Use an IANA name such as America/New_York.`);

const databasePath = process.env.DATABASE_PATH;
if (!databasePath) throw new Error("Set DATABASE_PATH.");
const password = process.env.COMPANY_OWNER_PASSWORD ?? "";
if (password.length < 10) throw new Error("Set COMPANY_OWNER_PASSWORD (10+ characters) in the environment.");
const db = openDatabase(databasePath);
migrate(db);
const deps = { db, ghl: new MockGhlClient(), now: () => new Date() } as unknown as AppDeps;
const created = signup(
  deps,
  { companyName: arg("company"), ownerName: arg("owner"), email: arg("email"), password, phone: arg("phone"), city: arg("city"), state: arg("state"), postalCode: arg("zip"), timezone, trade: arg("trade") || undefined, plan: "standard", acceptTerms: true },
  "cli",
  { admin: true },
);
const wantFree = hasFlag("free") || arg("plan") === "partner";
if (wantFree) {
  const admin = { id: created.userId, companyId: created.companyId } as SessionUser;
  grantFreeAccess(deps, admin, created.companyId, { note: arg("note") || "Created with free access", until: arg("until") || undefined });
}
console.log(JSON.stringify({ created: true, companyId: created.companyId, ownerUserId: created.userId, freeAccess: wantFree }));
