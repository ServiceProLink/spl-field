import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { FORTRESS_GHL } from "@serviceprolink/shared";
import { createContext, auth, login, postWebhook } from "./helpers";
import { geocodeAddress } from "../src/services/geocode";
import { parseLeadEmail } from "../src/services/leads";

const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("terms versions stay immutable and an estimate keeps the version it was sent with", async () => {
  const ctx = createContext();
  const sample = await login(ctx.app, "owner@samplecoatings.example");
  const first = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(sample.token),
    body: JSON.stringify({ terms: "Version one terms." }),
  });
  assert.equal(first.status, 200);
  const sent = await ctx.app.request("/estimates/est_casey/send", {
    method: "POST",
    headers: auth(sample.token),
    body: JSON.stringify({ email: true, text: false }),
  });
  const sentBody = (await sent.json()) as { messages: { body: string }[] };
  assert.match(sentBody.messages[0].body, /\/terms\/v\/1/);
  const second = await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(sample.token),
    body: JSON.stringify({ terms: "Version two terms." }),
  });
  assert.equal(second.status, 200);
  const versions = await ctx.app.request("/settings/terms", { headers: auth(sample.token) });
  const history = (await versions.json()) as { versions: { version: number; body: string }[] };
  assert.equal(history.versions[0].body, "Version one terms.");
  assert.equal(history.versions[1].body, "Version two terms.");
  const estimate = await ctx.app.request("/estimates/est_casey", { headers: auth(sample.token) });
  const detail = (await estimate.json()) as { estimate: { termsVersion: { version: number } } };
  assert.equal(detail.estimate.termsVersion.version, 1);
  const page = await ctx.app.request("/public/companies/sample-coatings/terms/v/1");
  const html = await page.text();
  assert.match(html, /Version one terms/);
  assert.match(html, /newer version/i);
});

test("a landline and an opted-out number cannot be texted", async () => {
  const ctx = createContext();
  const sample = await login(ctx.app, "owner@samplecoatings.example");
  const before = ctx.ghl.messages.length;
  await ctx.app.request("/customers/cus_casey", {
    method: "PATCH",
    headers: auth(sample.token),
    body: JSON.stringify({ phoneType: "landline" }),
  });
  const landline = await ctx.app.request("/estimates/est_casey/send", {
    method: "POST",
    headers: auth(sample.token),
    body: JSON.stringify({ email: false, text: true }),
  });
  const landBody = (await landline.json()) as { messages: { status: string; reason: string }[] };
  assert.equal(landBody.messages[0].status, "blocked");
  assert.match(landBody.messages[0].reason, /mobile/i);
  await ctx.app.request("/customers/cus_casey", {
    method: "PATCH",
    headers: auth(sample.token),
    body: JSON.stringify({ phoneType: "mobile", smsOptedOut: true }),
  });
  const opted = await ctx.app.request("/estimates/est_casey/send", {
    method: "POST",
    headers: auth(sample.token),
    body: JSON.stringify({ email: false, text: true }),
  });
  const optedBody = (await opted.json()) as { messages: { status: string; reason: string; body: string }[] };
  assert.equal(optedBody.messages[0].status, "blocked");
  assert.match(optedBody.messages[0].reason, /opted out/i);
  assert.match(optedBody.messages[0].body, /Reply STOP to opt out/);
  assert.equal(ctx.ghl.messages.length, before);
});

test("STOP opts a customer out and START clears it", async () => {
  const ctx = createContext();
  const stopped = await postWebhook(ctx.app, {
    type: "InboundMessage",
    locationId: FORTRESS_GHL.locationId,
    contactId: "sample-contact-garage",
    message: { body: "STOP" },
  });
  assert.equal(stopped.status, 200);
  const sample = await login(ctx.app, "dmenke2222@gmail.com");
  const customer = await ctx.app.request("/customers/cus_sample_garage", { headers: auth(sample.token) });
  const body = (await customer.json()) as { customer: { smsOptedOut: boolean } };
  assert.equal(body.customer.smsOptedOut, true);
  await postWebhook(ctx.app, {
    type: "InboundMessage",
    locationId: FORTRESS_GHL.locationId,
    contactId: "sample-contact-garage",
    message: { body: "START" },
  });
  const cleared = await ctx.app.request("/customers/cus_sample_garage", { headers: auth(sample.token) });
  const after = (await cleared.json()) as { customer: { smsOptedOut: boolean } };
  assert.equal(after.customer.smsOptedOut, false);
});

test("online approval stores the signer, IP, agent, time, and terms version", async () => {
  const ctx = createContext();
  const sample = await login(ctx.app, "owner@samplecoatings.example");
  await ctx.app.request("/estimates/est_casey/send", {
    method: "POST",
    headers: auth(sample.token),
    body: JSON.stringify({ email: false, text: false }),
  });
  const detail = await ctx.app.request("/estimates/est_casey", { headers: auth(sample.token) });
  const token = ((await detail.json()) as { estimate: { publicToken: string; options: { id: string }[] } }).estimate;
  const approved = await ctx.app.request(`/public/estimates/${token.publicToken}/approve`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "SampleBrowser/1", "x-forwarded-for": "203.0.113.10" },
    body: JSON.stringify({ optionId: token.options[0].id, signerName: "Casey Sample", agreedToTerms: true }),
  });
  assert.equal(approved.status, 200);
  const saved = await ctx.app.request("/estimates/est_casey", { headers: auth(sample.token) });
  const record = (await saved.json()) as { estimate: { approval: { signerName: string; ipAddress: string; userAgent: string; timezone: string }; approvedTermsVersion: { version: number }; activity: { detail: string }[] } };
  assert.equal(record.estimate.approval.signerName, "Casey Sample");
  assert.equal(record.estimate.approval.ipAddress, "203.0.113.10");
  assert.match(record.estimate.approval.userAgent, /SampleBrowser/);
  assert.equal(record.estimate.approval.timezone, "America/Chicago");
  assert.equal(record.estimate.approvedTermsVersion.version >= 1, true);
  assert.match(record.estimate.activity.map((item) => item.detail).join("\n"), /203.0.113.10/);
});

test("GoHighLevel stays a draft unless the company explicitly allows a direct send", async () => {
  const previous = process.env.GHL_ALLOW_OUTBOUND;
  process.env.GHL_ALLOW_OUTBOUND = "1";
  try {
    const ctx = createContext();
    const sample = await login(ctx.app, "owner@samplecoatings.example");
    const draft = await ctx.app.request("/estimates/est_casey/send", {
      method: "POST",
      headers: auth(sample.token),
      body: JSON.stringify({ email: false, text: true }),
    });
    const draftBody = (await draft.json()) as { messages: { status: string }[] };
    assert.equal(draftBody.messages[0].status, "draft");
    assert.equal(ctx.ghl.messages.length, 0);
    await ctx.app.request("/settings/company", {
      method: "PATCH",
      headers: auth(sample.token),
      body: JSON.stringify({ ghlDirectSend: true }),
    });
    const direct = await ctx.app.request("/estimates/est_casey/send", {
      method: "POST",
      headers: auth(sample.token),
      body: JSON.stringify({ email: false, text: true }),
    });
    const directBody = (await direct.json()) as { messages: { status: string }[] };
    assert.equal(directBody.messages[0].status, "sent");
    assert.equal(ctx.ghl.messages.length, 1);
  } finally {
    if (previous === undefined) delete process.env.GHL_ALLOW_OUTBOUND;
    else process.env.GHL_ALLOW_OUTBOUND = previous;
  }
});

test("the estimate PDF embeds a PNG logo", async () => {
  const ctx = createContext();
  const sample = await login(ctx.app, "owner@samplecoatings.example");
  await ctx.app.request("/settings/company", {
    method: "PATCH",
    headers: auth(sample.token),
    body: JSON.stringify({ logoDataUrl: TINY_PNG }),
  });
  const pdf = await ctx.app.request("/public/estimates/pubcaseysample/document.pdf");
  const bytes = Buffer.from(await pdf.arrayBuffer());
  assert.match(bytes.toString("latin1"), /\/Subtype \/Image/);
});

test("lead connectors stay off, reject a bad signature, and dedupe a repeated payload", async () => {
  const ctx = createContext();
  const sample = await login(ctx.app, "owner@samplecoatings.example");
  const listed = await ctx.app.request("/integrations", { headers: auth(sample.token) });
  const connectors = (await listed.json()) as { connectors: { kind: string; enabled: boolean }[] };
  assert.equal(connectors.connectors.every((item) => item.enabled === false), true);
  const off = await ctx.app.request("/webhooks/leads/co_sample", {
    method: "POST",
    headers: { "content-type": "application/json", "x-lead-signature": "nope" },
    body: JSON.stringify({ firstName: "Casey" }),
  });
  assert.equal(off.status, 403);
  await ctx.app.request("/integrations/webhook", {
    method: "PATCH",
    headers: auth(sample.token),
    body: JSON.stringify({ enabled: true }),
  });
  const secretRow = ctx.db.prepare(`SELECT secret FROM lead_connectors WHERE company_id = 'co_sample' AND kind = 'webhook'`).get() as { secret: string };
  const payload = JSON.stringify({ firstName: "Casey", lastName: "Sample", phone: "+18505550141", email: "casey.new@example.com", source: "Website", externalId: "web-1" });
  const signature = createHmac("sha256", secretRow.secret).update(payload).digest("hex");
  const bad = await ctx.app.request("/webhooks/leads/co_sample", {
    method: "POST",
    headers: { "content-type": "application/json", "x-lead-signature": "deadbeef" },
    body: payload,
  });
  assert.equal(bad.status, 401);
  const created = await ctx.app.request("/webhooks/leads/co_sample", {
    method: "POST",
    headers: { "content-type": "application/json", "x-lead-signature": signature },
    body: payload,
  });
  const first = (await created.json()) as { leadId: string; deduped: boolean };
  assert.equal(first.deduped, false);
  const again = await ctx.app.request("/webhooks/leads/co_sample", {
    method: "POST",
    headers: { "content-type": "application/json", "x-lead-signature": signature },
    body: payload,
  });
  const second = (await again.json()) as { leadId: string; deduped: boolean };
  assert.equal(second.deduped, true);
  assert.equal(second.leadId, first.leadId);
  const dupPhone = JSON.stringify({ firstName: "Other", phone: "+18505550141", externalId: "web-2" });
  const dupSig = createHmac("sha256", secretRow.secret).update(dupPhone).digest("hex");
  const attached = await ctx.app.request("/webhooks/leads/co_sample", {
    method: "POST",
    headers: { "content-type": "application/json", "x-lead-signature": dupSig },
    body: dupPhone,
  });
  const third = (await attached.json()) as { deduped: boolean; leadId: string };
  assert.equal(third.deduped, true);
  assert.equal(third.leadId, first.leadId);
});

test("Angi and Local Services emails parse into leads", () => {
  const angi = parseLeadEmail("From: leads@angi.com\nName: Casey Sample\nPhone: (850) 555-0142\nCity: Gulf Breeze\nService: Garage floor coating\nLead ID: ANGI-1001");
  assert.equal(angi.source, "Angi");
  assert.equal(angi.firstName, "Casey");
  assert.equal(angi.city, "Gulf Breeze");
  assert.equal(angi.externalId, "ANGI-1001");
  const lsa = parseLeadEmail("From: leads-noreply@google.com\nSubject: New Local Services lead\nCustomer: Alex Demo\nPhone number: (850) 555-0192\nCity: Pensacola\nJob type: Patio coating\nLead id: LSA-2002");
  assert.equal(lsa.source, "Google Local Services");
  assert.equal(lsa.firstName, "Alex");
  assert.equal(lsa.externalId, "LSA-2002");
});

test("geocode results are cached", async () => {
  const ctx = createContext();
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response(JSON.stringify([{ lat: "30.40", lon: "-87.20" }]), { status: 200 });
  }) as typeof fetch;
  process.env.GEOCODER = "nominatim";
  const first = await geocodeAddress(ctx.db, "100 Sample Court, Gulf Breeze, FL", fetchImpl);
  delete process.env.GEOCODER;
  const second = await geocodeAddress(ctx.db, "100 Sample Court, Gulf Breeze, FL", fetchImpl);
  assert.equal(first.source, "nominatim");
  assert.equal(second.source, "cache");
  assert.equal(calls, 1);
  assert.equal(second.lat, 30.4);
});
