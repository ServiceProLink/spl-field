import { warnIfAccountingTokenKeyMissing } from "./services/accounting";
import { ensurePublicDemoCompany, schedulePublicDemoReset } from "./publicDemo";
import { dealStewardDemoEnabled, ensureDealStewardDemo } from "./dealsteward/demo";
import { runTaskReminders } from "./services/work";
import { runDeliveryAlerts, runLateFees } from "./services/round2";
import { runPlanBilling } from "./services/plans";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { grantCoatingVisualizerAccess, many, migrate, one, openDatabase, run } from "./db";
import { createGhlClient, ghlMode } from "./ghl/factory";
import { IDS, fortressFromNumber, seedFortress } from "./seed";
import { ensureNotifications, seedOfficeLayer } from "./seedOffice";
import { applyDemoData, isDemoMode, lockDownDemoEnv } from "./demo";
import { seedDemoAi, seedDemoProfit } from "./demoAiProfit";
import { seedDemoTimeReports } from "./demoTimeReports";
import { seedDemoCompanies } from "./demoCompanies";
import { seedDemoThreads } from "./demoThreads";
import { seedDemoPhotoIssues } from "./demoPhotoIssues";
import { repairDemoJobLineInvoices } from "./demoJobLineRepair";
import { adoptEnvGhlConnection } from "./services/ghlConnect";
import { ensureSubscription, syncPlatformAdmins } from "./services/platform";
import { resolveCompanyGhl } from "./services/ghlResolve";
import { runScheduledMessaging } from "./services/reminders";
import { startConversationScheduler } from "./services/conversationScheduler";
import { runAllAppointmentReminders } from "./services/appointmentReminders";
import { initializeLeadWatches, runPushWatch } from "./services/push";
import { runLightningWatch } from "./services/lightning/engine";
import { backupDue, backupKey, lastBackupAt, runOffsiteBackup, s3BlobStore, s3ConfigFromEnv } from "./services/offsiteBackup";
import { assertBillingConfigSafe } from "./services/stripeBilling";
import { convertAllDueTrials } from "./services/trial";
import type { AppDeps } from "./services/types";
import { scheduleNightlyDemoReset } from "./demoNightlyReset";
import { runMorningBriefingJob } from "./dealsteward/aiFeatures";

lockDownDemoEnv();
assertBillingConfigSafe();
warnIfAccountingTokenKeyMissing();

const port = Number(process.env.PORT || process.env.API_PORT || 4310);
const databasePath = process.env.DATABASE_PATH || path.join(process.cwd(), "data", "serviceprolink.sqlite");
const uploadDir = process.env.UPLOAD_DIR || path.join(process.cwd(), "data", "uploads");
const authSecret = process.env.AUTH_SECRET || "dev-auth-secret-change-me";

if (process.env.NODE_ENV === "production" && (!process.env.AUTH_SECRET || process.env.AUTH_SECRET === "dev-auth-secret-change-me")) {
  throw new Error("Set AUTH_SECRET before running in production.");
}
if (process.env.NODE_ENV === "production" && !process.env.PILOT_SEED_PASSWORD?.trim()) {
  throw new Error("Set PILOT_SEED_PASSWORD before running in production.");
}
if (process.env.NODE_ENV === "production" && (!process.env.CORS_ORIGINS?.trim() || process.env.CORS_ORIGINS.trim() === "*")) {
  throw new Error("Set CORS_ORIGINS to the dispatcher origin before production. Wildcard CORS is refused.");
}
if (ghlMode() === "live" && (!process.env.GHL_PIT || !process.env.GHL_LOCATION_ID)) {
  throw new Error("GHL_MODE=live requires GHL_PIT and GHL_LOCATION_ID.");
}

mkdirSync(path.dirname(databasePath), { recursive: true });
mkdirSync(uploadDir, { recursive: true });

// Demo: the sample database now lives on the demo volume so a deploy no longer wipes what testers created
// (Dec 8, 2026: a deploy re-seeded the demo and Michael's just-won estimate vanished from the pipeline).
// The sample data is seeded once, on a fresh file; DEMO_RESEED=1 forces a re-seed.
const freshDatabase = !existsSync(databasePath) || process.env.DEMO_RESEED === "1";
const db = openDatabase(databasePath);
migrate(db);
if (!one(db, `SELECT id FROM companies LIMIT 1`)) seedFortress(db);
seedOfficeLayer(db);
grantCoatingVisualizerAccess(db);
// New notification rows (appointment reminders) reach every company, not only ones created after this release.
for (const company of many<{ id: string }>(db, `SELECT id FROM companies`)) ensureNotifications(db, company.id);
// Public no-signup demo company (GB-118): seeded once if missing (never touches any other company).
try {
  if (ensurePublicDemoCompany(db)) console.log("Public demo company seeded (co_public_demo).");
  grantCoatingVisualizerAccess(db);
} catch (error) {
  console.error("Public demo seed failed", error instanceof Error ? error.message : error);
}
try {
  if (dealStewardDemoEnabled() && ensureDealStewardDemo(db, new Date(), uploadDir)) console.log("DealSteward sample brokerage ready (co_ds_demo).");
} catch (error) {
  console.error("DealSteward demo seed failed", error instanceof Error ? error.message : error);
}
if (!isDemoMode() || freshDatabase) {
  applyDemoData(db);
  seedDemoCompanies(db);
}
// Fortress is SPL's own pilot company: internal Partner plan, never billed.
if (one(db, `SELECT id FROM companies WHERE id = ?`, IDS.company)) ensureSubscription(db, IDS.company, "partner", "active");
syncPlatformAdmins(db);
// Migration path: an env-based GHL connection (GHL_PIT + GHL_LOCATION_ID) is copied, encrypted, into the owning company's record.
const adopted = adoptEnvGhlConnection(db);
if (adopted.adopted) console.log(`GHL: env connection stored (encrypted) on company ${adopted.companyId}. The env vars can be removed after verifying.`);
const fromNumber = fortressFromNumber();
// Startup only fills a BLANK Fortress from-number. It used to overwrite the saved number with FORTRESS_FROM_NUMBER on
// every restart, which would undo the owner's choice in Settings > GoHighLevel connection (Dec 10, 2026: +18505499585,
// Fortress's A2P-verified GHL number).
run(
  db,
  `UPDATE ghl_connections SET sms_from_number = ? WHERE company_id = ? AND trim(COALESCE(sms_from_number, '')) = ''`,
  fromNumber,
  IDS.company,
);
const inProgressFromEnv = process.env.GHL_IN_PROGRESS_STAGE_ID?.trim();
if (inProgressFromEnv) {
  run(
    db,
    `UPDATE ghl_connections SET in_progress_stage_id = ? WHERE company_id = ? AND trim(in_progress_stage_id) = ''`,
    inProgressFromEnv,
    IDS.company,
  );
}

const corsOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter((origin) => origin && origin !== "*");

const deps: AppDeps = {
  db,
  ghl: createGhlClient(),
  now: () => new Date(),
  uploadDir,
  authSecret,
  publicApiUrl: process.env.PUBLIC_API_URL || `http://127.0.0.1:${port}`,
  publicWebUrl: process.env.PUBLIC_WEB_URL || corsOrigins[0] || "http://127.0.0.1:4311",
  corsOrigins,
};

try {
  const lookedUp = await resolveCompanyGhl(deps, IDS.company);
  console.log(`GHL lookup (${deps.ghl.mode}): ${lookedUp.notice}`);
} catch (error) {
  console.error("GHL lookup failed", error instanceof Error ? error.message : error);
}

// Demo message center: sample customer text threads (idempotent; never sent anywhere).
if (isDemoMode()) seedDemoThreads(db, new Date());
if (isDemoMode()) seedDemoPhotoIssues(db, new Date(), uploadDir);
if (isDemoMode()) repairDemoJobLineInvoices(db);

if (isDemoMode() && freshDatabase) {
  seedDemoProfit(db, new Date(), uploadDir);
  await seedDemoAi(deps).catch((error: unknown) => console.error("Demo AI seed failed", error instanceof Error ? error.message : error));
  seedDemoTimeReports(db, new Date());
}

const initializedLeadWatches = initializeLeadWatches(db, deps.now());
console.log(`New-lead watcher: initialized ${initializedLeadWatches} company cursors; existing cursors retained.`);

const app = createApp(deps);
const conversationScheduler = startConversationScheduler(deps);
const timer = isDemoMode() ? null : setInterval(() => {
  runScheduledMessaging(deps).then((result) => {
    console.log(`Scheduled alerts sweep: ${result.companies} companies ran, ${result.failedCompanies.length} failed.`);
  }).catch((error) => {
    console.error("Scheduled messaging failed", error instanceof Error ? error.message : error);
  });
}, 60_000);
timer?.unref?.();
// Demo: only the appointment reminders run on a timer (GoHighLevel is forced to mock, so nothing is texted).
const demoReminderTimer = isDemoMode() && deps.ghl.mode === "mock" ? setInterval(() => {
  runAllAppointmentReminders(deps).catch((error) => {
    console.error("Demo appointment reminders failed", error instanceof Error ? error.message : error);
  });
  // Demo: team alerts (assigned, moved, leads, clock, daily summary) are checked every minute too. Nothing goes to customers.
  for (const company of deps.db.prepare(`SELECT id FROM companies`).all() as { id: string }[]) {
    runPushWatch(deps, company.id).catch((error: unknown) => console.error("Demo team alerts failed", error instanceof Error ? error.message : error));
  }
}, 60_000) : null;
demoReminderTimer?.unref?.();

// HCP parity: task-due reminders (pushes to the team only) and service-plan billing. Plan auto-billing only moves
// pretend money in demo mode; with real Stripe it just marks the charge "due" for the office.
const parityTimer = setInterval(() => {
  for (const company of deps.db.prepare(`SELECT id FROM companies`).all() as { id: string }[]) {
    runTaskReminders(deps, company.id).catch((error: unknown) => console.error("Task reminders failed", error instanceof Error ? error.message : error));
    runDeliveryAlerts(deps, company.id).catch((error: unknown) => console.error("Delivery alerts failed", error instanceof Error ? error.message : error));
    try {
      runLateFees(deps, company.id);
    } catch (error) {
      console.error("Late fees failed", error instanceof Error ? error.message : error);
    }
    try {
      runPlanBilling(deps, company.id);
    } catch (error) {
      console.error("Plan billing failed", error instanceof Error ? error.message : error);
    }
  }
  runMorningBriefingJob(deps).catch((error: unknown) => console.error("DealSteward morning briefing failed", error instanceof Error ? error.message : error));
}, 5 * 60_000);
parityTimer.unref?.();

// Lightning & Storm Safety: refresh NOAA GLM + NWS and evaluate today's jobs about once a minute.
const lightningTimer = setInterval(() => {
  runLightningWatch(deps).catch((error: unknown) => console.error("Lightning watch failed", error instanceof Error ? error.message : error));
}, 60_000);
lightningTimer.unref?.();

// Mock billing only: day-31 first bill (or cancel) for trials that ended. Stripe-billed companies are handled by Stripe's webhook.
const trialTimer = setInterval(() => {
  try {
    convertAllDueTrials(deps);
  } catch (error) {
    console.error("Trial conversion failed", error instanceof Error ? error.message : error);
  }
}, 15 * 60_000);
trialTimer.unref?.();

// Nightly off-host backup (database + photos, encrypted) to a private Tigris (S3) bucket. Off without both secrets.
const backupStore = s3ConfigFromEnv();
const backupEncryption = backupKey();
if (!isDemoMode() && backupStore && backupEncryption) {
  const backupDir = path.join(path.dirname(databasePath), "backups");
  let backupRunning = false;
  let lastTry = 0;
  const backupTick = async () => {
    const now = new Date();
    if (backupRunning || !backupDue(now, lastBackupAt(backupDir)) || now.getTime() - lastTry < 55 * 60_000) return;
    backupRunning = true;
    lastTry = now.getTime();
    try {
      const result = await runOffsiteBackup({ db, uploadDir, localDir: backupDir, store: await s3BlobStore(backupStore), key: backupEncryption, now });
      console.log(`Off-host backup ok: ${result.database} (${result.databaseBytes} bytes), photos sent ${result.uploadsSent}/${result.uploadsTotal}, pruned ${result.pruned.length}`);
    } catch (error) {
      console.error("Off-host backup failed (retries in an hour)", error instanceof Error ? error.message : error);
    } finally {
      backupRunning = false;
    }
  };
  const backupTimer = setInterval(() => void backupTick(), 5 * 60_000);
  backupTimer.unref?.();
  console.log("Off-host backups: on (nightly, after 08:00 UTC)");
} else if (!isDemoMode()) {
  console.log("Off-host backups: off (bucket keys / BACKUP_ENCRYPTION_KEY not set)");
}

// Public demo: sample data goes back to the start every night at 3 AM Central (DEMO_MODE=1 + DEMO_NIGHTLY_RESET=1 only).
scheduleNightlyDemoReset(db, databasePath);
// Public no-signup demo company (GB-118): only co_public_demo's rows are put back, every night at 4:00 AM Central.
schedulePublicDemoReset(db);

serve({ fetch: app.fetch, port, hostname: "0.0.0.0" }, (info) => {
  console.log(`ServiceProLink API on http://127.0.0.1:${info.port}`);
  console.log(`GHL mode: ${deps.ghl.mode} (mock does not text or change GoHighLevel)`);
  if (isDemoMode()) console.log("DEMO_MODE=1: sample data only, /auth/demo enabled, scheduled messaging off (appointment reminders run against mock GoHighLevel only).");
});
