/**
 * Go-live check (Dec 9, 2026): the LIVE GoHighLevel client against a fake GoHighLevel HTTP server.
 * globalThis.fetch is replaced for these tests: calls to services.leadconnectorhq.com are answered by the fake below and
 * anything else throws, so nothing can reach the real GoHighLevel (no texts, emails, contacts or opportunities).
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { FORTRESS_GHL, GHL_CUSTOM_FIELDS } from "@serviceprolink/shared";
import { createApp } from "../src/app";
import { migrate, one, openDatabase, run } from "../src/db";
import { LiveGhlClient } from "../src/ghl/live";
import { DAWN_EMAIL, IDS, seedFortress } from "../src/seed";
import { decryptSecret, encryptSecret } from "../src/services/ghlConnect";
import { recordCustomerSend } from "../src/services/office";
import { auth, login, postWebhook, scheduledPayload } from "./helpers";

const BASE = "https://services.leadconnectorhq.com";
const FORTRESS_PIT = "pit-fortress-fake-0001";

type Call = { method: string; path: string; auth: string | null; body: Record<string, unknown> | null };

function fakeGhl() {
  const calls: Call[] = [];
  const state = { failSendWith: 0 as number, rateLimitOnce: false };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(BASE)) throw new Error(`Unexpected network call in a test: ${url}`);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    const pathOnly = url.slice(BASE.length);
    calls.push({ method, path: pathOnly, auth: headers.get("authorization"), body });
    if (headers.get("version") !== "2021-07-28") return new Response("bad version", { status: 400 });
    if (method === "POST" && pathOnly === "/conversations/messages") {
      if (state.failSendWith) return new Response(JSON.stringify({ message: "Contact has no valid phone" }), { status: state.failSendWith });
      return Response.json({ messageId: `gm_${calls.length}`, conversationId: `gc_${String(body?.contactId)}` });
    }
    if (method === "PUT" && pathOnly.startsWith("/opportunities/")) {
      if (state.rateLimitOnce) {
        state.rateLimitOnce = false;
        return new Response("slow down", { status: 429 });
      }
      return Response.json({ opportunity: { id: pathOnly.split("/")[2] } });
    }
    if (method === "PUT" && pathOnly.startsWith("/contacts/")) return Response.json({ contact: {} });
    if (method === "POST" && /\/contacts\/[^/]+\/(notes|tags)$/.test(pathOnly)) return Response.json({});
    if (method === "GET" && pathOnly.startsWith("/opportunities/pipelines")) {
      return Response.json({ pipelines: [{ id: FORTRESS_GHL.pipelineId, name: "Field Management", stages: [{ id: FORTRESS_GHL.jobScheduledStageId, name: "Job Scheduled" }, { id: "stage_ip", name: "In Progress" }, { id: FORTRESS_GHL.jobCompletedStageId, name: "Job Completed" }] }] });
    }
    const fieldsMatch = /^\/locations\/[^/]+\/customFields\?model=(contact|opportunity)$/.exec(pathOnly);
    if (method === "GET" && fieldsMatch) {
      const model = fieldsMatch[1];
      return Response.json({ customFields: GHL_CUSTOM_FIELDS.map((field) => ({ id: `cf_${model}_${field.key}`, name: field.key, fieldKey: `${model}.${field.key}`, model })) });
    }
    if (method === "GET" && pathOnly.startsWith("/contacts/search/duplicate")) return Response.json({ contact: null });
    if (method === "POST" && pathOnly === "/contacts/upsert") return Response.json({ contact: { id: "contact_new" }, new: true });
    if (method === "GET" && pathOnly.startsWith("/contacts/")) return Response.json({ contact: { id: pathOnly.split("/")[2], firstName: "Remote", lastName: "Person", phone: "+18505550199" } });
    return new Response("not found", { status: 404 });
  };
  return { calls, state, fetchImpl, sends: () => calls.filter((call) => call.method === "POST" && call.path === "/conversations/messages") };
}

function withEnv(values: Record<string, string | undefined>) {
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(values)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function liveContext() {
  const fake = fakeGhl();
  const realFetch = globalThis.fetch;
  globalThis.fetch = fake.fetchImpl;
  const restoreEnv = withEnv({ GHL_LOCATION_ID: FORTRESS_GHL.locationId, GHL_ALLOW_OUTBOUND: undefined, DEMO_MODE: undefined, GHL_TOKEN_KEY: undefined });
  const db = openDatabase(":memory:");
  migrate(db);
  const now = { value: new Date("2026-10-22T15:00:00.000Z") };
  seedFortress(db, { inProgressStageId: "stage_in_progress_test", now: now.value, webhookSecret: "test-webhook-secret" });
  const ghl = new LiveGhlClient({ token: FORTRESS_PIT, locationId: FORTRESS_GHL.locationId, sleepImpl: async () => {} });
  const uploadDir = mkdtempSync(path.join(tmpdir(), "spl-ghl-"));
  const deps = { db, ghl, now: () => now.value, uploadDir, authSecret: "test-secret", publicApiUrl: "http://api.test", publicWebUrl: "http://web.test" };
  const app = createApp(deps);
  const done = () => {
    globalThis.fetch = realFetch;
    restoreEnv();
  };
  return { db, app, now, fake, deps, done };
}

test("live GHL (fake server): outbound gate — off, company switch off, and the demo never POST a text", async () => {
  const ctx = liveContext();
  try {
    const created = (await (await postWebhook(ctx.app, scheduledPayload())).json()) as { jobId: string; sms: string };
    assert.equal(created.sms, "skipped", "GHL_ALLOW_OUTBOUND unset: the job-scheduled text is not sent");
    assert.equal(ctx.fake.sends().length, 0);
    const dawn = await login(ctx.app, DAWN_EMAIL);
    const text = (body: string) => ctx.app.request(`/jobs/${created.jobId}/messages`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ body }) });

    process.env.GHL_ALLOW_OUTBOUND = "1";
    run(ctx.db, `UPDATE companies SET ghl_direct_send = 0 WHERE id = ?`, IDS.company);
    const off = (await (await text("Switch off")).json()) as { message?: { status: string }; status?: string };
    assert.notEqual(JSON.stringify(off).includes('"sent"'), true, JSON.stringify(off));
    assert.equal(ctx.fake.sends().length, 0, "company switch off: nothing posted");

    run(ctx.db, `UPDATE companies SET ghl_direct_send = 1 WHERE id = ?`, IDS.company);
    process.env.DEMO_MODE = "1";
    await text("Demo server");
    assert.equal(ctx.fake.sends().length, 0, "DEMO_MODE=1: nothing posted even with both switches on");
    delete process.env.DEMO_MODE;

    const on = await text("Crew is on the way");
    assert.ok(on.status < 300, String(on.status));
    const sends = ctx.fake.sends();
    assert.equal(sends.length, 1, "both switches on: exactly one POST");
    assert.equal(sends[0].auth, `Bearer ${FORTRESS_PIT}`);
    assert.equal(sends[0].body?.type, "SMS");
    assert.equal(sends[0].body?.contactId, "contact_sam");
    assert.equal(sends[0].body?.fromNumber, FORTRESS_GHL.smsFromNumber);
    assert.match(String(sends[0].body?.message), /Crew is on the way/);
  } finally {
    ctx.done();
  }
});

test("live GHL (fake server): estimate/invoice outbox texts and emails go to the customer's GHL contact; a refusal is 'failed', not 'sent'", async () => {
  const ctx = liveContext();
  try {
    const created = (await (await postWebhook(ctx.app, scheduledPayload())).json()) as { jobId: string };
    const customerId = one<{ customer_id: string }>(ctx.db, `SELECT customer_id FROM jobs WHERE id = ?`, created.jobId)!.customer_id;
    process.env.GHL_ALLOW_OUTBOUND = "1";
    run(ctx.db, `UPDATE companies SET ghl_direct_send = 1 WHERE id = ?`, IDS.company);
    const base = { companyId: IDS.company, estimateId: null, customerId, subject: null, html: null, attachmentName: null, actorId: null };

    const sms = await recordCustomerSend(ctx.deps, { ...base, channel: "text", to: "+18505550144", body: "Your invoice: http://pay.test/x" });
    assert.equal(sms.status, "sent");
    const email = await recordCustomerSend(ctx.deps, { ...base, channel: "email", to: "sam@example.com", subject: "Invoice INV-1", body: "Pay here", html: "<p>Pay here</p>", transactional: true });
    assert.equal(email.status, "sent");
    const sends = ctx.fake.sends();
    assert.equal(sends.length, 2);
    assert.equal(sends[0].body?.contactId, "contact_sam", "the text goes to the customer's GHL contact, not an estimate id");
    assert.equal(sends[0].body?.fromNumber, FORTRESS_GHL.smsFromNumber);
    assert.equal(sends[1].body?.type, "Email");
    assert.equal(sends[1].body?.subject, "Invoice INV-1");
    assert.equal(sends[1].body?.html, "<p>Pay here</p>");
    assert.equal("emailTo" in (sends[1].body ?? {}), false, "main email: no emailTo override");

    // GoHighLevel refuses: the outbox row says failed with the reason, and the request does not throw.
    ctx.fake.state.failSendWith = 422;
    const refused = await recordCustomerSend(ctx.deps, { ...base, channel: "text", to: "+18505550144", body: "Will fail" });
    assert.equal(refused.status, "failed");
    assert.match(refused.reason ?? "", /GoHighLevel didn't accept it/);
    assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM outbox_messages WHERE id = ?`, refused.id)!.status, "failed");
    ctx.fake.state.failSendWith = 0;

    // No GHL contact yet: one is found or created in the company's own location, saved on the customer, then the text goes to it.
    run(ctx.db, `UPDATE customers SET ghl_contact_id = NULL WHERE id = ?`, customerId);
    const unlinked = await recordCustomerSend(ctx.deps, { ...base, channel: "text", to: "+18505550144", body: "No contact yet" });
    assert.equal(unlinked.status, "sent", String(unlinked.reason));
    assert.equal(one<{ ghl_contact_id: string }>(ctx.db, `SELECT ghl_contact_id FROM customers WHERE id = ?`, customerId)!.ghl_contact_id, "contact_new");
    assert.equal(ctx.fake.sends().at(-1)?.body?.contactId, "contact_new");
    run(ctx.db, `UPDATE customers SET ghl_contact_id = NULL WHERE id = ?`, customerId);
    const before = ctx.fake.sends().length;
    // Team alerts have no mail service: saved as a draft, never "sent".
    const team = await recordCustomerSend(ctx.deps, { ...base, customerId: null, team: true, channel: "email", to: "office@fortress.example", subject: "Estimate decision", body: "Approved" });
    assert.equal(team.status, "draft");
    assert.equal(ctx.fake.sends().length, before);

    // Opted out after the send was queued: blocked at delivery time.
    run(ctx.db, `UPDATE customers SET ghl_contact_id = 'contact_sam', sms_opted_out = 1 WHERE id = ?`, customerId);
    const stop = await recordCustomerSend(ctx.deps, { ...base, channel: "text", to: "+18505550144", body: "After STOP" });
    assert.equal(stop.status, "blocked");
    assert.equal(ctx.fake.sends().length, before);
  } finally {
    ctx.done();
  }
});

test("live GHL (fake server): stage moves and contact sync write the opportunity/contact with the company token (429 retried)", async () => {
  const ctx = liveContext();
  try {
    const created = (await (await postWebhook(ctx.app, scheduledPayload())).json()) as { jobId: string };
    const dawn = await login(ctx.app, DAWN_EMAIL);
    await ctx.app.request(`/jobs/${created.jobId}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ crewId: IDS.crew }) });
    // Read-only lookup (the API also runs it at startup): fills the custom-field ids from GoHighLevel. Without them live mode skips the contact write.
    const lookup = (await (await ctx.app.request("/settings/ghl-lookup", { method: "POST", headers: auth(dawn.token) })).json()) as { lookup: { unresolved: { contact: string[]; opportunity: string[] } } };
    assert.deepEqual(lookup.lookup.unresolved, { contact: [], opportunity: [] });
    assert.equal(ctx.fake.calls.filter((call) => call.path.includes("/customFields")).every((call) => call.method === "GET"), true);
    ctx.fake.state.rateLimitOnce = true;
    const adam = await login(ctx.app, "lukekeenum@gmail.com");
    const started = (await (await ctx.app.request(`/jobs/${created.jobId}/start`, { method: "POST", headers: auth(adam.token) })).json()) as { sync: { stageSynced: boolean } };
    assert.equal(started.sync.stageSynced, true);
    const opp = ctx.fake.calls.filter((call) => call.method === "PUT" && call.path === "/opportunities/opp_sam");
    assert.equal(opp.length, 2, "one 429 then the retry");
    assert.equal(opp[1].body?.pipelineStageId, "stage_in_progress_test");
    assert.equal(opp[1].auth, `Bearer ${FORTRESS_PIT}`);
    const contactPut = ctx.fake.calls.find((call) => call.method === "PUT" && call.path === "/contacts/contact_sam");
    assert.ok(contactPut, "contact custom fields written");
    assert.ok((contactPut.body?.customFields as { id: string }[]).every((field) => field.id.startsWith("cf_contact_")), "contact fields use contact ids, not opportunity ids");
    assert.ok((opp[1].body?.customFields as { id: string }[]).every((field) => field.id.startsWith("cf_opportunity_")));
    assert.equal(ctx.fake.calls.some((call) => /pipelines$|\/stages/.test(call.path) && call.method !== "GET"), false, "never creates pipelines or stages");
  } finally {
    ctx.done();
  }
});

test("live GHL (fake server): two contractors — each company's texts and syncs use its own token and location", async () => {
  const ctx = liveContext();
  try {
    process.env.GHL_ALLOW_OUTBOUND = "1";
    const signup = await ctx.app.request("/public/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ companyName: "Bayou Coatings", ownerName: "Bayou Owner", email: "owner@bayou.example", password: "correct horse battery", phone: "(251) 555-0177", city: "Mobile", state: "AL", postalCode: "36602", acceptTerms: true }),
    });
    const owner = (await signup.json()) as { token: string; companyId: string };
    assert.equal(signup.status, 201, JSON.stringify(owner));
    const save = await ctx.app.request("/settings/ghl-connection", { method: "PUT", headers: auth(owner.token), body: JSON.stringify({ locationId: "locBayouCoat01", token: "pit-bayou-fake-123456", fromNumber: "(251) 555-0111", outboundEnabled: true }) });
    assert.equal(save.status, 200, await save.clone().text());
    const tested = (await (await ctx.app.request("/settings/ghl-connection/test", { method: "POST", headers: auth(owner.token) })).json()) as { ok: boolean };
    assert.equal(tested.ok, true);
    assert.equal(ctx.fake.calls.at(-1)?.auth, "Bearer pit-bayou-fake-123456", "connection test uses Bayou's own token");
    assert.match(ctx.fake.calls.at(-1)?.path ?? "", /locationId=locBayouCoat01/);
    const secret = ((await (await ctx.app.request("/settings/ghl-connection/webhook-secret", { method: "POST", headers: auth(owner.token) })).json()) as { secret: string }).secret;

    // Fortress's secret can't post into Bayou's location; Bayou's secret can't post into Fortress's.
    const bayouPayload = scheduledPayload({ locationId: "locBayouCoat01", opportunity: { id: "opp_bayou", name: "Bayou garage", contactId: "contact_bayou", pipelineStageId: FORTRESS_GHL.jobScheduledStageId }, contact: { id: "contact_bayou", firstName: "Lee", lastName: "Bayou", phone: "(251) 555-0123" } });
    assert.equal((await postWebhook(ctx.app, bayouPayload, "test-webhook-secret")).status, 401);
    assert.equal((await postWebhook(ctx.app, scheduledPayload(), secret)).status, 401);
    const hook = (await (await postWebhook(ctx.app, bayouPayload, secret)).json()) as { jobId: string; sms: string };
    assert.equal(hook.sms, "sent", "Bayou: both switches on, job-scheduled text goes out");
    const bayouSends = ctx.fake.sends().filter((call) => call.body?.contactId === "contact_bayou");
    assert.equal(bayouSends.length, 1);
    assert.equal(bayouSends[0].auth, "Bearer pit-bayou-fake-123456");
    assert.equal(bayouSends[0].body?.fromNumber, "+12515550111");
    assert.equal(ctx.fake.calls.some((call) => call.auth === `Bearer ${FORTRESS_PIT}` && JSON.stringify(call).includes("bayou")), false, "Fortress's token never touches Bayou's records");
    assert.equal(one<{ company_id: string }>(ctx.db, `SELECT company_id FROM jobs WHERE id = ?`, hook.jobId)!.company_id, owner.companyId);

    // Fortress's own switch is off, so a Fortress job text stays local even though Bayou's is on.
    run(ctx.db, `UPDATE companies SET ghl_direct_send = 0 WHERE id = ?`, IDS.company);
    const fortress = (await (await postWebhook(ctx.app, scheduledPayload())).json()) as { sms: string };
    assert.equal(fortress.sms, "skipped");
    assert.equal(ctx.fake.sends().some((call) => call.body?.contactId === "contact_sam"), false);
  } finally {
    ctx.done();
  }
});

test("live GHL (fake server): inbound webhook needs the secret, lands in the Inbox once, and STOP blocks the next text", async () => {
  const ctx = liveContext();
  try {
    const created = (await (await postWebhook(ctx.app, scheduledPayload())).json()) as { jobId: string };
    ctx.now.value = new Date(ctx.now.value.getTime() + 60_000);
    const inbound = (body: string, id: string) => ({ type: "InboundMessage", locationId: FORTRESS_GHL.locationId, contactId: "contact_sam", messageId: id, body, direction: "inbound" });
    const noSecret = await ctx.app.request("/webhooks/ghl", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(inbound("hi", "m0")) });
    assert.equal(noSecret.status, 401);
    assert.equal((await postWebhook(ctx.app, inbound("hi", "m0"), "wrong")).status, 401);
    const post = (payload: unknown, delivery: string) => ctx.app.request("/webhooks/ghl", { method: "POST", headers: { "content-type": "application/json", "x-webhook-secret": "test-webhook-secret", "x-ghl-delivery": delivery }, body: JSON.stringify(payload) });
    const first = (await (await post(inbound("Is Thursday still good?", "m1"), "d1")).json()) as { action: string; jobId: string };
    assert.equal(first.action, "inbound_message");
    assert.equal(first.jobId, created.jobId);
    const again = (await (await post(inbound("Is Thursday still good?", "m1"), "d1")).json()) as { duplicate?: boolean };
    assert.equal(again.duplicate, true);
    assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM messages WHERE company_id = ? AND direction = 'inbound' AND body = 'Is Thursday still good?'`, IDS.company)!.n, 1);
    const dawn = await login(ctx.app, DAWN_EMAIL);
    const inbox = (await (await ctx.app.request("/conversations", { headers: auth(dawn.token) })).json()) as Record<string, unknown>;
    assert.match(JSON.stringify(inbox), /Is Thursday still good\?/);

    await post(inbound("STOP", "m2"), "d2");
    assert.equal(one<{ sms_opted_out: number }>(ctx.db, `SELECT sms_opted_out FROM customers WHERE ghl_contact_id = 'contact_sam'`)!.sms_opted_out, 1);
    process.env.GHL_ALLOW_OUTBOUND = "1";
    run(ctx.db, `UPDATE companies SET ghl_direct_send = 1 WHERE id = ?`, IDS.company);
    await ctx.app.request(`/jobs/${created.jobId}/messages`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ body: "After STOP" }) });
    assert.equal(ctx.fake.sends().length, 0, "opted-out customer is never texted");
  } finally {
    ctx.done();
  }
});

test("GHL_TOKEN_KEY: hex or base64 key encrypts tokens; a different key can't read them; a bad key is refused", () => {
  const restore = withEnv({ GHL_TOKEN_KEY: "11".repeat(32) });
  try {
    const stored = encryptSecret("pit-secret-value-xyz");
    assert.ok(!stored.includes("pit-secret"));
    assert.equal(decryptSecret(stored), "pit-secret-value-xyz");
    process.env.GHL_TOKEN_KEY = Buffer.alloc(32, 0x11).toString("base64");
    assert.equal(decryptSecret(stored), "pit-secret-value-xyz", "same key as base64");
    process.env.GHL_TOKEN_KEY = "22".repeat(32);
    assert.throws(() => decryptSecret(stored));
    process.env.GHL_TOKEN_KEY = "too-short";
    assert.throws(() => encryptSecret("x"), /32 bytes/);
    delete process.env.GHL_TOKEN_KEY;
    const fallback = encryptSecret("pit-fallback");
    assert.equal(decryptSecret(fallback), "pit-fallback", "falls back to a key derived from AUTH_SECRET");
  } finally {
    restore();
  }
});
