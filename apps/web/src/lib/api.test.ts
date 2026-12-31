import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { api, ApiError, clearApiCache, enterDemo, enterPublicDemo, fetchSignupOpen, getToken, isPublicPath } from "./api";

function installDom(url = "https://app.serviceprolink.io/jobs") {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url });
  (globalThis as unknown as Record<string, unknown>).window = dom.window;
  (globalThis as unknown as Record<string, unknown>).localStorage = dom.window.localStorage;
  (globalThis as unknown as Record<string, unknown>).sessionStorage = dom.window.sessionStorage;
  return dom;
}

test("isPublicPath distinguishes public customer/auth routes from protected office routes", () => {
  assert.equal(isPublicPath("/login"), true);
  assert.equal(isPublicPath("/login?next=/jobs"), true);
  assert.equal(isPublicPath("/e/tok_123"), true);
  assert.equal(isPublicPath("/pay/inv_123"), true);
  assert.equal(isPublicPath("/portal/cust_123"), true);
  assert.equal(isPublicPath("/track/trk_123"), true);
  assert.equal(isPublicPath("/v/fortress"), true);
  assert.equal(isPublicPath("/unsubscribe/unsub_1"), true);
  assert.equal(isPublicPath("/"), false);
  assert.equal(isPublicPath("/jobs"), false);
  assert.equal(isPublicPath("/leads"), false);
  assert.equal(isPublicPath("/settings/billing"), false);
});

test("api() sends Bearer token, deduplicates concurrent GETs, and clears cache on writes", async () => {
  installDom("https://app.serviceprolink.io/jobs");
  localStorage.setItem("spl.token", "tok_contractor_a");
  clearApiCache();

  const calls: { url: string; method: string; auth: string | null; contentType: string | null }[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      auth: headers.get("authorization"),
      contentType: headers.get("content-type"),
    });
    await new Promise((r) => setTimeout(r, 15));
    return new Response(JSON.stringify({ ok: true, count: calls.length }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const [a, b] = await Promise.all([api<{ ok: boolean; count: number }>("/jobs"), api<{ ok: boolean; count: number }>("/jobs")]);
    assert.equal(a.ok, true);
    assert.equal(b.count, a.count);
    assert.equal(calls.length, 1, "concurrent identical GETs should share one inflight request");
    assert.equal(calls[0]!.auth, "Bearer tok_contractor_a");
    assert.equal(calls[0]!.contentType, null, "GET without body should not force content-type");

    await api("/jobs", { method: "POST", body: JSON.stringify({ title: "Garage" }) });
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!.contentType, "application/json");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("api() throws ApiError with server message on 4xx/5xx and status 0 on network error", async () => {
  installDom("https://app.serviceprolink.io/jobs");
  localStorage.setItem("spl.token", "tok_abc");
  clearApiCache();

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { message: "Estimate not found." } }), {
      status: 404,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

  try {
    await assert.rejects(
      () => api("/estimates/missing"),
      (err: unknown) => err instanceof ApiError && err.status === 404 && err.message === "Estimate not found.",
    );

    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await assert.rejects(
      () => api("/jobs"),
      (err: unknown) => err instanceof ApiError && err.status === 0,
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("api() clears saved token on 401 for non-login routes but preserves token on /auth/login 401", async () => {
  installDom("https://app.serviceprolink.io/login");
  localStorage.setItem("spl.token", "tok_existing");
  clearApiCache();

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { message: "Invalid login" } }), {
      status: 401,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

  try {
    await assert.rejects(() => api("/auth/login", { method: "POST", body: "{}" }), (e: unknown) => e instanceof ApiError && e.status === 401);
    assert.equal(getToken(), "tok_existing", "failed /auth/login should not wipe token");

    await assert.rejects(() => api("/jobs"), (e: unknown) => e instanceof ApiError && e.status === 401);
    assert.equal(getToken(), null, "401 on protected endpoint must clear stale token");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("enterDemo and enterPublicDemo store token on success and surface 4xx errors without retrying", async () => {
  installDom("https://app.serviceprolink.io/login");
  let attempts = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    attempts += 1;
    if (String(input).includes("/auth/public-demo")) {
      return new Response(JSON.stringify({ error: { message: "Demo disabled" } }), { status: 404, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ token: "tok_demo_owner" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  try {
    const token = await enterDemo("dispatcher");
    assert.equal(token, "tok_demo_owner");
    assert.equal(getToken(), "tok_demo_owner");
    assert.equal(attempts, 1);

    attempts = 0;
    await assert.rejects(() => enterPublicDemo(), /Demo disabled/);
    assert.equal(attempts, 1, "4xx error should not retry");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("fetchSignupOpen reflects /public/plans and falls back safely on network error", async () => {
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ signupOpen: false }), { status: 200 })) as typeof fetch;
    assert.equal(await fetchSignupOpen(), false);

    globalThis.fetch = (async () => new Response(JSON.stringify({ signupOpen: true }), { status: 200 })) as typeof fetch;
    assert.equal(await fetchSignupOpen(), true);

    globalThis.fetch = (async () => { throw new Error("offline"); }) as typeof fetch;
    assert.equal(await fetchSignupOpen(), false);
  } finally {
    globalThis.fetch = origFetch;
  }
});


test("web password change stores the fresh token and a late 401 from the old session does not sign out", async () => {
  installDom("https://app.serviceprolink.io/account/password");
  localStorage.setItem("spl.token", "tok_old_web");
  clearApiCache();
  const origFetch = globalThis.fetch;
  let release: (r: Response) => void = () => {};
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    const path = new URL(String(url)).pathname;
    if (path === "/slow") return await new Promise<Response>((resolve) => { release = resolve; });
    return new Response(JSON.stringify({ ok: true, token: "tok_new_web" }), { status: 200 });
  }) as typeof fetch;
  try {
    const slow = api("/slow");
    await api("/auth/password", { method: "POST", body: JSON.stringify({ currentPassword: "a", newPassword: "bbbbbbbb" }) });
    assert.equal(getToken(), "tok_new_web");
    release(new Response(JSON.stringify({ error: { message: "Sign in required." } }), { status: 401 }));
    await assert.rejects(slow, (err: unknown) => err instanceof ApiError && err.status === 401);
    assert.equal(getToken(), "tok_new_web");

    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: "Sign in required." } }), { status: 401 })) as typeof fetch;
    await assert.rejects(() => api("/jobs"));
    assert.equal(getToken(), null, "a 401 for the current session still signs out");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("web keeps the session after a wrong current password", async () => {
  installDom("https://app.serviceprolink.io/account/password");
  localStorage.setItem("spl.token", "tok_web_keep");
  const origFetch = globalThis.fetch;
  try {
    for (const code of ["BAD_LOGIN", "BAD_PASSWORD"]) {
      globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code, message: "Wrong password." } }), { status: 401 })) as typeof fetch;
      await assert.rejects(() => api("/auth/password", { method: "POST", body: "{}" }), /Wrong password/);
      assert.equal(getToken(), "tok_web_keep");
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("web waits for a pending password change when another request gets 401 first", async () => {
  installDom("https://app.serviceprolink.io/account/password");
  localStorage.setItem("spl.token", "tok_web_race");
  clearApiCache();
  const origFetch = globalThis.fetch;
  let release: (r: Response) => void = () => {};
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    if (new URL(String(url)).pathname === "/auth/password") return await new Promise<Response>((resolve) => { release = resolve; });
    return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }), { status: 401 });
  }) as typeof fetch;
  try {
    const changing = api("/auth/password", { method: "POST", body: "{}" });
    const other = api("/jobs").then(() => "ok", () => "failed");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(getToken(), "tok_web_race");
    release(new Response(JSON.stringify({ ok: true, token: "tok_web_fresh" }), { status: 200 }));
    await changing;
    assert.equal(await other, "failed");
    assert.equal(getToken(), "tok_web_fresh");
  } finally {
    globalThis.fetch = origFetch;
    clearApiCache();
  }
});
