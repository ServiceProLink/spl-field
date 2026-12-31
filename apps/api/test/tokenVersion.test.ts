import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { migrate, one, run } from "../src/db";
import { DAWN_EMAIL, IDS, LOCAL_DEMO_PASSWORD } from "../src/seed";
import { readToken } from "../src/tokens";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;

function signed(ctx: Ctx, payload: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return body + "." + createHmac("sha256", "test-secret").update(body).digest("base64url");
}

function legacy(ctx: Ctx, userId: string): string {
  return signed(ctx, { sub: userId, exp: Math.floor(ctx.now.value.getTime() / 1000) + 3600 });
}

async function me(ctx: Ctx, token: string): Promise<number> {
  return (await ctx.app.request("/auth/me", { headers: auth(token) })).status;
}

function change(ctx: Ctx, token: string, currentPassword: string, newPassword = "new-floor-password-2026") {
  return ctx.app.request("/auth/password", { method: "POST", headers: auth(token), body: JSON.stringify({ currentPassword, newPassword }) });
}

function version(ctx: Ctx, userId: string): number | undefined {
  return one<{ token_version: number }>(ctx.db, "SELECT token_version FROM users WHERE id = ?", userId)?.token_version;
}

test("additive migration gives existing users version 0 and legacy tokens stay signed in", async () => {
  const ctx = createContext();
  ctx.db.exec("ALTER TABLE users DROP COLUMN token_version");
  migrate(ctx.db);
  migrate(ctx.db);
  assert.equal(version(ctx, IDS.dawn), 0);

  const old = legacy(ctx, IDS.dawn);
  assert.equal(await me(ctx, old), 200);
  const fresh = await login(ctx.app, DAWN_EMAIL);
  assert.equal(readToken(fresh.token, "test-secret", ctx.now.value)?.tokenVersion, 0);
  assert.equal(await me(ctx, fresh.token), 200);
});

test("changing a password revokes other sessions, including legacy and photo links, and returns a fresh token", async () => {
  const ctx = createContext();
  const current = await login(ctx.app, DAWN_EMAIL);
  const otherDevice = await login(ctx.app, DAWN_EMAIL);
  const old = legacy(ctx, IDS.dawn);
  const adamEmail = one<{ email: string }>(ctx.db, "SELECT email FROM users WHERE id = ?", IDS.adam)!.email;
  const adam = await login(ctx.app, adamEmail);

  const wrong = await change(ctx, current.token, "not-the-password");
  assert.equal(wrong.status, 401);
  const weak = await change(ctx, current.token, LOCAL_DEMO_PASSWORD, "short");
  assert.equal(weak.status, 400);
  assert.equal(version(ctx, IDS.dawn), 0);
  assert.equal(await me(ctx, otherDevice.token), 200);

  const photo = (token: string) => ctx.app.request("/photos/missing/content?access_token=" + encodeURIComponent(token));
  assert.notEqual((await photo(otherDevice.token)).status, 401);

  ctx.now.value = new Date(ctx.now.value.getTime() + 60_000);
  const response = await change(ctx, current.token, LOCAL_DEMO_PASSWORD);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { ok: boolean; token: string };
  assert.equal(body.ok, true);
  assert.ok(body.token);
  assert.equal(version(ctx, IDS.dawn), 1);
  const payload = readToken(body.token, "test-secret", ctx.now.value)!;
  assert.equal(payload.sub, IDS.dawn);
  assert.equal(payload.tokenVersion, 1);
  assert.equal(payload.exp, readToken(current.token, "test-secret", ctx.now.value)!.exp);

  for (const revoked of [current.token, otherDevice.token, old]) {
    assert.equal(await me(ctx, revoked), 401);
    assert.equal((await photo(revoked)).status, 401);
    assert.equal((await ctx.app.request("/dealsteward", { headers: auth(revoked) })).status, 401);
  }
  assert.equal(await me(ctx, body.token), 200);
  assert.equal(await me(ctx, adam.token), 200, "another user's session is unchanged");

  const again = await ctx.app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: DAWN_EMAIL, password: "new-floor-password-2026" }),
  });
  assert.equal(again.status, 200);
  const next = (await again.json()) as { token: string };
  assert.equal(await me(ctx, next.token), 200);

  const future = signed(ctx, { sub: IDS.dawn, exp: Math.floor(ctx.now.value.getTime() / 1000) + 3600, tokenVersion: 2 });
  assert.equal(await me(ctx, future), 401);
  const invalid = signed(ctx, { sub: IDS.dawn, exp: Math.floor(ctx.now.value.getTime() / 1000) + 3600, tokenVersion: null });
  assert.equal(await me(ctx, invalid), 401);
});

test("setting a password through an invite link revokes earlier sessions and signs in with the new version", async () => {
  const ctx = createContext();
  const previous = await login(ctx.app, DAWN_EMAIL);
  const link = "test-invite-link-for-token-version";
  run(ctx.db, "INSERT INTO invites (id, company_id, user_id, token_hash, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)",
    "inv_token_version", IDS.company, IDS.dawn,
    (await import("node:crypto")).createHash("sha256").update(link).digest("hex"),
    new Date(ctx.now.value.getTime() + 3600_000).toISOString(), ctx.now.value.toISOString());
  const response = await ctx.app.request("/public/invites/" + link, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "invite-reset-password-2026" }),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { token: string };
  assert.equal(version(ctx, IDS.dawn), 1);
  assert.equal(await me(ctx, previous.token), 401);
  assert.equal(await me(ctx, body.token), 200);
});
