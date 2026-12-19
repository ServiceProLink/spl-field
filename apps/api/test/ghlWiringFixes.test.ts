/**
 * Wiring fixes (Dec 2026): inbox/job texts look up or create a GoHighLevel contact on send,
 * AI rep replies can go out live after approval or in auto-send, website-form and forwarded-email
 * leads start the AI rep, and /webhooks/ghl-leads accepts a standard workflow secret as well as HMAC.
 * Network calls to GoHighLevel are faked; nothing real is sent.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { afterEach, test } from "node:test";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { createApp } from "../src/app";
import { migrate, one, openDatabase, run } from "../src/db";
import { LiveGhlClient } from "../src/ghl/live";
import { DAWN_EMAIL, IDS, seedFortress } from "../src/seed";
import { auth, createContext, login } from "./helpers";

const BASE = "https://services.leadconnectorhq.com";
const FORTRESS_PIT = "pit-fortress-fake-wiring-01";
const OWNER = "rickmauro1@hotmail.com";

const savedEnv: Record<string, string | undefined> = {
  DEMO_MODE: process.env.DEMO_MODE,
  GHL_ALLOW_OUTBOUND: process.env.GHL_ALLOW_OUTBOUND,
  GHL_LOCATION_ID: process.env.GHL_LOCATION_ID,
};

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

type Call = { method: string; path: string; body: Record<string, unknown> | null };

function fakeGhl() {
  const calls: Call[] = [];
  const contacts: { id: string; email: string; phone: string }[] = [];
  let next = 1;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(BASE)) throw new Error("Unexpected network call in a test: " + url);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    const pathOnly = url.slice(BASE.length);
    calls.push({ method, path: pathOnly, body });
    if (method === "GET" && pathOnly.startsWith("/contacts/search/duplicate")) {
      const query = new URL(url).searchParams;
      const email = query.get("email");
      const number = query.get("number");
      const hit = contacts.find((contact) => (email && contact.email === email) || (number && contact.phone === number));
      return Response.json({ contact: hit ? { id: hit.id } : null });
    }
    if (method === "POST" && pathOnly === "/contacts/upsert") {
      const email = String(body?.email ?? "");
      const phone = String(body?.phone ?? "");
      const hit = contacts.find((contact) => (email && contact.email === email) || (phone && contact.phone === phone));
      if (hit) return Response.json({ contact: { id: hit.id }, new: false });
      const made = { id: "ghlc_wire_" + next++, email, phone };
      contacts.push(made);
      return Response.json({ contact: { id: made.id }, new: true });
    }
    if (method === "POST" && pathOnly === "/conversations/messages") {
      return Response.json({ messageId: "gm_" + calls.length, conversationId: "gc_" + String(body?.contactId) });
    }
    return new Response("not found", { status: 404 });
  };
  return {
    calls,
    contacts,
    fetchImpl,
    sends: () => calls.filter((call) => call.method === "POST" && call.path === "/conversations/messages"),
    contactCalls: () => calls.filter((call) => call.path.startsWith("/contacts")),
  };
}

function liveCtx() {
  const fake = fakeGhl();
  const realFetch = globalThis.fetch;
  globalThis.fetch = fake.fetchImpl;
  delete process.env.DEMO_MODE;
  process.env.GHL_ALLOW_OUTBOUND = "1";
  process.env.GHL_LOCATION_ID = FORTRESS_GHL.locationId;
  const db = openDatabase(":memory:");
  migrate(db);
  const now = { value: new Date("2026-10-22T15:00:00.000Z") };
  seedFortress(db, { inProgressStageId: "stage_in_progress_test", now: now.value, webhookSecret: "test-webhook-secret" });
  run(db, "UPDATE companies SET ghl_direct_send = 1 WHERE id = ?", IDS.company);
  const ghl = new LiveGhlClient({ token: FORTRESS_PIT, locationId: FORTRESS_GHL.locationId, fetchImpl: fake.fetchImpl, sleepImpl: async () => {} });
  const app = createApp({
    db,
    ghl,
    now: () => now.value,
    uploadDir: "/tmp",
    authSecret: "test-secret",
    publicApiUrl: "http://api.test",
    publicWebUrl: "http://web.test",
  });
  const done = () => {
    globalThis.fetch = realFetch;
  };
  return { db, app, fake, now, done };
}

async function json<T = any>(response: Response): Promise<T> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`not json (${response.status}): ${text.slice(0, 240)}`);
  }
}

test("inbox send looks up or creates a GoHighLevel contact, saves the link, and reuses it", async () => {
  const ctx = liveCtx();
  try {
    const dawn = await login(ctx.app, DAWN_EMAIL);
    const created = await json<{ job: { id: string; customerId?: string } }>(
      await ctx.app.request("/jobs", {
        method: "POST",
        headers: auth(dawn.token),
        body: JSON.stringify({ firstName: "Hcp", lastName: "Import", phone: "(850) 555-0191", email: "hcp.import@example.com", address1: "9 Import St", city: "Pensacola", state: "FL", title: "Garage" }),
      }),
    );
    const customerId = one<{ customer_id: string }>(ctx.db, "SELECT customer_id FROM jobs WHERE id = ?", created.job.id)!.customer_id;
    run(ctx.db, "UPDATE customers SET ghl_contact_id = NULL, phone_type = 'mobile', sms_opted_out = 0 WHERE id = ?", customerId);
    ctx.fake.contacts.push({ id: "ghlc_existing_hcp", email: "hcp.import@example.com", phone: "+18505550191" });

    const thread = await json<{ canSend: boolean; blocked: string | null }>(await ctx.app.request(`/customers/${customerId}/conversation`, { headers: auth(dawn.token) }));
    assert.equal(thread.canSend, true, thread.blocked ?? "");

    const sent = await ctx.app.request(`/customers/${customerId}/conversation/messages`, {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ body: "We can come look at the garage." }),
    });
    assert.equal(sent.status, 201, await sent.clone().text());
    assert.equal(one<{ ghl_contact_id: string }>(ctx.db, "SELECT ghl_contact_id FROM customers WHERE id = ?", customerId)!.ghl_contact_id, "ghlc_existing_hcp");
    assert.equal(ctx.fake.sends().at(-1)?.body?.contactId, "ghlc_existing_hcp");
    const lookups = ctx.fake.contactCalls().length;
    const again = await ctx.app.request(`/customers/${customerId}/conversation/messages`, {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ body: "Following up on the garage." }),
    });
    assert.equal(again.status, 201, await again.clone().text());
    assert.equal(ctx.fake.contactCalls().length, lookups, "saved link is reused; no second lookup");
    assert.equal(ctx.fake.sends().at(-1)?.body?.contactId, "ghlc_existing_hcp");
  } finally {
    ctx.done();
  }
});

test("job text send creates a GoHighLevel contact when the customer is unlinked, then reuses the saved id", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const created = await json<{ job: { id: string } }>(
    await ctx.app.request("/jobs", {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ firstName: "Una", lastName: "Linked", phone: "(850) 555-0192", email: "una.linked@example.com", address1: "2 Job St", city: "Pensacola", state: "FL", title: "Patio" }),
    }),
  );
  const customerId = one<{ customer_id: string }>(ctx.db, "SELECT customer_id FROM jobs WHERE id = ?", created.job.id)!.customer_id;
  assert.equal(one<{ ghl_contact_id: string | null }>(ctx.db, "SELECT ghl_contact_id FROM customers WHERE id = ?", customerId)!.ghl_contact_id, null);

  const first = await json<{ message: { status: string; error?: string } }>(
    await ctx.app.request(`/jobs/${created.job.id}/messages`, {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ body: "On the schedule for next week." }),
    }),
  );
  assert.equal(first.message.status, "sent", first.message.error);
  const linked = one<{ ghl_contact_id: string | null }>(ctx.db, "SELECT ghl_contact_id FROM customers WHERE id = ?", customerId)!.ghl_contact_id;
  assert.ok(linked, "job text saved a GoHighLevel contact id");
  assert.equal(ctx.ghl.messages.at(-1)?.contactId, linked);

  const before = ctx.ghl.calls.filter((call) => call.op === "findOrCreateContact").length;
  const second = await json<{ message: { status: string } }>(
    await ctx.app.request(`/jobs/${created.job.id}/messages`, {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ body: "See you then." }),
    }),
  );
  assert.equal(second.message.status, "sent");
  assert.equal(ctx.ghl.calls.filter((call) => call.op === "findOrCreateContact").length, before, "second job text reused the saved contact");
  assert.equal(ctx.ghl.messages.at(-1)?.contactId, linked);
});

test("job texts stay inside the company: another contractor cannot send on this job", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const created = await json<{ job: { id: string } }>(
    await ctx.app.request("/jobs", {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ firstName: "Iso", lastName: "Late", phone: "(850) 555-0193", address1: "3 Iso St", city: "Pensacola", state: "FL", title: "Garage" }),
    }),
  );
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const other = (await signup.json()) as { token: string };
  const denied = await ctx.app.request(`/jobs/${created.job.id}/messages`, {
    method: "POST",
    headers: auth(other.token),
    body: JSON.stringify({ body: "Should not send." }),
  });
  assert.equal(denied.status, 404);
});

async function enableAi(app: ReturnType<typeof createContext>["app"], token: string, replyMode: "auto" | "approve") {
  const res = await app.request("/ai/rep/settings", { method: "PATCH", headers: auth(token), body: JSON.stringify({ enabled: true, estimatorUserId: "usr_rick", replyMode }) });
  assert.equal(res.status, 200, await res.clone().text());
}

test("AI rep draft stays pending until the office approves, then sends through GoHighLevel", async () => {
  const saved = { out: process.env.GHL_ALLOW_OUTBOUND, demo: process.env.DEMO_MODE };
  delete process.env.DEMO_MODE;
  process.env.GHL_ALLOW_OUTBOUND = "1";
  try {
    const ctx = createContext();
    run(ctx.db, "UPDATE companies SET ghl_direct_send = 1 WHERE id = ?", IDS.company);
    const owner = await login(ctx.app, OWNER);
    const dawn = await login(ctx.app, DAWN_EMAIL);
    await enableAi(ctx.app, owner.token, "approve");
    const started = await json<{ conversation: { id: string; pendingDrafts: number; messages: { id: string; author: string; delivery: string }[] } }>(
      await ctx.app.request("/ai/simulate-lead", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ channel: "text", firstName: "Approve", message: "Garage floor in Gulf Breeze 32563" }) }),
    );
    const draft = started.conversation.messages.find((message) => message.author === "ai");
    assert.ok(draft);
    assert.equal(draft.delivery, "pending_approval");
    assert.equal(ctx.ghl.messages.length, 0, "approve mode does not send before the office acts");

    const approved = await json<{ conversation: { messages: { id: string; delivery: string }[] } }>(
      await ctx.app.request(`/ai/conversations/${started.conversation.id}/drafts/${draft.id}`, {
        method: "POST",
        headers: auth(dawn.token),
        body: JSON.stringify({ action: "approve" }),
      }),
    );
    assert.equal(approved.conversation.messages.find((message) => message.id === draft.id)?.delivery, "sent");
    assert.equal(ctx.ghl.messages.length, 1);
    const lead = one<{ customer_id: string }>(ctx.db, "SELECT customer_id FROM ai_conversations WHERE id = ?", started.conversation.id)!;
    const contact = one<{ ghl_contact_id: string | null }>(ctx.db, "SELECT ghl_contact_id FROM customers WHERE id = ?", lead.customer_id)!.ghl_contact_id;
    assert.ok(contact, "approving a reply linked the GoHighLevel contact");
    assert.equal(ctx.ghl.messages[0]?.contactId, contact);
  } finally {
    if (saved.out === undefined) delete process.env.GHL_ALLOW_OUTBOUND;
    else process.env.GHL_ALLOW_OUTBOUND = saved.out;
    if (saved.demo === undefined) delete process.env.DEMO_MODE;
    else process.env.DEMO_MODE = saved.demo;
  }
});

test("AI rep auto-send posts through GoHighLevel and still respects STOP", async () => {
  const saved = { out: process.env.GHL_ALLOW_OUTBOUND, demo: process.env.DEMO_MODE };
  delete process.env.DEMO_MODE;
  process.env.GHL_ALLOW_OUTBOUND = "1";
  try {
    const ctx = createContext();
    run(ctx.db, "UPDATE companies SET ghl_direct_send = 1 WHERE id = ?", IDS.company);
    const owner = await login(ctx.app, OWNER);
    const dawn = await login(ctx.app, DAWN_EMAIL);
    await enableAi(ctx.app, owner.token, "auto");
    const started = await json<{ conversation: { id: string; messages: { author: string; delivery: string }[] } }>(
      await ctx.app.request("/ai/simulate-lead", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ channel: "text", firstName: "Auto", message: "Need a patio coated in Pensacola 32503" }) }),
    );
    assert.equal(started.conversation.messages.find((message) => message.author === "ai")?.delivery, "sent");
    assert.equal(ctx.ghl.messages.length, 1);
    const stopped = await json<{ conversation: { status: string; messages: { author: string }[] } }>(
      await ctx.app.request(`/ai/conversations/${started.conversation.id}/simulate`, { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ body: "STOP" }) }),
    );
    assert.equal(stopped.conversation.status, "closed");
    assert.equal(ctx.ghl.messages.length, 1, "STOP does not send another text");
  } finally {
    if (saved.out === undefined) delete process.env.GHL_ALLOW_OUTBOUND;
    else process.env.GHL_ALLOW_OUTBOUND = saved.out;
    if (saved.demo === undefined) delete process.env.DEMO_MODE;
    else process.env.DEMO_MODE = saved.demo;
  }
});

test("website-form and forwarded-email leads start the AI rep once; ignored mail does not", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  await enableAi(ctx.app, owner.token, "approve");
  const form = (await json<{ webForm: { token: string } }>(await ctx.app.request("/settings/web-form", { headers: auth(dawn.token) }))).webForm;
  const inbound = (await json<{ inboundEmail: { token: string } }>(await ctx.app.request("/settings/inbound-email", { headers: auth(dawn.token) }))).inboundEmail;
  await ctx.app.request("/settings/inbound-email", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ enabled: true }) });

  const posted = await ctx.app.request("/webhooks/web-form/" + IDS.company + "?token=" + encodeURIComponent(form.token), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Wendy Form", phone: "(850) 555-0194", email: "wendy.form@example.com", notes: "Garage floor quote please" }),
  });
  assert.equal(posted.status, 201, await posted.clone().text());
  const webLead = (await posted.json()) as { lead_id: string };
  const webConvo = one<{ id: string }>(ctx.db, "SELECT id FROM ai_conversations WHERE company_id = ? AND lead_id = ?", IDS.company, webLead.lead_id);
  assert.ok(webConvo, "website-form lead started the AI rep");

  const again = await ctx.app.request("/webhooks/web-form/" + IDS.company + "?token=" + encodeURIComponent(form.token), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Wendy Form", phone: "(850) 555-0194", email: "wendy.form@example.com", notes: "Also the patio" }),
  });
  assert.equal(again.status, 201, await again.clone().text());
  assert.equal(one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM ai_conversations WHERE lead_id = ?", webLead.lead_id)!.n, 1, "repeat form submit does not start a second conversation");

  const mail = await ctx.app.request("/webhooks/inbound-email/" + IDS.company + "?token=" + encodeURIComponent(inbound.token), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message_id: "<lead-ai@mail.test>", from: "Eddie Email <eddie.email@example.com>", subject: "Garage floor", text: "Hi, I need a quote for a 2-car garage floor in Gulf Breeze. Call 850-555-0195." }),
  });
  assert.equal(mail.status, 201, await mail.clone().text());
  const mailLead = (await mail.json()) as { lead_id: string };
  assert.ok(one(ctx.db, "SELECT id FROM ai_conversations WHERE lead_id = ?", mailLead.lead_id), "forwarded-email lead started the AI rep");

  const ignored = await ctx.app.request("/webhooks/inbound-email/" + IDS.company + "?token=" + encodeURIComponent(inbound.token), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message_id: "<news@mail.test>", from: "Deals <deals@coatingsupply.example>", subject: "December specials", text: "Big savings", headers: { "List-Unsubscribe": "<mailto:u@x>" } }),
  });
  assert.equal(ignored.status, 200);
  assert.equal(((await ignored.json()) as { action: string }).action, "ignored");
  assert.equal(one<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM ai_conversations WHERE company_id = ?", IDS.company)!.n, 2);
});

test("ghl-leads webhook accepts HMAC and shared-secret headers or query token, and rejects bad or missing auth", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  await ctx.app.request("/integrations/gohighlevel", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ enabled: true }) });
  const secret = one<{ secret: string }>(ctx.db, "SELECT secret FROM lead_connectors WHERE company_id = ? AND kind = 'gohighlevel'", IDS.company)!.secret;
  const listed = await json<{ connectors: { kind: string; webhookUrl?: string; authHint?: string }[] }>(await ctx.app.request("/integrations", { headers: auth(dawn.token) }));
  const ghl = listed.connectors.find((item) => item.kind === "gohighlevel");
  assert.equal(ghl?.webhookUrl, "http://api.test/webhooks/ghl-leads/" + IDS.company);
  assert.match(ghl?.authHint ?? "", /X-Lead-Secret/);

  const payload = JSON.stringify({ firstName: "Ghl", lastName: "Lead", phone: "+18505550196", email: "ghl.lead@example.com", id: "ghl_lead_1" });
  const hmac = createHmac("sha256", secret).update(payload).digest("hex");
  const post = (headers: Record<string, string>, query = "") =>
    ctx.app.request("/webhooks/ghl-leads/" + IDS.company + query, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: payload });

  assert.equal((await post({})).status, 401);
  assert.equal((await post({ "x-lead-signature": "deadbeef" })).status, 401);
  assert.equal((await post({ "x-lead-secret": "wrong-secret-value" })).status, 401);
  assert.equal((await post({}, "?token=nope")).status, 401);

  const signed = await post({ "x-lead-signature": hmac });
  assert.equal(signed.status, 201, await signed.clone().text());

  const header = await ctx.app.request("/webhooks/ghl-leads/" + IDS.company, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lead-secret": secret },
    body: JSON.stringify({ firstName: "Header", phone: "+18505550197", email: "header.lead@example.com", id: "ghl_lead_2" }),
  });
  assert.equal(header.status, 201, await header.clone().text());

  const webhookHeader = await ctx.app.request("/webhooks/ghl-leads/" + IDS.company, {
    method: "POST",
    headers: { "content-type": "application/json", "x-webhook-secret": secret },
    body: JSON.stringify({ firstName: "Hook", phone: "+18505550198", email: "hook.lead@example.com", id: "ghl_lead_3" }),
  });
  assert.equal(webhookHeader.status, 201, await webhookHeader.clone().text());

  const bearer = await ctx.app.request("/webhooks/ghl-leads/" + IDS.company, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + secret },
    body: JSON.stringify({ firstName: "Bearer", phone: "+18505550199", email: "bearer.lead@example.com", id: "ghl_lead_4" }),
  });
  assert.equal(bearer.status, 201, await bearer.clone().text());

  const query = await ctx.app.request("/webhooks/ghl-leads/" + IDS.company + "?token=" + encodeURIComponent(secret), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Query", phone: "+18505550200", email: "query.lead@example.com", id: "ghl_lead_5" }),
  });
  assert.equal(query.status, 201, await query.clone().text());

  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea.ghl@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const other = (await signup.json()) as { token: string; companyId: string };
  await ctx.app.request("/integrations/gohighlevel", { method: "PATCH", headers: auth(other.token), body: JSON.stringify({ enabled: true }) });
  const cross = await ctx.app.request("/webhooks/ghl-leads/" + other.companyId, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lead-secret": secret },
    body: JSON.stringify({ firstName: "Cross", phone: "+18505550201", id: "ghl_lead_x" }),
  });
  assert.equal(cross.status, 401, "Fortress secret cannot post leads into another company");
});
