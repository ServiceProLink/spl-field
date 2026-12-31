import assert from "node:assert/strict";
import test, { before, mock } from "node:test";

const store = new Map<string, string>();
let apiMod: typeof import("./api");
let offlineMod: typeof import("./offline");

before(async () => {
  mock.module("@react-native-async-storage/async-storage", {
    exports: {
      default: {
      getItem: async (k: string) => store.get(k) ?? null,
      setItem: async (k: string, v: string) => { store.set(k, v); },
      removeItem: async (k: string) => { store.delete(k); },
      clear: async () => { store.clear(); },
      },
    },
  });
  apiMod = await import("./api");
  offlineMod = await import("./offline");
});

test("mobile apiUrl switches between live API and demo API based on session mode", async () => {
  store.clear();
  await apiMod.setDemoSession(false);
  assert.equal(apiMod.isDemoSession(), false);
  assert.equal(apiMod.apiUrl(), apiMod.API_URL);

  await apiMod.setDemoSession(true);
  assert.equal(apiMod.isDemoSession(), true);
  assert.equal(apiMod.isPublicDemoSession(), false);
  assert.equal(apiMod.apiUrl(), apiMod.DEMO_API_URL);

  // Signing out (setToken(null)) resets demo mode so next login returns to live API
  await apiMod.setToken(null);
  assert.equal(apiMod.isDemoSession(), false);
  assert.equal(apiMod.apiUrl(), apiMod.API_URL);
});

test("mobile api() attaches Bearer token, deduplicates concurrent GETs, and maps network failures to status 0", async () => {
  store.clear();
  await apiMod.setToken("tok_mobile_crew");

  let fetches = 0;
  let lastAuth = "";
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    fetches += 1;
    lastAuth = new Headers(init?.headers).get("authorization") ?? "";
    await new Promise((r) => setTimeout(r, 15));
    return new Response(JSON.stringify({ jobs: [{ id: "job_1" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const [r1, r2] = await Promise.all([apiMod.api<{ jobs: { id: string }[] }>("/jobs"), apiMod.api<{ jobs: { id: string }[] }>("/jobs")]);
    assert.equal(fetches, 1, "concurrent GETs should deduplicate");
    assert.equal(lastAuth, "Bearer tok_mobile_crew");
    assert.equal(r1.jobs[0]!.id, "job_1");
    assert.equal(r2.jobs[0]!.id, "job_1");

    globalThis.fetch = (async () => { throw new TypeError("network down"); }) as typeof fetch;
    await assert.rejects(
      () => apiMod.api("/jobs"),
      (err: unknown) => err instanceof apiMod.ApiError && err.status === 0 && err.message === "offline",
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("mobile runOrQueue queues offline actions on status 0, rethrows server 4xx, and flushQueue replays them", async () => {
  store.clear();
  await apiMod.setToken("tok_mobile_crew");

  // 4xx validation error must NOT be queued — it should surface immediately
  await assert.rejects(
    () => offlineMod.runOrQueue({ kind: "start_job", jobId: "job_bad" }, async () => {
      throw new apiMod.ApiError("Job not found", 404);
    }),
    (err: unknown) => err instanceof apiMod.ApiError && err.status === 404,
  );
  assert.equal((await offlineMod.queue.list()).length, 0);

  // Offline error (status 0) queues the action
  const outcome = await offlineMod.runOrQueue({ kind: "start_job", jobId: "job_42" }, async () => {
    throw new apiMod.ApiError("offline", 0);
  });
  assert.equal(outcome, "queued");
  assert.equal((await offlineMod.queue.list()).length, 1);

  // Flushing replays POST /jobs/job_42/start and records lastSyncedAt
  const replayed: string[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    replayed.push(`${init?.method ?? "GET"} ${String(url)}`);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  try {
    const flushed = await offlineMod.flushQueue();
    assert.equal(flushed.sent, 1);
    assert.equal(flushed.kept, 0);
    assert.equal(replayed.length, 1);
    assert.ok(replayed[0]!.startsWith("POST ") && replayed[0]!.endsWith("/jobs/job_42/start"));
    assert.ok(await offlineMod.lastSyncedAt(), "lastSyncedAt should be recorded after empty queue flush");
  } finally {
    globalThis.fetch = origFetch;
  }
});


test("mobile password change stores the fresh token and keeps the current session mode", async () => {
  store.clear();
  await apiMod.setDemoSession(true);
  await apiMod.setToken("tok_before_change");
  const origFetch = globalThis.fetch;
  let ended = 0;
  const unsubscribe = apiMod.onSessionEnded(() => { ended += 1; });
  let release: (r: Response) => void = () => {};
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    const path = new URL(String(url)).pathname;
    if (path === "/slow") return await new Promise<Response>((resolve) => { release = resolve; });
    if (path === "/auth/password") return new Response(JSON.stringify({ ok: true, token: "tok_after_change" }), { status: 200 });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    const slow = apiMod.api("/slow");
    await new Promise((r) => setTimeout(r, 10));
    await apiMod.api("/auth/password", { method: "POST", body: JSON.stringify({ currentPassword: "a", newPassword: "bbbbbbbb" }) });
    assert.equal(await apiMod.getToken(), "tok_after_change");
    assert.equal(apiMod.isDemoSession(), true);

    // A request sent with the old token comes back 401 after the change; it must not end the new session.
    release(new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }), { status: 401 }));
    await assert.rejects(slow, (err: unknown) => err instanceof apiMod.ApiError && err.status === 401);
    assert.equal(await apiMod.getToken(), "tok_after_change");
    assert.equal(ended, 0);
  } finally {
    unsubscribe();
    globalThis.fetch = origFetch;
    await apiMod.setToken(null);
  }
});

test("mobile 401 for an ended session clears the token and notifies the app once", async () => {
  store.clear();
  const origFetch = globalThis.fetch;
  let ended = 0;
  const unsubscribe = apiMod.onSessionEnded(() => { ended += 1; });
  try {
    await apiMod.setToken("tok_revoked");
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Sign in required." } }), { status: 401 })) as typeof fetch;
    const results = await Promise.allSettled([apiMod.api("/jobs"), apiMod.api("/leads")]);
    assert.ok(results.every((r) => r.status === "rejected"));
    assert.equal(await apiMod.getToken(), null);
    assert.equal(ended, 1);

    await assert.rejects(() => apiMod.api("/auth/login", { method: "POST", body: "{}" }));
    assert.equal(ended, 1);
  } finally {
    unsubscribe();
    globalThis.fetch = origFetch;
  }
});

test("mobile keeps the session when a 401 only means a typed password was wrong", async () => {
  store.clear();
  await apiMod.setToken("tok_still_valid");
  const origFetch = globalThis.fetch;
  let ended = 0;
  const unsubscribe = apiMod.onSessionEnded(() => { ended += 1; });
  try {
    for (const code of ["BAD_LOGIN", "BAD_PASSWORD"]) {
      globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code, message: "Wrong password." } }), { status: 401 })) as typeof fetch;
      await assert.rejects(() => apiMod.api("/auth/password", { method: "POST", body: "{}" }), /Wrong password/);
      assert.equal(await apiMod.getToken(), "tok_still_valid");
    }
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: "Forbidden." } }), { status: 403 })) as typeof fetch;
    await assert.rejects(() => apiMod.api("/jobs"));
    assert.equal(await apiMod.getToken(), "tok_still_valid");
    assert.equal(ended, 0);
  } finally {
    unsubscribe();
    globalThis.fetch = origFetch;
    await apiMod.setToken(null);
  }
});
