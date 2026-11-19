import assert from "node:assert/strict";
import test from "node:test";
import { CUSTOM_FIELD_KEYS, type CustomFieldMap } from "@serviceprolink/shared";
import { createGhlClient } from "../src/ghl/factory";
import { LiveGhlClient } from "../src/ghl/live";
import { MockGhlClient } from "../src/ghl/mock";

const snapshot = Object.fromEntries(CUSTOM_FIELD_KEYS.map((key) => [key, key === "squareFootage" ? 12 : "x"])) as CustomFieldMap;

test("the default client is the mock and tests refuse live mode", () => {
  const previous = process.env.GHL_MODE;
  delete process.env.GHL_MODE;
  assert.equal(createGhlClient().mode, "mock");
  process.env.GHL_MODE = "live";
  assert.throws(() => createGhlClient(), /Refusing to create a live GHL client during tests/);
  if (previous === undefined) delete process.env.GHL_MODE;
  else process.env.GHL_MODE = previous;
});

test("live client builds opportunity, contact, and SMS calls without touching the network", async () => {
  const previous = process.env.GHL_ALLOW_OUTBOUND;
  process.env.GHL_ALLOW_OUTBOUND = "1";
  const calls: { url: string; method: string; headers: Headers; body: unknown }[] = [];
  let rateLimited = true;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method: init?.method ?? "GET", headers, body });
    if (rateLimited && url.includes("/opportunities/")) {
      rateLimited = false;
      return new Response("slow down", { status: 429 });
    }
    if (url.endsWith("/conversations/messages")) {
      return new Response(JSON.stringify({ messageId: "m1", conversationId: "c1" }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  };
  const client = new LiveGhlClient({
    token: "test-token",
    locationId: "loc_test",
    fetchImpl,
    sleepImpl: async () => {},
  });
  assert.equal("createStage" in client, false);
  const ids = { field_app_job_id: "cf_job", job_status: "cf_status" };
  const written = await client.updateOpportunity({
    locationId: "loc_test",
    opportunityId: "opp_1",
    pipelineId: "pipe_1",
    pipelineStageId: "stage_done",
    customFields: snapshot,
    customFieldIds: ids,
  });
  assert.deepEqual(written.missingFieldIds.includes("square_footage"), true);
  assert.equal(calls[0]?.method, "PUT");
  assert.equal(calls[1]?.url, "https://services.leadconnectorhq.com/opportunities/opp_1");
  assert.equal(calls[1]?.headers.get("authorization"), "Bearer test-token");
  assert.equal(calls[1]?.headers.get("version"), "2021-07-28");
  const sentBody = calls[1]?.body as { pipelineStageId: string; customFields: { id: string; field_value: string }[] };
  assert.equal(sentBody.pipelineStageId, "stage_done");
  assert.deepEqual(sentBody.customFields, [
    { id: "cf_job", field_value: "x" },
    { id: "cf_status", field_value: "x" },
  ]);

  await client.updateContact({
    locationId: "loc_test",
    contactId: "contact_1",
    customFields: snapshot,
    customFieldIds: ids,
  });
  assert.equal(calls.at(-1)?.url, "https://services.leadconnectorhq.com/contacts/contact_1");

  const sms = await client.sendSms({
    locationId: "loc_test",
    contactId: "contact_1",
    message: "Hello",
    fromNumber: "+18508601181",
  });
  assert.equal(sms.messageId, "m1");
  assert.equal((calls.at(-1)?.body as { fromNumber: string; type: string }).fromNumber, "+18508601181");
  assert.equal((calls.at(-1)?.body as { type: string }).type, "SMS");

  await assert.rejects(
    () => client.sendSms({ locationId: "loc_test", contactId: "sample-contact", message: "nope", fromNumber: "+18508601181" }),
    /sample/i,
  );
  await assert.rejects(
    () => client.updateOpportunity({ locationId: "other", opportunityId: "opp_1", pipelineId: "p", customFields: snapshot }),
    /GHL_LOCATION_ID/,
  );
  if (previous === undefined) delete process.env.GHL_ALLOW_OUTBOUND;
  else process.env.GHL_ALLOW_OUTBOUND = previous;
});

test("live SMS does not call GoHighLevel unless outbound is explicitly enabled", async () => {
  const previous = process.env.GHL_ALLOW_OUTBOUND;
  delete process.env.GHL_ALLOW_OUTBOUND;
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return new Response("{}", { status: 200 });
  };
  const client = new LiveGhlClient({ token: "test-token", locationId: "loc_test", fetchImpl, sleepImpl: async () => {} });
  await assert.rejects(
    () => client.sendSms({ locationId: "loc_test", contactId: "contact_1", message: "Hello", fromNumber: "+18508601181" }),
    /will not text/i,
  );
  assert.equal(called, false);
  if (previous === undefined) delete process.env.GHL_ALLOW_OUTBOUND;
  else process.env.GHL_ALLOW_OUTBOUND = previous;
});

test("mock client records both sides and never creates stages", async () => {
  const mock = new MockGhlClient();
  await mock.updateOpportunity({
    locationId: "loc",
    opportunityId: "opp",
    pipelineId: "pipe",
    customFields: snapshot,
  });
  await mock.updateContact({ locationId: "loc", contactId: "contact", customFields: snapshot });
  assert.equal(mock.opportunityWrites[0]?.customFields.squareFootage, 12);
  assert.equal(mock.contactWrites[0]?.customFields.fieldAppJobId, "x");
  assert.equal("createStage" in mock, false);
});
