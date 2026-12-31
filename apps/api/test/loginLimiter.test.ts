import assert from "node:assert/strict";
import test from "node:test";
import { LoginLimiter, LOGIN_WINDOW_MS } from "../src/loginLimiter";
import { createContext } from "./helpers";

test("login limiter drops expired entries first, then the oldest unlocked entries", () => {
  const limiter = new LoginLimiter(3);
  limiter.record("old", [1000], 1000, 10);
  limiter.record("later", [2000], 2000, 10);
  limiter.record("locked", Array(10).fill(3000), 3000, 10);
  limiter.record("new", [LOGIN_WINDOW_MS + 1000], LOGIN_WINDOW_MS + 1000, 10);
  assert.equal(limiter.has("old"), false);
  assert.equal(limiter.has("later"), true);

  limiter.record("newer", [LOGIN_WINDOW_MS + 1001], LOGIN_WINDOW_MS + 1001, 10);
  assert.equal(limiter.has("later"), false);
  assert.equal(limiter.has("new"), true);
  assert.equal(limiter.has("locked"), true);
  assert.equal(limiter.size, 3);
});

test("expired entries are removed before live ones regardless of insertion order", () => {
  const limiter = new LoginLimiter(2);
  limiter.record("locked", Array(10).fill(0), 0, 10);
  limiter.record("live", [5000], 5000, 10);
  limiter.record("new", [LOGIN_WINDOW_MS], LOGIN_WINDOW_MS, 10);
  assert.equal(limiter.has("locked"), false);
  assert.equal(limiter.has("live"), true);
});

test("a real email stays locked out during a flood of bogus sign-in emails", async () => {
  const ctx = createContext();
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  const attempt = async (email: string, ip: string) => {
    const response = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "fly-client-ip": ip },
      body: JSON.stringify({ email, password: email === "rickmauro1@hotmail.com" ? "wrong-password" : "" }),
    });
    return response.status;
  };
  try {
    const real = "rickmauro1@hotmail.com";
    const ip = "198.51.100.10";
    for (let i = 0; i < 10; i++) assert.equal(await attempt(real, ip), 401);
    assert.equal(await attempt(real, ip), 429);

    // Each pair of bogus addresses comes from a different IP, exceeding the 5,000-entry cap.
    for (let i = 0; i < 5100; i++) {
      assert.equal(await attempt("bogus-" + i + "@example.com", "203.0.113." + i), 401);
    }
    assert.equal(await attempt(real, ip), 429);
    assert.equal(await attempt("another@example.com", "192.0.2.1"), 401);

    ctx.now.value = new Date(ctx.now.value.getTime() + LOGIN_WINDOW_MS + 1);
    assert.equal(await attempt(real, ip), 401);
  } finally {
    if (saved === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved;
  }
});
