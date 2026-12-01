/**
 * Off-host backup tools (run on the API machine with `fly ssh console`, or locally for a restore drill).
 *
 *   npm run backup:run -w @serviceprolink/api               # back up now (same as the nightly job)
 *   npm run backup:restore -w @serviceprolink/api -- --target /tmp/restore [--name 20261201-0800Z] [--no-uploads]
 *   npm run backup:list -w @serviceprolink/api               # list database copies off-host
 *
 * Needs the bucket settings (BUCKET_NAME, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_ENDPOINT_URL_S3; or BACKUP_* names)
 * and BACKUP_ENCRYPTION_KEY. Prints no secrets.
 * Restore writes a separate copy; it never overwrites the live database.
 */
import path from "node:path";
import { openDatabase } from "./db";
import { backupKey, restoreOffsiteBackup, runOffsiteBackup, s3BlobStore, s3ConfigFromEnv } from "./services/offsiteBackup";

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

const command = process.argv[2];
const bucket = s3ConfigFromEnv();
const key = backupKey();
if (!bucket || !key) throw new Error("Set the backup bucket settings and BACKUP_ENCRYPTION_KEY.");
const store = await s3BlobStore(bucket);

if (command === "run") {
  const databasePath = process.env.DATABASE_PATH;
  if (!databasePath) throw new Error("Set DATABASE_PATH.");
  const db = openDatabase(databasePath);
  const result = await runOffsiteBackup({ db, uploadDir: process.env.UPLOAD_DIR || path.join(path.dirname(databasePath), "uploads"), localDir: path.join(path.dirname(databasePath), "backups"), store, key, now: new Date() });
  console.log(JSON.stringify(result, null, 2));
} else if (command === "restore") {
  const target = arg("target");
  if (!target) throw new Error("Pass --target <folder> (a new folder; the live database is never touched).");
  const result = await restoreOffsiteBackup({ store, key, targetDir: target, name: arg("name"), withUploads: !process.argv.includes("--no-uploads") });
  console.log(JSON.stringify(result, null, 2));
} else if (command === "list") {
  const items = (await store.list("db/")).sort((a, b) => b.pathname.localeCompare(a.pathname));
  for (const item of items) console.log(`${item.pathname}\t${item.size} bytes\t${item.uploadedAt.toISOString()}`);
  console.log(`${items.length} database copies; ${(await store.list("uploads/")).length} photo/receipt files.`);
} else {
  throw new Error("Use: run | restore --target <dir> [--name <part of name>] [--no-uploads] | list");
}
