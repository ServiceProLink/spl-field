import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { migrate, openDatabase, one } from "../src/db";
import { seedFortress } from "../src/seed";
import { backupDue, backupKey, decrypt, encrypt, lastBackupAt, memoryBlobStore, restoreOffsiteBackup, runOffsiteBackup } from "../src/services/offsiteBackup";

test("encrypt/decrypt round trip and wrong key fails", () => {
  const key = randomBytes(32);
  const data = Buffer.from("hello backups");
  const sealed = encrypt(data, key);
  assert.ok(!sealed.includes(data));
  assert.deepEqual(decrypt(sealed, key), data);
  assert.throws(() => decrypt(sealed, randomBytes(32)));
  assert.throws(() => backupKey(Buffer.alloc(8).toString("base64")));
  assert.equal(backupKey(""), null);
});

test("nightly backup uploads db + photos once, prunes to 30, restores with counts", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "spl-backup-"));
  const db = openDatabase(path.join(dir, "live.sqlite"));
  migrate(db);
  seedFortress(db);
  const uploads = path.join(dir, "uploads");
  mkdirSync(path.join(uploads, "job_1"), { recursive: true });
  writeFileSync(path.join(uploads, "job_1", "a.jpg"), Buffer.from("photo-a"));
  writeFileSync(path.join(uploads, "b.pdf"), Buffer.from("receipt-b"));
  const store = memoryBlobStore();
  const key = randomBytes(32);
  const localDir = path.join(dir, "backups");

  const first = await runOffsiteBackup({ db, uploadDir: uploads, localDir, store, key, now: new Date("2026-12-01T08:05:00Z") });
  assert.equal(first.ok, true);
  assert.equal(first.uploadsSent, 2);
  assert.ok(store.files.has("uploads/job_1/a.jpg.enc"));
  assert.ok(!store.files.get("uploads/job_1/a.jpg.enc")!.body.includes(Buffer.from("photo-a")), "photos are encrypted");
  assert.equal(lastBackupAt(localDir), "2026-12-01T08:05:00.000Z");

  // 40 more nights: photos not re-sent, only 30 db copies kept off-host, 7 on the volume.
  for (let day = 2; day <= 41; day += 1) {
    const now = new Date(Date.UTC(2026, 11, day, 8, 5));
    const result = await runOffsiteBackup({ db, uploadDir: uploads, localDir, store, key, now });
    assert.equal(result.uploadsSent, 0);
  }
  assert.equal((await store.list("db/")).length, 30);
  assert.equal(readdirSync(localDir).filter((f) => f.startsWith("nightly-")).length, 7);

  const companies = Number(one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM companies`)!.n);
  const restored = await restoreOffsiteBackup({ store, key, targetDir: path.join(dir, "restore") });
  assert.equal(restored.integrity, "ok");
  assert.equal(restored.counts.companies, companies);
  assert.equal(restored.photos, 2);
  assert.equal(readFileSync(path.join(dir, "restore", "uploads", "job_1", "a.jpg"), "utf8"), "photo-a");
  assert.match(restored.backup, /20270110-0805Z/);
  await assert.rejects(restoreOffsiteBackup({ store, key: randomBytes(32), targetDir: path.join(dir, "bad"), withUploads: false }));
});

test("backupDue: once per day after the hour", () => {
  assert.equal(backupDue(new Date("2026-12-01T07:59:00Z"), null, 8), false);
  assert.equal(backupDue(new Date("2026-12-01T08:00:00Z"), null, 8), true);
  assert.equal(backupDue(new Date("2026-12-01T09:00:00Z"), "2026-12-01T08:05:00Z", 8), false);
  assert.equal(backupDue(new Date("2026-12-02T08:01:00Z"), "2026-12-01T08:05:00Z", 8), true);
});
