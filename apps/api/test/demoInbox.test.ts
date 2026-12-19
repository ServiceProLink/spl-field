/**
 * Inbox replies in every made-up demo, with the live GoHighLevel client installed (the production shape).
 * Demo threads get a composer, canned AI suggestions, and a saved message that is marked not sent.
 * A real company with outbound off still needs a GoHighLevel contact on file. Once outbound is on, an unlinked
 * customer can be texted: the send looks up or creates the contact.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { auth, createContext, login } from "./helpers";
import { one, run } from "../src/db";
import type { GhlClient } from "../src/ghl/types";
import { seedOfficeLayer } from "../src/seedOffice";
import { DAWN_EMAIL } from "../src/seed";

const saved: Record<string, string | undefined> = {
  DEMO_MODE: process.env.DEMO_MODE,
  GHL_ALLOW_OUTBOUND: process.env.GHL_ALLOW_OUTBOUND,
  AI_PROVIDER: process.env.AI_PROVIDER,
  AI_API_KEY: process.env.AI_API_KEY,
  AI_MODEL: process.env.AI_MODEL,
};

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function liveGhl(): { client: GhlClient; calls: string[] } {
  const calls: string[] = [];
  const client = new Proxy({ mode: "live" as const }, {
    get(_target, prop) {
      if (prop === "mode") return "live";
      if (typeof prop !== "string") return undefined;
      return async () => {
        calls.push(prop);
        return { messageId: "live_should_not_send", conversationId: "live_conv", contactId: "nope", created: false, missingFieldIds: [] };
      };
    },
  }) as unknown as GhlClient;
  return { client, calls };
}

type Thread = {
  canSend: boolean;
  blocked: string | null;
  demo: boolean;
  aiSuggest?: boolean;
  note: string;
  messages: { body: string; statusLabel: string; simulated: boolean }[];
};

async function threadOf(app: ReturnType<typeof createContext>["app"], token: string, customerId: string): Promise<Thread> {
  const res = await app.request(`/customers/${customerId}/conversation`, { headers: auth(token) });
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as Thread;
}

test("public demo on a live install: composer, AI suggestions, and a simulated reply, with no provider call", async () => {
  delete process.env.DEMO_MODE;
  delete process.env.AI_API_KEY;
  const { client, calls } = liveGhl();
  const { app, db } = createContext({ ghl: client });
  const entered = await app.request("/auth/public-demo", { method: "POST" });
  assert.equal(entered.status, 200);
  const { token } = (await entered.json()) as { token: string };

  const open = await threadOf(app, token, "cus_pd_garcia");
  assert.equal(open.canSend, true);
  assert.equal(open.blocked, null);
  assert.equal(open.demo, true);
  assert.equal(open.aiSuggest, true);
  assert.match(open.note, /Public demo/);
  assert.match(open.note, /not sent/);

  const suggest = await app.request("/customers/cus_pd_garcia/conversation/suggest", { method: "POST", headers: auth(token), body: "{}" });
  assert.equal(suggest.status, 200, await suggest.clone().text());
  const suggestions = (await suggest.json()) as { suggestions: { id: string; text: string }[]; usedModel: boolean };
  assert.equal(suggestions.suggestions.length, 3);
  assert.equal(suggestions.usedModel, false, "no AI key: built-in fictional suggestions");
  assert.ok(suggestions.suggestions.every((item) => item.text.includes("Diego")));

  const sent = await app.request("/customers/cus_pd_garcia/conversation/messages", {
    method: "POST",
    headers: auth(token),
    body: JSON.stringify({ body: "Thanks Diego, we'll watch for the dog." }),
  });
  assert.equal(sent.status, 201, await sent.clone().text());
  assert.deepEqual(calls, [], "public demo never calls the install GoHighLevel client");
  const row = one<{ simulated: number; ghl_message_id: string | null; status: string }>(
    db,
    "SELECT simulated, ghl_message_id, status FROM messages WHERE company_id = 'co_public_demo' AND body = ?",
    "Thanks Diego, we'll watch for the dog.",
  )!;
  assert.equal(row.status, "sent");
  assert.equal(row.simulated, 1);
  assert.match(row.ghl_message_id ?? "", /^demo_/);
  const after = await threadOf(app, token, "cus_pd_garcia");
  const mine = after.messages.find((item) => item.body === "Thanks Diego, we'll watch for the dog.");
  assert.ok(mine);
  assert.match(mine.statusLabel, /not delivered/);
  assert.equal(mine.simulated, true);

  run(db, "UPDATE customers SET sms_opted_out = 1 WHERE id = 'cus_pd_nguyen'");
  const stopped = await threadOf(app, token, "cus_pd_nguyen");
  assert.equal(stopped.canSend, false);
  assert.match(stopped.blocked ?? "", /STOP/);
  assert.equal(stopped.aiSuggest, false);
});

test("live install: a real company without a GoHighLevel contact stays blocked while outbound is off, then uses the live send path", async () => {
  delete process.env.DEMO_MODE;
  const { client, calls } = liveGhl();
  const { app, db } = createContext({ ghl: client });
  const dawn = await login(app, DAWN_EMAIL);
  const customer = one<{ id: string }>(db, "SELECT id FROM customers WHERE company_id = 'co_fortress' AND phone IS NOT NULL AND sms_opted_out = 0 LIMIT 1");
  assert.ok(customer);
  run(db, "UPDATE customers SET ghl_contact_id = NULL, phone_type = 'mobile', sms_opted_out = 0 WHERE id = ?", customer.id);

  const blocked = await threadOf(app, dawn.token, customer.id);
  assert.equal(blocked.canSend, false);
  assert.equal(blocked.demo, false);
  assert.equal(blocked.aiSuggest, false);
  assert.match(blocked.blocked ?? "", /isn't linked to a GoHighLevel contact/);
  const denied = await app.request(`/customers/${customer.id}/conversation/messages`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ body: "This must not send." }),
  });
  assert.equal(denied.status, 409);
  assert.deepEqual(calls, []);
  assert.equal(one(db, "SELECT id FROM messages WHERE customer_id = ? AND body = 'This must not send.'", customer.id), undefined);

  process.env.GHL_ALLOW_OUTBOUND = "1";
  run(db, "UPDATE companies SET ghl_direct_send = 1 WHERE id = 'co_fortress'");
  const open = await threadOf(app, dawn.token, customer.id);
  assert.equal(open.canSend, true, open.blocked ?? "");
  const attempted = await app.request(`/customers/${customer.id}/conversation/messages`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ body: "Real path, test double only." }),
  });
  // Outbound is on, so the send tries to look up the contact. This install has no stored company token, so it refuses instead of simulating.
  assert.equal(attempted.status, 409, await attempted.clone().text());
  const failed = one<{ simulated: number; status: string }>(db, "SELECT simulated, status FROM messages WHERE customer_id = ? AND body LIKE 'Real path%'", customer.id);
  assert.equal(failed, undefined, "a refused lookup is not recorded as a simulated send");
  run(db, "UPDATE customers SET ghl_contact_id = 'contact_real' WHERE id = ?", customer.id);
  const linkedAttempt = await app.request(`/customers/${customer.id}/conversation/messages`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ body: "Real path, test double only." }),
  });
  assert.equal(linkedAttempt.status, 502, await linkedAttempt.clone().text());
  const row = one<{ simulated: number; ghl_message_id: string | null; status: string }>(
    db,
    "SELECT simulated, ghl_message_id, status FROM messages WHERE customer_id = ? AND body LIKE 'Real path%'",
    customer.id,
  )!;
  assert.equal(row.status, "failed");
  assert.equal(row.simulated, 0);
  assert.equal(row.ghl_message_id, null);
  const suggest = await app.request(`/customers/${customer.id}/conversation/suggest`, { method: "POST", headers: auth(dawn.token), body: "{}" });
  assert.equal(suggest.status, 200);
});

test("DEMO_MODE server: unlinked customers on Demo Floor Coatings can reply and suggest, and the live-shaped client is never called", async () => {
  process.env.DEMO_MODE = "1";
  delete process.env.AI_API_KEY;
  const { client, calls } = liveGhl();
  const { app, db } = createContext({ ghl: client });
  const dawn = await login(app, DAWN_EMAIL);
  const customer = one<{ id: string }>(db, "SELECT id FROM customers WHERE company_id = 'co_fortress' AND phone IS NOT NULL LIMIT 1");
  assert.ok(customer);
  run(db, "UPDATE customers SET ghl_contact_id = NULL, sms_opted_out = 0, phone_type = 'mobile' WHERE id = ?", customer.id);

  const open = await threadOf(app, dawn.token, customer.id);
  assert.equal(open.canSend, true, open.blocked ?? "");
  assert.equal(open.demo, true);
  assert.equal(open.aiSuggest, true);
  assert.match(open.note, /Simulate customer reply/);

  const suggest = await app.request(`/customers/${customer.id}/conversation/suggest`, { method: "POST", headers: auth(dawn.token), body: "{}" });
  assert.equal(suggest.status, 200, await suggest.clone().text());
  const suggestions = (await suggest.json()) as { suggestions: { text: string }[]; usedModel: boolean };
  assert.equal(suggestions.suggestions.length, 3);
  assert.equal(suggestions.usedModel, false);

  const sent = await app.request(`/customers/${customer.id}/conversation/messages`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ body: "Demo Floor Coatings reply, not delivered." }),
  });
  assert.equal(sent.status, 201, await sent.clone().text());
  assert.deepEqual(calls, []);
  const row = one<{ simulated: number; ghl_message_id: string | null }>(
    db,
    "SELECT simulated, ghl_message_id FROM messages WHERE customer_id = ? AND body LIKE 'Demo Floor Coatings reply%'",
    customer.id,
  )!;
  assert.equal(row.simulated, 1);
  assert.match(row.ghl_message_id ?? "", /^demo_/);
});

test("Sample Coatings and Demo Floors on a live install simulate inbox replies and never call GoHighLevel", async () => {
  delete process.env.DEMO_MODE;
  delete process.env.AI_API_KEY;
  const { client, calls } = liveGhl();
  const ctx = createContext({ ghl: client });
  seedOfficeLayer(ctx.db);

  for (const [email, customerId, marker] of [
    ["owner@samplecoatings.example", "cus_casey", "Sample Coatings reply"],
    ["owner@demofloors.example", "cus_alex", "Demo Floors reply"],
  ] as const) {
    const session = await login(ctx.app, email);
    const open = await threadOf(ctx.app, session.token, customerId);
    assert.equal(open.canSend, true, `${email}: ${open.blocked}`);
    assert.equal(open.aiSuggest, true);
    assert.equal(open.demo, true);
    const suggest = await ctx.app.request(`/customers/${customerId}/conversation/suggest`, { method: "POST", headers: auth(session.token), body: "{}" });
    assert.equal(suggest.status, 200, await suggest.clone().text());
    assert.equal(((await suggest.json()) as { suggestions: unknown[] }).suggestions.length, 3);
    const sent = await ctx.app.request(`/customers/${customerId}/conversation/messages`, {
      method: "POST",
      headers: auth(session.token),
      body: JSON.stringify({ body: marker }),
    });
    assert.equal(sent.status, 201, await sent.clone().text());
    const row = one<{ simulated: number; ghl_message_id: string | null }>(ctx.db, "SELECT simulated, ghl_message_id FROM messages WHERE body LIKE ?", `${marker}%`)!;
    assert.equal(row.simulated, 1);
    assert.match(row.ghl_message_id ?? "", /^demo_/);
  }
  assert.deepEqual(calls, []);
});
