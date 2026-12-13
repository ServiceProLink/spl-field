import assert from "node:assert/strict";
import test from "node:test";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { parseLeadEmail } from "../src/dealsteward/leadInbox";
import { auth, createContext } from "./helpers";

const ZILLOW = `You have a new lead from Zillow Premier Agent.
Name: Casey Sample
Phone: (904) 555-0199
Email: casey.sample@example.com
Property: 18 Seagrape Lane, Jacksonville, FL 32250
Message: I would like a tour this weekend.`;

const REALTOR = `New lead from Realtor.com
Lead Name: Riley Sample
Lead Phone: (904) 555-0144
Lead Email: riley.sample@example.com
Property Address: 410 Magnolia Street, Jacksonville, FL 32205
Comments: Is this still available?`;

async function session(ctx: ReturnType<typeof createContext>, persona: string) {
  const opened = await ctx.app.request("/dealsteward/demo/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ persona }) });
  return ((await opened.json()) as { token: string }).token;
}

test("parsers read fictional Zillow and Realtor.com lead mail", () => {
  const zillow = parseLeadEmail({ subject: "New Zillow lead", text: ZILLOW, from: "leads@zillow.com" });
  assert.equal(zillow.source, "Zillow");
  assert.equal(zillow.name, "Casey Sample");
  assert.match(zillow.phone, /555-0199/);
  assert.equal(zillow.email, "casey.sample@example.com");
  assert.match(zillow.address, /Seagrape/);
  const realtor = parseLeadEmail({ subject: "Realtor.com lead", text: REALTOR });
  assert.equal(realtor.source, "Realtor.com");
  assert.equal(realtor.name, "Riley Sample");
  assert.match(realtor.address, /Magnolia/);
  const generic = parseLeadEmail({ subject: "Question", text: "Hi, is anyone there?", from_name: "Avery Sample", from_email: "avery.sample@example.com" });
  assert.equal(generic.source, "Email");
  assert.equal(generic.name, "Avery Sample");
  assert.equal(generic.email, "avery.sample@example.com");
  assert.match(generic.notes, /anyone there/);
});

test("inbound leads allow a missing address, keep the source, and email leads dedupe", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const maya = await session(ctx, "maya");
  const key = await ctx.app.request("/dealsteward/integrations/api-keys", { method: "POST", headers: { ...auth(maya), "content-type": "application/json" }, body: JSON.stringify({ label: "Google" }) });
  const apiKey = ((await key.json()) as { apiKey: string }).apiKey;
  const created = await ctx.app.request("/dealsteward/webhooks/inbound/lead", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ first_name: "Pat", last_name: "Sample", phone_number: "(904) 555-0108", email_address: "pat.sample@example.com", gclid: "test-gclid-555" }),
  });
  assert.equal(created.status, 201, await created.clone().text());
  const body = await created.json() as { dealId: string; leadSource: string; addressPending: boolean };
  assert.equal(body.leadSource, "Google Ads");
  assert.equal(body.addressPending, true);
  const detail = await (await ctx.app.request(`/dealsteward/deals/${body.dealId}`, { headers: auth(maya) })).json() as { deal: { propertyAddress: string; leadSource: string; stage: string }; parties: { name: string }[] };
  assert.equal(detail.deal.propertyAddress, "");
  assert.equal(detail.deal.leadSource, "Google Ads");
  assert.equal(detail.deal.stage, "lead");
  assert.equal(detail.parties[0].name, "Pat Sample");
  const missing = await ctx.app.request("/dealsteward/webhooks/inbound/lead", { method: "POST", headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" }, body: JSON.stringify({ source: "Website" }) });
  assert.equal(missing.status, 400);

  const hidden = await (await ctx.app.request("/dealsteward/integrations/lead-email", { headers: auth(maya) })).json() as { configured: boolean; instructions: string; address: string | null };
  assert.equal(hidden.configured, false);
  assert.equal(hidden.address, null);
  assert.match(hidden.instructions, /admin@serviceprolink.io/);
  assert.equal(hidden.instructions.includes("DEALSTEWARD_"), false);
  process.env.DEALSTEWARD_INBOUND_EMAIL_DOMAIN = "leads.example.com";
  try {
    const shown = await (await ctx.app.request("/dealsteward/integrations/lead-email", { headers: auth(maya) })).json() as { configured: boolean; address: string };
    assert.equal(shown.configured, true);
    assert.match(shown.address, /@leads\.example\.com$/);
    const token = shown.address.split("@")[0];
    const mailed = await ctx.app.request(`/dealsteward/webhooks/inbound-email/co_ds_demo?token=${token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subject: "New Zillow lead", text: ZILLOW, from: "leads@zillow.com" }),
    });
    assert.equal(mailed.status, 200, await mailed.clone().text());
    const first = await mailed.json() as { dealId: string; deduped: boolean; leadSource: string };
    assert.equal(first.deduped, false);
    assert.equal(first.leadSource, "Zillow");
    const again = await ctx.app.request("/dealsteward/webhooks/inbound-email/co_ds_demo", {
      method: "POST",
      headers: { "content-type": "application/json", "x-dealsteward-inbound-token": token },
      body: JSON.stringify({ subject: "New Zillow lead", text: ZILLOW, from: "leads@zillow.com" }),
    });
    const second = await again.json() as { dealId: string; deduped: boolean };
    assert.equal(second.deduped, true);
    assert.equal(second.dealId, first.dealId);
    assert.equal((await ctx.app.request("/dealsteward/webhooks/inbound-email/co_ds_demo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: ZILLOW }) })).status, 401);
  } finally {
    delete process.env.DEALSTEWARD_INBOUND_EMAIL_DOMAIN;
  }
});
