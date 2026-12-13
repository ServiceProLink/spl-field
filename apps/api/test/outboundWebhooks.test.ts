/**
 * Outbound webhooks (Dec 12, 2026): per-company Zapier / Make / n8n / custom endpoints.
 * Covers CRUD, RBAC, the public-demo lock, SSRF blocking, HMAC signatures, events from the real flows, test pings,
 * delivery logging / pruning, non-blocking failure handling, and that migrating changes nothing for existing companies.
 */
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test, { afterEach, beforeEach } from "node:test";
import { many, migrate, one, run, type DB } from "../src/db";
import { PUBLIC_DEMO_COMPANY_ID, publicDemoBlockedReason } from "../src/publicDemoIds";
import { DAWN_EMAIL, IDS } from "../src/seed";
import {
  DELIVERIES_KEPT,
  WEBHOOK_EVENTS,
  flushWebhookDeliveries,
  httpsSend,
  resetWebhookRuntimeForTests,
  setWebhookRuntimeForTests,
  signWebhookBody,
  type SendRequest,
} from "../src/services/outboundWebhooks";
import { assertSafeWebhookTarget, blockedIp, checkWebhookUrlSyntax, WebhookUrlError } from "../src/services/webhookSafety";
import { auth, createContext, login, postWebhook, scheduledPayload } from "./helpers";

type Ctx = ReturnType<typeof createContext>;
type Hook = { id: string; name: string; targetUrl: string; secretHint: string; events: string[]; enabled: boolean; lastDelivery: { ok: boolean; event: string; error: string | null; statusCode: number | null } | null };

const OWNER = "owner@samplecoatings.example";
const FORTRESS_OWNER = "rickmauro1@hotmail.com";
const ADAM = "lukekeenum@gmail.com"; // crew lead
const JUSTIN = "concrete0079@gmail.com"; // crew member
const SAMPLE = "co_sample";
const URL1 = "https://hooks.zapier.com/hooks/catch/123456/abcdef/";

const sent: SendRequest[] = [];
let answer: (request: SendRequest) => Promise<{ status: number }> = async () => ({ status: 200 });

beforeEach(() => {
  sent.length = 0;
  answer = async () => ({ status: 200 });
  setWebhookRuntimeForTests({
    resolve: async () => ["93.184.216.34"],
    send: async (request) => {
      sent.push(request);
      return answer(request);
    },
    timeoutMs: 8000,
    allowHttp: false,
  });
});
afterEach(async () => {
  await flushWebhookDeliveries();
  resetWebhookRuntimeForTests();
});

async function call(ctx: Ctx, token: string | null, method: string, path: string, body?: unknown) {
  const response = await ctx.app.request(path, { method, headers: token ? auth(token) : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: response.status, data, text };
}

async function createHook(ctx: Ctx, token: string, extra: Record<string, unknown> = {}) {
  const made = await call(ctx, token, "POST", "/settings/webhooks", { name: "Zapier leads", targetUrl: URL1, events: [...WEBHOOK_EVENTS], ...extra });
  assert.equal(made.status, 201, made.text);
  return { hook: made.data.webhook as Hook, secret: made.data.secret as string };
}

const bodyOf = (request: SendRequest) => JSON.parse(request.body) as { id: string; event: string; createdAt: string; company: { id: string; name: string }; data: any };
const eventsSent = () => sent.map((request) => request.headers["x-spl-event"]);

/* ----------------------------------------------------------------- SSRF */

test("SSRF: private, loopback, link-local, metadata, IPv6 and tricky notations are all blocked; normal public hosts pass", async () => {
  const blocked = [
    "http://hooks.zapier.com/x", // not https
    "ftp://hooks.zapier.com/x",
    "https://localhost/hook",
    "https://LOCALHOST./hook",
    "https://foo.localhost/hook",
    "https://127.0.0.1/hook",
    "https://127.1.2.3/hook",
    "https://2130706433/hook", // decimal 127.0.0.1
    "https://0x7f.0.0.1/hook",
    "https://0177.0.0.1/hook", // octal
    "https://0.0.0.0/hook",
    "https://10.0.0.5/hook",
    "https://172.16.0.1/hook",
    "https://172.31.255.255/hook",
    "https://192.168.1.10/hook",
    "https://169.254.169.254/latest/meta-data/",
    "https://169.254.1.1/hook",
    "https://100.64.0.1/hook",
    "https://224.0.0.1/hook",
    "https://255.255.255.255/hook",
    "https://[::1]/hook",
    "https://[::]/hook",
    "https://[fc00::1]/hook",
    "https://[fd12:3456:789a::1]/hook",
    "https://[fe80::1]/hook",
    "https://[::ffff:127.0.0.1]/hook",
    "https://[::ffff:10.1.2.3]/hook",
    "https://[::ffff:a9fe:a9fe]/hook", // 169.254.169.254 as hex
    "https://[64:ff9b::7f00:1]/hook",
    "https://[2002:7f00:1::]/hook",
    "https://user:pass@hooks.zapier.com/hook",
    "https://metadata.google.internal/computeMetadata",
    "https://db.internal/hook",
    "https://printer.local/hook",
    "https://intranet/hook",
    "not a url",
    "",
  ];
  for (const url of blocked) {
    assert.throws(() => checkWebhookUrlSyntax(url), WebhookUrlError, "should block " + url);
  }
  for (const url of [URL1, "https://hook.us1.make.com/abc123", "https://n8n.example.com/webhook/leads", "https://8.8.8.8/hook", "https://[2606:4700:4700::1111]/hook", "https://example.com:8443/hook"]) {
    assert.doesNotThrow(() => checkWebhookUrlSyntax(url), "should allow " + url);
  }
  assert.ok(blockedIp("10.0.0.1"));
  assert.ok(blockedIp("::ffff:192.168.0.1"));
  assert.equal(blockedIp("93.184.216.34"), null);
  assert.equal(blockedIp("2606:4700:4700::1111"), null);
});

test("SSRF: a host name that RESOLVES to a private address is refused, even when one of several answers is public", async () => {
  await assert.rejects(assertSafeWebhookTarget("https://evil.example.com/x", async () => ["10.0.0.7"]), WebhookUrlError);
  await assert.rejects(assertSafeWebhookTarget("https://evil.example.com/x", async () => ["93.184.216.34", "169.254.169.254"]), WebhookUrlError);
  await assert.rejects(assertSafeWebhookTarget("https://evil.example.com/x", async () => ["fd00::5"]), WebhookUrlError);
  await assert.rejects(assertSafeWebhookTarget("https://evil.example.com/x", async () => ["::ffff:7f00:1"]), WebhookUrlError);
  await assert.rejects(assertSafeWebhookTarget("https://nowhere.example.com/x", async () => { throw new Error("ENOTFOUND"); }), WebhookUrlError);
  await assert.rejects(assertSafeWebhookTarget("https://nowhere.example.com/x", async () => []), WebhookUrlError);
  const ok = await assertSafeWebhookTarget("https://hooks.zapier.com/x", async () => ["93.184.216.34"]);
  assert.equal(ok.url.hostname, "hooks.zapier.com");
});

test("SSRF through the API: create and update refuse unsafe URLs; the production rules can't be loosened outside tests", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  for (const url of ["http://hooks.zapier.com/x", "https://127.0.0.1/x", "https://localhost/x", "https://169.254.169.254/latest/meta-data/", "https://[::1]/x", "https://10.0.0.9/x", "https://192.168.0.4/x"]) {
    const refused = await call(ctx, owner.token, "POST", "/settings/webhooks", { name: "Bad", targetUrl: url, events: ["lead.created"] });
    assert.equal(refused.status, 400, url);
    assert.equal(refused.data.error.code, "BAD_URL");
  }
  setWebhookRuntimeForTests({ resolve: async () => ["10.1.1.1"] });
  const viaDns = await call(ctx, owner.token, "POST", "/settings/webhooks", { name: "Rebind", targetUrl: "https://looks-public.example.com/x", events: ["lead.created"] });
  assert.equal(viaDns.status, 400);
  setWebhookRuntimeForTests({ resolve: async () => ["93.184.216.34"] });
  const { hook } = await createHook(ctx, owner.token);
  const unsafeUpdate = await call(ctx, owner.token, "PATCH", "/settings/webhooks/" + hook.id, { targetUrl: "https://172.20.0.1/x" });
  assert.equal(unsafeUpdate.status, 400);
  assert.equal((await call(ctx, owner.token, "GET", "/settings/webhooks")).data.webhooks[0].targetUrl, URL1, "a refused update changes nothing");
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbound_webhooks")?.n, 1);
  // The test-only switch to allow http:// and fake senders refuses to work outside NODE_ENV=test.
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    assert.throws(() => setWebhookRuntimeForTests({ allowHttp: true }), /NODE_ENV=test/);
  } finally {
    process.env.NODE_ENV = saved;
  }
  // With the real production rules back in place, http:// and private addresses are still refused (no network needed).
  resetWebhookRuntimeForTests();
  for (const url of ["http://hooks.zapier.com/x", "https://127.0.0.1/x", "https://[fe80::1]/x"]) {
    assert.equal((await call(ctx, owner.token, "POST", "/settings/webhooks", { name: "Bad", targetUrl: url, events: ["lead.created"] })).status, 400, url);
  }
});

test("SSRF at send time: a URL that turned private after saving (DNS rebinding) or was written straight into the database is never contacted", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const { hook } = await createHook(ctx, owner.token, { events: ["lead.created"] });
  setWebhookRuntimeForTests({ resolve: async () => ["169.254.169.254"] });
  const ping = await call(ctx, owner.token, "POST", "/settings/webhooks/" + hook.id + "/test");
  assert.equal(ping.status, 200);
  assert.equal(ping.data.delivery.ok, false);
  assert.match(ping.data.delivery.error, /^Blocked:/);
  const lead = await call(ctx, owner.token, "POST", "/leads", { firstName: "Rebind", lastName: "Case", phone: "(850) 555-0111" });
  assert.equal(lead.status, 201);
  await flushWebhookDeliveries();
  assert.equal(sent.length, 0, "nothing was sent to a private address");
  const log = (await call(ctx, owner.token, "GET", "/settings/webhooks/" + hook.id + "/deliveries")).data.deliveries as { ok: boolean; error: string }[];
  assert.equal(log.length, 2);
  assert.ok(log.every((row) => !row.ok && /^Blocked:/.test(row.error)));
  // Written straight into the table (bypassing the API): still blocked at send time.
  setWebhookRuntimeForTests({ resolve: async () => ["93.184.216.34"] });
  run(ctx.db, "UPDATE outbound_webhooks SET target_url = 'https://192.168.1.50/hook' WHERE id = ?", hook.id);
  const again = await call(ctx, owner.token, "POST", "/settings/webhooks/" + hook.id + "/test");
  assert.equal(again.data.delivery.ok, false);
  assert.equal(sent.length, 0);
});

/* ----------------------------------------------------------------- CRUD + secrets */

test("create / list / update / toggle / rotate / reveal / delete; the secret is masked everywhere except create, rotate and the Copy endpoint", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const { hook, secret } = await createHook(ctx, owner.token, { events: ["lead.created", "invoice.paid"] });
  assert.match(secret, /^whsec_[0-9a-f]{48}$/);
  assert.deepEqual(hook.events, ["lead.created", "invoice.paid"]);
  assert.equal(hook.enabled, true);
  assert.equal(hook.name, "Zapier leads");
  assert.equal(hook.secretHint, "whsec_••••" + secret.slice(-4));
  assert.equal(JSON.stringify(hook).includes(secret), false, "create response's webhook object never contains the full secret");

  // At rest the secret is encrypted, not the plain text.
  const stored = one<{ signing_secret: string }>(ctx.db, "SELECT signing_secret FROM outbound_webhooks WHERE id = ?", hook.id)!;
  assert.ok(!stored.signing_secret.includes(secret));
  assert.match(stored.signing_secret, /^v1:/);

  const list = await call(ctx, owner.token, "GET", "/settings/webhooks");
  assert.equal(list.status, 200);
  assert.equal(list.text.includes(secret), false, "list never contains the secret");
  assert.equal(list.data.webhooks.length, 1);
  assert.deepEqual(list.data.events.map((item: { event: string }) => item.event), [...WEBHOOK_EVENTS]);

  const reveal = await call(ctx, owner.token, "GET", "/settings/webhooks/" + hook.id + "/secret");
  assert.equal(reveal.status, 200);
  assert.equal(reveal.data.secret, secret);

  const renamed = await call(ctx, owner.token, "PATCH", "/settings/webhooks/" + hook.id, { name: "  Make   leads ", events: ["job.completed", "lead.created", "lead.created"], targetUrl: "https://hook.us1.make.com/abc123" });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(renamed.data.webhook.name, "Make leads");
  assert.deepEqual(renamed.data.webhook.events, ["lead.created", "job.completed"]);
  assert.equal(renamed.data.webhook.targetUrl, "https://hook.us1.make.com/abc123");
  const off = await call(ctx, owner.token, "PATCH", "/settings/webhooks/" + hook.id, { enabled: false });
  assert.equal(off.data.webhook.enabled, false);
  assert.deepEqual(off.data.webhook.events, ["lead.created", "job.completed"], "toggling keeps the other fields");
  assert.equal((await call(ctx, owner.token, "GET", "/settings/webhooks/" + hook.id + "/secret")).data.secret, secret, "editing never changes the secret");

  const rotated = await call(ctx, owner.token, "POST", "/settings/webhooks/" + hook.id + "/rotate-secret");
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.data.secret, secret);
  assert.match(rotated.data.secret, /^whsec_[0-9a-f]{48}$/);
  assert.equal(JSON.stringify(rotated.data.webhook).includes(rotated.data.secret), false);
  assert.equal((await call(ctx, owner.token, "GET", "/settings/webhooks/" + hook.id + "/secret")).data.secret, rotated.data.secret);

  // Validation.
  for (const body of [{ name: "", targetUrl: URL1, events: ["lead.created"] }, { name: "x".repeat(61), targetUrl: URL1, events: ["lead.created"] }, { name: "A", targetUrl: URL1, events: [] }, { name: "A", targetUrl: URL1, events: ["webhook.test"] }, { name: "A", targetUrl: URL1, events: ["lead.deleted"] }, { name: "A", targetUrl: URL1 }]) {
    assert.equal((await call(ctx, owner.token, "POST", "/settings/webhooks", body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await call(ctx, owner.token, "PATCH", "/settings/webhooks/" + hook.id, { events: [] })).status, 400);
  assert.equal((await call(ctx, owner.token, "PATCH", "/settings/webhooks/owh_missing", { enabled: true })).status, 404);

  // Ten at most.
  for (let i = 1; i < 10; i += 1) await createHook(ctx, owner.token, { name: "Extra " + i });
  const eleventh = await call(ctx, owner.token, "POST", "/settings/webhooks", { name: "Too many", targetUrl: URL1, events: ["lead.created"] });
  assert.equal(eleventh.status, 409);
  assert.equal(eleventh.data.error.code, "TOO_MANY");

  // Delete removes the webhook and its delivery history.
  await call(ctx, owner.token, "POST", "/settings/webhooks/" + hook.id + "/test");
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbound_webhook_deliveries WHERE webhook_id = ?", hook.id)?.n, 1);
  assert.equal((await call(ctx, owner.token, "DELETE", "/settings/webhooks/" + hook.id)).status, 200);
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbound_webhook_deliveries WHERE webhook_id = ?", hook.id)?.n, 0);
  assert.equal((await call(ctx, owner.token, "GET", "/settings/webhooks/" + hook.id + "/deliveries")).status, 404);
});

/* ----------------------------------------------------------------- RBAC + isolation + demo */

test("RBAC: owner and office staff manage webhooks; crew gets 403 on everything; signed-out gets 401; another company can't see or touch them", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, FORTRESS_OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crewLead = await login(ctx.app, ADAM);
  const crewMember = await login(ctx.app, JUSTIN);
  const { hook } = await createHook(ctx, owner.token);

  for (const crew of [crewLead, crewMember]) {
    for (const [method, path, body] of [
      ["GET", "/settings/webhooks", undefined],
      ["POST", "/settings/webhooks", { name: "Nope", targetUrl: URL1, events: ["lead.created"] }],
      ["PATCH", "/settings/webhooks/" + hook.id, { enabled: false }],
      ["DELETE", "/settings/webhooks/" + hook.id, undefined],
      ["POST", "/settings/webhooks/" + hook.id + "/rotate-secret", undefined],
      ["GET", "/settings/webhooks/" + hook.id + "/secret", undefined],
      ["POST", "/settings/webhooks/" + hook.id + "/test", undefined],
      ["GET", "/settings/webhooks/" + hook.id + "/deliveries", undefined],
    ] as const) {
      const denied = await call(ctx, crew.token, method, path, body);
      assert.equal(denied.status, 403, method + " " + path);
      assert.equal(denied.text.includes("whsec_"), false);
    }
  }
  assert.equal(sent.length, 0, "crew can't make the server send anything");
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbound_webhooks")?.n, 1, "crew changed nothing");
  assert.equal((await call(ctx, null, "GET", "/settings/webhooks")).status, 401);
  assert.equal((await call(ctx, null, "POST", "/settings/webhooks", { name: "x", targetUrl: URL1, events: ["lead.created"] })).status, 401);

  // Office staff (dispatcher) is allowed; their change is real.
  assert.equal((await call(ctx, dawn.token, "GET", "/settings/webhooks")).status, 200);
  assert.equal((await call(ctx, dawn.token, "PATCH", "/settings/webhooks/" + hook.id, { name: "Renamed by office" })).data.webhook.name, "Renamed by office");
  assert.equal((await call(ctx, dawn.token, "POST", "/settings/webhooks/" + hook.id + "/test")).status, 200);

  // Another company can't see or touch them by id.
  const other = await login(ctx.app, OWNER);
  assert.deepEqual((await call(ctx, other.token, "GET", "/settings/webhooks")).data.webhooks, []);
  for (const [method, path] of [["PATCH", "/settings/webhooks/" + hook.id], ["DELETE", "/settings/webhooks/" + hook.id], ["POST", "/settings/webhooks/" + hook.id + "/rotate-secret"], ["GET", "/settings/webhooks/" + hook.id + "/secret"], ["POST", "/settings/webhooks/" + hook.id + "/test"], ["GET", "/settings/webhooks/" + hook.id + "/deliveries"]] as const) {
    assert.equal((await call(ctx, other.token, method, path, method === "PATCH" ? { enabled: false } : undefined)).status, 404, method + " " + path);
  }
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbound_webhooks WHERE company_id = ?", SAMPLE)?.n, 0);
  assert.equal(one<{ name: string }>(ctx.db, "SELECT name FROM outbound_webhooks WHERE id = ?", hook.id)?.name, "Renamed by office");
  // The other company's events never reach this company's webhook.
  sent.length = 0;
  await call(ctx, other.token, "POST", "/leads", { firstName: "Other", lastName: "Lead", phone: "(850) 555-0123" });
  await flushWebhookDeliveries();
  assert.equal(sent.length, 0);

  // A dispatcher whose company-settings switch is turned off loses access too.
  run(ctx.db, "UPDATE users SET permissions_json = ? WHERE id = ?", JSON.stringify({ update_company: false }), dawn.user.id);
  assert.equal((await call(ctx, dawn.token, "GET", "/settings/webhooks")).status, 403);
  assert.equal((await call(ctx, dawn.token, "GET", "/settings/webhooks/" + hook.id + "/secret")).status, 403);
});

test("public demo: mutations and test pings are 403, nothing is ever sent for the demo company, even with a webhook row present", async () => {
  const ctx = createContext();
  const entered = await ctx.app.request("/auth/public-demo", { method: "POST" });
  assert.equal(entered.status, 200);
  const demo = (await entered.json()) as { token: string };
  const readList = await call(ctx, demo.token, "GET", "/settings/webhooks");
  assert.equal(readList.status, 200);
  assert.deepEqual(readList.data.webhooks, []);
  assert.equal(publicDemoBlockedReason("GET", "/settings/webhooks"), null);
  for (const [method, path] of [["POST", "/settings/webhooks"], ["PATCH", "/settings/webhooks/owh_x"], ["DELETE", "/settings/webhooks/owh_x"], ["POST", "/settings/webhooks/owh_x/test"], ["POST", "/settings/webhooks/owh_x/rotate-secret"]] as const) assert.ok(publicDemoBlockedReason(method, path), method + " " + path);
  for (const [method, path, body] of [
    ["POST", "/settings/webhooks", { name: "Demo", targetUrl: URL1, events: ["lead.created"] }],
    ["PATCH", "/settings/webhooks/owh_x", { enabled: false }],
    ["DELETE", "/settings/webhooks/owh_x", undefined],
    ["POST", "/settings/webhooks/owh_x/rotate-secret", undefined],
    ["POST", "/settings/webhooks/owh_x/test", undefined],
  ] as const) {
    const denied = await call(ctx, demo.token, method, path, body);
    assert.equal(denied.status, 403, method + " " + path);
    assert.equal(denied.data.error.code, "PUBLIC_DEMO_LOCKED");
  }
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbound_webhooks WHERE company_id = ?", PUBLIC_DEMO_COMPANY_ID)?.n, 0);
  // Even a row planted straight in the table stays silent: the demo never sends.
  run(ctx.db, "INSERT INTO outbound_webhooks (id, company_id, name, target_url, signing_secret, events_json, enabled, created_at, updated_at) VALUES ('owh_planted', ?, 'Planted', ?, 'v1:x:y:z', ?, 1, ?, ?)", PUBLIC_DEMO_COMPANY_ID, URL1, JSON.stringify([...WEBHOOK_EVENTS]), "2026-12-12T00:00:00Z", "2026-12-12T00:00:00Z");
  const lead = await call(ctx, demo.token, "POST", "/leads", { firstName: "Demo", lastName: "Visitor", phone: "(850) 555-0188" });
  assert.equal(lead.status, 201);
  await flushWebhookDeliveries();
  assert.equal(sent.length, 0);
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbound_webhook_deliveries")?.n, 0);
});

/* ----------------------------------------------------------------- signing + headers */

test("every message is signed with HMAC-SHA256 over timestamp.body and carries the X-SPL headers", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const { hook, secret } = await createHook(ctx, owner.token, { events: ["lead.created"] });
  const lead = await call(ctx, owner.token, "POST", "/leads", { firstName: "Hmac", lastName: "Check", phone: "(850) 555-0144", email: "hmac@example.com", source: "Website" });
  assert.equal(lead.status, 201);
  await flushWebhookDeliveries();
  assert.equal(sent.length, 1);
  const request = sent[0]!;
  assert.equal(request.url.toString(), URL1);
  const body = bodyOf(request);
  assert.equal(request.headers["x-spl-event"], "lead.created");
  assert.equal(request.headers["x-spl-delivery-id"], body.id);
  assert.match(request.headers["x-spl-timestamp"]!, /^\d{10}$/);
  assert.equal(request.headers["content-type"], "application/json");
  const expected = "sha256=" + createHmac("sha256", secret).update(request.headers["x-spl-timestamp"] + "." + request.body).digest("hex");
  assert.equal(request.headers["x-spl-signature"], expected);
  assert.equal(signWebhookBody(secret, request.headers["x-spl-timestamp"]!, request.body), expected);
  // A different secret, a changed body or an old timestamp does not verify.
  assert.notEqual(signWebhookBody(secret + "x", request.headers["x-spl-timestamp"]!, request.body), expected);
  assert.notEqual(signWebhookBody(secret, request.headers["x-spl-timestamp"]!, request.body + " "), expected);
  assert.notEqual(signWebhookBody(secret, String(Number(request.headers["x-spl-timestamp"]) - 1), request.body), expected);
  // The payload.
  assert.equal(body.event, "lead.created");
  assert.equal(body.company.id, SAMPLE);
  assert.equal(body.data.lead.firstName, "Hmac");
  assert.equal(body.data.lead.email, "hmac@example.com");
  assert.equal(body.data.lead.source, "Website");
  assert.equal(request.body.includes(secret), false, "the secret is never in the message");
  // The delivery was logged with the same id, with no payload stored.
  const row = one<Record<string, unknown>>(ctx.db, "SELECT * FROM outbound_webhook_deliveries WHERE id = ?", body.id)!;
  assert.deepEqual([row.webhook_id, row.company_id, row.event, row.status_code, row.ok, row.error], [hook.id, SAMPLE, "lead.created", 200, 1, null]);
  assert.equal(typeof row.duration_ms, "number");
  assert.deepEqual(Object.keys(row).sort(), ["company_id", "created_at", "duration_ms", "error", "event", "id", "ok", "status_code", "webhook_id"]);
  // After rotating, new messages are signed with the new secret.
  const rotated = (await call(ctx, owner.token, "POST", "/settings/webhooks/" + hook.id + "/rotate-secret")).data.secret as string;
  await call(ctx, owner.token, "POST", "/leads", { firstName: "After", lastName: "Rotate", phone: "(850) 555-0145" });
  await flushWebhookDeliveries();
  const second = sent[1]!;
  assert.equal(second.headers["x-spl-signature"], signWebhookBody(rotated, second.headers["x-spl-timestamp"]!, second.body));
  assert.notEqual(second.headers["x-spl-signature"], signWebhookBody(secret, second.headers["x-spl-timestamp"]!, second.body));
});

/* ----------------------------------------------------------------- events from the real flows */

test("events fire from the real flows: lead (manual, web form), estimate sent / approved, job scheduled / rescheduled / completed, invoice paid", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  await createHook(ctx, owner.token);
  const settle = async () => {
    await flushWebhookDeliveries();
    return sent.splice(0).map(bodyOf);
  };

  // Lead: created by hand and by the website form.
  await call(ctx, owner.token, "POST", "/leads", { firstName: "Manual", lastName: "Lead", phone: "(850) 555-0150" });
  let got = await settle();
  assert.deepEqual(got.map((m) => m.event), ["lead.created"]);
  assert.equal(got[0]!.data.lead.firstName, "Manual");
  await call(ctx, owner.token, "GET", "/settings/web-form");
  const token = one<{ web_form_token: string }>(ctx.db, "SELECT web_form_token FROM companies WHERE id = ?", SAMPLE)!.web_form_token;
  const form = await ctx.app.request("/webhooks/web-form/" + SAMPLE + "?token=" + encodeURIComponent(token), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Web Visitor", phone: "(850) 555-0151", email: "web@example.com", message: "Need a quote" }) });
  assert.equal(form.status, 201);
  got = await settle();
  assert.deepEqual(got.map((m) => m.event), ["lead.created"]);
  assert.equal(got[0]!.data.lead.firstName, "Web");

  // Estimate sent, then approved by the customer.
  const est = (await call(ctx, owner.token, "GET", "/estimates/est_casey")).data.estimate as { id: string; options: { id: string }[] };
  const sentRes = await call(ctx, owner.token, "POST", "/estimates/est_casey/send", { email: false, text: false });
  assert.equal(sentRes.status, 200, sentRes.text);
  got = await settle();
  assert.deepEqual(got.map((m) => m.event), ["estimate.sent"]);
  assert.equal(got[0]!.data.estimate.number.length > 0, true);
  assert.equal(typeof got[0]!.data.estimate.total, "number");
  assert.equal("cost" in got[0]!.data.estimate || "profit" in got[0]!.data.estimate || "privateNotes" in got[0]!.data.estimate || "publicToken" in got[0]!.data.estimate, false, "no cost, profit, private notes or customer link leaves");
  await call(ctx, owner.token, "PATCH", "/estimates/est_casey", { depositAmount: 600 });
  const approved = await ctx.app.request("/public/estimates/pubcaseysample/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ optionId: est.options[0]!.id, signerName: "Casey Sample" }) });
  assert.equal(approved.status, 200);
  got = await settle();
  assert.deepEqual(got.map((m) => m.event), ["estimate.approved"]);
  assert.equal(got[0]!.data.estimate.approvedBy, "Casey Sample");
  assert.ok(got[0]!.data.estimate.approvedAt);
  assert.equal(got[0]!.data.estimate.customer.firstName.length > 0, true);

  // Invoice paid: a partial payment sends nothing, the payment that settles it sends once.
  const copy = (await call(ctx, owner.token, "POST", "/estimates/est_casey/copy")).data as { jobId: string };
  assert.ok(copy.jobId);
  await settle();
  const invoice = await call(ctx, owner.token, "POST", "/jobs/" + copy.jobId + "/invoice");
  assert.equal(invoice.status, 201, invoice.text);
  const invoiceId = invoice.data.invoice.id as string;
  const balance = Number(invoice.data.invoice.balance ?? invoice.data.invoice.total);
  assert.ok(balance > 100);
  assert.equal((await call(ctx, owner.token, "POST", "/invoices/" + invoiceId + "/payments", { method: "cash", amount: 100 })).status, 201);
  assert.deepEqual(await settle(), []);
  assert.equal((await call(ctx, owner.token, "POST", "/invoices/" + invoiceId + "/payments", { method: "check", checkNumber: "1001" })).status, 201);
  got = await settle();
  assert.deepEqual(got.map((m) => m.event), ["invoice.paid"]);
  assert.equal(got[0]!.data.invoice.id, invoiceId);
  assert.ok(got[0]!.data.invoice.paidAt);
});

test("job events from the real flows: scheduled on create, rescheduled by edit and by calendar drag, completed once", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, FORTRESS_OWNER);
  await createHook(ctx, owner.token);
  const settle = async () => {
    await flushWebhookDeliveries();
    return sent.splice(0).map(bodyOf);
  };
  let got: ReturnType<typeof bodyOf>[];
  // Job scheduled (created with a time), rescheduled by PATCH, then completed.
  const created = await call(ctx, owner.token, "POST", "/jobs", { firstName: "Sched", lastName: "Case", phone: "(850) 555-0152", address1: "1 Test St", city: "Mobile", state: "AL", scheduledStart: "2026-12-20T15:00:00.000Z", scheduledEnd: "2026-12-20T17:00:00.000Z" });
  assert.equal(created.status, 201, created.text);
  const jobId = created.data.job.id as string;
  got = await settle();
  assert.deepEqual(got.map((m) => m.event), ["job.scheduled"]);
  assert.equal(got[0]!.data.rescheduled, false);
  assert.equal(got[0]!.data.job.id, jobId);
  assert.equal(got[0]!.data.job.scheduledStart, "2026-12-20T15:00:00.000Z");
  const moved = await call(ctx, owner.token, "PATCH", "/jobs/" + jobId, { scheduledStart: "2026-12-21T15:00:00.000Z", scheduledEnd: "2026-12-21T17:00:00.000Z" });
  assert.equal(moved.status, 200, moved.text);
  got = await settle();
  assert.deepEqual(got.map((m) => m.event), ["job.scheduled"]);
  assert.equal(got[0]!.data.rescheduled, true);
  // A save that doesn't change the time sends nothing.
  await call(ctx, owner.token, "PATCH", "/jobs/" + jobId, { salesNotes: "Gate is on the left" });
  assert.deepEqual(await settle(), []);
  // The calendar drag-and-drop counts as a reschedule too.
  const drag = await call(ctx, owner.token, "POST", "/calendar/move", { kind: "job", id: jobId, startsAt: "2026-12-22T15:00:00.000Z", endsAt: "2026-12-22T17:00:00.000Z" });
  assert.equal(drag.status, 200, drag.text);
    got = await settle();
    assert.deepEqual(got.map((m) => m.event), ["job.scheduled"]);
    assert.equal(got[0]!.data.rescheduled, true);
  const done = await call(ctx, owner.token, "POST", "/jobs/" + jobId + "/complete", { override: true, notifyCustomer: false });
  assert.equal(done.status, 200, done.text);
  got = await settle();
  assert.deepEqual(got.map((m) => m.event), ["job.completed"]);
  assert.equal(got[0]!.data.job.status, "complete");
  assert.ok(got[0]!.data.job.completedAt);
  // Completing twice sends nothing more.
  await call(ctx, owner.token, "POST", "/jobs/" + jobId + "/complete", { override: true, notifyCustomer: false });
  assert.deepEqual(await settle(), []);

});

test("the other real doors fire too: GoHighLevel job webhook, Copy to job approving an estimate, duplicate job, marketplace email lead", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, FORTRESS_OWNER);
  await createHook(ctx, owner.token);
  const settle = async () => {
    await flushWebhookDeliveries();
    return sent.splice(0).map(bodyOf);
  };
  // GoHighLevel "Job Scheduled" webhook creates a job on a date.
  const hook = await postWebhook(ctx.app, scheduledPayload());
  assert.equal(hook.status, 200);
  let got = await settle();
  assert.deepEqual(got.map((m) => m.event), ["job.scheduled"]);
  assert.equal(got[0]!.data.rescheduled, false);
  const jobId = got[0]!.data.job.id as string;
  // The same webhook again with the same time changes nothing for the receiver.
  await postWebhook(ctx.app, scheduledPayload());
  assert.deepEqual(await settle(), []);
  // Duplicating a scheduled job schedules the copy.
  const dup = await call(ctx, owner.token, "POST", "/jobs/" + jobId + "/duplicate", { scheduledStart: "2026-12-30T15:00:00.000Z" });
  assert.equal(dup.status, 201, dup.text);
  got = await settle();
  assert.deepEqual(got.map((m) => m.event), ["job.scheduled"]);
  assert.equal(got[0]!.data.job.id, dup.data.job.id);
  // Copy to job approves an unapproved estimate once; a second copy does not repeat it.
  const estimates = (await call(ctx, owner.token, "GET", "/estimates")).data.estimates as { id: string; status: string; jobId: string | null }[];
  const open = estimates.find((item) => !item.jobId && item.status !== "customer_approved" && item.status !== "pro_approved");
  assert.ok(open, "the seed has an open estimate");
  const copied = await call(ctx, owner.token, "POST", "/estimates/" + open!.id + "/copy");
  assert.equal(copied.status, 200, copied.text);
  got = await settle();
  assert.deepEqual(got.map((m) => m.event), ["estimate.approved"]);
  assert.equal(got[0]!.data.estimate.id, open!.id);
  await call(ctx, owner.token, "POST", "/estimates/" + open!.id + "/copy");
  assert.deepEqual(await settle(), []);
});

test("only the events a webhook picked are sent, disabled webhooks are silent, and each webhook gets its own copy", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const a = await createHook(ctx, owner.token, { name: "Leads only", events: ["lead.created"], targetUrl: "https://hooks.zapier.com/hooks/catch/1/a/" });
  const b = await createHook(ctx, owner.token, { name: "Everything", targetUrl: "https://hook.us1.make.com/b" });
  const c = await createHook(ctx, owner.token, { name: "Paused", events: ["lead.created"], enabled: false, targetUrl: "https://n8n.example.com/webhook/c" });
  await call(ctx, owner.token, "POST", "/leads", { firstName: "One", lastName: "Lead", phone: "(850) 555-0160" });
  await call(ctx, owner.token, "POST", "/estimates/est_casey/send", { email: false, text: false });
  await flushWebhookDeliveries();
  const byUrl = (fragment: string) => sent.filter((request) => request.url.toString().includes(fragment)).map((request) => request.headers["x-spl-event"]);
  assert.deepEqual(byUrl("/1/a/"), ["lead.created"]);
  assert.deepEqual(byUrl("make.com"), ["lead.created", "estimate.sent"]);
  assert.deepEqual(byUrl("n8n.example.com"), []);
  // Each webhook signs with its own secret.
  for (const request of sent) {
    const hook = request.url.toString().includes("make.com") ? b : a;
    assert.equal(request.headers["x-spl-signature"], signWebhookBody(hook.secret, request.headers["x-spl-timestamp"]!, request.body));
  }
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbound_webhook_deliveries WHERE webhook_id = ?", c.hook.id)?.n, 0);
  // Turning the paused one on and a fresh event sends to it.
  await call(ctx, owner.token, "PATCH", "/settings/webhooks/" + c.hook.id, { enabled: true });
  sent.length = 0;
  await call(ctx, owner.token, "POST", "/leads", { firstName: "Two", lastName: "Lead", phone: "(850) 555-0161" });
  await flushWebhookDeliveries();
  assert.equal(sent.filter((request) => request.url.toString().includes("n8n.example.com")).length, 1);
});

/* ----------------------------------------------------------------- test ping + log */

test("Send test: one signed webhook.test ping, awaited, logged, works while paused, and shows a failure plainly", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const { hook, secret } = await createHook(ctx, owner.token, { events: ["lead.created"], enabled: false });
  const ok = await call(ctx, owner.token, "POST", "/settings/webhooks/" + hook.id + "/test");
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.data.delivery.event, ok.data.delivery.ok, ok.data.delivery.statusCode, ok.data.delivery.error], ["webhook.test", true, 200, null]);
  assert.equal(sent.length, 1);
  const message = bodyOf(sent[0]!);
  assert.equal(message.event, "webhook.test");
  assert.equal(message.id, ok.data.delivery.id);
  assert.equal(sent[0]!.headers["x-spl-event"], "webhook.test");
  assert.equal(sent[0]!.headers["x-spl-signature"], signWebhookBody(secret, sent[0]!.headers["x-spl-timestamp"]!, sent[0]!.body));
  assert.equal(message.data.webhookId, hook.id);

  answer = async () => ({ status: 500 });
  const bad = await call(ctx, owner.token, "POST", "/settings/webhooks/" + hook.id + "/test");
  assert.equal(bad.status, 200, "the ping itself worked; the endpoint answered badly");
  assert.deepEqual([bad.data.delivery.ok, bad.data.delivery.statusCode], [false, 500]);
  assert.match(bad.data.delivery.error, /HTTP 500/);
  answer = async () => ({ status: 302 });
  assert.equal((await call(ctx, owner.token, "POST", "/settings/webhooks/" + hook.id + "/test")).data.delivery.ok, false, "redirects are not followed or counted as success");
  answer = async () => {
    throw new Error("connect ECONNREFUSED");
  };
  const refused = await call(ctx, owner.token, "POST", "/settings/webhooks/" + hook.id + "/test");
  assert.equal(refused.data.delivery.ok, false);
  assert.equal(refused.data.delivery.statusCode, null);
  assert.match(refused.data.delivery.error, /ECONNREFUSED/);

  const log = (await call(ctx, owner.token, "GET", "/settings/webhooks/" + hook.id + "/deliveries")).data.deliveries as { event: string; ok: boolean }[];
  assert.equal(log.length, 4);
  assert.equal(log[0]!.ok, false, "newest first");
  assert.equal(log[3]!.ok, true);
  const listed = (await call(ctx, owner.token, "GET", "/settings/webhooks")).data.webhooks[0] as Hook;
  assert.equal(listed.lastDelivery?.ok, false);
  assert.equal(listed.lastDelivery?.event, "webhook.test");
});

test("delivery history is pruned to the newest 50 per webhook and never touches another webhook's log", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const a = await createHook(ctx, owner.token, { name: "A" });
  const b = await createHook(ctx, owner.token, { name: "B", targetUrl: "https://hook.us1.make.com/b" });
  await call(ctx, owner.token, "POST", "/settings/webhooks/" + b.hook.id + "/test");
  let lastId = "";
  for (let i = 0; i < DELIVERIES_KEPT + 8; i += 1) lastId = (await call(ctx, owner.token, "POST", "/settings/webhooks/" + a.hook.id + "/test")).data.delivery.id as string;
  const count = (id: string) => one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbound_webhook_deliveries WHERE webhook_id = ?", id)!.n;
  assert.equal(count(a.hook.id), DELIVERIES_KEPT);
  assert.equal(count(b.hook.id), 1);
  const log = (await call(ctx, owner.token, "GET", "/settings/webhooks/" + a.hook.id + "/deliveries")).data.deliveries as { id: string }[];
  assert.equal(log.length, DELIVERIES_KEPT);
  assert.equal(log[0]!.id, lastId, "the newest delivery is kept");
});

/* ----------------------------------------------------------------- never blocks or breaks the app */

test("a slow, hanging or broken endpoint never slows or breaks the request that caused the event; the failure only lands in the log", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const { hook } = await createHook(ctx, owner.token, { events: ["lead.created"] });
  // 1. An endpoint that never answers: the lead is saved right away, and the delivery gives up at the timeout.
  setWebhookRuntimeForTests({ timeoutMs: 80, send: async () => new Promise(() => undefined) });
  const started = Date.now();
  const lead = await call(ctx, owner.token, "POST", "/leads", { firstName: "Hang", lastName: "Case", phone: "(850) 555-0170" });
  const elapsed = Date.now() - started;
  assert.equal(lead.status, 201);
  assert.ok(elapsed < 70, "the request did not wait for the webhook (took " + elapsed + "ms)");
  assert.ok(one(ctx.db, "SELECT id FROM leads WHERE id = ?", lead.data.lead.id), "the lead is saved");
  await flushWebhookDeliveries();
  let last = one<{ ok: number; error: string }>(ctx.db, "SELECT ok, error FROM outbound_webhook_deliveries WHERE webhook_id = ? ORDER BY rowid DESC", hook.id)!;
  assert.equal(last.ok, 0);
  assert.match(last.error, /Timed out/);
  // 2. An endpoint that throws.
  setWebhookRuntimeForTests({ timeoutMs: 8000, send: async () => { throw new Error("socket hang up"); } });
  assert.equal((await call(ctx, owner.token, "POST", "/leads", { firstName: "Throw", lastName: "Case", phone: "(850) 555-0171" })).status, 201);
  await flushWebhookDeliveries();
  last = one<{ ok: number; error: string }>(ctx.db, "SELECT ok, error FROM outbound_webhook_deliveries WHERE webhook_id = ? ORDER BY rowid DESC", hook.id)!;
  assert.match(last.error, /socket hang up/);
  // 3. A damaged saved secret (can't be decrypted): logged, nothing sent, the app carries on.
  setWebhookRuntimeForTests({ send: async (request) => { sent.push(request); return { status: 200 }; } });
  sent.length = 0;
  run(ctx.db, "UPDATE outbound_webhooks SET signing_secret = 'garbage' WHERE id = ?", hook.id);
  assert.equal((await call(ctx, owner.token, "POST", "/leads", { firstName: "Bad", lastName: "Secret", phone: "(850) 555-0172" })).status, 201);
  await flushWebhookDeliveries();
  assert.equal(sent.length, 0);
  assert.equal(one<{ ok: number }>(ctx.db, "SELECT ok FROM outbound_webhook_deliveries WHERE webhook_id = ? ORDER BY rowid DESC", hook.id)!.ok, 0);
  // 4. Damaged events data on a row can't break anything either.
  run(ctx.db, "UPDATE outbound_webhooks SET events_json = '{not json' WHERE id = ?", hook.id);
  assert.equal((await call(ctx, owner.token, "POST", "/leads", { firstName: "Bad", lastName: "Events", phone: "(850) 555-0173" })).status, 201);
  // 5. The webhook deleted while a message is in flight: no crash.
  run(ctx.db, "UPDATE outbound_webhooks SET events_json = ? WHERE id = ?", JSON.stringify(["lead.created"]), hook.id);
  setWebhookRuntimeForTests({ send: async () => { run(ctx.db, "DELETE FROM outbound_webhook_deliveries WHERE webhook_id = ?", hook.id); run(ctx.db, "DELETE FROM outbound_webhooks WHERE id = ?", hook.id); return { status: 200 }; } });
  assert.equal((await call(ctx, owner.token, "POST", "/leads", { firstName: "Gone", lastName: "Hook", phone: "(850) 555-0174" })).status, 201);
  await flushWebhookDeliveries();
  // 6. With no webhooks at all, events do nothing and cost nothing.
  assert.equal((await call(ctx, owner.token, "POST", "/leads", { firstName: "None", lastName: "Left", phone: "(850) 555-0175" })).status, 201);
});

test("an event whose change was rolled back or whose record is gone sends nothing", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  await createHook(ctx, owner.token, { events: ["lead.created"] });
  const { emitWebhookEvent } = await import("../src/services/outboundWebhooks");
  emitWebhookEvent(ctx.db, SAMPLE, "lead.created", { kind: "lead", id: "lead_that_never_existed" });
  await flushWebhookDeliveries();
  assert.equal(sent.length, 0);
});

/* ----------------------------------------------------------------- migration + isolation */

function fingerprint(db: DB, companyId: string): string {
  const hash = createHash("sha256");
  const tables = many<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'outbound_webhook%' ORDER BY name");
  for (const { name } of tables) {
    const cols = many<{ name: string }>(db, 'PRAGMA table_info("' + name + '")').map((c) => c.name);
    const where = name === "companies" ? " WHERE id = '" + companyId + "'" : cols.includes("company_id") ? " WHERE company_id = '" + companyId + "'" : null;
    if (!where) continue;
    hash.update(name + JSON.stringify(many(db, 'SELECT * FROM "' + name + '"' + where + " ORDER BY rowid")));
  }
  return hash.digest("hex");
}

test("migration is additive and idempotent: two empty tables, Fortress and every other company's rows byte-for-byte unchanged", async () => {
  const ctx = createContext();
  const names = many<{ name: string }>(ctx.db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'outbound_webhook%' ORDER BY name").map((row) => row.name);
  assert.deepEqual(names, ["outbound_webhook_deliveries", "outbound_webhooks"]);
  const columns = (table: string) => many<{ name: string }>(ctx.db, 'PRAGMA table_info("' + table + '")').map((c) => c.name).sort();
  assert.deepEqual(columns("outbound_webhooks"), ["company_id", "created_at", "enabled", "events_json", "id", "name", "signing_secret", "target_url", "updated_at"]);
  assert.deepEqual(columns("outbound_webhook_deliveries"), ["company_id", "created_at", "duration_ms", "error", "event", "id", "ok", "status_code", "webhook_id"]);
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbound_webhooks")?.n, 0);
  const before = { fortress: fingerprint(ctx.db, IDS.company), sample: fingerprint(ctx.db, SAMPLE), demo: fingerprint(ctx.db, PUBLIC_DEMO_COMPANY_ID) };
  migrate(ctx.db);
  migrate(ctx.db);
  assert.deepEqual({ fortress: fingerprint(ctx.db, IDS.company), sample: fingerprint(ctx.db, SAMPLE), demo: fingerprint(ctx.db, PUBLIC_DEMO_COMPANY_ID) }, before);
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbound_webhooks")?.n, 0);
  // Existing data (with webhooks present) survives another migrate.
  const owner = await login(ctx.app, OWNER);
  const { hook } = await createHook(ctx, owner.token);
  await call(ctx, owner.token, "POST", "/settings/webhooks/" + hook.id + "/test");
  migrate(ctx.db);
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbound_webhooks")?.n, 1);
  assert.equal(one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM outbound_webhook_deliveries")?.n, 1);
  assert.equal(one<{ n: number }>(ctx.db, "PRAGMA foreign_key_check")?.n ?? 0, 0);
});

test("Fortress is untouched by another company using webhooks: its rows don't change and nothing is sent for its events", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  await createHook(ctx, owner.token);
  // Managing webhooks changes only the two webhook tables.
  const before = fingerprint(ctx.db, IDS.company);
  const hooks = (await call(ctx, owner.token, "GET", "/settings/webhooks")).data.webhooks as Hook[];
  await call(ctx, owner.token, "POST", "/settings/webhooks/" + hooks[0]!.id + "/test");
  assert.equal(fingerprint(ctx.db, IDS.company), before);
  // Fortress, with no webhooks, behaves exactly as before: the lead is created and nothing is sent.
  sent.length = 0;
  assert.equal((await call(ctx, dawn.token, "POST", "/leads", { firstName: "Fort", lastName: "Lead", phone: "(850) 555-0199" })).status, 201);
  await flushWebhookDeliveries();
  assert.equal(sent.length, 0);
  assert.equal((await call(ctx, dawn.token, "GET", "/settings/webhooks")).status, 200, "Fortress's office can open the page; it is just empty");
});

test("the real HTTPS sender refuses private addresses at connect time (DNS-rebinding guard), plain http, and never follows a hostname to localhost", async () => {
  const base = { headers: {}, body: "{}", timeoutMs: 2000 };
  await assert.rejects(httpsSend({ ...base, url: new URL("https://localhost:9/hook") }), /private address/);
  await assert.rejects(httpsSend({ ...base, url: new URL("http://hooks.zapier.com/hook") }), /https/);
});
