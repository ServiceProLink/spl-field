import assert from "node:assert/strict";
import test from "node:test";
import { firstSmsNotice } from "@serviceprolink/shared";
import { auth, createContext, login, postWebhook } from "./helpers";

const DAWN = "dmenke2222@gmail.com";
const body = async <T>(r: Response) => (await r.json()) as T;

test("staff updates switch defaults on, stores who set it, and maps old consent fields", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const created = await ctx.app.request("/customers", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Riley", lastName: "Updates", phone: "8505550177", email: "riley.updates@example.com", sendUpdates: true }),
  });
  assert.equal(created.status, 201);
  const { customer } = await body<{ customer: { id: string } }>(created);
  const row = ctx.db.prepare(`SELECT updates_enabled, updates_set_by, updates_set_at, sms_consent, sms_opted_out, email_opted_out, call_consent FROM customers WHERE id = ?`).get(customer.id) as {
    updates_enabled: number;
    updates_set_by: string;
    updates_set_at: string;
    sms_consent: number;
    sms_opted_out: number;
    email_opted_out: number;
    call_consent: number;
  };
  assert.equal(row.updates_enabled, 1);
  assert.equal(row.updates_set_by, dawn.user.id);
  assert.ok(row.updates_set_at);
  assert.equal(row.sms_consent, 1);
  assert.equal(row.sms_opted_out, 0);
  assert.equal(row.email_opted_out, 0);
  assert.equal(row.call_consent, 0);

  const detail = await body<{ customer: { sendUpdates: boolean; updatesSetBy: string | null } }>(
    await ctx.app.request(`/customers/${customer.id}`, { headers: auth(dawn.token) }),
  );
  assert.equal(detail.customer.sendUpdates, true);
  assert.equal(detail.customer.updatesSetBy, dawn.user.id);
});

test("legacy customers without the switch stay textable, and turning the switch off blocks texts", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const legacy = ctx.db.prepare(`SELECT id, phone FROM customers WHERE company_id = 'co_fortress' AND phone IS NOT NULL AND sms_opted_out = 0 LIMIT 1`).get() as { id: string; phone: string };
  ctx.db.prepare(`UPDATE customers SET updates_enabled = NULL WHERE id = ?`).run(legacy.id);
  const stillOn = await body<{ customer: { sendUpdates: boolean } }>(await ctx.app.request(`/customers/${legacy.id}`, { headers: auth(dawn.token) }));
  assert.equal(stillOn.customer.sendUpdates, true);

  const created = await body<{ customer: { id: string } }>(
    await ctx.app.request("/customers", {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ firstName: "Quiet", lastName: "Switch", phone: "8505550166", sendUpdates: false }),
    }),
  );
  const blocked = await ctx.app.request(`/customers/${created.customer.id}/conversation/messages`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ body: "Your estimate is ready." }),
  });
  assert.equal(blocked.status, 409);
  const err = await body<{ error: { message: string } }>(blocked);
  assert.match(err.error.message, /turned off/);
});

test("STOP opts the customer out, blocks later texts, and START turns texts back on", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const created = await body<{ customer: { id: string } }>(
    await ctx.app.request("/customers", {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ firstName: "Stop", lastName: "Test", phone: "8505550155", sendUpdates: true }),
    }),
  );
  ctx.db.prepare(`UPDATE customers SET ghl_contact_id = 'contact_stop_test' WHERE id = ?`).run(created.customer.id);

  const stop = await postWebhook(ctx.app, {
    type: "InboundMessage",
    locationId: "ozxZB5ggd8OVEMUDsG5r",
    contactId: "contact_stop_test",
    message: { body: "STOP", direction: "inbound" },
    contact: { id: "contact_stop_test", firstName: "Stop", lastName: "Test", phone: "8505550155" },
  });
  assert.equal(stop.status, 200);
  const opted = ctx.db.prepare(`SELECT sms_opted_out, updates_enabled FROM customers WHERE id = ?`).get(created.customer.id) as { sms_opted_out: number; updates_enabled: number };
  assert.equal(opted.sms_opted_out, 1);

  const blocked = await ctx.app.request(`/customers/${created.customer.id}/conversation/messages`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ body: "Checking in" }),
  });
  assert.equal(blocked.status, 409);
  assert.match((await body<{ error: { message: string } }>(blocked)).error.message, /STOP/);

  const start = await postWebhook(ctx.app, {
    type: "InboundMessage",
    locationId: "ozxZB5ggd8OVEMUDsG5r",
    contactId: "contact_stop_test",
    message: { body: "START", direction: "inbound" },
    contact: { id: "contact_stop_test", firstName: "Stop", lastName: "Test", phone: "8505550155" },
  });
  assert.equal(start.status, 200);
  const back = ctx.db.prepare(`SELECT sms_opted_out FROM customers WHERE id = ?`).get(created.customer.id) as { sms_opted_out: number };
  assert.equal(back.sms_opted_out, 0);
});

test("the first text to a number carries the company notice, and the second does not repeat it", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const created = await body<{ customer: { id: string } }>(
    await ctx.app.request("/customers", {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ firstName: "First", lastName: "Notice", phone: "8505550144", sendUpdates: true }),
    }),
  );
  const first = await ctx.app.request(`/customers/${created.customer.id}/conversation/messages`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ body: "Your estimate is ready." }),
  });
  assert.equal(first.status, 201);
  const firstBody = (await body<{ message: { body: string } }>(first)).message.body;
  assert.match(firstBody, new RegExp(firstSmsNotice("Fortress Floor Coatings").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  const second = await ctx.app.request(`/customers/${created.customer.id}/conversation/messages`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ body: "Following up." }),
  });
  assert.equal(second.status, 201);
  const secondBody = (await body<{ message: { body: string } }>(second)).message.body;
  assert.equal(secondBody.includes("HELP for help"), false);
  assert.equal(secondBody, "Following up.");
});

test("HELP reply names the contractor and the company phone", async () => {
  const ctx = createContext();
  const created = await postWebhook(ctx.app, {
    type: "OpportunityStageUpdate",
    locationId: "ozxZB5ggd8OVEMUDsG5r",
    pipelineId: "SGVSTRxbNr26MyqYdkg2",
    pipelineStageId: "b1efe1dd-7b72-441b-9515-1b61a2ab1b6a",
    opportunity: { id: "opp_help", name: "Help job", pipelineId: "SGVSTRxbNr26MyqYdkg2", pipelineStageId: "b1efe1dd-7b72-441b-9515-1b61a2ab1b6a", contactId: "contact_help" },
    contact: { id: "contact_help", firstName: "Help", lastName: "Case", phone: "(850) 555-0133" },
  });
  assert.equal(created.status, 200);
  const help = await postWebhook(ctx.app, {
    type: "InboundMessage",
    locationId: "ozxZB5ggd8OVEMUDsG5r",
    contactId: "contact_help",
    message: { body: "HELP", direction: "inbound" },
    contact: { id: "contact_help", firstName: "Help", lastName: "Case", phone: "(850) 555-0133" },
  });
  assert.equal(help.status, 200);
  const helpRow = ctx.db.prepare(`SELECT body FROM outbox_messages WHERE body LIKE '%HELP%' OR body LIKE '%For help with these messages%' ORDER BY created_at DESC LIMIT 1`).get() as { body: string } | undefined;
  assert.ok(helpRow);
  assert.match(helpRow.body, /Fortress Floor Coatings/);
  assert.match(helpRow.body, /\(850\) 860-1181/);
});

test("sending an estimate by text and email works with the updates switch on, and STOP blocks the next text", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const created = await body<{ estimate: { id: string; customer: { id: string } } }>(
    await ctx.app.request("/estimates", {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({ firstName: "Casey", lastName: "Estimate", phone: "8505550122", email: "casey.estimate@example.com", sendUpdates: true, summary: "Garage flake" }),
    }),
  );
  const sent = await ctx.app.request(`/estimates/${created.estimate.id}/send`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ email: true, text: true }),
  });
  assert.equal(sent.status, 200);
  const outbox = ctx.db.prepare(`SELECT channel, body, status FROM outbox_messages WHERE estimate_id = ? ORDER BY created_at`).all(created.estimate.id) as { channel: string; body: string; status: string }[];
  const text = outbox.find((row) => row.channel === "text");
  const email = outbox.find((row) => row.channel === "email");
  assert.ok(text);
  assert.ok(email);
  assert.match(text.body, /Fortress Floor Coatings: Reply STOP to opt out, HELP for help/);
  assert.ok(email.body.length > 0);

  ctx.db.prepare(`UPDATE customers SET ghl_contact_id = 'contact_casey_est' WHERE id = ?`).run(created.estimate.customer.id);
  await postWebhook(ctx.app, {
    type: "InboundMessage",
    locationId: "ozxZB5ggd8OVEMUDsG5r",
    contactId: "contact_casey_est",
    message: { body: "STOPALL", direction: "inbound" },
    contact: { id: "contact_casey_est", firstName: "Casey", lastName: "Estimate", phone: "8505550122" },
  });
  const blocked = await ctx.app.request(`/estimates/${created.estimate.id}/send`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ email: false, text: true }),
  });
  assert.equal(blocked.status, 200);
  const blockedBody = await body<{ messages: { status: string; reason: string | null }[] }>(blocked);
  assert.equal(blockedBody.messages[0]?.status, "blocked");
  assert.match(blockedBody.messages[0]?.reason ?? "", /opted out|START/);
});

test("estimate terms page includes the contact notice and no new checkbox", async () => {
  const ctx = createContext();
  const page = await ctx.app.request("/public/companies/fortress/terms");
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /will contact you by text, email, and phone about your estimate and project/);
  assert.match(html, /reply STOP to stop texts/i);
  assert.match(html, /Msg &amp; data rates may apply/);
  assert.doesNotMatch(html, /type="checkbox"/);
});
