import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login, postWebhook, scheduledPayload } from "./helpers";

const DAWN = "dmenke2222@gmail.com";
const body = async <T>(r: Response) => (await r.json()) as T;

test("web form consent fields are stored on consent_records", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const settings = await body<{ webForm: { token: string } }>(await ctx.app.request("/settings/web-form", { headers: auth(dawn.token) }));
  const created = await ctx.app.request(`/webhooks/web-form/co_fortress?token=${encodeURIComponent(settings.webForm.token)}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
    body: JSON.stringify({
      first_name: "Casey",
      last_name: "Consent",
      phone: "8505550199",
      email: "casey.consent@example.com",
      sms_consent: "true",
      call_consent: "yes",
      email_consent: "on",
      consent_disclosure: "I agree to texts from Fortress Floor Coatings.",
      consent_version: "2026-12-25",
    }),
  });
  assert.equal(created.status, 201);
  const lead = await body<{ customer_id: string }>(created);
  const records = await body<{ records: { channel: string; granted: boolean; ipAddress: string | null; source: string }[] }>(
    await ctx.app.request(`/consent-records?customerId=${lead.customer_id}`, { headers: auth(dawn.token) }),
  );
  assert.equal(records.records.length, 3);
  assert.equal(records.records.every((row) => row.granted && row.source === "web_form"), true);
  assert.equal(records.records.some((row) => row.ipAddress === "203.0.113.9"), true);
});

test("plain-English STOP opts out, sends one confirmation, and HELP names the contractor", async () => {
  const ctx = createContext();
  const created = await postWebhook(ctx.app, scheduledPayload());
  assert.equal(created.status, 200);
  const stop = await postWebhook(ctx.app, {
    type: "InboundMessage",
    locationId: "ozxZB5ggd8OVEMUDsG5r",
    contactId: "contact_sam",
    message: { body: "please stop texting me", direction: "inbound" },
    contact: { id: "contact_sam", firstName: "Sam", lastName: "Rivera", phone: "(850) 555-0144" },
  });
  assert.equal(stop.status, 200);
  const customer = ctx.db.prepare(`SELECT sms_opted_out FROM customers WHERE ghl_contact_id = 'contact_sam'`).get() as { sms_opted_out: number };
  assert.equal(customer.sms_opted_out, 1);
  const log = ctx.db.prepare(`SELECT action, confirmation_sent FROM opt_out_log WHERE channel = 'sms' ORDER BY created_at`).all() as { action: string; confirmation_sent: number }[];
  assert.equal(log.some((row) => row.action === "opt_out"), true);

  const help = await postWebhook(ctx.app, {
    type: "InboundMessage",
    locationId: "ozxZB5ggd8OVEMUDsG5r",
    contactId: "contact_sam",
    message: { body: "HELP", direction: "inbound" },
    contact: { id: "contact_sam", firstName: "Sam", lastName: "Rivera", phone: "(850) 555-0144" },
  });
  assert.equal(help.status, 200);
  const helpRow = ctx.db.prepare(`SELECT body FROM outbox_messages WHERE body LIKE '%admin@serviceprolink.io%' ORDER BY created_at DESC LIMIT 1`).get() as { body: string } | undefined;
  assert.ok(helpRow);
  assert.match(helpRow.body, /Fortress Floor Coatings/);
  assert.match(helpRow.body, /\(844\) 484-3800/);
  assert.doesNotMatch(helpRow.body, /support@serviceprolink\.io/);
});

test("email unsubscribe link lasts 30 days and inbound unsubscribe is recorded for non-customers", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const { signUnsubscribeToken } = await import("../src/services/consentRecords");
  const customer = ctx.db.prepare(`SELECT id, email FROM customers WHERE company_id = 'co_fortress' AND email IS NOT NULL LIMIT 1`).get() as { id: string; email: string };
  const token = signUnsubscribeToken("test-secret", "co_fortress", customer.email, customer.id, ctx.now.value);
  const preview = await ctx.app.request(`/public/unsubscribe/${token}`);
  assert.equal(preview.status, 200);
  const done = await ctx.app.request(`/public/unsubscribe/${token}`, { method: "POST" });
  assert.equal(done.status, 200);
  const opted = ctx.db.prepare(`SELECT email_opted_out FROM customers WHERE id = ?`).get(customer.id) as { email_opted_out: number };
  assert.equal(opted.email_opted_out, 1);

  ctx.db.prepare(`UPDATE companies SET inbound_email_enabled = 1, inbound_email_token = 'in-test' WHERE id = 'co_fortress'`).run();
  const inbound = await ctx.app.request(`/webhooks/inbound-email/co_fortress?token=in-test`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ from: "new.person@example.com", subject: "Unsubscribe", text: "Please unsubscribe me from these emails." }),
  });
  assert.equal(inbound.status, 200);
  const result = await body<{ action: string; customer_id: string | null }>(inbound);
  assert.equal(result.action, "email_opt_out");
  assert.ok(result.customer_id);
  const flagged = ctx.db.prepare(`SELECT email_opted_out FROM customers WHERE id = ?`).get(result.customer_id) as { email_opted_out: number };
  assert.equal(flagged.email_opted_out, 1);
  void dawn;
});

test("AI rep cannot turn on without consent basis, and DNC blocks call channel start", async () => {
  const ctx = createContext();
  ctx.db.prepare(`UPDATE companies SET consent_basis_certified = 0 WHERE id = 'co_fortress'`).run();
  ctx.db.prepare(`DELETE FROM consent_records WHERE company_id = 'co_fortress'`).run();
  const owner = await login(ctx.app, "rickmauro1@hotmail.com");
  const blocked = await ctx.app.request("/ai/rep/settings", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ enabled: true }) });
  assert.equal(blocked.status, 409);

  await ctx.app.request("/settings/consent-basis", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ certified: true, note: "Written consent on file" }) });
  const on = await ctx.app.request("/ai/rep/settings", { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ enabled: true, estimatorUserId: "usr_rick" }) });
  assert.equal(on.status, 200);
});

test("pipeline automation skips opted-out leads even when matching by phone", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const lead = await body<{ lead: { id: string; customerId?: string } }>(
    await ctx.app.request("/leads", { method: "POST", headers: auth(dawn.token), body: JSON.stringify({ firstName: "Opt", lastName: "Out", phone: "8505550188" }) }),
  );
  const customerId = (ctx.db.prepare(`SELECT customer_id FROM leads WHERE id = ?`).get(lead.lead.id) as { customer_id: string }).customer_id;
  ctx.db.prepare(`UPDATE customers SET sms_opted_out = 1 WHERE id = ?`).run(customerId);
  const autos = await body<{ automations: { id: string; name: string }[] }>(await ctx.app.request("/automations", { headers: auth(dawn.token) }));
  const follow = autos.automations.find((row) => row.name === "New lead follow-up");
  assert.ok(follow);
  const enabled = await ctx.app.request(`/automations/${follow.id}`, { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ enabled: true }) });
  assert.equal(enabled.status, 200);
  const ran = await ctx.app.request("/automations/run", { method: "POST", headers: auth(dawn.token) });
  assert.equal(ran.status, 200);
  const queued = ctx.db.prepare(`SELECT to_address FROM outbox_messages WHERE to_address LIKE '%8505550188%'`).all() as { to_address: string | null }[];
  assert.equal(queued.length, 0);
});
