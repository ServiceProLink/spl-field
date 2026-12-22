/**
 * /webhooks/ghl-leads must keep contact info from GoHighLevel Standard Workflow payloads
 * (top-level first_name / phone / contact_id) even when nested `contact` only has attribution.
 * Nested contact payloads and mixed/partial payloads stay valid. ChatGPT / GPT ads leads
 * are labeled "ChatGPT Ads"; other GHL leads stay "GoHighLevel".
 */
import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import { isChatGptAdsLead, parseGhlLeadPayload } from "../src/services/ghlWebhookPayload";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { auth, createContext, login } from "./helpers";

type LeadRow = {
  id: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  email: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  source: string | null;
  external_id: string | null;
  customer_id: string;
};

type CustomerRow = {
  first_name: string;
  last_name: string;
  phone: string | null;
  email: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  ghl_contact_id: string | null;
};

async function enableGhlLeads(ctx: ReturnType<typeof createContext>) {
  const dawn = await login(ctx.app, DAWN_EMAIL);
  await ctx.app.request("/integrations/gohighlevel", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ enabled: true }) });
  return one<{ secret: string }>(ctx.db, "SELECT secret FROM lead_connectors WHERE company_id = ? AND kind = 'gohighlevel'", IDS.company)!.secret;
}

async function postLead(ctx: ReturnType<typeof createContext>, secret: string, payload: unknown) {
  return ctx.app.request("/webhooks/ghl-leads/" + IDS.company, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lead-secret": secret },
    body: JSON.stringify(payload),
  });
}

function leadByExternalId(ctx: ReturnType<typeof createContext>, externalId: string) {
  return one<LeadRow>(
    ctx.db,
    `SELECT id, first_name, last_name, phone, email, address1, city, state, postal_code, source, external_id, customer_id
     FROM leads WHERE company_id = ? AND external_id = ?`,
    IDS.company,
    externalId,
  );
}

function customerById(ctx: ReturnType<typeof createContext>, customerId: string) {
  return one<CustomerRow>(
    ctx.db,
    `SELECT first_name, last_name, phone, email, address1, city, state, postal_code, ghl_contact_id FROM customers WHERE id = ?`,
    customerId,
  );
}

test("parseGhlLeadPayload fills blanks from top-level workflow fields when nested contact is attribution-only", () => {
  const parsed = parseGhlLeadPayload({
    contact_id: "ghl_contact_ld1028",
    first_name: "Riley",
    last_name: "Nguyen",
    full_name: "Riley Nguyen",
    phone: "+18505551028",
    email: "riley.nguyen@example.com",
    city: "Gulf Breeze",
    state: "FL",
    postal_code: "32563",
    contact: {
      attributionSource: { sessionSource: "Paid Search", medium: "google", campaign: "brand" },
    },
  });
  assert.equal(parsed.firstName, "Riley");
  assert.equal(parsed.lastName, "Nguyen");
  assert.equal(parsed.phone, "+18505551028");
  assert.equal(parsed.email, "riley.nguyen@example.com");
  assert.equal(parsed.city, "Gulf Breeze");
  assert.equal(parsed.state, "FL");
  assert.equal(parsed.postalCode, "32563");
  assert.equal(parsed.contactId, "ghl_contact_ld1028");
  assert.equal(parsed.source, "GoHighLevel");
});

test("parseGhlLeadPayload still reads a standard nested contact payload", () => {
  const parsed = parseGhlLeadPayload({
    contact: {
      id: "contact_nested_sam",
      firstName: "Sam",
      lastName: "Rivera",
      phone: "(850) 555-0144",
      email: "sam@example.com",
      address1: "18 Palmetto Drive",
      city: "Gulf Breeze",
      state: "FL",
      postalCode: "32563",
    },
  });
  assert.equal(parsed.firstName, "Sam");
  assert.equal(parsed.lastName, "Rivera");
  assert.equal(parsed.phone, "(850) 555-0144");
  assert.equal(parsed.email, "sam@example.com");
  assert.equal(parsed.address1, "18 Palmetto Drive");
  assert.equal(parsed.city, "Gulf Breeze");
  assert.equal(parsed.state, "FL");
  assert.equal(parsed.postalCode, "32563");
  assert.equal(parsed.contactId, "contact_nested_sam");
});

test("parseGhlLeadPayload merges mixed top-level and nested contact fields", () => {
  const parsed = parseGhlLeadPayload({
    first_name: "Morgan",
    phone: "",
    city: "Pensacola",
    contact_id: "contact_mixed_morgan",
    contact: {
      last_name: "Lee",
      phone: "+18505551030",
      email: "morgan.lee@example.com",
      state: "FL",
      zip: "32501",
    },
  });
  assert.equal(parsed.firstName, "Morgan");
  assert.equal(parsed.lastName, "Lee");
  assert.equal(parsed.phone, "+18505551030");
  assert.equal(parsed.email, "morgan.lee@example.com");
  assert.equal(parsed.city, "Pensacola");
  assert.equal(parsed.state, "FL");
  assert.equal(parsed.postalCode, "32501");
  assert.equal(parsed.contactId, "contact_mixed_morgan");
});

test("parseGhlLeadPayload does not copy city/state/zip-only full_address into address1", () => {
  const parsed = parseGhlLeadPayload({
    contact_id: "ghl_contact_lookup_only",
    first_name: "Jordan",
    last_name: "Hale",
    phone: "+18505551040",
    city: "TALLAHASSEE",
    state: "FL",
    postal_code: "32301",
    full_address: "TALLAHASSEE FL 32301",
    workflow: { name: "GPT ADS Caller" },
  });
  assert.equal(parsed.address1, null);
  assert.equal(parsed.city, "TALLAHASSEE");
  assert.equal(parsed.state, "FL");
  assert.equal(parsed.postalCode, "32301");
  assert.equal(parsed.source, "ChatGPT Ads");
});

test("parseGhlLeadPayload uses a real street from full_address when address1 is missing", () => {
  const parsed = parseGhlLeadPayload({
    first_name: "Jordan",
    city: "Tallahassee",
    state: "FL",
    postal_code: "32301",
    full_address: "123 Main St, Tallahassee, FL 32301",
  });
  assert.equal(parsed.address1, "123 Main St, Tallahassee, FL 32301");
  assert.equal(parsed.city, "Tallahassee");
  assert.equal(parsed.state, "FL");
  assert.equal(parsed.postalCode, "32301");
});

test("parseGhlLeadPayload keeps a provided address1 or street and ignores a locality-only full_address", () => {
  const withAddress1 = parseGhlLeadPayload({
    first_name: "Sam",
    address1: "18 Palmetto Drive",
    city: "Gulf Breeze",
    state: "FL",
    postal_code: "32563",
    full_address: "Gulf Breeze FL 32563",
  });
  assert.equal(withAddress1.address1, "18 Palmetto Drive");

  const withStreet = parseGhlLeadPayload({
    first_name: "Sam",
    street: "9 Bayfront",
    city: "Pensacola",
    state: "FL",
    zip: "32501",
    full_address: "Pensacola, FL 32501",
  });
  assert.equal(withStreet.address1, "9 Bayfront");
  assert.equal(withStreet.postalCode, "32501");
});

test("ChatGPT / GPT ads markers on workflow.name, source, tags, attribution, and campaign are detected", () => {
  assert.equal(isChatGptAdsLead({ workflow: { id: "f706508f-cfe1-44da-9dce-352cd3d96c27", name: "GPT ADS Caller" } }), true);
  assert.equal(isChatGptAdsLead({ workflow: { name: "ChatGPT Ads Caller" } }), true);
  assert.equal(isChatGptAdsLead({ source: "chatgpt ads" }), true);
  assert.equal(isChatGptAdsLead({ tags: ["ChatGPT"] }), true);
  assert.equal(isChatGptAdsLead({ contact: { attributionSource: { utmSource: "chatgpt", campaign: "gpt-ads" } } }), true);
  assert.equal(isChatGptAdsLead({ campaign: "GPT Ads Spring" }), true);
  assert.equal(isChatGptAdsLead({
    workflow: { name: "Website Form" },
    tags: "name via lookup",
    contact: { attributionSource: { sessionSource: "Other", medium: "other" } },
  }), false);
  assert.equal(parseGhlLeadPayload({ workflow: { name: "GPT ADS Caller" }, first_name: "Ada" }).source, "ChatGPT Ads");
});

test("workflow lead with top-level contact fields and attribution-only nested contact keeps name, phone, email, city, state, zip, and contact id", async () => {
  const ctx = createContext();
  const secret = await enableGhlLeads(ctx);
  const response = await postLead(ctx, secret, {
    contact_id: "ghl_contact_ld1028",
    first_name: "Riley",
    last_name: "Nguyen",
    full_name: "Riley Nguyen",
    phone: "+18505551028",
    email: "riley.nguyen@example.com",
    city: "Gulf Breeze",
    state: "FL",
    postal_code: "32563",
    workflow: { id: "wf_web_form", name: "Website Form" },
    contact: {
      attributionSource: { sessionSource: "Direct", medium: "form" },
    },
  });
  assert.equal(response.status, 201, await response.clone().text());
  const created = (await response.json()) as { leadId: string };
  const lead = leadByExternalId(ctx, "ghl_contact_ld1028");
  assert.equal(lead?.id, created.leadId);
  assert.equal(lead?.first_name, "Riley");
  assert.equal(lead?.last_name, "Nguyen");
  assert.equal(lead?.phone, "+18505551028");
  assert.equal(lead?.email, "riley.nguyen@example.com");
  assert.equal(lead?.city, "Gulf Breeze");
  assert.equal(lead?.state, "FL");
  assert.equal(lead?.postal_code, "32563");
  assert.equal(lead?.source, "GoHighLevel");
  const customer = customerById(ctx, lead!.customer_id);
  assert.equal(customer?.first_name, "Riley");
  assert.equal(customer?.phone, "+18505551028");
  assert.equal(customer?.email, "riley.nguyen@example.com");
  assert.equal(customer?.city, "Gulf Breeze");
  assert.equal(customer?.state, "FL");
  assert.equal(customer?.postal_code, "32563");
  assert.equal(customer?.ghl_contact_id, "ghl_contact_ld1028");
});

test("standard nested contact payload still creates the lead", async () => {
  const ctx = createContext();
  const secret = await enableGhlLeads(ctx);
  const response = await postLead(ctx, secret, {
    contact: {
      id: "contact_nested_sam",
      firstName: "Sam",
      lastName: "Rivera",
      phone: "(850) 555-0144",
      email: "sam.nested@example.com",
      address1: "18 Palmetto Drive",
      city: "Gulf Breeze",
      state: "FL",
      postalCode: "32563",
    },
  });
  assert.equal(response.status, 201, await response.clone().text());
  const lead = leadByExternalId(ctx, "contact_nested_sam");
  assert.equal(lead?.first_name, "Sam");
  assert.equal(lead?.last_name, "Rivera");
  assert.equal(lead?.phone, "(850) 555-0144");
  assert.equal(lead?.email, "sam.nested@example.com");
  assert.equal(lead?.address1, "18 Palmetto Drive");
  assert.equal(lead?.city, "Gulf Breeze");
  assert.equal(lead?.state, "FL");
  assert.equal(lead?.postal_code, "32563");
  assert.equal(lead?.source, "GoHighLevel");
  assert.equal(customerById(ctx, lead!.customer_id)?.ghl_contact_id, "contact_nested_sam");
});

test("mixed payload fills missing top-level fields from nested contact and the reverse", async () => {
  const ctx = createContext();
  const secret = await enableGhlLeads(ctx);
  const response = await postLead(ctx, secret, {
    first_name: "Morgan",
    city: "Pensacola",
    contact_id: "contact_mixed_morgan",
    contact: {
      lastName: "Lee",
      phone: "+18505551030",
      email: "morgan.lee@example.com",
      address1: "9 Bayfront",
      state: "FL",
      postal_code: "32501",
      attributionSource: { medium: "referral" },
    },
  });
  assert.equal(response.status, 201, await response.clone().text());
  const lead = leadByExternalId(ctx, "contact_mixed_morgan");
  assert.equal(lead?.first_name, "Morgan");
  assert.equal(lead?.last_name, "Lee");
  assert.equal(lead?.phone, "+18505551030");
  assert.equal(lead?.email, "morgan.lee@example.com");
  assert.equal(lead?.address1, "9 Bayfront");
  assert.equal(lead?.city, "Pensacola");
  assert.equal(lead?.state, "FL");
  assert.equal(lead?.postal_code, "32501");
});

test("live GPT ADS Caller payload labels the pipeline source ChatGPT Ads from workflow.name alone", async () => {
  const ctx = createContext();
  const secret = await enableGhlLeads(ctx);
  const response = await postLead(ctx, secret, {
    contact_id: "ghl_contact_gpt_ads",
    first_name: "Casey",
    last_name: "Brooks",
    full_name: "Casey Brooks",
    phone: "+18505551031",
    city: "Gulf Breeze",
    state: "FL",
    postal_code: "32563",
    country: "US",
    full_address: "18 Palmetto Drive, Gulf Breeze, FL 32563",
    contact_type: "lead",
    date_created: "2026-12-22T20:00:00.000Z",
    tags: "name via lookup",
    triggerData: {},
    customData: {},
    location: { id: "ozxZB5ggd8OVEMUDsG5r" },
    workflow: { id: "f706508f-cfe1-44da-9dce-352cd3d96c27", name: "GPT ADS Caller" },
    contact: {
      attributionSource: { sessionSource: "Other", medium: "other" },
      lastAttributionSource: { sessionSource: "Other", medium: "other" },
    },
  });
  assert.equal(response.status, 201, await response.clone().text());
  const lead = leadByExternalId(ctx, "ghl_contact_gpt_ads");
  assert.equal(lead?.first_name, "Casey");
  assert.equal(lead?.last_name, "Brooks");
  assert.equal(lead?.phone, "+18505551031");
  assert.equal(lead?.city, "Gulf Breeze");
  assert.equal(lead?.state, "FL");
  assert.equal(lead?.postal_code, "32563");
  assert.equal(lead?.address1, "18 Palmetto Drive, Gulf Breeze, FL 32563");
  assert.equal(lead?.source, "ChatGPT Ads");
  assert.equal(customerById(ctx, lead!.customer_id)?.ghl_contact_id, "ghl_contact_gpt_ads");
  assert.equal(one<{ name: string }>(ctx.db, `SELECT name FROM lead_sources WHERE company_id = ? AND name = ?`, IDS.company, "ChatGPT Ads")?.name, "ChatGPT Ads");
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const listed = (await (await ctx.app.request("/leads", { headers: auth(dawn.token) })).json()) as { leads: { id: string; source: string | null }[] };
  assert.equal(listed.leads.find((item) => item.id === lead?.id)?.source, "ChatGPT Ads");
  const pipeline = (await (await ctx.app.request("/pipeline", { headers: auth(dawn.token) })).json()) as { leads: { id: string; source: string | null }[] };
  assert.equal(pipeline.leads.find((item) => item.id === lead?.id)?.source, "ChatGPT Ads");
  const sources = (await (await ctx.app.request("/lead-sources", { headers: auth(dawn.token) })).json()) as { sources: { name: string }[] };
  assert.equal(sources.sources.some((item) => item.name === "ChatGPT Ads"), true);
});

test("GPT ADS Caller lookup with city/state/zip-only full_address stores city fields and leaves street empty", async () => {
  const ctx = createContext();
  const secret = await enableGhlLeads(ctx);
  const response = await postLead(ctx, secret, {
    contact_id: "ghl_contact_gpt_lookup",
    first_name: "Jordan",
    last_name: "Hale",
    full_name: "Jordan Hale",
    phone: "+18505551040",
    city: "TALLAHASSEE",
    state: "FL",
    postal_code: "32301",
    country: "US",
    full_address: "TALLAHASSEE FL 32301",
    tags: "name via lookup",
    customData: {},
    workflow: { id: "f706508f-cfe1-44da-9dce-352cd3d96c27", name: "GPT ADS Caller" },
    contact: {
      attributionSource: { sessionSource: "Other", medium: "other" },
    },
  });
  assert.equal(response.status, 201, await response.clone().text());
  const lead = leadByExternalId(ctx, "ghl_contact_gpt_lookup");
  assert.equal(lead?.address1, null);
  assert.equal(lead?.city, "TALLAHASSEE");
  assert.equal(lead?.state, "FL");
  assert.equal(lead?.postal_code, "32301");
  assert.equal(lead?.source, "ChatGPT Ads");
  const customer = customerById(ctx, lead!.customer_id);
  assert.equal(customer?.address1, null);
  assert.equal(customer?.city, "TALLAHASSEE");
  assert.equal(customer?.state, "FL");
  assert.equal(customer?.postal_code, "32301");
});
