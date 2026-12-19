/**
 * /webhooks/ghl must accept GoHighLevel Standard Workflow payloads (customData + location.id + contact_id)
 * and keep the existing flat / Marketplace JSON shape working.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { one, run } from "../src/db";
import { normalizeGhlWebhookPayload } from "../src/services/ghlWebhookPayload";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createContext, login, postWebhook, scheduledPayload } from "./helpers";

const SECRET = "test-webhook-secret";

function workflowInbound(overrides?: Record<string, unknown>) {
  return {
    contact_id: "sample-contact-garage",
    first_name: "Pat",
    last_name: "Sample",
    full_name: "Pat Sample",
    email: "pat.sample@example.com",
    phone: "+18505550100",
    location: {
      id: FORTRESS_GHL.locationId,
      name: "Fortress Floor Coatings",
      city: "Gulf Breeze",
      state: "FL",
    },
    workflow: { id: "wf_inbound_sms", name: "SPL Field - Inbound SMS to App" },
    message: { type: 2, body: "Can you come Thursday?", direction: "inbound", status: "delivered" },
    customData: {
      type: "InboundMessage",
      direction: "inbound",
      locationId: FORTRESS_GHL.locationId,
      contactId: "sample-contact-garage",
      phone: "+18505550100",
      body: "Can you come Thursday?",
      messageId: "ghl_wf_msg_1",
      conversationId: "ghl_wf_convo_1",
    },
    ...overrides,
  };
}

async function post(app: ReturnType<typeof createContext>["app"], payload: unknown, query = "", secret = SECRET) {
  return app.request("/webhooks/ghl" + query, {
    method: "POST",
    headers: { "content-type": "application/json", "x-webhook-secret": secret },
    body: JSON.stringify(payload),
  });
}

test("normalize lifts workflow customData, location.id, contact_id, and message.body onto flat keys", () => {
  const normalized = normalizeGhlWebhookPayload({
    contact_id: "c1",
    phone: "+18505550100",
    first_name: "Dawn",
    location: { id: "loc_native" },
    message: { body: "", direction: "inbound" },
    customData: { type: "InboundMessage", locationId: "loc_custom", contactId: "c1", body: "Hello from custom data", messageId: "m1", conversationId: "cv1" },
  });
  assert.equal(normalized.locationId, "loc_custom");
  assert.equal(normalized.contactId, "c1");
  assert.equal(normalized.type, "InboundMessage");
  assert.equal(normalized.body, "Hello from custom data");
  assert.equal(normalized.messageId, "m1");
  assert.equal(normalized.conversationId, "cv1");
  assert.equal((normalized.contact as { firstName: string }).firstName, "Dawn");
});

test("normalize keeps top-level Marketplace locationId and does not invent a location from a query when the body already has one", () => {
  const normalized = normalizeGhlWebhookPayload(
    { type: "InboundMessage", locationId: "loc_top", contactId: "c1", body: "flat" },
    "loc_query",
  );
  assert.equal(normalized.locationId, "loc_top");
  assert.equal(normalized.body, "flat");
});

test("normalize uses location.id, then query locationId, when the body has no locationId", () => {
  assert.equal(normalizeGhlWebhookPayload({ location: { id: "loc_nested" }, contact_id: "c1" }).locationId, "loc_nested");
  assert.equal(normalizeGhlWebhookPayload({ contact_id: "c1" }, "loc_query").locationId, "loc_query");
});

test("real GoHighLevel workflow inbound SMS is stored on the customer thread", async () => {
  const ctx = createContext();
  const response = await post(ctx.app, workflowInbound());
  assert.equal(response.status, 200, await response.clone().text());
  const body = (await response.json()) as { action: string; customerId: string };
  assert.equal(body.action, "inbound_message");
  assert.equal(body.customerId, "cus_sample_garage");
  const stored = one<{ body: string; direction: string }>(
    ctx.db,
    `SELECT body, direction FROM messages WHERE company_id = ? AND customer_id = ? AND direction = 'inbound' ORDER BY created_at DESC LIMIT 1`,
    IDS.company,
    "cus_sample_garage",
  );
  assert.equal(stored?.body, "Can you come Thursday?");
});

test("workflow inbound still works when locationId lives only on location.id and the SMS text lives only in customData", async () => {
  const ctx = createContext();
  const payload = workflowInbound({
    message: { type: 2, body: "", direction: "inbound" },
    customData: {
      type: "InboundMessage",
      direction: "inbound",
      contactId: "sample-contact-garage",
      phone: "+18505550100",
      body: "Body only in customData",
      messageId: "ghl_wf_msg_custom_body",
    },
  });
  const response = await post(ctx.app, payload);
  assert.equal(response.status, 200, await response.clone().text());
  const body = (await response.json()) as { action: string };
  assert.equal(body.action, "inbound_message");
  const stored = one<{ body: string }>(ctx.db, `SELECT body FROM messages WHERE company_id = ? AND body = ?`, IDS.company, "Body only in customData");
  assert.equal(stored?.body, "Body only in customData");
});

test("flat Marketplace inbound JSON still stores the reply", async () => {
  const ctx = createContext();
  const response = await postWebhook(ctx.app, {
    type: "InboundMessage",
    locationId: FORTRESS_GHL.locationId,
    contactId: "sample-contact-garage",
    conversationId: "convo_flat",
    messageId: "msg_flat",
    direction: "inbound",
    body: "Flat marketplace reply",
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { action: string };
  assert.equal(body.action, "inbound_message");
  const stored = one<{ body: string }>(ctx.db, `SELECT body FROM messages WHERE company_id = ? AND body = ?`, IDS.company, "Flat marketplace reply");
  assert.equal(stored?.body, "Flat marketplace reply");
});

test("query locationId is used when the workflow payload has no location anywhere", async () => {
  const ctx = createContext();
  const payload = workflowInbound({
    location: undefined,
    customData: {
      type: "InboundMessage",
      direction: "inbound",
      contactId: "sample-contact-garage",
      phone: "+18505550100",
      body: "Query fallback reply",
      messageId: "ghl_wf_msg_query",
    },
  });
  delete (payload as { location?: unknown }).location;
  const missing = await post(ctx.app, payload);
  assert.equal(missing.status, 400);
  assert.equal(((await missing.json()) as { error: { code: string } }).error.code, "LOCATION_REQUIRED");

  const response = await post(ctx.app, payload, "?locationId=" + encodeURIComponent(FORTRESS_GHL.locationId));
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(((await response.json()) as { action: string }).action, "inbound_message");
});

test("missing location and unknown location are rejected, and the log line has keys but no secret or message body", async () => {
  const ctx = createContext();
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    const missing = await post(ctx.app, {
      contact_id: "sample-contact-garage",
      phone: "+18505550100",
      customData: { type: "InboundMessage", body: "secret-sms-body-should-not-log", phone: "+18505550100" },
    });
    assert.equal(missing.status, 400);
    assert.equal(((await missing.json()) as { error: { code: string } }).error.code, "LOCATION_REQUIRED");

    const unknown = await post(ctx.app, workflowInbound({ location: { id: "loc_does_not_exist" }, customData: { type: "InboundMessage", locationId: "loc_does_not_exist", contactId: "sample-contact-garage", body: "secret-sms-body-should-not-log" } }));
    assert.equal(unknown.status, 404);
    assert.equal(((await unknown.json()) as { error: { code: string } }).error.code, "UNKNOWN_LOCATION");
  } finally {
    console.warn = original;
  }
  const joined = lines.join("\n");
  assert.match(joined, /ghl_webhook_rejected/);
  assert.match(joined, /LOCATION_REQUIRED/);
  assert.match(joined, /UNKNOWN_LOCATION/);
  assert.match(joined, /customData/);
  assert.equal(joined.includes(SECRET), false);
  assert.equal(joined.includes("secret-sms-body-should-not-log"), false);
  assert.equal(joined.includes("+18505550100"), false);
  assert.equal(joined.includes("pat.sample@example.com"), false);
});

test("workflow opportunity, appointment, and contact payloads still route inside the matched company", async () => {
  const ctx = createContext();
  const created = await post(ctx.app, {
    contact_id: "contact_wf_sam",
    first_name: "Sam",
    last_name: "Rivera",
    phone: "(850) 555-0144",
    email: "sam@example.com",
    address1: "18 Palmetto Drive",
    city: "Gulf Breeze",
    state: "FL",
    postal_code: "32563",
    location: { id: FORTRESS_GHL.locationId },
    id: "opp_wf_sam",
    opportunity_name: "Sam workflow garage",
    pipeline_id: FORTRESS_GHL.pipelineId,
    lead_value: 4800,
    customData: {
      type: "OpportunityStageUpdate",
      locationId: FORTRESS_GHL.locationId,
      pipelineStageId: FORTRESS_GHL.jobScheduledStageId,
      opportunityId: "opp_wf_sam",
    },
    customFields: { areaType: "Garage", squareFootage: 500, color: "Domino" },
    calendar: {
      appointmentId: "appt_wf_sam",
      startTime: "2026-11-04T14:00:00.000Z",
      endTime: "2026-11-04T18:00:00.000Z",
      status: "confirmed",
    },
  });
  assert.equal(created.status, 200, await created.clone().text());
  const createdBody = (await created.json()) as { action: string; jobId: string; created: boolean };
  assert.equal(createdBody.action, "job_created");
  assert.equal(createdBody.created, true);

  const contact = await post(ctx.app, {
    contact_id: "contact_wf_sam",
    first_name: "Samuel",
    last_name: "Rivera",
    phone: "(850) 555-0144",
    location: { id: FORTRESS_GHL.locationId },
    customData: { type: "ContactUpdate", contactId: "contact_wf_sam" },
  });
  assert.equal(contact.status, 200, await contact.clone().text());
  assert.equal(((await contact.json()) as { action: string }).action, "contact_updated");
  assert.equal(one<{ first_name: string }>(ctx.db, `SELECT first_name FROM customers WHERE company_id = ? AND ghl_contact_id = ?`, IDS.company, "contact_wf_sam")?.first_name, "Samuel");

  const cancelled = await post(ctx.app, {
    contact_id: "contact_wf_sam",
    location: { id: FORTRESS_GHL.locationId },
    calendar: { appointmentId: "appt_wf_sam", status: "cancelled", appointmentStatus: "cancelled" },
    customData: { type: "AppointmentUpdate", appointmentId: "appt_wf_sam" },
  });
  assert.equal(cancelled.status, 200, await cancelled.clone().text());
  assert.equal(((await cancelled.json()) as { action: string }).action, "appointment_cancelled");
  assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM jobs WHERE id = ?`, createdBody.jobId)?.status, "needs_attention");
});

test("flat opportunity webhook still creates a job", async () => {
  const ctx = createContext();
  const created = await postWebhook(ctx.app, scheduledPayload());
  assert.equal(created.status, 200);
  assert.equal(((await created.json()) as { created: boolean }).created, true);
});

test("workflow inbound stays inside the posting location's company", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      companyName: "Bayou Epoxy Pros",
      ownerName: "Bea Bayou",
      email: "bea.wf@bayouepoxy.example",
      password: "bayou long password",
      phone: "(904) 555-0199",
      city: "Jacksonville",
      state: "FL",
      postalCode: "32202",
      timezone: "America/New_York",
      acceptTerms: true,
    }),
  });
  const other = (await signup.json()) as { token: string; companyId: string };
  assert.equal(signup.status, 201, JSON.stringify(other));
  const connected = await ctx.app.request("/settings/ghl-connection", {
    method: "PUT",
    headers: auth(other.token),
    body: JSON.stringify({ locationId: "locBayouEpoxy01", token: "fake-test-value-not-a-real-provider-token", fromNumber: "(904) 555-0100", outboundEnabled: true }),
  });
  assert.equal(connected.status, 200, await connected.clone().text());
  const bJob = await ctx.app.request("/jobs", {
    method: "POST",
    headers: auth(other.token),
    body: JSON.stringify({ firstName: "Yara", lastName: "Bayou", phone: "+18505550100", ghlContactId: "contact_yara", address1: "8 Bayou Rd", city: "Jacksonville", state: "FL", title: "Patio floor" }),
  });
  assert.equal(bJob.status, 201, await bJob.clone().text());

  const fortress = await post(ctx.app, workflowInbound({ message: { body: "Fortress only", direction: "inbound" }, customData: { type: "InboundMessage", locationId: FORTRESS_GHL.locationId, contactId: "sample-contact-garage", phone: "+18505550100", body: "Fortress only", messageId: "wf_iso_1" } }));
  assert.equal(fortress.status, 200, await fortress.clone().text());
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM messages WHERE company_id = ? AND body = ?`, IDS.company, "Fortress only")?.n, 1);
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM messages WHERE company_id = ? AND body = ?`, other.companyId, "Fortress only")?.n, 0);

  const bSecret = one<{ webhook_secret: string }>(ctx.db, `SELECT webhook_secret FROM ghl_connections WHERE company_id = ?`, other.companyId)!.webhook_secret;
  const spoof = await post(ctx.app, workflowInbound({ location: { id: "locBayouEpoxy01" }, customData: { type: "InboundMessage", locationId: "locBayouEpoxy01", contactId: "contact_yara", body: "spoof", phone: "+18505550100" } }), "", SECRET);
  assert.equal(spoof.status, 401);
  const bayou = await post(
    ctx.app,
    {
      contact_id: "contact_yara",
      phone: "+18505550100",
      location: { id: "locBayouEpoxy01" },
      message: { body: "Bayou workflow reply", direction: "inbound" },
      customData: { type: "InboundMessage", locationId: "locBayouEpoxy01", contactId: "contact_yara", body: "Bayou workflow reply", messageId: "wf_iso_b" },
    },
    "",
    bSecret,
  );
  assert.equal(bayou.status, 200, await bayou.clone().text());
  assert.equal(one<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM messages WHERE company_id = ? AND body = ?`, other.companyId, "Bayou workflow reply")?.n, 1);
  void dawn;
});

test("DealSteward still records a workflow STOP on the matching deal party", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const deal = await ctx.app.request("/dealsteward/deals", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ side: "buyer", propertyAddress: "2 Coral Way, Miami, FL" }),
  });
  const dealId = ((await deal.json()) as { deal: { id: string } }).deal.id;
  const party = await ctx.app.request(`/dealsteward/deals/${dealId}/parties`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ role: "buyer", name: "Mina Buyer", phone: "(850) 555-0191", email: "mina.wf@example.com", ghlContactId: "contact_mina_deal" }),
  });
  assert.equal(party.status, 201, await party.clone().text());

  const inbound = await post(ctx.app, {
    contact_id: "contact_mina_deal",
    phone: "+18505550191",
    location: { id: FORTRESS_GHL.locationId },
    message: { body: "STOP", direction: "inbound" },
    customData: { type: "InboundMessage", direction: "inbound", locationId: FORTRESS_GHL.locationId, contactId: "contact_mina_deal", body: "STOP", messageId: "ghl_stop_mina_wf" },
  });
  assert.equal(inbound.status, 200, await inbound.clone().text());
  const consent = one<{ sms_consent_status: string }>(ctx.db, `SELECT sms_consent_status FROM deal_parties WHERE ghl_contact_id = ?`, "contact_mina_deal");
  assert.equal(consent?.sms_consent_status, "opted_out");
  const stored = one<{ body: string }>(ctx.db, `SELECT body FROM deal_messages WHERE provider_message_id = ?`, "ghl_stop_mina_wf");
  assert.equal(stored?.body, "STOP");
});

test("STOP on a workflow inbound still opts the ServiceProLink customer out", async () => {
  const ctx = createContext();
  const stopped = await post(ctx.app, workflowInbound({
    message: { body: "STOP", direction: "inbound" },
    customData: { type: "InboundMessage", direction: "inbound", locationId: FORTRESS_GHL.locationId, contactId: "sample-contact-garage", body: "STOP", messageId: "wf_stop_sample" },
  }));
  assert.equal(stopped.status, 200, await stopped.clone().text());
  assert.equal(one<{ sms_opted_out: number }>(ctx.db, `SELECT sms_opted_out FROM customers WHERE id = ?`, "cus_sample_garage")?.sms_opted_out, 1);
  run(ctx.db, `UPDATE customers SET sms_opted_out = 0 WHERE id = ?`, "cus_sample_garage");
});
