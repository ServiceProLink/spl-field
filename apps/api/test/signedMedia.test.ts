import assert from "node:assert/strict";
import test from "node:test";
import { readMediaUrl, signMediaUrl, type MediaPayload } from "../src/mediaUrls";
import { run } from "../src/db";
import { IDS } from "../src/seed";
import { auth, createAssignedJob, createContext } from "./helpers";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
type Ctx = ReturnType<typeof createContext>;

async function setup() {
  const ctx = createContext();
  const { jobId, dawnToken: token } = await createAssignedJob(ctx);
  const photos: string[] = [];
  for (let i = 0; i < 2; i++) {
    const res = await ctx.app.request("/jobs/" + jobId + "/photos", {
      method: "POST", headers: auth(token),
      body: JSON.stringify({ contentType: "image/png", dataBase64: PNG, category: "before" }),
    });
    assert.equal(res.status, 201, await res.clone().text());
    photos.push("/photos/" + ((await res.json()) as { photo: { id: string } }).photo.id + "/content");
  }
  return { ctx, jobId, token, photos };
}

function request(ctx: Ctx, token: string | null, paths: unknown) {
  return ctx.app.request("/media/signed-urls", {
    method: "POST",
    headers: token ? auth(token) : { "content-type": "application/json" },
    body: JSON.stringify({ paths }),
  });
}

async function sign(ctx: Ctx, token: string, path: string) {
  const res = await request(ctx, token, [path]);
  assert.equal(res.status, 200);
  return ((await res.json()) as { urls: { url: string; expiresAt: number }[] }).urls[0]!;
}

test("signed links load job and estimate photos without exposing the session token", async () => {
  const { ctx, token, photos } = await setup();
  const signed = await sign(ctx, token, photos[0]!);
  assert.ok(signed.url.includes("?media_sig="));
  assert.equal(signed.url.includes(token), false);
  assert.equal(signed.url.includes("access_token"), false);
  assert.equal(signed.expiresAt, ctx.now.value.getTime() + 10 * 60_000);
  const payload = JSON.parse(Buffer.from(signed.url.split("media_sig=")[1]!.split(".")[0]!, "base64url").toString()) as MediaPayload;
  assert.equal(payload.companyId, IDS.company);
  assert.equal(payload.path, photos[0]);

  const image = await ctx.app.request(signed.url);
  assert.equal(image.status, 200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(PNG, "base64"));
  assert.equal((await ctx.app.request(photos[0]!, { headers: auth(token) })).status, 200);

  const estimate = await ctx.app.request("/estimates", {
    method: "POST", headers: auth(token),
    body: JSON.stringify({ firstName: "Media", lastName: "Customer", title: "Media estimate", options: [{ name: "Standard", lines: [] }] }),
  });
  assert.ok(estimate.status === 200 || estimate.status === 201, await estimate.clone().text());
  const body = (await estimate.json()) as { estimate?: { id: string }; id?: string };
  const estimateId = body.estimate?.id ?? body.id;
  const upload = await ctx.app.request("/estimates/" + estimateId + "/photos", {
    method: "POST", headers: auth(token),
    body: JSON.stringify({ contentType: "image/png", dataBase64: PNG, category: "site" }),
  });
  assert.equal(upload.status, 201, await upload.clone().text());
  const estimatePath = "/estimate-photos/" + ((await upload.json()) as { photo: { id: string } }).photo.id + "/content";
  assert.equal((await ctx.app.request((await sign(ctx, token, estimatePath)).url)).status, 200);
  assert.equal((await ctx.app.request(estimatePath, { headers: auth(token) })).status, 200);
  assert.equal((await ctx.app.request(estimatePath)).status, 401);
});

test("signed links expire and cannot be changed, reused for another resource, or used as a session", async () => {
  const { ctx, jobId, token, photos } = await setup();
  const { url } = await sign(ctx, token, photos[0]!);
  const signature = url.split("?media_sig=")[1]!;
  const others = [
    photos[1]!,
    "/estimate-photos/x/content",
    "/lead-attachments/x/content",
    "/visualizer/x/before/content",
    "/jobs/" + jobId + "/marketing/after-photo/content",
    "/jobs/" + jobId + "/marketing/collage/x/content",
    "/photo-issue-images/x/content",
    "/expenses/x/receipt",
    "/maps/esri/tile/1/1/1",
  ];
  for (const path of others) {
    assert.equal((await ctx.app.request(path + "?media_sig=" + signature + "&access_token=" + encodeURIComponent(token))).status, 401, path);
  }
  const tampered = signature.slice(0, -1) + (signature.endsWith("A") ? "B" : "A");
  assert.equal((await ctx.app.request(photos[0]! + "?media_sig=" + tampered)).status, 401);
  assert.equal((await ctx.app.request(photos[0]! + "?media_sig=")).status, 401);
  assert.equal((await ctx.app.request("/auth/me", { headers: auth(signature) })).status, 401);

  const map = await sign(ctx, token, "/maps/esri");
  const mapSig = map.url.split("?media_sig=")[1]!;
  assert.ok(readMediaUrl("test-secret", mapSig, "/maps/esri/tile/1/1/1", ctx.now.value));
  assert.equal(readMediaUrl("test-secret", mapSig, photos[0]!, ctx.now.value), null);

  ctx.now.value = new Date(ctx.now.value.getTime() + 10 * 60_000);
  assert.equal((await ctx.app.request(url)).status, 401);
  assert.equal((await ctx.app.request((await sign(ctx, token, photos[0]!)).url)).status, 200);
});

test("another contractor and revoked sessions cannot load a photo", async () => {
  const { ctx, token, photos } = await setup();
  const owner = await sign(ctx, token, photos[0]!);
  run(ctx.db, "INSERT INTO companies (id, name, slug, timezone, status, created_at) VALUES ('co_media_other', 'Other', 'media-other', 'America/Chicago', 'active', ?)", ctx.now.value.toISOString());
  const other = signMediaUrl("test-secret", { companyId: "co_media_other", path: photos[0]!, sub: IDS.adam, tokenVersion: 0 }, ctx.now.value);
  assert.equal((await ctx.app.request(other.url)).status, 401);

  run(ctx.db, "UPDATE users SET company_id = 'co_media_other' WHERE id = ?", IDS.adam);
  const otherUser = await sign(ctx, (await import("../src/tokens")).signToken(IDS.adam, "test-secret", ctx.now.value), photos[0]!);
  assert.equal((await ctx.app.request(otherUser.url)).status, 404);
  run(ctx.db, "UPDATE users SET company_id = 'co_media_other' WHERE id = ?", IDS.dawn);
  assert.equal((await ctx.app.request(owner.url)).status, 401);
  run(ctx.db, "UPDATE users SET company_id = ? WHERE id = ?", IDS.company, IDS.dawn);
  assert.equal((await ctx.app.request(owner.url)).status, 200);

  run(ctx.db, "UPDATE users SET token_version = token_version + 1 WHERE id = ?", IDS.dawn);
  assert.equal((await ctx.app.request(owner.url)).status, 401);
});

test("signing requires a session and only accepts media paths", async () => {
  const { ctx, token, photos } = await setup();
  assert.equal((await request(ctx, null, photos)).status, 401);
  for (const paths of [[], "x", ["/auth/me"], ["https://example.com/photos/a/content"], ["/photos/../content"], Array(101).fill(photos[0]), [42]]) {
    assert.equal((await request(ctx, token, paths)).status, 400, JSON.stringify(paths).slice(0, 100));
  }
  const batch = await request(ctx, token, photos);
  assert.equal(((await batch.json()) as { urls: unknown[] }).urls.length, 2);
});

test("legacy query tokens are logged without secrets and can be disabled", async (t) => {
  const { ctx, token, photos } = await setup();
  const previous = process.env.MEDIA_LEGACY_QUERY_TOKENS;
  const logs: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  try {
    delete process.env.MEDIA_LEGACY_QUERY_TOKENS;
    const legacy = await ctx.app.request(photos[0]! + "?access_token=" + encodeURIComponent(token));
    assert.equal(legacy.status, 200);
    process.env.MEDIA_LEGACY_QUERY_TOKENS = "off";
    assert.equal((await ctx.app.request(photos[0]! + "?access_token=" + encodeURIComponent(token))).status, 401);
    assert.equal((await ctx.app.request(photos[0]!, { headers: auth(token) })).status, 200);
    assert.equal((await ctx.app.request((await sign(ctx, token, photos[0]!)).url)).status, 200);
    assert.ok(logs.some((line) => line.includes("legacy_media_access_token")));
    assert.equal(logs.some((line) => line.includes(token)), false);
  } finally {
    if (previous === undefined) delete process.env.MEDIA_LEGACY_QUERY_TOKENS;
    else process.env.MEDIA_LEGACY_QUERY_TOKENS = previous;
  }
});
