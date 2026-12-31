import assert from "node:assert/strict";
import test from "node:test";
import { createMediaUrlClient, mapTileTemplate } from "./mediaUrls";

function setup() {
  let now = 1000;
  let session: { base: string; token: string } | null = { base: "http://api.test", token: "session-a" };
  const calls: { paths: string[]; token: string }[] = [];
  let fail = false;
  const client = createMediaUrlClient({
    session: () => session,
    now: () => now,
    async request(paths, current) {
      calls.push({ paths, token: current.token });
      if (fail) throw new Error("offline");
      return { urls: paths.map((path) => ({ path, url: path + "?media_sig=sig" + calls.length, expiresAt: now + 600_000 })) };
    },
  });
  return {
    client, calls,
    advance: (ms: number) => { now += ms; },
    setSession: (next: typeof session) => { session = next; },
    fail: (value: boolean) => { fail = value; },
  };
}

test("media requests are batched, cached, and renewed before expiry", async () => {
  const s = setup();
  const paths = Array.from({ length: 101 }, (_, i) => "/photos/p" + i + "/content");
  const first = s.client.get(paths[0]!);
  const rest = paths.slice(1).map((p) => s.client.get(p));
  const duplicate = s.client.get(paths[0]!);
  const urls = await Promise.all([first, duplicate, ...rest]);
  assert.deepEqual(s.calls.map((c) => c.paths.length), [100, 1]);
  assert.equal(urls[0], urls[1]);
  assert.ok(urls.every((u) => u.includes("media_sig=") && !u.includes("session-a")));
  assert.equal(await s.client.get(paths[0]!), urls[0]);
  assert.equal(s.calls.length, 2);
  s.advance(8 * 60_000);
  assert.notEqual(await s.client.get(paths[0]!), urls[0]);
  assert.equal(s.calls.length, 3);
});

test("media cache is separate for each session and retries failed requests", async () => {
  const s = setup();
  const path = "/photos/p1/content";
  s.fail(true);
  await assert.rejects(s.client.get(path), /offline/);
  s.fail(false);
  await s.client.get(path);
  const a = s.client.get("/photos/a/content");
  s.setSession({ base: "http://api.test", token: "session-b" });
  const b = s.client.get("/photos/b/content");
  await assert.rejects(a, /session changed/);
  await b;
  await s.client.get(path);
  assert.equal(s.calls.at(-1)!.token, "session-b");
  s.setSession(null);
  await assert.rejects(s.client.get(path), /Sign in required/);
});

test("map tiles use only the signed map credential", async () => {
  const s = setup();
  const signed = await s.client.get("/maps/esri");
  assert.equal(mapTileTemplate("http://api.test", signed, "labels"), "http://api.test/maps/esri/labels/{z}/{y}/{x}?media_sig=sig1");
});
