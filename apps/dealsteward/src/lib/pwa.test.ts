import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { formatDuration, timeAgo, urlBase64ToUint8Array } from "./pwa";
import { GET as manifest } from "../app/manifest.webmanifest/route";

test("formatDuration shows seconds, minutes, hours, and days", () => {
  assert.equal(formatDuration(null), "—");
  assert.equal(formatDuration(42), "42 sec");
  assert.equal(formatDuration(60 * 7), "7 min");
  assert.equal(formatDuration(3600 * 2 + 60 * 5), "2 hr 5 min");
  assert.equal(formatDuration(3600 * 72), "3 days");
});

test("timeAgo is relative to now", () => {
  const now = Date.parse("2026-12-30T20:00:00Z");
  assert.equal(timeAgo("2026-12-30T19:48:00Z", now), "12 min ago");
});

test("VAPID public key converts from URL-safe base64", () => {
  const bytes = urlBase64ToUint8Array("AQID-_8");
  assert.deepEqual([...bytes], [1, 2, 3, 251, 255]);
});

test("manifest is hidden when DEALSTEWARD_PWA is off and complete when on", async () => {
  const prev = process.env.DEALSTEWARD_PWA;
  try {
    delete process.env.DEALSTEWARD_PWA;
    assert.equal(manifest().status, 404);
    process.env.DEALSTEWARD_PWA = "1";
    const res = manifest();
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /manifest\+json/);
    const m = (await res.json()) as { name: string; display: string; theme_color: string; start_url: string; icons: { sizes: string; purpose: string }[] };
    assert.equal(m.name, "DealSteward");
    assert.equal(m.display, "standalone");
    assert.equal(m.theme_color, "#0f6e62");
    assert.equal(m.start_url, "/m/leads");
    assert.ok(m.icons.some((i) => i.sizes === "512x512" && i.purpose === "maskable"));
  } finally {
    if (prev === undefined) delete process.env.DEALSTEWARD_PWA;
    else process.env.DEALSTEWARD_PWA = prev;
  }
});

test("service worker handles push, notification clicks, and an offline fallback without caching API calls", () => {
  const sw = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
  assert.match(sw, /addEventListener\("push"/);
  assert.match(sw, /showNotification/);
  assert.match(sw, /addEventListener\("notificationclick"/);
  assert.match(sw, /offline\.html/);
  assert.match(sw, /url\.origin !== self\.location\.origin\) return/);
  const offline = readFileSync(new URL("../../public/offline.html", import.meta.url), "utf8");
  assert.match(offline, /offline/i);
});
