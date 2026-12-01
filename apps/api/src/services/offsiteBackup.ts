/**
 * Off-host backups (Dec 1, 2026). Nightly, the API machine:
 *   1. takes a consistent copy of the SQLite database (VACUUM INTO), checks it (integrity_check),
 *   2. gzips + encrypts it (AES-256-GCM, key in the BACKUP_ENCRYPTION_KEY secret) and uploads it to a private
 *      Tigris object-storage bucket (S3-compatible; not on the Fly machine or volume) as db/serviceprolink-YYYYMMDD-HHMM.sqlite.gz.enc,
 *   3. uploads every file under UPLOAD_DIR (photos, receipts) that isn't there yet, encrypted, under uploads/<path>.enc,
 *   4. keeps the newest BACKUP_KEEP_DAYS (30) database copies off-host and 7 on the volume; photos are kept.
 * Nothing here texts, emails or touches GoHighLevel. With no token/key set, backups are simply off.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import type { DB } from "../db";

const MAGIC = Buffer.from("SPLBK1");

export type BlobItem = { pathname: string; size: number; uploadedAt: Date };
/** The few blob-store calls backups need (Tigris/S3 in production, an in-memory map in tests). */
export interface BlobStore {
  put(pathname: string, body: Buffer): Promise<void>;
  get(pathname: string): Promise<Buffer | null>;
  list(prefix: string): Promise<BlobItem[]>;
  del(pathnames: string[]): Promise<void>;
}

export function backupKey(raw = process.env.BACKUP_ENCRYPTION_KEY): Buffer | null {
  if (!raw) return null;
  const key = Buffer.from(raw.trim(), "base64");
  if (key.length !== 32) throw new Error("BACKUP_ENCRYPTION_KEY must be 32 bytes, base64.");
  return key;
}

export function encrypt(data: Buffer, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

export function decrypt(data: Buffer, key: Buffer): Buffer {
  if (!data.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Not a ServiceProLink backup file.");
  const iv = data.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = data.subarray(MAGIC.length + 12, MAGIC.length + 28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data.subarray(MAGIC.length + 28)), decipher.final()]);
}

function stamp(now: Date): string {
  const iso = now.toISOString(); // UTC in the name so names sort and never collide across DST
  return `${iso.slice(0, 10).replace(/-/g, "")}-${iso.slice(11, 16).replace(":", "")}Z`;
}

/** Consistent copy of the live database + integrity check. Returns the file path. */
export function snapshotDatabase(db: DB, dir: string, now: Date, label = "nightly"): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${label}-${stamp(now)}.sqlite`);
  if (existsSync(file)) rmSync(file);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const check = new DatabaseSync(file, { readOnly: true });
  try {
    const result = (check.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
    if (result !== "ok") throw new Error(`Backup copy failed integrity_check: ${result}`);
  } finally {
    check.close();
  }
  return file;
}

function walk(root: string, rel = ""): string[] {
  const here = path.join(root, rel);
  if (!existsSync(here)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(here, { withFileTypes: true })) {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(root, child));
    else if (entry.isFile()) out.push(child);
  }
  return out.sort();
}

export type BackupResult = { ok: boolean; at: string; database: string | null; databaseBytes: number; uploadsSent: number; uploadsTotal: number; pruned: string[]; error?: string };

export async function runOffsiteBackup(input: { db: DB; uploadDir: string; localDir: string; store: BlobStore; key: Buffer; now: Date; keepDays?: number; keepLocal?: number }): Promise<BackupResult> {
  const keepDays = input.keepDays ?? Number(process.env.BACKUP_KEEP_DAYS || 30);
  const keepLocal = input.keepLocal ?? 7;
  const at = input.now.toISOString();
  const local = snapshotDatabase(input.db, input.localDir, input.now);
  const raw = readFileSync(local);
  const name = `db/serviceprolink-${stamp(input.now)}.sqlite.gz.enc`;
  await input.store.put(name, encrypt(gzipSync(raw), input.key));

  // Photos / receipts: upload what isn't off-host yet (files are write-once).
  const remote = new Set((await input.store.list("uploads/")).map((item) => item.pathname));
  const files = walk(input.uploadDir);
  let sent = 0;
  for (const rel of files) {
    const target = `uploads/${rel}.enc`;
    if (remote.has(target)) continue;
    await input.store.put(target, encrypt(readFileSync(path.join(input.uploadDir, rel)), input.key));
    sent += 1;
  }

  // Retention: newest keepDays database copies off-host, newest keepLocal nightly copies on the volume.
  const dbCopies = (await input.store.list("db/")).sort((a, b) => b.pathname.localeCompare(a.pathname));
  const pruned = dbCopies.slice(keepDays).map((item) => item.pathname);
  if (pruned.length) await input.store.del(pruned);
  const nightly = readdirSync(input.localDir).filter((file) => /^nightly-\d{8}-\d{4}Z\.sqlite$/.test(file)).sort().reverse();
  for (const old of nightly.slice(keepLocal)) rmSync(path.join(input.localDir, old));

  const result: BackupResult = { ok: true, at, database: name, databaseBytes: raw.length, uploadsSent: sent, uploadsTotal: files.length, pruned };
  writeFileSync(path.join(input.localDir, "offsite-status.json"), JSON.stringify(result, null, 2));
  return result;
}

/** Download + decrypt one database copy (latest when name is omitted) and photos into a folder; verify it opens. */
export async function restoreOffsiteBackup(input: { store: BlobStore; key: Buffer; targetDir: string; name?: string; withUploads?: boolean }) {
  const copies = (await input.store.list("db/")).sort((a, b) => b.pathname.localeCompare(a.pathname));
  const pick = input.name ? copies.find((item) => item.pathname === input.name || item.pathname.endsWith(input.name!)) : copies[0];
  if (!pick) throw new Error("No database backup found off-host.");
  const body = await input.store.get(pick.pathname);
  if (!body) throw new Error(`Backup ${pick.pathname} could not be downloaded.`);
  mkdirSync(input.targetDir, { recursive: true });
  const dbFile = path.join(input.targetDir, "serviceprolink.sqlite");
  writeFileSync(dbFile, gunzipSync(decrypt(body, input.key)), { mode: 0o600 });
  const check = new DatabaseSync(dbFile, { readOnly: true });
  let integrity = "";
  const counts: Record<string, number> = {};
  try {
    integrity = (check.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
    for (const table of ["companies", "users", "customers", "estimates", "jobs", "photos", "crews", "crew_members", "leads", "messages", "terms_versions", "price_book_items"]) {
      try {
        counts[table] = Number((check.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
      } catch {
        /* table not in this version */
      }
    }
  } finally {
    check.close();
  }
  let photos = 0;
  if (input.withUploads !== false) {
    for (const item of await input.store.list("uploads/")) {
      const data = await input.store.get(item.pathname);
      if (!data) throw new Error(`Photo ${item.pathname} could not be downloaded.`);
      const rel = item.pathname.replace(/^uploads\//, "").replace(/\.enc$/, "");
      const out = path.join(input.targetDir, "uploads", rel);
      mkdirSync(path.dirname(out), { recursive: true });
      writeFileSync(out, decrypt(data, input.key), { mode: 0o600 });
      photos += 1;
    }
  }
  return { backup: pick.pathname, uploadedAt: pick.uploadedAt.toISOString(), bytes: statSync(dbFile).size, integrity, counts, photos, dbFile };
}

export type S3Config = { bucket: string; endpoint: string; region: string; accessKeyId: string; secretAccessKey: string };

/** Off-host store settings from the environment (Tigris / any S3-compatible private bucket). Null = backups off. */
export function s3ConfigFromEnv(env = process.env): S3Config | null {
  const bucket = env.BACKUP_BUCKET?.trim() || env.BUCKET_NAME?.trim();
  const accessKeyId = env.BACKUP_ACCESS_KEY_ID?.trim() || env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.BACKUP_SECRET_ACCESS_KEY?.trim() || env.AWS_SECRET_ACCESS_KEY?.trim();
  if (!bucket || !accessKeyId || !secretAccessKey) return null;
  return { bucket, accessKeyId, secretAccessKey, endpoint: env.BACKUP_ENDPOINT?.trim() || env.AWS_ENDPOINT_URL_S3?.trim() || "https://fly.storage.tigris.dev", region: env.BACKUP_REGION?.trim() || env.AWS_REGION?.trim() || "auto" };
}

/** Private S3-compatible bucket (Tigris by default). */
export async function s3BlobStore(config: S3Config): Promise<BlobStore> {
  const s3 = await import("@aws-sdk/client-s3");
  const client = new s3.S3Client({ region: config.region, endpoint: config.endpoint, credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey }, forcePathStyle: false });
  const Bucket = config.bucket;
  return {
    async put(pathname, body) {
      await client.send(new s3.PutObjectCommand({ Bucket, Key: pathname, Body: body, ContentType: "application/octet-stream" }));
    },
    async get(pathname) {
      try {
        const result = await client.send(new s3.GetObjectCommand({ Bucket, Key: pathname }));
        return result.Body ? Buffer.from(await result.Body.transformToByteArray()) : null;
      } catch (error) {
        if ((error as { name?: string }).name === "NoSuchKey") return null;
        throw error;
      }
    },
    async list(prefix) {
      const items: BlobItem[] = [];
      let ContinuationToken: string | undefined;
      do {
        const page = await client.send(new s3.ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken }));
        for (const item of page.Contents ?? []) if (item.Key) items.push({ pathname: item.Key, size: Number(item.Size ?? 0), uploadedAt: item.LastModified ?? new Date(0) });
        ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (ContinuationToken);
      return items;
    },
    async del(pathnames) {
      for (const Key of pathnames) await client.send(new s3.DeleteObjectCommand({ Bucket, Key }));
    },
  };
}

/** In-memory store for tests and local drills. */
export function memoryBlobStore(): BlobStore & { files: Map<string, { body: Buffer; uploadedAt: Date }> } {
  const files = new Map<string, { body: Buffer; uploadedAt: Date }>();
  return {
    files,
    async put(pathname, body) { files.set(pathname, { body: Buffer.from(body), uploadedAt: new Date() }); },
    async get(pathname) { return files.get(pathname)?.body ?? null; },
    async list(prefix) { return [...files].filter(([name]) => name.startsWith(prefix)).map(([pathname, item]) => ({ pathname, size: item.body.length, uploadedAt: item.uploadedAt })); },
    async del(pathnames) { for (const name of pathnames) files.delete(name); },
  };
}

/** Is it time for tonight's backup? Once per UTC day, at/after BACKUP_HOUR_UTC (default 8 = 2 AM CT / 3 AM CDT). */
export function backupDue(now: Date, lastAt: string | null, hourUtc = Number(process.env.BACKUP_HOUR_UTC ?? 8)): boolean {
  if (now.getUTCHours() < hourUtc) return false;
  if (!lastAt) return true;
  return lastAt.slice(0, 10) !== now.toISOString().slice(0, 10);
}

export function lastBackupAt(localDir: string): string | null {
  try {
    const status = JSON.parse(readFileSync(path.join(localDir, "offsite-status.json"), "utf8")) as { ok?: boolean; at?: string };
    return status.ok && status.at ? status.at : null;
  } catch {
    return null;
  }
}
