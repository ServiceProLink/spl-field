import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openDatabase } from "../src/db";
import { msUntilNextDemoReset, nightlyResetEnabled, retireDemoDatabase } from "../src/demoNightlyReset";

test("demo nightly reset: next 3 AM Central, across midnight and DST", () => {
  // Dec 10 2026 3:15 PM CST (21:15 UTC) -> Dec 11 3:00 AM CST (09:00 UTC)
  assert.equal(msUntilNextDemoReset(new Date("2026-12-10T21:15:00Z")), new Date("2026-12-11T09:00:00Z").getTime() - new Date("2026-12-10T21:15:00Z").getTime());
  // 1:00 AM CST -> 3:00 AM the same day (2 h)
  assert.equal(msUntilNextDemoReset(new Date("2026-12-11T07:00:00Z")), 2 * 3_600_000);
  // exactly 3:00 AM -> next day
  assert.equal(msUntilNextDemoReset(new Date("2026-12-11T09:00:00Z")), 24 * 3_600_000);
  // DST start Mar 8 2026: 3 AM CDT = 08:00 UTC
  assert.equal(new Date(new Date("2026-03-08T05:00:00Z").getTime() + msUntilNextDemoReset(new Date("2026-03-08T05:00:00Z"))).toISOString(), "2026-03-08T08:00:00.000Z");
});

test("demo nightly reset: only with DEMO_MODE=1 and DEMO_NIGHTLY_RESET=1", () => {
  assert.equal(nightlyResetEnabled({ DEMO_MODE: "1", DEMO_NIGHTLY_RESET: "1" }), true);
  assert.equal(nightlyResetEnabled({ DEMO_NIGHTLY_RESET: "1" }), false);
  assert.equal(nightlyResetEnabled({ DEMO_MODE: "1" }), false);
});

test("demo nightly reset: database moved aside (one .prev kept) so the next start seeds fresh", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "spl-demo-reset-"));
  const file = path.join(dir, "demo.sqlite");
  writeFileSync(`${file}.prev`, "old");
  const db = openDatabase(file);
  db.exec("CREATE TABLE t (x)");
  retireDemoDatabase(db, file);
  assert.equal(existsSync(file), false);
  assert.equal(existsSync(`${file}.prev`), true);
  assert.equal(existsSync(`${file}-wal`), false);
  const reopened = openDatabase(`${file}.prev`);
  assert.ok(reopened.prepare("SELECT name FROM sqlite_master WHERE name = 't'").get());
  reopened.close();
});
