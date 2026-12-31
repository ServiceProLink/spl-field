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
