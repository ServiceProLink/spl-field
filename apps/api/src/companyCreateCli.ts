/**
 * Create a company + owner on a server where public signup is invite-only (live), e.g. the App Review sample company.
 *
 *   npm run company:create -w @serviceprolink/api -- --company "App Review Sample Co" --owner "App Reviewer" --email appreview@serviceprolink.io
 *
 * The owner password is read from the COMPANY_OWNER_PASSWORD env var (never a command-line argument, never printed).
 * Uses DATABASE_PATH like the API. Sends nothing (no texts, no emails).
 */
import { migrate, openDatabase } from "./db";
import { MockGhlClient } from "./ghl/mock";
import { signup } from "./services/platform";
import type { AppDeps } from "./services/types";

function arg(name: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? String(process.argv[at + 1] ?? "") : "";
}

const databasePath = process.env.DATABASE_PATH;
if (!databasePath) throw new Error("Set DATABASE_PATH.");
const password = process.env.COMPANY_OWNER_PASSWORD ?? "";
if (password.length < 10) throw new Error("Set COMPANY_OWNER_PASSWORD (10+ characters) in the environment.");
const db = openDatabase(databasePath);
migrate(db);
const deps = { db, ghl: new MockGhlClient(), now: () => new Date() } as unknown as AppDeps;
const created = signup(
  deps,
  { companyName: arg("company"), ownerName: arg("owner"), email: arg("email"), password, phone: arg("phone"), city: arg("city"), state: arg("state"), postalCode: arg("zip"), timezone: arg("timezone") || "America/Chicago", plan: arg("plan") || "standard", acceptTerms: true },
  "cli",
  { admin: true },
);
console.log(JSON.stringify({ created: true, companyId: created.companyId, ownerUserId: created.userId }));
